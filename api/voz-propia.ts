/**
 * Voz propia de la mesa con LiveKit: un token por asiento, la presencia de cada asiento en la voz y la
 * revocación de quien pierde el asiento. Diseño: docs/superpowers/specs/2026-11-29-voz-propia-design.md.
 *
 * LiveKit no invalida un token al sacar a alguien y renueva el de quien sigue conectado. Por eso el token lleva,
 * en sus metadatos, la firma de quien ocupa el asiento (mesa, asiento y jugador). Cada entrada, cada revisión
 * de la mesa y cada reconciliación comparan esa firma con el ocupante actual: si el asiento quedó libre o es de
 * otra persona, la conexión sale de la sala.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { ErrorPeticion } from "./http.ts";
import { firmarToken, verificarWebhook, type ConfigLiveKit, type EventoSala, type Participante, type Salas } from "./livekit.ts";
import type { VistaMesa } from "./mesas.ts";
import { finDeSobremesa } from "./sobremesa.ts";

/** El token solo se valida al entrar; LiveKit renueva el de quien sigue conectado. */
const vigencia = 600;
const pedidosPorMinuto = 6;
const ventanaMs = 60_000;
const maximoWebhook = 64 * 1024;
/** Tras estas reconciliaciones fallidas seguidas, la presencia se vacía: nunca queda marcada para siempre. */
const fallasHastaVaciar = 3;

export const salaDeMesa = (mesa: string) => "mesa-" + mesa.toLowerCase();
export const identidadDeAsiento = (asiento: number) => "asiento-" + asiento;
const mesaDeSala = (sala: string) => /^mesa-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(sala)?.[1];
const asientoDeIdentidad = (identidad: string) => {
  const n = /^asiento-([0-5])$/.exec(identidad)?.[1];
  return n === undefined ? undefined : Number(n);
};

/** Firma opaca de quien ocupa un asiento: no revela la cuenta y no sirve en otra mesa ni en otro asiento. */
export function firmaDeOcupante(c: ConfigLiveKit, mesa: string, asiento: number, jugador: string) {
  return createHmac("sha256", c.secreto).update(`voz-propia|${mesa.toLowerCase()}|${asiento}|${jugador}`)
    .digest("base64url").slice(0, 22);
}

function firmaDeMetadatos(metadatos: string): string | undefined {
  try {
    const { firma } = JSON.parse(metadatos) as { firma?: unknown };
    return typeof firma === "string" ? firma : undefined;
  } catch {
    return undefined;
  }
}

const mismaFirma = (a: string | undefined, b: string) =>
  a !== undefined && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Un pedido de más: la ruta responde 429 con `Retry-After`. */
export class EsperaVoz extends ErrorPeticion {
  readonly espera: number;
  constructor(espera: number) {
    super(429, `Esperá ${espera} s para volver a pedir la voz.`);
    this.espera = espera;
  }
}

export interface VozPropia {
  token(mesa: VistaMesa, jugador: string): Promise<{ url: string; token: string; vence: string }>;
  /** Los asientos de la mesa que están en la voz, según los webhooks y la última reconciliación. */
  enVoz(mesa: string): ReadonlySet<number>;
  /** Aplica un webhook. Una entrada se acepta solo si su firma es la del ocupante actual del asiento. */
  evento(e: EventoSala): Promise<void>;
  /** Saca de la sala a quien ya no ocupa su asiento y la cierra si la mesa se canceló o venció la sobremesa. */
  revisarMesa(mesa: string): Promise<void>;
  sacarJugador(jugador: string): Promise<void>;
  /** Reconstruye la presencia con lo que lista LiveKit y saca a quien no corresponde. */
  reconciliar(): Promise<void>;
  /** Reconcilia ahora y después cada `cadaMs` (30 s por defecto). Devuelve cómo detenerla. */
  iniciarRevision(cadaMs?: number): () => void;
}

/** Una conexión en la voz: su ID en LiveKit y la firma con la que entró. */
interface Conexion { sid: string; firma: string }
interface EstadoMesa { cerrar: boolean; firmas: Map<number, string> }

