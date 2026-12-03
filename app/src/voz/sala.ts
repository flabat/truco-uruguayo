// La sala de voz de la mesa en las apps, con el WebRTC nativo de LiveKit (@livekit/react-native).
// Importala sin extensión (`from "./sala"`): Metro toma sala.web.ts en la web.
import { AudioSession, registerGlobals } from "@livekit/react-native";
import { createLocalAudioTrack } from "livekit-client";
import { Platform } from "react-native";
import { detenerServicioVoz, iniciarServicioVoz } from "../../modules/servicio-voz/index.ts";
import type { EventoVoz } from "./estado.ts";
import { abrirSala, opcionesDelMicrofono, type SalaVoz } from "./sala-comun.ts";

export type { SalaVoz } from "./sala-comun.ts";

// El WebRTC que usa livekit-client. En iOS, LiveKit además arma la sesión de audio según el micrófono y el parlante.
registerGlobals();

/** Si esta plataforma ya puede entrar a la voz propia. */
export const vozPropiaEnEstaPlataforma = Platform.OS === "ios" || Platform.OS === "android";

/**
 * Primero el micrófono y después la sala, como en la web. El audio de los demás suena solo: por Bluetooth, auriculares
 * o el parlante, en ese orden. En Android, un servicio en primer plano de tipo micrófono mantiene la voz con la app
 * en segundo plano.
 */
export async function conectarSala(url: string, token: string, avisar: (ev: EventoVoz) => void, senal?: AbortSignal): Promise<SalaVoz> {
  await AudioSession.startAudioSession();
  const soltarAudio = () => void AudioSession.stopAudioSession().catch(() => {});
  let microfono;
  try {
    microfono = await createLocalAudioTrack(opcionesDelMicrofono);
  } catch (error) {
    soltarAudio();
    throw error;
  }
  return abrirSala(microfono, url, token, avisar, senal, {
    alEntrar: () => void iniciarServicioVoz("Estás en la voz de la mesa").catch(() => {}),
    alSalir() {
      void detenerServicioVoz().catch(() => {});
      soltarAudio();
    },
  });
}
