/**
 * Voz propia de la mesa con LiveKit: un token por asiento, la presencia de cada asiento en la voz y la
 * revocación de quien pierde el asiento. Diseño: docs/superpowers/specs/2026-11-29-voz-propia-design.md.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { ErrorPeticion } from "./http.ts";
import { firmarToken, verificarWebhook, type ConfigLiveKit, type EventoSala, type Salas } from "./livekit.ts";
import type { VistaMesa } from "./mesas.ts";
import { finDeSobremesa } from "./sobremesa.ts";

/** El token solo se valida al entrar; LiveKit renueva el de quien sigue conectado. */
const vigencia = 600;
const pedidosPorMinuto = 6;
const ventanaMs = 60_000;
const maximoWebhook = 64 * 1024;

export const salaDeMesa = (mesa: string) => "mesa-" + mesa.toLowerCase();
export const identidadDeAsiento = (asiento: number) => "asiento-" + asiento;
const mesaDeSala = (sala: string) => /^mesa-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(sala)?.[1];
const asientoDeIdentidad = (identidad: string) => {
  const n = /^asiento-([0-5])$/.exec(identidad)?.[1];
  return n === undefined ? undefined : Number(n);
};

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
  evento(e: EventoSala): void;
  /** Saca de la sala a quien perdió el asiento y la cierra si la mesa se canceló o venció la sobremesa. */
  revisarMesa(mesa: string): Promise<void>;
  sacarJugador(jugador: string): Promise<void>;
  /** Reconstruye la presencia con lo que lista LiveKit y revisa cada mesa con alguien en la voz. */
  reconciliar(): Promise<void>;
  /** Reconcilia ahora y después cada `cadaMs` (30 s por defecto). Devuelve cómo detenerla. */
  iniciarRevision(cadaMs?: number): () => void;
}

export function crearVozPropia(pool: Pool, c: ConfigLiveKit, salas: Salas, alCambiar: (mesa: string) => void): VozPropia {
  const pedidos = new Map<string, number[]>();
  const presencia = new Map<string, Set<number>>();

  function limitar(jugador: string) {
    const ahora = Date.now();
    const recientes = (pedidos.get(jugador) ?? []).filter(t => t > ahora - ventanaMs);
    if (recientes.length >= pedidosPorMinuto) {
      throw new EsperaVoz(Math.max(1, Math.ceil((recientes[0] + ventanaMs - ahora) / 1000)));
    }
    recientes.push(ahora);
    pedidos.set(jugador, recientes);
  }

  /** Reemplaza la presencia de una mesa y avisa solo si cambió. */
  function fijar(mesa: string, asientos: Set<number>) {
    const antes = presencia.get(mesa) ?? new Set<number>();
    if (antes.size === asientos.size && [...asientos].every(a => antes.has(a))) return;
    if (asientos.size) presencia.set(mesa, asientos);
    else presencia.delete(mesa);
    alCambiar(mesa);
  }
  const sin = (mesa: string, asiento: number) => new Set([...(presencia.get(mesa) ?? [])].filter(a => a !== asiento));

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

  async function revisarMesa(mesa: string) {
    const id = mesa.toLowerCase();
    const presentes = presencia.get(id);
    if (!presentes?.size) return;
    const { rows: [estado] } = await pool.query<{ cancelada: boolean; vencida: boolean; activos: number[] }>(`
      SELECT m.cancelada IS NOT NULL AS cancelada, coalesce(${finDeSobremesa} <= now(), false) AS vencida,
             array(SELECT a.asiento FROM juego.asientos a WHERE a.mesa = m.id AND a.jugador IS NOT NULL
                     AND NOT a.computadora AND NOT a.cedido AND a.salida IS NULL) AS activos
        FROM juego.mesas m WHERE m.id = $1`, [id]);
    const sala = salaDeMesa(id);
    if (!estado || estado.cancelada || estado.vencida) {
      if (await intentar(() => salas.cerrar(sala), "cerrar la sala")) fijar(id, new Set());
      return;
    }
    for (const asiento of presentes) {
      if (estado.activos.includes(asiento)) continue;
      if (await intentar(() => salas.sacar(sala, identidadDeAsiento(asiento)), "sacar un asiento")) fijar(id, sin(id, asiento));
    }
  }

  /** Una sola reconciliación a la vez: quien la pide durante otra espera esa misma. */
  let enCurso: Promise<void> | null = null;
  function reconciliar() {
    enCurso ??= reconciliarAhora().finally(() => { enCurso = null; });
    return enCurso;
  }
  async function reconciliarAhora() {
    try {
      const vistas = new Map<string, Set<number>>();
      for (const sala of await salas.listar()) {
        const mesa = mesaDeSala(sala);
        if (!mesa) continue;
        const asientos = (await salas.participantes(sala)).map(asientoDeIdentidad).filter(a => a !== undefined);
        vistas.set(mesa, new Set(asientos));
      }
      for (const mesa of new Set([...presencia.keys(), ...vistas.keys()])) fijar(mesa, vistas.get(mesa) ?? new Set());
      for (const mesa of [...presencia.keys()]) await revisarMesa(mesa);
    } catch {
      console.warn("No se pudo reconciliar la voz propia con LiveKit; se reintenta en la próxima revisión.");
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
          segundos: vigencia,
          video: { room: sala, roomJoin: true, canPublish: true, canPublishSources: ["microphone"], canSubscribe: true,
            canPublishData: false, canUpdateOwnMetadata: false },
        }),
        vence: new Date(Date.now() + vigencia * 1000).toISOString(),
      };
    },
    enVoz(mesa) {
      return presencia.get(mesa.toLowerCase()) ?? new Set();
    },
    evento(e) {
      const mesa = mesaDeSala(e.sala);
      if (!mesa) return;
      if (e.tipo === "cerrada") return fijar(mesa, new Set());
      const asiento = asientoDeIdentidad(e.identidad);
      if (asiento === undefined) return;
      fijar(mesa, e.tipo === "entro" ? new Set([...(presencia.get(mesa) ?? []), asiento]) : sin(mesa, asiento));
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
        const { rows } = await pool.query<{ mesa: string; asiento: number }>(`
          SELECT mesa, asiento FROM juego.asientos WHERE jugador = $1 AND NOT cedido AND salida IS NULL`, [jugador]);
        for (const { mesa, asiento } of rows) {
          const id = String(mesa).toLowerCase();
          if (await intentar(() => salas.sacar(salaDeMesa(id), identidadDeAsiento(asiento)), "sacar a un jugador")) {
            if (presencia.get(id)?.has(asiento)) fijar(id, sin(id, asiento));
          }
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
  voz.evento(evento);
  res.writeHead(200).end();
}
