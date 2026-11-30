// Cómo se ven los participantes de la sala de LiveKit en la mesa, sin depender de livekit-client, para probarlo en Node.
import type { EventoVoz } from "./estado.ts";
import { asientoDeIdentidad } from "./identidad.ts";

/** Los valores de `DisconnectReason` de @livekit/protocol que la voz distingue. */
export const motivosDeDesconexion = { pedida: 1, duplicada: 2, sacado: 4, salaCerrada: 5 } as const;

/** Cada motivo de desconexión, como evento de la voz. El cierre pedido no avisa nada. */
export function eventoDeDesconexion(motivo: number | undefined): EventoVoz | null {
  switch (motivo) {
    case motivosDeDesconexion.pedida: return null;
    case motivosDeDesconexion.duplicada: return { tipo: "otro-dispositivo" };
    // La API saca a quien perdió el asiento y cierra la sala de una mesa terminada o cancelada.
    case motivosDeDesconexion.sacado:
    case motivosDeDesconexion.salaCerrada: return { tipo: "sin-asiento" };
    default: return { tipo: "error", causa: "servidor" };
  }
}

const asientos = (identidades: Iterable<string>) =>
  [...new Set([...identidades].map(asientoDeIdentidad).filter((a): a is number => a !== null))].sort((a, b) => a - b);

/**
 * Silenció su micrófono quien lo publicó y lo tiene en silencio. Quien recién entra todavía no publicó nada:
 * no cuenta como silenciado.
 */
export function asientosSilenciados(participantes: Iterable<{ identidad: string; microfono: { silenciado: boolean } | null }>): number[] {
  return asientos([...participantes].filter(p => p.microfono?.silenciado).map(p => p.identidad));
}

/** LiveKit puede dejar en la lista de quienes hablan a alguien que ya se fue: solo cuentan los presentes. */
export function asientosQueHablan(hablan: Iterable<string>, presentes: ReadonlySet<string>): number[] {
  return asientos([...hablan].filter(identidad => presentes.has(identidad)));
}

/**
 * Silenciar para mí deja de recibir el micrófono de ese asiento: así anda también en iOS, donde el volumen de un
 * elemento de audio no se puede cambiar, y no gasta datos.
 */
export function aplicarSilenciosParaMi(
  participantes: Iterable<{ identidad: string; microfono: { setEnabled(si: boolean): void } | undefined }>,
  silenciados: ReadonlySet<number>,
) {
  for (const p of participantes) {
    const asiento = asientoDeIdentidad(p.identidad);
    p.microfono?.setEnabled(asiento === null || !silenciados.has(asiento));
  }
}
