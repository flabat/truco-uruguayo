// La sala de voz de la mesa, común a la web (sala.web.ts) y a las apps (sala.ts). Las dos usan livekit-client;
// cada plataforma pone el micrófono, cómo suena el audio de los demás y la sesión de audio del sistema.
import {
  Room, RoomEvent, Track, type LocalAudioTrack, type LocalTrackPublication, type RemoteParticipant,
} from "livekit-client";
import type { EventoVoz } from "./estado.ts";
import { aplicarSilenciosParaMi, asientosQueHablan, asientosSilenciados, eventoDeDesconexion } from "./participantes.ts";

export interface SalaVoz {
  silenciar(si: boolean): Promise<void>;
  silenciarParaMi(asiento: number, si: boolean): void;
  salir(): Promise<void>;
}

export interface PlataformaDeSala {
  /** Antes de conectar, para sumar los eventos propios de la plataforma. */
  preparar?(room: Room): void;
  /** Con la sala abierta y el micrófono publicado. */
  alEntrar?(room: Room): void;
  /** Al dejar la sala, por cualquier motivo. Corre una sola vez, después de soltar el micrófono. */
  alSalir?(): void;
}

/** Las mismas en la web y en las apps. */
export const opcionesDelMicrofono = { echoCancellation: true, noiseSuppression: true, autoGainControl: true } as const;

// En las apps no hay DOMException; alcanza con el nombre.
const cancelada = () => Object.assign(new Error("Se canceló la entrada a la voz."), { name: "AbortError" });

/**
 * Entra a la sala con el micrófono ya abierto: nadie entra ni oye a la mesa antes de dar permiso. Si `senal` se
 * aborta (salir, perder el asiento o desmontar mientras conecta), deja la sala y suelta el micrófono.
 */
export async function abrirSala(
  microfono: LocalAudioTrack, url: string, token: string, avisar: (ev: EventoVoz) => void,
  senal: AbortSignal | undefined, plataforma: PlataformaDeSala,
): Promise<SalaVoz> {
  let soltada = false;
  const soltar = () => {
    if (soltada) return;
    soltada = true;
    microfono.stop();
    plataforma.alSalir?.();
  };
  if (senal?.aborted) {
    soltar();
    throw cancelada();
  }
  const room = new Room({ adaptiveStream: false, dynacast: false });
  const silenciadosParaMi = new Set<number>();
  let cerrada = false;

  const remotos = () => [...room.remoteParticipants.values()];
  const microfonoDe = (p: RemoteParticipant) => p.getTrackPublication(Track.Source.Microphone);
  const seSilenciaron = () => avisar({
    tipo: "se-silenciaron",
    asientos: asientosSilenciados(remotos().map(p => {
      const publicacion = microfonoDe(p);
      return { identidad: p.identity, microfono: publicacion ? { silenciado: publicacion.isMuted } : null };
    })),
  });
  const hablan = () => avisar({
    tipo: "hablando",
    asientos: asientosQueHablan(room.activeSpeakers.map(p => p.identity),
      new Set([room.localParticipant.identity, ...remotos().map(p => p.identity)])),
  });
  const aplicarSilencios = () => aplicarSilenciosParaMi(
    remotos().map(p => ({ identidad: p.identity, microfono: microfonoDe(p) as { setEnabled(si: boolean): void } | undefined })),
    silenciadosParaMi,
  );
  const alCambiarParticipantes = () => {
    seSilenciaron();
    hablan();
    aplicarSilencios();
  };
  // Si el permiso se revoca durante la voz, la pista local termina.
  const vigilarMicrofono = (publicacion: LocalTrackPublication) => {
    if (publicacion.source !== Track.Source.Microphone) return;
    publicacion.track?.mediaStreamTrack.addEventListener("ended", () => {
      if (cerrada) return;
      avisar({ tipo: "error", causa: "permiso" });
      void salir();
    }, { once: true });
  };

  room
    .on(RoomEvent.Reconnecting, () => avisar({ tipo: "reconectando" }))
    .on(RoomEvent.Reconnected, () => { avisar({ tipo: "conectada" }); alCambiarParticipantes(); })
    .on(RoomEvent.Disconnected, motivo => {
      soltar();
      if (cerrada) return;
      cerrada = true;
      const evento = eventoDeDesconexion(motivo);
      if (evento) avisar(evento);
    })
    .on(RoomEvent.ActiveSpeakersChanged, hablan)
    .on(RoomEvent.TrackSubscribed, alCambiarParticipantes)
    .on(RoomEvent.TrackPublished, alCambiarParticipantes)
    .on(RoomEvent.TrackUnpublished, alCambiarParticipantes)
    .on(RoomEvent.TrackMuted, seSilenciaron)
    .on(RoomEvent.TrackUnmuted, seSilenciaron)
    .on(RoomEvent.ParticipantConnected, alCambiarParticipantes)
    .on(RoomEvent.ParticipantDisconnected, alCambiarParticipantes)
    .on(RoomEvent.LocalTrackPublished, vigilarMicrofono);
  plataforma.preparar?.(room);

  async function salir() {
    cerrada = true;
    await room.disconnect().catch(() => {});
    soltar();
  }

  const abortar = () => void salir();
  senal?.addEventListener("abort", abortar, { once: true });
  try {
    await room.connect(url, token, { autoSubscribe: true });
    if (senal?.aborted) throw cancelada();
    await room.localParticipant.publishTrack(microfono, { source: Track.Source.Microphone });
    if (senal?.aborted) throw cancelada();
  } catch (error) {
    await salir();
    throw error;
  } finally {
    senal?.removeEventListener("abort", abortar);
  }
  plataforma.alEntrar?.(room);
  alCambiarParticipantes();

  return {
    async silenciar(si) {
      await (si ? microfono.mute() : microfono.unmute());
    },
    silenciarParaMi(asiento, si) {
      if (si) silenciadosParaMi.add(asiento);
      else silenciadosParaMi.delete(asiento);
      aplicarSilencios();
    },
    salir,
  };
}
