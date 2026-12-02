import { indicacionParaAsiento, type IndicacionPie } from "@eltruco/motor/senas-pie.ts";
import type { Vuelta, VueltaCerrada } from "@eltruco/motor/mano.ts";
import { identidadDelLance, type AccionOnline, type EstadoOnline, type LanceArchivado, type ResumenLance,
  type VistaOnline, type VistaTercetos } from "@eltruco/motor/mesa-online.ts";
import { anclaPublica, esAccionPublica } from "@eltruco/motor/historial-publico.ts";
import { resumirTantos } from "@eltruco/motor/resumen-tantos.ts";

type HechosLance = Pick<EstadoOnline, "acciones" | "cobros" | "resultado" | "indiceCobroLateral" | "comparacionFlor" | "comparacionEnvido">;

/** La palabra pertenece al hueco anterior a la jugada; las comparaciones pertenecen a la jugada misma. */
/**
 * Sin `asiento` es la versión de los espectadores. La carta pedida sólo viaja al pie y a su destinatario:
 * el resto de la mesa recibe la frase sola.
 */
export function indicacionesParaPresentar(estado: EstadoOnline, indicaciones: readonly IndicacionPie[], asiento?: number) {
  const responden = estado.mano.reparto.respondenSinFlor;
  return indicaciones.map(i => indicacionParaAsiento(i, asiento)).map(({ emisor, destinatario, frase, carta, vuelta, indiceAccion }) => ({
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

function vueltaPublica(vuelta: Vuelta): Vuelta {
  return { salida: vuelta.salida, jugadas: vuelta.jugadas.map(({ asiento, carta }) => ({ asiento, carta })) };
}

function vueltaCerradaPublica(v: VueltaCerrada): VueltaCerrada {
  return { ...vueltaPublica(v), resultado: v.resultado.tipo === "parda" ? { tipo: "parda" } :
    { tipo: "ganada", asiento: v.resultado.asiento, equipo: v.resultado.equipo } };
}

function archivoPublico(estado: EstadoOnline, l: LanceArchivado) {
  const inicio: [number, number] = [...l.puntos];
  // En tercetos se archivan los tantos acreditados, ya limitados a la meta.
  for (const c of l.cobros) inicio[c.equipo] -= c.tantos;
  const hechos = hechosPublicos(l, inicio, estado.meta, estado.mano.reparto.respondenSinFlor);
  return {
    ...identidadDelLance(l), ...hechos, resultado: hechos.resultado!, puntos: [...l.puntos] as [number, number],
    vueltas: l.vueltas.map(vueltaCerradaPublica), vueltaActual: l.vueltaActual ? vueltaPublica(l.vueltaActual) : null,
    valorTruco: l.valorTruco,
  };
}

export function lancesParaPresentar(estado: EstadoOnline): ResumenLance[] {
  return (estado.historialLances ?? []).map(l => {
    const { resumenTantos: _tantos, vueltaActual: _vuelta, valorTruco: _valor, ...resumen } = archivoPublico(estado, l);
    return resumen;
  });
}

/** El tablero se arma campo a campo, sin elegir un jugador como punto de vista. */
export function tableroEspectador(estado: EstadoOnline, indicaciones?: readonly IndicacionPie[]) {
  const { mano, resultado } = estado;
  // Al cerrar el reparto el árbitro ya limpió el paño. El archivo conserva la última carta jugada.
  const vueltaActual = estado.lance && resultado ? estado.historialLances?.at(-1)?.vueltaActual : mano.vueltaActual;
  return {
    ...hechosPublicos(estado, estado.puntosInicio, estado.meta, mano.reparto.respondenSinFlor),
    ...(indicaciones && { indicaciones: indicacionesParaPresentar(estado, indicaciones) }),
    dador: mano.reparto.dador, mano: mano.reparto.mano, muestra: mano.reparto.muestra,
    vueltas: mano.vueltas.map(vueltaCerradaPublica),
    vueltaActual: vueltaActual ? vueltaPublica(vueltaActual) : null,
    // Orden de cartas del tapete. La palabra para flor o una respuesta puede ser privada.
    turnoDeCartas: resultado ? null : mano.turno, valorTruco: estado.valorTruco,
    // Los clientes anteriores leen la comparación en este campo.
    comparacionFlor: estado.comparacionFlor?.participantes.map(({ asiento, total }) => ({ asiento, total })),
  };
}

/** Un reparto físico sigue vigente a través de sus duelos, también después del último cobro. */
export function tercetosEspectador(estado: EstadoOnline, indicaciones?: readonly IndicacionPie[]) {
  const { lance, historialLances } = estado;
  if (!lance || !historialLances) throw new RangeError("Se necesita un reparto de tercetos.");
  const anteriores = historialLances.filter(l => l.duelo !== lance.duelo);
  return {
    tablero: tableroEspectador(estado, lance.tipo === "redondilla" ? indicaciones : undefined),
    lance: identidadDelLance(lance),
    historialLances: anteriores.map(l => archivoPublico(estado, l)),
  };
}
