import type { LanceTercetos, VistaTercetos } from "@eltruco/motor/mesa-online.ts";
import { faltaDelGanador } from "@eltruco/motor/reglas-tercetos.ts";
import type { PartidaTercetos } from "./cliente.ts";
import { puntosDelCorte, type CorteDeLance } from "./pasos-de-lance.ts";
import { mismoLance, pasosDelReparto, type RepartoDeTercetos } from "./recorrido-tercetos.ts";
import { useSecuenciaDeMesa, type EsperaDeNaipes, type Paso } from "./secuencia-de-mesa.ts";

function proyectarCorte(actual: PartidaTercetos, lance: LanceTercetos, numero: number, inicio: readonly [number, number],
    corte: CorteDeLance, previa?: PartidaTercetos): PartidaTercetos {
  const { asiento, mano, dador, muestra, equipoPorAsiento } = actual.vista;
  const { indicaciones, ...tablero } = corte;
  const publica = {
    ...tablero, asiento, mano, dador, muestra, equipoPorAsiento,
    faltaPorEquipo: inicio.map(p => faltaDelGanador(p, actual.meta)) as [number, number],
    turno: null, equipoGanador: null, resultado: null, pendiente: null,
    trucoPendiente: null, porDeclararFlor: null, apuesta: "sin-canto" as const, legales: [] as [],
  };
  // La mano propia sólo se puede reconstruir con una proyección de este mismo duelo.
  const propia = previa?.vista.estado === "jugando" ? previa.vista
    : mismoLance(actual.lance, lance) && actual.vista.estado === "jugando" ? actual.vista : undefined;
  let vista: VistaTercetos = { ...publica, estado: "esperando" };
  if (propia) {
    const terna = [...propia.cartas, ...propia.acciones.flatMap(a => a.tipo === "carta" && a.asiento === asiento ? [a.carta] : [])];
    const jugadas = corte.acciones.flatMap(a => a.tipo === "carta" && a.asiento === asiento ? [a.carta] : []);
    vista = { ...publica, estado: "jugando", tantosPropios: propia.tantosPropios, cartas: terna.filter(c => !jugadas.includes(c)) };
  }
  return {
    ...actual, contexto: { versionVista: 1, fase: "en-juego" }, lance, vista,
    historialLances: actual.historialLances.slice(0, numero), puntos: puntosDelCorte(inicio, corte.cobros, actual.meta),
    ganadorPartida: null, cierreAbandono: undefined,
    pie: previa?.pie?.vuelta === corte.vueltas.length + 1 ? previa.pie : undefined, indicaciones,
  };
}

export function repartoDelAsiento(p: PartidaTercetos): RepartoDeTercetos {
  const { acciones, vueltas, vueltaActual, cobros, indiceCobroLateral, resultado } = p.vista;
  return { manoNumero: p.manoNumero, puntos: p.puntos, terminado: p.ganadorPartida != null,
    lance: p.lance, historialLances: p.historialLances,
    registro: { acciones, vueltas, vueltaActual, cobros, indiceCobroLateral, resultado, indicaciones: p.indicaciones } };
}

export function pasosDeTercetos(anterior: PartidaTercetos | undefined, actual: PartidaTercetos,
    presencio: boolean, pendientes: Paso<PartidaTercetos>[] = []): Paso<PartidaTercetos>[] {
  return pasosDelReparto(anterior && repartoDelAsiento(anterior), repartoDelAsiento(actual), presencio, pendientes, {
    actual, anterior, miAsiento: actual.vista.asiento, proyectar: ({ lance, numero, inicio, corte, cierre }) => {
      const misma = anterior?.manoNumero === actual.manoNumero && mismoLance(anterior.lance, lance) ? anterior : undefined;
      const p = proyectarCorte(actual, lance, numero, inicio, corte, misma);
      return cierre ? { ...p, puntos: [...cierre.puntos] as [number, number],
        historialLances: actual.historialLances.slice(0, numero + 1),
        vista: { ...p.vista, resultado: cierre.resultado, equipoGanador: cierre.resultado.equipo } } : p;
    },
  });
}

export function usePresentacionTercetos(actual: PartidaTercetos, presencioReparto: boolean, reconexion: number,
    esperar?: EsperaDeNaipes) {
  return useSecuenciaDeMesa(actual, presencioReparto, reconexion, pasosDeTercetos, esperar);
}