export function crearVozPropia(pool: Pool, c: ConfigLiveKit, salas: Salas, alCambiar: (mesa: string) => void): VozPropia {
  const pedidos = new Map<string, number[]>();
  const presencia = new Map<string, Map<number, Conexion>>();
  /** La instancia actual de cada sala: un `room_finished` de una anterior no borra la presencia. */
  const instancias = new Map<string, string>();
  /** Conexiones que ya salieron: una entrada que termina de verificarse después no las vuelve a marcar. */
  const idas = new Map<string, number>();
  let fallasSeguidas = 0;

  function limitar(jugador: string) {
    const ahora = Date.now();
    const recientes = (pedidos.get(jugador) ?? []).filter(t => t > ahora - ventanaMs);
    if (recientes.length >= pedidosPorMinuto) {
      throw new EsperaVoz(Math.max(1, Math.ceil((recientes[0] + ventanaMs - ahora) / 1000)));
    }
    recientes.push(ahora);
    pedidos.set(jugador, recientes);
  }

  /** Reemplaza la presencia de una mesa y avisa solo si cambió el conjunto de asientos. */
  function fijar(mesa: string, conexiones: Map<number, Conexion>) {
    const antes = presencia.get(mesa) ?? new Map<number, Conexion>();
    if (conexiones.size) presencia.set(mesa, conexiones);
    else presencia.delete(mesa);
    if (antes.size !== conexiones.size || [...conexiones.keys()].some(a => !antes.has(a))) alCambiar(mesa);
  }
  function quitar(mesa: string, asiento: number) {
    const conexiones = new Map(presencia.get(mesa));
    if (conexiones.delete(asiento)) fijar(mesa, conexiones);
  }

  /** Una revocación es de mejor esfuerzo: si LiveKit no responde, el juego sigue y la próxima revisión reintenta. */
  async function intentar(accion: () => Promise<void>, que: string) {
    try {
      await accion();
      return true;
    } catch {
      console.warn(`No se pudo ${que} en la voz propia; se reintenta en la próxima revisión.`);
      return false;
    }
  }

  /** El estado de la mesa y la firma esperada para cada asiento ocupado por una persona activa. */
  async function estadoDe(mesa: string): Promise<EstadoMesa> {
    const { rows: [fila] } = await pool.query<{ cancelada: boolean; vencida: boolean; ocupantes: { asiento: number; jugador: string }[] }>(`
      SELECT m.cancelada IS NOT NULL AS cancelada, coalesce(${finDeSobremesa} <= now(), false) AS vencida,
             (SELECT coalesce(json_agg(json_build_object('asiento', a.asiento, 'jugador', a.jugador)), '[]'::json)
                FROM juego.asientos a WHERE a.mesa = m.id AND a.jugador IS NOT NULL
                 AND NOT a.computadora AND NOT a.cedido AND a.salida IS NULL) AS ocupantes
        FROM juego.mesas m WHERE m.id = $1`, [mesa]);
    if (!fila) return { cerrar: true, firmas: new Map() };
    return {
      cerrar: fila.cancelada || fila.vencida,
      firmas: new Map(fila.ocupantes.map(o => [o.asiento, firmaDeOcupante(c, mesa, o.asiento, String(o.jugador))])),
    };
  }

  /** Cierra la sala de la mesa y borra su presencia. */
  async function cerrar(mesa: string) {
    if (await intentar(() => salas.cerrar(salaDeMesa(mesa)), "cerrar la sala")) fijar(mesa, new Map());
  }

  /**
   * Deja en la sala solo a quienes entraron con la firma del ocupante actual de su asiento.
   * `conexiones` es lo que se sabe de la sala: la presencia, o lo que acaba de listar LiveKit.
   */
  async function depurar(mesa: string, conexiones: Map<number, Conexion>) {
    const estado = await estadoDe(mesa);
    if (estado.cerrar) return cerrar(mesa);
    const validas = new Map<number, Conexion>();
    for (const [asiento, conexion] of conexiones) {
      const esperada = estado.firmas.get(asiento);
      if (esperada && mismaFirma(conexion.firma, esperada)) validas.set(asiento, conexion);
      else if (!await intentar(() => salas.sacar(salaDeMesa(mesa), identidadDeAsiento(asiento)), "sacar un asiento")) {
        validas.set(asiento, conexion);
      }
    }
    fijar(mesa, validas);
  }

  async function revisarMesa(mesa: string) {
    const id = mesa.toLowerCase();
    const conexiones = presencia.get(id);
    if (!conexiones?.size) return;
    await depurar(id, conexiones);
  }

  async function entrar(e: Extract<EventoSala, { tipo: "entro" }>, mesa: string, asiento: number) {
    const estado = await estadoDe(mesa);
    if (estado.cerrar) return cerrar(mesa);
    const esperada = estado.firmas.get(asiento);
    if (!esperada || !mismaFirma(firmaDeMetadatos(e.metadatos), esperada)) {
      await intentar(() => salas.sacar(e.sala, e.identidad), "sacar a quien entró sin el asiento");
      return;
    }
    if (idas.has(e.sid)) return;
    if (e.salaSid) instancias.set(mesa, e.salaSid);
    fijar(mesa, new Map(presencia.get(mesa)).set(asiento, { sid: e.sid, firma: esperada }));
  }

  function olvidarIdasViejas() {
    const limite = Date.now() - 10 * 60_000;
    for (const [sid, cuando] of idas) if (cuando < limite) idas.delete(sid);
  }

  /** Una sola reconciliación a la vez: quien la pide durante otra espera esa misma. */
  let enCurso: Promise<void> | null = null;
  function reconciliar() {
    enCurso ??= reconciliarAhora().finally(() => { enCurso = null; });
    return enCurso;
  }
  async function reconciliarAhora() {
    olvidarIdasViejas();
    let nombres: string[];
    try {
      nombres = await salas.listar();
      fallasSeguidas = 0;
    } catch {
      console.warn("No se pudo reconciliar la voz propia con LiveKit; se reintenta en la próxima revisión.");
      if (++fallasSeguidas >= fallasHastaVaciar) for (const mesa of [...presencia.keys()]) fijar(mesa, new Map());
      return;
    }
    const vistas = new Map<string, Map<number, Conexion>>();
    for (const sala of nombres) {
      const mesa = mesaDeSala(sala);
      if (!mesa) continue;
      try {
        const conexiones = new Map<number, Conexion>();
        for (const p of await salas.participantes(sala) as Participante[]) {
          const asiento = asientoDeIdentidad(p.identidad);
          if (asiento !== undefined) conexiones.set(asiento, { sid: p.sid, firma: firmaDeMetadatos(p.metadatos) ?? "" });
        }
        vistas.set(mesa, conexiones);
      } catch {
        console.warn("No se pudo leer una sala de la voz propia; se reintenta en la próxima revisión.");
      }
    }
    for (const mesa of presencia.keys()) if (!vistas.has(mesa) && !nombres.includes(salaDeMesa(mesa))) fijar(mesa, new Map());
    for (const [mesa, conexiones] of vistas) {
      try {
        if (conexiones.size) await depurar(mesa, conexiones);
        else fijar(mesa, conexiones);
      } catch {
        console.warn("No se pudo revisar la voz propia de una mesa; se reintenta en la próxima revisión.");
      }
    }
  }

  return {
    async token(mesa, jugador) {
      limitar(jugador);
      if (mesa.cancelada) throw new ErrorPeticion(409, "La mesa se canceló.");
      const { rows: [plazo] } = await pool.query(`SELECT coalesce(${finDeSobremesa} <= now(), false) AS cerrada`, [mesa.id]);
      if (plazo?.cerrada) throw new ErrorPeticion(410, "Terminó la sobremesa de voz de esta partida.");
      const sala = salaDeMesa(mesa.id);
      await salas.crear(sala, mesa.asientos.length);
      const propio = mesa.asientos[mesa.miAsiento];
      return {
        url: c.publica,
        token: firmarToken(c, {
          identidad: identidadDeAsiento(mesa.miAsiento), nombre: propio?.nombre ?? `Jugador ${mesa.miAsiento + 1}`,
          metadatos: JSON.stringify({ firma: firmaDeOcupante(c, mesa.id, mesa.miAsiento, jugador) }),
          segundos: vigencia,
          video: { room: sala, roomJoin: true, canPublish: true, canPublishSources: ["microphone"], canSubscribe: true,
            canPublishData: false, canUpdateOwnMetadata: false },
        }),
        vence: new Date(Date.now() + vigencia * 1000).toISOString(),
      };
    },
    enVoz(mesa) {
      return new Set(presencia.get(mesa.toLowerCase())?.keys());
    },
    async evento(e) {
      const mesa = mesaDeSala(e.sala);
      if (!mesa) return;
      try {
        if (e.tipo === "cerrada") {
          const actual = instancias.get(mesa);
          if (actual && e.salaSid && actual !== e.salaSid) return;
          instancias.delete(mesa);
          return fijar(mesa, new Map());
        }
        const asiento = asientoDeIdentidad(e.identidad);
        if (asiento === undefined) return;
        if (e.tipo === "salio") {
          idas.set(e.sid, Date.now());
          const actual = presencia.get(mesa)?.get(asiento);
          if (actual && (!e.sid || actual.sid === e.sid)) quitar(mesa, asiento);
          return;
        }
        await entrar(e, mesa, asiento);
      } catch {
        console.warn("No se pudo aplicar un aviso de la voz propia; la próxima revisión lo corrige.");
      }
    },
    async revisarMesa(mesa) {
      try {
        await revisarMesa(mesa);
      } catch {
        console.warn("No se pudo revisar la voz propia de una mesa; se reintenta en la próxima revisión.");
      }
    },
    async sacarJugador(jugador) {
      try {
        const vivas = new Set(await salas.listar());
        const { rows } = await pool.query<{ mesa: string; asiento: number }>(`
          SELECT mesa, asiento FROM juego.asientos WHERE jugador = $1 AND NOT cedido AND salida IS NULL`, [jugador]);
        for (const { mesa, asiento } of rows) {
          const id = String(mesa).toLowerCase();
          if (!vivas.has(salaDeMesa(id))) continue;
          if (await intentar(() => salas.sacar(salaDeMesa(id), identidadDeAsiento(asiento)), "sacar a un jugador")) quitar(id, asiento);
        }
      } catch {
        console.warn("No se pudo sacar a un jugador de la voz propia.");
      }
    },
    reconciliar,
    iniciarRevision(cadaMs = 30_000) {
      void reconciliar();
      const reloj = setInterval(() => void reconciliar(), cadaMs);
      reloj.unref();
      return () => clearInterval(reloj);
    },
  };
}

