import type { LanceTercetos, ResumenLance, VistaTercetos } from "@eltruco/motor/mesa-online.ts";
import { faltaDelGanador } from "@eltruco/motor/reglas-tercetos.ts";
import type { PartidaTercetos } from "./cliente.ts";
import { continuaLance, pasosDeLance, puntosDelCorte, type CorteDeLance, type RegistroDeLance } from "./pasos-de-lance.ts";
import { useSecuenciaDeMesa, vueltaCompleta, type EsperaDeNaipes, type Paso } from "./secuencia-de-mesa.ts";

function mismoLance(a: LanceTercetos, b: LanceTercetos) {
  return a.tipo === b.tipo && a.duelo === b.duelo && a.activos.length === b.activos.length
    && a.activos.every((asiento, i) => b.activos[i] === asiento);
}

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
  // Un resumen archivado contiene el resto de las acciones: elegir únicamente su identidad.
  const visible: LanceTercetos = lance.tipo === "redondilla" ? { tipo: lance.tipo, duelo: null, activos: lance.activos }
    : { tipo: lance.tipo, duelo: lance.duelo, activos: lance.activos };
  return {
    ...actual, contexto: { versionVista: 1, fase: "en-juego" }, lance: visible, vista,
    historialLances: actual.historialLances.slice(0, numero), puntos: puntosDelCorte(inicio, corte.cobros, actual.meta),
    ganadorPartida: null, cierreAbandono: undefined,
    pie: previa?.pie?.vuelta === corte.vueltas.length + 1 ? previa.pie : undefined, indicaciones,
  };
}

function cerrarArchivo(actual: PartidaTercetos, numero: number, archivo: ResumenLance, proyectar: (c: CorteDeLance) => PartidaTercetos) {
  const cerrada = proyectar({ acciones: archivo.acciones, vueltas: archivo.vueltas, vueltaActual: null, cobros: archivo.cobros,
    indiceCobroLateral: archivo.indiceCobroLateral, valorTruco: 1 + archivo.acciones.filter(a =>
      a.tipo === "truco" || a.tipo === "retruco" || a.tipo === "vale-cuatro").length });
  return { ...cerrada, puntos: [...archivo.puntos] as [number, number], historialLances: actual.historialLances.slice(0, numero + 1),
    vista: { ...cerrada.vista, resultado: archivo.resultado, equipoGanador: archivo.resultado.equipo } };
}

export function pasosDeTercetos(anterior: PartidaTercetos | undefined, actual: PartidaTercetos,
    presencio: boolean, pendientes: Paso<PartidaTercetos>[] = []): Paso<PartidaTercetos>[] {
  const misma = anterior?.manoNumero === actual.manoNumero ? anterior : undefined;
  const reparto = (!anterior && presencio && actual.manoNumero === 1)
    || Boolean(anterior?.vista.resultado && actual.manoNumero === anterior.manoNumero + 1);
  if (!misma && !reparto) return [];
  if (misma?.historialLances.some((previo, n) => {
    const recibido = actual.historialLances[n];
    return !recibido || !mismoLance(previo, recibido) || previo.acciones.length !== recibido.acciones.length
      || !continuaLance(previo, recibido) || previo.puntos.some((p, equipo) => p !== recibido.puntos[equipo]);
  })) return [];
  const lances: LanceTercetos[] = [...actual.historialLances];
  if (!lances.length || !mismoLance(lances[lances.length - 1], actual.lance)) lances.push(actual.lance);
  const desde = misma?.historialLances.length ?? 0;
  // Un reparto terminado aparece tanto en el último resumen como en la vista. Una actualización
  // de metadatos no vuelve a abrirlo. El cierre del chico puede llegar por abandono sin otra acción.
  if (misma?.vista.resultado) {
    return misma.ganadorPartida == null && actual.ganadorPartida != null
      ? [...pendientes, { partida: actual, cierre: true, espera: vueltaCompleta }] : pendientes;
  }
  if (misma && (!lances[desde] || !mismoLance(misma.lance, lances[desde]))) return [];

  let pasos = pendientes;
  for (let n = desde; n < lances.length; n++) {
    const lance = lances[n];
    const esActual = n === lances.length - 1;
    const archivo = actual.historialLances[n];
    const registro: RegistroDeLance = esActual ? { ...actual.vista, indicaciones: actual.indicaciones } : archivo;
    const previa = n === desde ? misma : undefined;
    const antes = previa && { ...previa.vista, indicaciones: previa.indicaciones };
    if (antes && !continuaLance(antes, registro)) return [];
    const inicio: [number, number] = [...(actual.historialLances[n - 1]?.puntos ?? anterior?.puntos ?? [0, 0])];
    if (n === 0 && previa) for (const cobro of previa.vista.cobros) inicio[cobro.equipo] -= cobro.tantos;
    const proyectar = (c: CorteDeLance) => proyectarCorte(actual, lance, n, inicio, c, previa);
    // Si se respondió al canto todavía en pantalla, ya no debe retrasar el turno confirmado.
    if (pasos[0]?.voz && pasos[0].partida === anterior && registro.acciones.slice(antes?.acciones.length ?? 0)
      .some(a => a.tipo !== "carta" && a.asiento === actual.vista.asiento)) pasos = pasos.slice(1);
    pasos = pasosDeLance(antes, registro, { cantidad: lance.activos.length, miAsiento: actual.vista.asiento, proyectar,
      final: esActual ? actual : cerrarArchivo(actual, n, archivo, proyectar),
      enVivo: esActual, reparto: reparto && n === 0, cierraChico: esActual && actual.ganadorPartida != null && anterior?.ganadorPartida == null,
    }, pasos);
  }
  return pasos;
}

export function usePresentacionTercetos(actual: PartidaTercetos, presencioReparto: boolean, reconexion: number,
    esperar?: EsperaDeNaipes) {
  return useSecuenciaDeMesa(actual, presencioReparto, reconexion, pasosDeTercetos, esperar);
}
