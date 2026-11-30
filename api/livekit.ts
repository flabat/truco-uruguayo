/**
 * Cliente mínimo del servidor de voz (LiveKit autoalojado), sin dependencias: tokens HS256 con node:crypto,
 * la API de salas por Twirp con fetch y la verificación de sus webhooks. Diseño:
 * docs/superpowers/specs/2026-11-29-voz-propia-design.md.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { ErrorPeticion } from "./http.ts";

export interface ConfigLiveKit { clave: string; secreto: string; interna: URL; publica: string }

/** Sin `VOZ_PROPIA_HABILITADA=1` o con una variable faltante, no hay voz propia. */
export function configLiveKit(env: NodeJS.ProcessEnv = process.env): ConfigLiveKit | undefined {
  if (env.VOZ_PROPIA_HABILITADA !== "1") return;
  const clave = env.LIVEKIT_API_KEY?.trim();
  const secreto = env.LIVEKIT_API_SECRET?.trim();
  const publica = env.LIVEKIT_URL_PUBLICA?.trim();
  if (!clave || !secreto || !publica || !URL.canParse(env.LIVEKIT_URL_INTERNA ?? "")) return;
  return { clave, secreto, interna: new URL(env.LIVEKIT_URL_INTERNA!), publica };
}

export interface PermisosSala {
  room: string; roomJoin?: true; canPublish?: boolean; canPublishSources?: string[];
  canSubscribe?: boolean; canPublishData?: boolean; canUpdateOwnMetadata?: boolean;
  roomCreate?: true; roomList?: true; roomAdmin?: true;
}

const base64url = (datos: string | Buffer) => Buffer.from(datos).toString("base64url");
const firmar = (secreto: string, datos: string) => createHmac("sha256", secreto).update(datos).digest();

export function firmarToken(c: ConfigLiveKit,
  d: { identidad?: string; nombre?: string; metadatos?: string; video: Partial<PermisosSala>; segundos: number },
  ahora = Math.floor(Date.now() / 1000)): string {
  const cabecera = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const carga = base64url(JSON.stringify({
    iss: c.clave, ...(d.identidad && { sub: d.identidad }), ...(d.nombre && { name: d.nombre }),
    ...(d.metadatos && { metadata: d.metadatos }),
    nbf: ahora, exp: ahora + d.segundos, video: d.video,
  }));
  return `${cabecera}.${carga}.${base64url(firmar(c.secreto, cabecera + "." + carga))}`;
}

/** El jugador ve el mismo mensaje sea cual sea la falla: los detalles del proveedor no salen de la API. */
export class FalloLiveKit extends ErrorPeticion {
  constructor() { super(503, "La voz no está disponible. El juego sigue."); }
}

/** Un participante conectado: su identidad, el ID de esa conexión y los metadatos que puso el token. */
export interface Participante { identidad: string; sid: string; metadatos: string }

export interface Salas {
  crear(sala: string, maximo: number): Promise<void>;
  listar(): Promise<string[]>;
  participantes(sala: string): Promise<Participante[]>;
  sacar(sala: string, identidad: string): Promise<void>;
  cerrar(sala: string): Promise<void>;
}

