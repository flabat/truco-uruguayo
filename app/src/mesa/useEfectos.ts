import { useEffect, useLayoutEffect, useRef } from "react";
import { despacharEfectos } from "./efectos.ts";
import type { EventosDeMesa } from "./eventos.ts";
import { vibrar } from "./hapticos.ts";
import { abrirSonido, precargarVoces } from "./sonido.ts";

/**
 * Hápticos, voces y efectos de la mesa a medida que la cola presenta cada evento. Hasta que se cargan las
 * preferencias (`cargadas`) no vibra: los hápticos podrían estar apagados. El sonido lo prende y apaga la 4e.
 * Al conocer cuántos asientos hay, precarga sus voces.
 */
export function useEfectos(eventos: EventosDeMesa, hapticos: boolean, asientos: number, habilitado = true, epoca: string | number = 0) {
  const puedeVibrar = useRef(hapticos);
  useLayoutEffect(() => { puedeVibrar.current = hapticos; }, [hapticos]);

  useLayoutEffect(() => {
    if (!habilitado) return;
    const audio = abrirSonido(eventos);
    const dejar = eventos.escuchar(e => despacharEfectos(e, puedeVibrar.current, {
      vibrar, reproducirEfecto: audio.reproducirEfecto, reproducirVoz: audio.reproducirVoz,
    }));
    return () => { dejar(); audio.cerrar(); };
  }, [eventos, habilitado, epoca]);

  useEffect(() => {
    if (habilitado && asientos > 0) void precargarVoces(Array.from({ length: asientos }, (_, i) => i));
  }, [asientos, habilitado]);
}
