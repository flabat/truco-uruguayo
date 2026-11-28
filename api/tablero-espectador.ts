import type { IndicacionPie } from "@eltruco/motor/senas-pie.ts";
import type { Vuelta, VueltaCerrada } from "@eltruco/motor/mano.ts";
import type { AccionOnline, EstadoOnline, ResumenLance, VistaOnline, VistaTercetos } from "@eltruco/motor/mesa-online.ts";
import { resumirTantos } from "@eltruco/motor/resumen-tantos.ts";

/** Los pases anteriores a la respuesta pública de las computadoras eran consultas privadas. */
export function esAccionPublica(accion: AccionOnline, respondenSinFlor: readonly number[] | null | undefined) {
  return accion.tipo !== "paso-flor" || respondenSinFlor?.includes(accion.asiento) === true;
}

type HechosLance = Pick<EstadoOnline, "acciones" | "cobros" | "resultado" | "indiceCobroLateral" | "comparacionFlor" | "comparacionEnvido">;

function anclaPublica(acciones: readonly AccionOnline[], posicion: number, responden?: readonly number[]) {
  return acciones.slice(0, posicion).filter(a => esAccionPublica(a, responden)).length;
}

/** La palabra pertenece al hueco anterior a la jugada; las comparaciones pertenecen a la jugada misma. */
export function indicacionesParaPresentar(estado: EstadoOnline, indicaciones: readonly IndicacionPie[]) {
  const responden = estado.mano.reparto.respondenSinFlor;
  return indicaciones.map(({ emisor, destinatario, frase, carta, vuelta, indiceAccion }) => ({
    emisor, destinatario, frase, ...(carta && { carta }), vuelta, indiceAccion: anclaPublica(estado.acciones, indiceAccion, responden),
  }));
}

function hechosPublicos(lance: HechosLance, inicio: readonly [number, number], meta: number, responden?: readonly number[]) {
  const indice = (i: number) => anclaPublica(lance.acciones, i + 1, responden) - 1;
  const acciones = lance.acciones.filter(a => esAccionPublica(a, responden)).map((a): AccionOnline => a.tipo === "carta"
    ? { tipo: a.tipo, asiento: a.asiento, carta: a.carta } : { tipo: a.tipo, asiento: a.asiento });
  const permitidos = lance.cobros.map(({ equipo, tantos, motivo, asiento, tantoGanador, valor }) => ({
    equipo, tantos, motivo, ...(asiento !== undefined && { asiento }), ...(tantoGanador !== undefined && { tantoGanador }),
    ...(valor !== undefined && { valor }),
  }));
  const resumenTantos = resumirTantos(permitidos, inicio, meta);
  const cobros = resumenTantos.cobros.map(cobro => ({
    ...cobro,
    ...(cobro.motivo === "flor" && lance.comparacionFlor && { comparacionFlor: {
      indiceAccion: indice(lance.comparacionFlor.indiceAccion),
      participantes: lance.comparacionFlor.participantes.map(({ asiento, total }) => ({ asiento, total })),
    } }),
    ...(cobro.motivo === "envido" && lance.comparacionEnvido && { comparacionEnvido: {
      indiceAccion: indice(lance.comparacionEnvido.indiceAccion),
      participantes: lance.comparacionEnvido.participantes.map(({ asiento, total }) => ({ asiento, total })),
    } }),
  }));
  const resultado = lance.resultado && { equipo: lance.resultado.equipo,
    tantos: cobros.at(-1)?.tantos ?? lance.resultado.tantos, motivo: lance.resultado.motivo };
  return { acciones, cobros, resumenTantos, resultado,
    ...(lance.indiceCobroLateral !== undefined && { indiceCobroLateral: indice(lance.indiceCobroLateral) }) };
}

/** El asiento conserva sus opciones y cartas. Bot y replay siguen usando las posiciones originales del árbitro. */
export function vistaParaPresentar<V extends VistaOnline | VistaTercetos>(estado: EstadoOnline, vista: V): V {
  return { ...vista, ...hechosPublicos(estado, estado.puntosInicio, estado.meta, estado.mano.reparto.respondenSinFlor) };
}

export function lancesParaPresentar(estado: EstadoOnline): ResumenLance[] {
  return (estado.historialLances ?? []).map(l => {
    const inicio: [number, number] = [...l.puntos];
    // Los lances de tercetos guardan el cobro acreditado, con el tope del chico ya aplicado.
    for (const c of l.cobros) inicio[c.equipo] -= c.tantos;
    const { acciones, cobros, indiceCobroLateral } = hechosPublicos(l, inicio, estado.meta, estado.mano.reparto.respondenSinFlor);
    const { comparacionEnvido: _comparacion, ...resumen } = l;
    return { ...resumen, acciones, cobros, indiceCobroLateral };
  });
}

function vueltaPublica(vuelta: Vuelta): Vuelta {
  return { salida: vuelta.salida, jugadas: vuelta.jugadas.map(({ asiento, carta }) => ({ asiento, carta })) };
}

/** El tablero se arma campo a campo, sin elegir un jugador como punto de vista. */
export function tableroEspectador(estado: EstadoOnline, indicaciones?: readonly IndicacionPie[]) {
  const { mano, resultado } = estado;
  return {
    ...hechosPublicos(estado, estado.puntosInicio, estado.meta, mano.reparto.respondenSinFlor),
    ...(indicaciones && { indicaciones: indicacionesParaPresentar(estado, indicaciones) }),
    dador: mano.reparto.dador, mano: mano.reparto.mano, muestra: mano.reparto.muestra,
    vueltas: mano.vueltas.map((v): VueltaCerrada => ({
      ...vueltaPublica(v), resultado: v.resultado.tipo === "parda" ? { tipo: "parda" } :
        { tipo: "ganada", asiento: v.resultado.asiento, equipo: v.resultado.equipo },
    })),
    vueltaActual: mano.vueltaActual ? vueltaPublica(mano.vueltaActual) : null,
    // Orden de cartas del tapete. La palabra para flor o una respuesta puede ser privada.
    turnoDeCartas: resultado ? null : mano.turno, valorTruco: estado.valorTruco,
    // Los clientes anteriores leen la comparación en este campo.
    comparacionFlor: estado.comparacionFlor?.participantes.map(({ asiento, total }) => ({ asiento, total })),
  };
}
