// Estado de la voz propia de la mesa, sin depender de LiveKit ni de React, para probarlo en Node.
// Diseño: docs/superpowers/specs/2026-11-29-voz-propia-design.md (secciones 4 y 5).
import { ErrorMesa } from "@eltruco/cliente/cliente.ts";

export type Fase = "apagada" | "conectando" | "conectada" | "reconectando" | "error";

export interface EstadoVoz {
  fase: Fase;
  aviso: string;
  /** El micrófono propio está silenciado. */
  silenciado: boolean;
  /** Los asientos que hablan ahora, incluido el propio. */
  hablando: number[];
  /** Los asientos que silencié solo para mí: no los oigo, pero siguen hablando con la mesa. */
  silenciadosParaMi: number[];
  /** Los asientos que silenciaron su propio micrófono. */
  seSilenciaron: number[];
}

export type CausaError = "permiso" | "servidor" | "sobremesa" | "otra";

export type EventoVoz =
  | { tipo: "entrar" } | { tipo: "conectada" } | { tipo: "reconectando" } | { tipo: "salir" } | { tipo: "sin-asiento" }
  | { tipo: "otro-dispositivo" } | { tipo: "error"; causa: CausaError; mensaje?: string }
  | { tipo: "silenciar"; si: boolean } | { tipo: "silenciar-para-mi"; asiento: number; si: boolean }
  | { tipo: "hablando"; asientos: number[] } | { tipo: "se-silenciaron"; asientos: number[] };

export const vozApagada: EstadoVoz = Object.freeze({
  fase: "apagada", aviso: "", silenciado: false, hablando: [], silenciadosParaMi: [], seSilenciaron: [],
}) as EstadoVoz;

export const avisos = {
  permiso: "Sin permiso para el micrófono. Activalo en Ajustes.",
  servidor: "La voz no está disponible. El juego sigue.",
  reconectando: "Reconectando la voz…",
  otroDispositivo: "Entraste a la voz desde otro dispositivo.",
} as const;

const ordenados = (asientos: readonly number[]) => [...new Set(asientos)].sort((a, b) => a - b);
const enLaVoz = (fase: Fase) => fase === "conectando" || fase === "conectada" || fase === "reconectando";

export function reducirVoz(e: EstadoVoz, ev: EventoVoz): EstadoVoz {
  switch (ev.tipo) {
    case "entrar":
      return e.fase === "apagada" || e.fase === "error" ? { ...vozApagada, fase: "conectando" } : e;
    case "conectada":
      return e.fase === "conectando" || e.fase === "reconectando" ? { ...e, fase: "conectada", aviso: "" } : e;
    case "reconectando":
      return e.fase === "conectada" ? { ...e, fase: "reconectando", aviso: avisos.reconectando } : e;
    case "salir":
    case "sin-asiento":
      return vozApagada;
    case "otro-dispositivo":
      return { ...vozApagada, aviso: avisos.otroDispositivo };
    case "error": {
      // Un error de una conexión que ya se cerró no cambia nada.
      if (!enLaVoz(e.fase)) return e;
      const aviso = ev.causa === "permiso" ? avisos.permiso
        : ev.causa === "servidor" ? avisos.servidor
          : ev.mensaje || avisos.servidor;
      return { ...vozApagada, fase: "error", aviso };
    }
    case "silenciar":
      return enLaVoz(e.fase) ? { ...e, silenciado: ev.si } : e;
    case "silenciar-para-mi": {
      if (!enLaVoz(e.fase)) return e;
      const resto = e.silenciadosParaMi.filter(a => a !== ev.asiento);
      return { ...e, silenciadosParaMi: ev.si ? ordenados([...resto, ev.asiento]) : resto };
    }
    case "hablando":
      return e.fase === "conectada" ? { ...e, hablando: ordenados(ev.asientos) } : e;
    case "se-silenciaron":
      return enLaVoz(e.fase) ? { ...e, seSilenciaron: ordenados(ev.asientos) } : e;
  }
}

/** Traduce una falla al pedir el token o al abrir el micrófono. */
export function errorDeVoz(error: unknown): Extract<EventoVoz, { tipo: "error" }> {
  if (error instanceof ErrorMesa) {
    if (error.status === 410) return { tipo: "error", causa: "sobremesa", mensaje: error.message };
    if (error.status >= 500) return { tipo: "error", causa: "servidor" };
    return { tipo: "error", causa: "otra", mensaje: error.message };
  }
  const nombre = (error as { name?: unknown } | null)?.name;
  if (nombre === "NotAllowedError" || nombre === "PermissionDeniedError" || nombre === "SecurityError") {
    return { tipo: "error", causa: "permiso" };
  }
  return { tipo: "error", causa: "servidor" };
}

/** Cuánto suenan los cantos y los efectos: igual fuera de la voz, nada donde hay eco, la mitad si habla otro. */
export function volumenDeMesa(e: EstadoVoz, miAsiento: number | null, silenciaEnVoz: boolean): number {
  if (!enLaVoz(e.fase)) return 1;
  if (silenciaEnVoz) return 0;
  return e.hablando.some(a => a !== miAsiento) ? 0.5 : 1;
}

/** Un rechazo de la mesa (403, 404, 409 por abandono o reemplazo, 410) o una lectura sin asiento. La sesión vencida (401) se renueva sola. */
export function pierdeElAsiento(mesa: { miAsiento?: number | null; cancelada?: boolean } | undefined, error: { status: number } | null): boolean {
  if (error && [403, 404, 409, 410].includes(error.status)) return true;
  return mesa !== undefined && (mesa.miAsiento == null || mesa.cancelada === true);
}
