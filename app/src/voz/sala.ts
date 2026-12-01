// Versión de las apps. La voz propia sale primero en la web (diseño, sección 9): el teléfono suma el WebRTC
// nativo de LiveKit después de la prueba en dispositivos (#512). Hasta entonces la app no ofrece la voz.
// Importala sin extensión (`from "./sala"`): Metro toma sala.web.ts en la web.
import type { EventoVoz } from "./estado.ts";

export interface SalaVoz {
  silenciar(si: boolean): Promise<void>;
  silenciarParaMi(asiento: number, si: boolean): void;
  salir(): Promise<void>;
}

/** Si esta plataforma ya puede entrar a la voz propia. */
export const vozPropiaEnEstaPlataforma = false;

export function conectarSala(_url: string, _token: string, _avisar: (ev: EventoVoz) => void, _senal?: AbortSignal): Promise<SalaVoz> {
  return Promise.reject(new Error("La voz propia todavía no está en la app."));
}
