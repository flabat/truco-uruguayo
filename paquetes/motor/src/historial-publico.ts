import type { PublicTurn } from "./contratos.ts";
import type { AccionOnline, VistaOnline } from "./mesa-online.ts";
import type { Asiento } from "./reparto.ts";

/** Sólo un reparto que habilitó la respuesta de ese asiento hace audible «Yo no canto». */
export function esAccionPublica(accion: { tipo: AccionOnline["tipo"]; asiento: number }, responden?: readonly number[] | null) {
  return accion.tipo !== "paso-flor" || responden?.includes(accion.asiento) === true;
}

export function anclaPublica(acciones: readonly AccionOnline[], posicion: number, responden?: readonly number[]) {
  return acciones.slice(0, posicion).filter(a => esAccionPublica(a, responden)).length;
}

export type TurnoDeAsiento = PublicTurn & {
  /** Sólo emisor y compañero reciben la seña de una consulta silenciosa, tras esta cantidad de acciones públicas. */
  trasAcciones?: number;
};

export function turnosParaPresentar(turnos: readonly TurnoDeAsiento[], asiento: Asiento, responden: readonly number[] | "filtrados" = []): TurnoDeAsiento[] {
  const visibles: TurnoDeAsiento[] = [];
  let cantidad = 0;
  for (const { action, signal, awards, trasAcciones } of turnos) {
    const propia = signal && action.asiento % 2 === asiento % 2 ? signal : undefined;
    if (trasAcciones !== undefined || (responden !== "filtrados" && !esAccionPublica(action, responden))) {
      if (propia) visibles.push({ action, awards: [], signal: propia, trasAcciones: cantidad });
    } else {
      visibles.push({ action, awards, ...(propia && { signal: propia }) });
      cantidad++;
    }
  }
  return visibles;
}

export function turnosHasta(turnos: readonly TurnoDeAsiento[], cantidad: number) {
  let publicos = 0;
  return turnos.filter(t => {
    if (t.trasAcciones !== undefined) return t.trasAcciones <= cantidad;
    publicos++;
    return publicos <= cantidad;
  });
}

type Historial = Pick<VistaOnline, "acciones" | "indiceCobroLateral" | "cobros">;

/** El protocolo anterior no distinguía un pase pronunciado de una consulta privada. */
export function sinConsultasAntiguas<V extends Historial>(vista: V): V {
  if (!vista.acciones.some(a => a.tipo === "paso-flor")) return vista;
  const indice = (i: number) => anclaPublica(vista.acciones, i + 1) - 1;
  return { ...vista, acciones: vista.acciones.filter(a => esAccionPublica(a)),
    ...(vista.indiceCobroLateral !== undefined && { indiceCobroLateral: indice(vista.indiceCobroLateral) }),
    cobros: vista.cobros.map(c => ({ ...c,
      ...(c.comparacionFlor && { comparacionFlor: { ...c.comparacionFlor, indiceAccion: indice(c.comparacionFlor.indiceAccion) } }),
      ...(c.comparacionEnvido && { comparacionEnvido: { ...c.comparacionEnvido, indiceAccion: indice(c.comparacionEnvido.indiceAccion) } }),
    })) };
}
