// La sala de voz de la mesa en la web, con livekit-client y el WebRTC del navegador.
import {
  createLocalAudioTrack, Room, RoomEvent, Track, type LocalTrackPublication, type RemoteParticipant, type RemoteTrack,
} from "livekit-client";
import type { EventoVoz } from "./estado.ts";
import { asientoDeIdentidad } from "./identidad.ts";
import { aplicarSilenciosParaMi, asientosQueHablan, asientosSilenciados, eventoDeDesconexion } from "./participantes.ts";
import type { SalaVoz } from "./sala.ts";

export type { SalaVoz } from "./sala.ts";

export const vozPropiaEnEstaPlataforma = typeof RTCPeerConnection === "function" && !!globalThis.navigator?.mediaDevices;

const cancelada = () => new DOMException("Se canceló la entrada a la voz.", "AbortError");

/**
 * Primero el micrófono y después la sala: nadie entra ni oye a la mesa antes de dar permiso. Si `senal` se aborta
 * (salir, perder el asiento o desmontar mientras conecta), deja la sala y suelta el micrófono.
 */
export async function conectarSala(url: string, token: string, avisar: (ev: EventoVoz) => void, senal?: AbortSignal): Promise<SalaVoz> {
  const microfono = await createLocalAudioTrack({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
  if (senal?.aborted) {
    microfono.stop();
    throw cancelada();
  }
  const room = new Room({ adaptiveStream: false, dynacast: false });
  const silenciadosParaMi = new Set<number>();
  const elementos = new Set<HTMLMediaElement>();
  let cerrada = false;
  let destrabando = false;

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
  // Si el navegador no deja sonar el audio todavía, el próximo toque o tecla lo habilita.
  const destrabarAudio = () => {
    if (room.canPlaybackAudio || destrabando) return;
    destrabando = true;
    const una = () => {
      document.removeEventListener("pointerdown", una, true);
      document.removeEventListener("keydown", una, true);
      destrabando = false;
      void room.startAudio().catch(() => {});
    };
    document.addEventListener("pointerdown", una, true);
    document.addEventListener("keydown", una, true);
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
      for (const elemento of elementos) elemento.remove();
      elementos.clear();
      microfono.stop();
      if (cerrada) return;
      cerrada = true;
      const evento = eventoDeDesconexion(motivo);
      if (evento) avisar(evento);
    })
    .on(RoomEvent.ActiveSpeakersChanged, hablan)
    .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _publicacion, participante: RemoteParticipant) => {
      if (track.kind === Track.Kind.Audio) {
        const elemento = track.attach();
        elemento.dataset.vozAsiento = String(asientoDeIdentidad(participante.identity) ?? "");
        document.body.appendChild(elemento);
        elementos.add(elemento);
      }
      alCambiarParticipantes();
    })
    .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
      for (const elemento of track.detach()) {
        elemento.remove();
        elementos.delete(elemento as HTMLMediaElement);
      }
    })
    .on(RoomEvent.TrackPublished, alCambiarParticipantes)
    .on(RoomEvent.TrackUnpublished, alCambiarParticipantes)
    .on(RoomEvent.TrackMuted, seSilenciaron)
    .on(RoomEvent.TrackUnmuted, seSilenciaron)
    .on(RoomEvent.ParticipantConnected, alCambiarParticipantes)
    .on(RoomEvent.ParticipantDisconnected, alCambiarParticipantes)
    .on(RoomEvent.AudioPlaybackStatusChanged, destrabarAudio)
    .on(RoomEvent.LocalTrackPublished, vigilarMicrofono);

  async function salir() {
    cerrada = true;
    await room.disconnect().catch(() => {});
    microfono.stop();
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
  destrabarAudio();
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
