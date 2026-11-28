import type { PistaAudio } from "./reproductor.ts";

interface ClipAudio {
  volume: number;
  play(): void;
  pause(): void;
  remove(): void;
  addListener(evento: "playbackStatusUpdate", alEstado: (estado: { didJustFinish: boolean }) => void): { remove(): void };
}

/** Cada reproducción comienza en cero y recibe solo la finalización de su propio clip. */
export function crearPista(crearClip: (fuente: number) => ClipAudio, esperaMaxima = 5000): PistaAudio {
  let terminar: (() => void) | null = null;
  return {
    reproducir(fuente, volumen) {
      terminar?.();
      const clip = crearClip(fuente);
      clip.volume = volumen;
      return new Promise<void>((listo) => {
        const cerrar = () => {
          if (terminar !== cerrar) return;
          terminar = null;
          clearTimeout(plazo);
          suscripcion.remove();
          clip.pause();
          clip.remove();
          listo();
        };
        const plazo = setTimeout(cerrar, esperaMaxima);
        const suscripcion = clip.addListener("playbackStatusUpdate", estado => {
          if (estado.didJustFinish) cerrar();
        });
        terminar = cerrar;
        // Un clip nuevo no necesita seekTo: un seek pendiente no puede reanudarlo tras salir.
        try { clip.play(); } catch { cerrar(); }
      });
    },
    detener() { terminar?.(); },
  };
}