export function crearSalas(c: ConfigLiveKit, transporte: typeof fetch = fetch): Salas {
  async function llamar(metodo: string, cuerpo: object, video: Partial<PermisosSala>, ausenteVale = false) {
    let r: Response;
    try {
      r = await transporte(new URL(`/twirp/livekit.RoomService/${metodo}`, c.interna).href, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: { Authorization: "Bearer " + firmarToken(c, { video, segundos: 60 }), "Content-Type": "application/json" },
        body: JSON.stringify(cuerpo),
      });
    } catch {
      throw new FalloLiveKit();
    }
    if (r.status === 404 && ausenteVale) return {};
    if (!r.ok) throw new FalloLiveKit();
    return await r.json().catch(() => { throw new FalloLiveKit(); }) as Record<string, unknown>;
  }
  const lista = (valor: unknown, campo: string) => Array.isArray(valor)
    ? valor.map(v => (v as Record<string, unknown>)?.[campo]).filter((v): v is string => typeof v === "string") : [];
  return {
    async crear(sala, maximo) {
      await llamar("CreateRoom", { name: sala, empty_timeout: 300, max_participants: maximo }, { roomCreate: true });
    },
    async listar() {
      return lista((await llamar("ListRooms", {}, { roomList: true })).rooms, "name");
    },
    async participantes(sala) {
      const { participants } = await llamar("ListParticipants", { room: sala }, { roomAdmin: true, room: sala });
      return (Array.isArray(participants) ? participants : []).flatMap((p: Record<string, unknown>) =>
        typeof p?.identity === "string"
          ? [{ identidad: p.identity, sid: String(p.sid ?? ""), metadatos: typeof p.metadata === "string" ? p.metadata : "" }]
          : []);
    },
    async sacar(sala, identidad) {
      await llamar("RemoveParticipant", { room: sala, identity: identidad }, { roomAdmin: true, room: sala }, true);
    },
    async cerrar(sala) {
      await llamar("DeleteRoom", { room: sala }, { roomCreate: true }, true);
    },
  };
}

/** `sid` identifica la conexión y `salaSid` la instancia de la sala: un aviso viejo no pisa uno nuevo. */
export type EventoSala =
  | { tipo: "entro"; sala: string; salaSid: string; identidad: string; sid: string; metadatos: string }
  | { tipo: "salio"; sala: string; identidad: string; sid: string }
  | { tipo: "cerrada"; sala: string; salaSid: string };

/** Margen para relojes un poco desfasados entre LiveKit y la API. */
const tolerancia = 30;

/**
 * LiveKit firma cada webhook con un JWT (sin «Bearer») cuyo `sha256` es el hash del cuerpo en base64.
 * Devuelve el evento solo si la firma, la clave, la vigencia y el hash coinciden, y si es uno que la mesa usa.
 */
export function verificarWebhook(c: ConfigLiveKit, autorizacion: string | undefined, cuerpo: string,
  ahora = Math.floor(Date.now() / 1000)): EventoSala | null {
  const partes = autorizacion?.replace(/^Bearer /, "").split(".");
  if (partes?.length !== 3) return null;
  const [cabecera, carga, firma] = partes;
  const esperada = firmar(c.secreto, cabecera + "." + carga);
  const recibida = Buffer.from(firma, "base64url");
  if (recibida.length !== esperada.length || !timingSafeEqual(recibida, esperada)) return null;
  let claims: Record<string, unknown>;
  let evento: Record<string, unknown>;
  try {
    if (JSON.parse(Buffer.from(cabecera, "base64url").toString("utf8")).alg !== "HS256") return null;
    claims = JSON.parse(Buffer.from(carga, "base64url").toString("utf8"));
    evento = JSON.parse(cuerpo);
  } catch {
    return null;
  }
  if (claims.iss !== c.clave) return null;
  if (typeof claims.exp === "number" && claims.exp + tolerancia < ahora) return null;
  if (typeof claims.nbf === "number" && claims.nbf - tolerancia > ahora) return null;
  if (claims.sha256 !== createHash("sha256").update(cuerpo).digest("base64")) return null;

  const room = (evento.room ?? {}) as Record<string, unknown>;
  const participante = (evento.participant ?? {}) as Record<string, unknown>;
  const sala = room.name;
  const salaSid = String(room.sid ?? "");
  if (typeof sala !== "string") return null;
  if (evento.event === "room_finished") return { tipo: "cerrada", sala, salaSid };
  const identidad = participante.identity;
  const sid = String(participante.sid ?? "");
  if (typeof identidad !== "string") return null;
  if (evento.event === "participant_joined") {
    const metadatos = typeof participante.metadata === "string" ? participante.metadata : "";
    return { tipo: "entro", sala, salaSid, identidad, sid, metadatos };
  }
  if (evento.event === "participant_left" || evento.event === "participant_connection_aborted") {
    return { tipo: "salio", sala, identidad, sid };
  }
  return null;
}
