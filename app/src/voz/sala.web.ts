// La sala de voz de la mesa en la web, con livekit-client y el WebRTC del navegador.
import { createLocalAudioTrack, RoomEvent, Track, type Room, type RemoteParticipant, type RemoteTrack } from "livekit-client";
import type { EventoVoz } from "./estado.ts";
import { asientoDeIdentidad } from "./identidad.ts";
import { abrirSala, opcionesDelMicrofono, type SalaVoz } from "./sala-comun.ts";

export type { SalaVoz } from "./sala-comun.ts";

export const vozPropiaEnEstaPlataforma = typeof RTCPeerConnection === "function" && !!globalThis.navigator?.mediaDevices;

/** Primero el micrófono y después la sala: nadie entra ni oye a la mesa antes de dar permiso. */
export async function conectarSala(url: string, token: string, avisar: (ev: EventoVoz) => void, senal?: AbortSignal): Promise<SalaVoz> {
  const microfono = await createLocalAudioTrack(opcionesDelMicrofono);
  const elementos = new Set<HTMLMediaElement>();
  let destrabando = false;

  // Si el navegador no deja sonar el audio todavía, el próximo toque o tecla lo habilita.
  const destrabarAudio = (room: Room) => {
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

  return abrirSala(microfono, url, token, avisar, senal, {
    preparar(room) {
      room
        .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _publicacion, participante: RemoteParticipant) => {
          if (track.kind !== Track.Kind.Audio) return;
          const elemento = track.attach();
          elemento.dataset.vozAsiento = String(asientoDeIdentidad(participante.identity) ?? "");
          document.body.appendChild(elemento);
          elementos.add(elemento);
        })
        .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
          for (const elemento of track.detach()) {
            elemento.remove();
            elementos.delete(elemento as HTMLMediaElement);
          }
        })
        .on(RoomEvent.AudioPlaybackStatusChanged, () => destrabarAudio(room));
    },
    alEntrar: destrabarAudio,
    alSalir() {
      for (const elemento of elementos) elemento.remove();
      elementos.clear();
    },
  });
}
