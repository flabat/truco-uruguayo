import type { Cliente, Modo } from "./cliente.ts";

type ConsecuenciaPartida = "perder-duelo" | "ceder-asiento" | "perder-equipo";
export type ConsecuenciaAbandono = "cancelar-sala" | "liberar-asiento" | ConsecuenciaPartida;

export const consecuenciaDesactualizada = "Cambió la mesa. Revisá la consecuencia antes de confirmar.";

export function consecuenciaDePartida(modo: Modo, quedaOtroHumano: boolean): ConsecuenciaPartida {
  if (modo === "1v1") return "perder-duelo";
  return quedaOtroHumano ? "ceder-asiento" : "perder-equipo";
}

export function consecuenciaDeAbandono({ modo, empezada, anfitrion, quedaOtroHumano }: {
  modo: Modo; empezada: boolean; anfitrion: boolean; quedaOtroHumano: boolean;
}): ConsecuenciaAbandono {
  if (empezada) return consecuenciaDePartida(modo, quedaOtroHumano);
  return anfitrion ? "cancelar-sala" : "liberar-asiento";
}

/** El servidor comprueba que la consecuencia confirmada siga vigente para ese jugador. */
export function abandonarMesa(cliente: Pick<Cliente, "pedir">, id: string,
  consecuenciaAbandono: ConsecuenciaAbandono, jugadorId?: string): Promise<void> {
  return cliente.pedir<void>("/api/mesas/" + encodeURIComponent(id) + "/abandonar", { consecuenciaAbandono, jugadorId });
}
