/**
 * Voz propia de la mesa con LiveKit: un token por asiento, la presencia de cada asiento en la voz y la
 * revocación de quien pierde el asiento. Diseño: docs/superpowers/specs/2026-11-29-voz-propia-design.md.
 */
import type { Pool } from "pg";
import { ErrorPeticion } from "./http.ts";
import { firmarToken, type ConfigLiveKit, type Salas } from "./livekit.ts";
import type { VistaMesa } from "./mesas.ts";
import { finDeSobremesa } from "./sobremesa.ts";

/** El token solo se valida al entrar; LiveKit renueva el de quien sigue conectado. */
const vigencia = 600;
const pedidosPorMinuto = 6;
const ventanaMs = 60_000;

export const salaDeMesa = (mesa: string) => "mesa-" + mesa.toLowerCase();
export const identidadDeAsiento = (asiento: number) => "asiento-" + asiento;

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
  enVoz(mesa: string): ReadonlySet<number>;
}

export function crearVozPropia(pool: Pool, c: ConfigLiveKit, salas: Salas, alCambiar: (mesa: string) => void): VozPropia {
  const pedidos = new Map<string, number[]>();
  const presencia = new Map<string, Set<number>>();
  void alCambiar;

  function limitar(jugador: string) {
    const ahora = Date.now();
    const recientes = (pedidos.get(jugador) ?? []).filter(t => t > ahora - ventanaMs);
    if (recientes.length >= pedidosPorMinuto) {
      throw new EsperaVoz(Math.max(1, Math.ceil((recientes[0] + ventanaMs - ahora) / 1000)));
    }
    recientes.push(ahora);
    pedidos.set(jugador, recientes);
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
  };
}