/**
 * `POST /interno/voz-propia`: los webhooks de LiveKit por la red interna de Compose. Caddy no publica esta ruta,
 * y además solo se acepta un cuerpo firmado por LiveKit con la clave de la API.
 */
export async function atenderWebhook(c: ConfigLiveKit, voz: VozPropia, req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "POST") return void res.writeHead(405).end();
  const partes: Buffer[] = [];
  let largo = 0;
  for await (const parte of req) {
    largo += (parte as Buffer).length;
    if (largo > maximoWebhook) return void res.writeHead(413, { Connection: "close" }).end();
    partes.push(parte as Buffer);
  }
  const evento = verificarWebhook(c, req.headers.authorization, Buffer.concat(partes).toString("utf8"));
  if (!evento) return void res.writeHead(401).end();
  await voz.evento(evento);
  res.writeHead(200).end();
}

/**
 * La voz propia en una vista de la mesa: toda la mesa ve qué asientos están en la voz, aunque no haya entrado.
 * Va en la lectura y en las respuestas de los POST, para que la app no pierda la marca al reemplazar la vista.
 */
export function vistaConVozPropia<V extends { id: string; asientos: { asiento: number }[] }>(
  vista: V, vozPropia: Pick<VozPropia, "enVoz"> | undefined,
): V | V & { vozPropiaDisponible: true; asientos: (V["asientos"][number] & { enVoz: boolean })[] } {
  const presentes = vozPropia?.enVoz(vista.id);
  if (!presentes) return vista;
  return { ...vista, vozPropiaDisponible: true, asientos: vista.asientos.map(a => ({ ...a, enVoz: presentes.has(a.asiento) })) };
}
