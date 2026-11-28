import { identidadDelLance, type LanceTercetos, type ResumenLance } from "@eltruco/motor/mesa-online.ts";
import { continuaLance, pasosDeLance, type CorteDeLance, type RegistroDeLance } from "./pasos-de-lance.ts";
import { vueltaCompleta, type Paso } from "./secuencia-de-mesa.ts";
import { vueltaAlCerrar } from "./vuelta-en-mesa.ts";

type Archivo = ResumenLance & Pick<RegistroDeLance, "vueltaActual"> & { valorTruco?: number };

export interface RepartoDeTercetos {
  manoNumero: number;
  puntos: readonly [number, number];
  terminado: boolean;
  lance: LanceTercetos;
  historialLances: readonly Archivo[];
  registro: RegistroDeLance;
}

export function mismoLance(a: LanceTercetos, b: LanceTercetos) {
  return a.tipo === b.tipo && a.duelo === b.duelo && a.activos.length === b.activos.length
    && a.activos.every((asiento, i) => b.activos[i] === asiento);
}

/** Algunos recibos del asiento también archivan el último lance que todavía está en la vista. */
function anteriores(r: RepartoDeTercetos) {
  const ultimo = r.historialLances.at(-1);
  return ultimo && mismoLance(ultimo, r.lance) ? r.historialLances.slice(0, -1) : r.historialLances;
}

export function tieneLosDuelosAnteriores(r: RepartoDeTercetos) {
  const archivos = anteriores(r);
  return archivos.length === (r.lance.duelo ?? 1) - 1 && archivos.every((l, i) => l.duelo === i + 1);
}

/** Se comprueba también el historial cuando el cursor actual vuelve al mismo índice en el duelo siguiente. */
export function recorridoContinuo(a: RepartoDeTercetos, b: RepartoDeTercetos) {
  if (!tieneLosDuelosAnteriores(a) || !tieneLosDuelosAnteriores(b)) return false;
  const previos = anteriores(a), recibidos = anteriores(b);
  if (previos.some((l, i) => {
    const otro = recibidos[i];
    return !otro || !mismoLance(l, otro) || !continuaLance(l, otro) || l.acciones.length !== otro.acciones.length
      || l.puntos.some((p, equipo) => p !== otro.puntos[equipo])
      || l.resultado.equipo !== otro.resultado.equipo || l.resultado.motivo !== otro.resultado.motivo
      || l.resultado.tantos !== otro.resultado.tantos;
  })) return false;
  const alcanzado = recibidos[previos.length];
  return alcanzado ? mismoLance(a.lance, alcanzado) && continuaLance(a.registro, alcanzado)
    : mismoLance(a.lance, b.lance) && continuaLance(a.registro, b.registro);
}

export interface MarcoDeTercetos {
  lance: LanceTercetos;
  numero: number;
  inicio: readonly [number, number];
  corte: CorteDeLance;
  /** Sólo el cuadro que ya presentó el último naipe y las voces recibe el resultado y el tanteador. */
  cierre?: Archivo;
}

interface Presentacion<T> {
  actual: T;
  anterior?: T;
  miAsiento: number | null;
  proyectar: (marco: MarcoDeTercetos) => T;
}

/** El asiento y el visor construyen sus cuadros con los mismos lances y el mismo reloj de pasos. */
export function pasosDelReparto<T>(previa: RepartoDeTercetos | undefined, recibida: RepartoDeTercetos,
    presencio: boolean, pendientes: Paso<T>[], { actual, anterior, miAsiento, proyectar }: Presentacion<T>): Paso<T>[] {
  const misma = previa?.manoNumero === recibida.manoNumero ? previa : undefined;
  const reparto = (!previa && presencio && recibida.manoNumero === 1)
    || Boolean(previa?.registro.resultado && !previa.terminado && recibida.manoNumero === previa.manoNumero + 1);
  if (misma ? !recorridoContinuo(misma, recibida) : !reparto || !tieneLosDuelosAnteriores(recibida)) return [];
  if (misma?.registro.resultado) {
    return !misma.terminado && recibida.terminado
      ? [...pendientes, { partida: actual, cierre: true, espera: vueltaCompleta }] : pendientes;
  }

  const archivos = anteriores(recibida);
  const desde = misma ? anteriores(misma).length : 0;
  let pasos = pendientes;
  for (let n = desde; n <= archivos.length; n++) {
    const archivo = archivos[n];
    const lance = archivo ? identidadDelLance(archivo) : recibida.lance;
    const registro = archivo ?? recibida.registro;
    const antes = n === desde ? misma?.registro : undefined;
    const inicio: [number, number] = [...(archivos[n - 1]?.puntos ?? previa?.puntos ?? [0, 0])];
    if (n === 0 && antes) for (const cobro of antes.cobros) inicio[cobro.equipo] -= cobro.tantos;
    const marco = { lance, numero: n, inicio };
    const final = archivo ? proyectar({ ...marco, cierre: archivo, corte: {
      acciones: archivo.acciones, vueltas: archivo.vueltas, vueltaActual: vueltaAlCerrar(archivo),
      cobros: archivo.cobros, indiceCobroLateral: archivo.indiceCobroLateral,
      valorTruco: archivo.valorTruco ?? valorAceptado(archivo),
    } }) : actual;
    // La respuesta del propio botón ya confirmó el turno que seguía al canto en pantalla.
    if (pasos[0]?.voz && pasos[0].partida === anterior && registro.acciones.slice(antes?.acciones.length ?? 0)
      .some(a => a.tipo !== "carta" && a.asiento === miAsiento)) pasos = pasos.slice(1);
    pasos = pasosDeLance(antes, registro, { cantidad: lance.activos.length, miAsiento,
      proyectar: corte => proyectar({ ...marco, corte }), final, enVivo: !archivo,
      reparto: reparto && n === 0, cierraChico: !archivo && recibida.terminado && !previa?.terminado,
    }, pasos);
  }
  return pasos;
}

/** Los recibos históricos sólo llevan el tanteo por el que se jugaba o se rechazó el truco. */
function valorAceptado(archivo: Archivo) {
  const cobro = archivo.cobros.find(c => c.motivo === "truco");
  return cobro?.valor ?? cobro?.tantos ?? 1;
}
