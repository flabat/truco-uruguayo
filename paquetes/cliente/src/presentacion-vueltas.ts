import { turnosHasta } from "@eltruco/motor/historial-publico.ts";
import type { Partida } from "./cliente.ts";
import { pasosDeLance, puntosDelCorte, type CorteDeLance } from "./pasos-de-lance.ts";
import { useSecuenciaDeMesa, type EsperaDeNaipes, type Paso } from "./secuencia-de-mesa.ts";

export function pasosDeVueltas(anterior: Partida | undefined, actual: Partida | undefined,
    presencio: boolean, pendientes: Paso<Partida | undefined>[] = []): Paso<Partida | undefined>[] {
  if (!actual?.vista) return [];
  const previa = anterior?.manoNumero === actual.manoNumero ? anterior : undefined;
  const reparto = (!anterior?.vista && presencio && actual.manoNumero === 1)
    || Boolean(anterior?.vista.resultado && actual.manoNumero === anterior.manoNumero + 1);
  if (!previa && !reparto) return [];

  const recibida = actual;
  const v = recibida.vista;
  const terna = [...v.cartas, ...v.acciones.flatMap(a => a.tipo === "carta" && a.asiento === v.asiento ? [a.carta] : [])];
  const inicio: [number, number] = anterior ? [...anterior.puntos] : [0, 0];
  for (const c of previa?.vista.cobros ?? []) inicio[c.equipo] -= c.tantos;
  function proyectar(c: CorteDeLance): Partida {
    const jugadas = c.acciones.filter(a => a.tipo === "carta" && a.asiento === v.asiento);
    // Reconstruir la mano en el orden en que el jugador la vio antes de este lote.
    const cartas = (previa?.vista.cartas ?? terna).filter(carta => !jugadas.some(j => j.tipo === "carta" && j.carta === carta));
    return {
      ...recibida, contexto: { versionVista: 1, fase: "en-juego" }, puntos: puntosDelCorte(inicio, c.cobros, recibida.meta),
      ganadorPartida: null, cierreAbandono: undefined, indicaciones: c.indicaciones,
      pie: previa?.pie?.vuelta === c.vueltas.length + 1 ? previa.pie : undefined,
      turnos: recibida.turnos && turnosHasta(recibida.turnos, c.acciones.length),
      vista: { ...v, acciones: c.acciones, vueltas: c.vueltas, vueltaActual: c.vueltaActual, cobros: c.cobros,
        indiceCobroLateral: c.indiceCobroLateral, valorTruco: c.valorTruco, cartas, turno: null, legales: [], resultado: null, equipoGanador: null,
        pendiente: null, trucoPendiente: null, porDeclararFlor: null, pruebasDeTantos: undefined, resumenTantos: undefined, resumenReparto: undefined },
    };
  }
  return pasosDeLance(previa && { ...previa.vista, indicaciones: previa.indicaciones }, { ...v, indicaciones: actual.indicaciones },
    { cantidad: actual.lance.activos.length, miAsiento: v.asiento, proyectar, final: actual, enVivo: true, reparto,
      cierraChico: recibida.ganadorPartida != null && anterior?.ganadorPartida == null }, pendientes);
}

export function usePresentacionVueltas(actual: Partida | undefined, presencioReparto: boolean, reconexion: number,
    esperar?: EsperaDeNaipes) {
  return useSecuenciaDeMesa(actual, presencioReparto, reconexion, pasosDeVueltas, esperar);
}
