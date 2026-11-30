// La sala de voz de la mesa en la web, con livekit-client y el WebRTC del navegador.
import {
  DisconnectReason, ParticipantEvent, Room, RoomEvent, Track, type LocalTrackPublication, type Participant,
  type RemoteParticipant, type RemoteTrack,
} from "livekit-client";
import type { EventoVoz } from "./estado.ts";
import { asientoDeIdentidad } from "./identidad.ts";
import type { SalaVoz } from "./sala.ts";

export type { SalaVoz } from "./sala.ts";

export const vozPropiaEnEstaPlataforma = typeof RTCPeerConnection === "function" && !!globalThis.navigator?.mediaDevices;

const asientos = (participantes: Iterable<Participant>) =>
  [...participantes].map(p => asientoDeIdentidad(p.identity)).filter((a): a is number => a !== null);

/** Cada motivo de desconexión de LiveKit, como evento de la voz. El cierre pedido no avisa nada. */
function eventoDeDesconexion(motivo: DisconnectReason | undefined): EventoVoz | null {
  switch (motivo) {
    case DisconnectReason.CLIENT_INITIATED: return null;
    case DisconnectReason.DUPLICATE_IDENTITY: return { tipo: "otro-dispositivo" };
    // La API saca a quien perdió el asiento y cierra la sala de una mesa terminada o cancelada.
    case DisconnectReason.PARTICIPANT_REMOVED:
    case DisconnectReason.ROOM_DELETED: return { tipo: "sin-asiento" };
    default: return { tipo: "error", causa: "servidor" };
  }
}

export async function conectarSala(url: string, token: string, avisar: (ev: EventoVoz) => void): Promise<SalaVoz> {
  const room = new Room({
    adaptiveStream: false,
    dynacast: false,
    audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const silenciadosParaMi = new Set<number>();
  const elementos = new Set<HTMLMediaElement>();
  let cerrada = false;

  const seSilenciaron = () => avisar({
    tipo: "se-silenciaron",
    asientos: asientos([...room.remoteParticipants.values()].filter(p => !p.isMicrophoneEnabled)),
  });
  const aplicarVolumen = (p: RemoteParticipant) => {
    const asiento = asientoDeIdentidad(p.identity);
    p.setVolume(asiento !== null && silenciadosParaMi.has(asiento) ? 0 : 1);
  };
  // Si el navegador no deja sonar el audio todavía, el próximo toque o tecla lo habilita.
  const destrabarAudio = () => {
    if (room.canPlaybackAudio) return;
    const una = () => {
      document.removeEventListener("pointerdown", una, true);
      document.removeEventListener("keydown", una, true);
      void room.startAudio().catch(() => {});
    };
    document.addEventListener("pointerdown", una, true);
    document.addEventListener("keydown", una, true);
  };
  // Si el permiso se revoca o el micrófono desaparece durante la voz, la pista local termina.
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
    .on(RoomEvent.Reconnected, () => { avisar({ tipo: "conectada" }); seSilenciaron(); })
    .on(RoomEvent.Disconnected, motivo => {
      for (const elemento of elementos) elemento.remove();
      elementos.clear();
      if (cerrada) return;
      cerrada = true;
      const evento = eventoDeDesconexion(motivo);
      if (evento) avisar(evento);
    })
    .on(RoomEvent.ActiveSpeakersChanged, hablan => avisar({ tipo: "hablando", asientos: asientos(hablan) }))
    .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _publicacion, participante: RemoteParticipant) => {
      if (track.kind !== Track.Kind.Audio) return;
      const elemento = track.attach();
      elemento.dataset.vozAsiento = String(asientoDeIdentidad(participante.identity) ?? "");
      document.body.appendChild(elemento);
      elementos.add(elemento);
      aplicarVolumen(participante);
    })
    .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
      for (const elemento of track.detach()) {
        elemento.remove();
        elementos.delete(elemento as HTMLMediaElement);
      }
    })
    .on(RoomEvent.TrackMuted, seSilenciaron)
    .on(RoomEvent.TrackUnmuted, seSilenciaron)
    .on(RoomEvent.ParticipantConnected, seSilenciaron)
    .on(RoomEvent.ParticipantDisconnected, seSilenciaron)
    .on(RoomEvent.AudioPlaybackStatusChanged, destrabarAudio)
    .on(RoomEvent.LocalTrackPublished, vigilarMicrofono);
  room.localParticipant.on(ParticipantEvent.MediaDevicesError, () => {
    if (!cerrada) avisar({ tipo: "error", causa: "permiso" });
  });

  async function salir() {
    cerrada = true;
    await room.disconnect().catch(() => {});
  }

  try {
    await room.connect(url, token, { autoSubscribe: true });
    // Sin micrófono no hay voz: el permiso negado deja la sala.
    await room.localParticipant.setMicrophoneEnabled(true);
  } catch (error) {
    // `errorDeVoz` traduce el permiso negado (NotAllowedError) y cualquier otra falla.
    await salir();
    throw error;
  }
  destrabarAudio();
  seSilenciaron();

  return {
    async silenciar(si) {
      await room.localParticipant.setMicrophoneEnabled(!si);
    },
    silenciarParaMi(asiento, si) {
      if (si) silenciadosParaMi.add(asiento);
      else silenciadosParaMi.delete(asiento);
      for (const p of room.remoteParticipants.values()) aplicarVolumen(p);
    },
    salir,
  };
}
