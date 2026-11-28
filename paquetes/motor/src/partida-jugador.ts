import { anclaPublica, sinConsultasAntiguas, turnosParaPresentar, type TurnoDeAsiento } from "./historial-publico.ts";
import type { Format } from "./contratos.ts";
import type { LanceTercetos, ResumenLance, VistaOnline, VistaTercetos } from "./mesa-online.ts";
import type { IndicacionPie, VistaPie } from "./senas-pie.ts";
import type { Asiento, Equipo } from "./reparto.ts";

type FaseRepartida = "en-juego" | "reparto-cerrado" | "chico-terminado";
interface Contexto<Fase extends FaseRepartida | "sin-repartir"> {
  versionVista: 1;
  fase: Fase;
}

interface Marcador {
  /** El servidor ya filtró las consultas privadas de las acciones y tradujo sus anclas. */
  accionesPublicas?: true;
  /** Sólo en memoria al leer un servidor anterior: posición original correspondiente a cada prefijo visible. */
  posicionesDeReporte?: readonly number[];
  versionSenas?: string | null;
  pie?: VistaPie;
  indicaciones?: readonly IndicacionPie[];
  /** Sólo de presentación. Se fija al observar la apertura de esta vuelta en vivo. */
  llegadaEnVivo?: boolean;
  reconexion?: number;
  version: number;
  manoNumero: number;
  puntos: [number, number];
  meta: number;
  ganadorPartida: Equipo | null;
  /** Humanos activos desconectados que traban la mesa; fechas ISO del reloj del servidor. */
  esperas?: { asiento: number; nombre: string; desde: string; disponible: string; restanteMs: number }[];
  /** La partida terminó porque alguien salió: gana `ganador` aunque nadie llegó a la meta. */
  cierreAbandono?: { asiento: number; nombre: string; motivo: "abandonada" | "desconectada"; ganador: Equipo };
}

interface PartidaSinRepartir extends Marcador {
  formato?: Format | "triples";
  contexto: Contexto<"sin-repartir">;
  vista: null;
}

interface LanceSimple {
  tipo: "simple";
  duelo: null;
  activos: readonly Asiento[];
}

export interface Partida extends Marcador {
  formato?: Format;
  turnos?: readonly TurnoDeAsiento[];
  contexto: Contexto<FaseRepartida>;
  lance: LanceSimple;
  vista: VistaOnline;
}

export interface PartidaTercetos extends Marcador {
  formato: "triples";
  contexto: Contexto<FaseRepartida>;
  lance: LanceTercetos;
  historialLances: readonly ResumenLance[];
  vista: VistaTercetos;
}

export type PartidaJugador = PartidaSinRepartir | Partida | PartidaTercetos;
type Opcionales<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

type SinRepartirRecibida = Opcionales<PartidaSinRepartir, "contexto">;
type SimpleRecibida = Opcionales<Partida, "contexto" | "lance">;
type TercetosRecibida = Opcionales<PartidaTercetos, "contexto">;
export type RespuestaPartida = SinRepartirRecibida | SimpleRecibida | TercetosRecibida;

function historialAnterior(partida: SimpleRecibida | TercetosRecibida, asiento = partida.vista.asiento): SimpleRecibida | TercetosRecibida {
  const palabras = partida.indicaciones?.map(d => ({ ...d, indiceAccion: anclaPublica(partida.vista.acciones, d.indiceAccion) }));
  const conPalabras = palabras && { indicaciones: palabras };
  if (partida.formato === "triples") {
    return { ...partida, ...conPalabras, vista: sinConsultasAntiguas(partida.vista),
      historialLances: partida.historialLances.map(sinConsultasAntiguas) };
  }
  return { ...partida, ...conPalabras, vista: sinConsultasAntiguas(partida.vista),
    ...(partida.turnos && { turnos: turnosParaPresentar(partida.turnos, asiento) }) };
}

/** Conservar el formato de un recibo idempotente y volver a limitar los gestos a su audiencia. */
export function historialDeRecibo(partida: RespuestaPartida, asiento: Asiento): RespuestaPartida {
  if (!partida.vista) return partida;
  if (!partida.accionesPublicas) return historialAnterior(partida, asiento);
  if (partida.formato === "triples" || !partida.turnos) return partida;
  return { ...partida, turnos: turnosParaPresentar(partida.turnos, asiento, "filtrados") };
}

function posicionesDeReporte(partida: SimpleRecibida | TercetosRecibida) {
  const anteriores = partida.formato === "triples"
    ? partida.historialLances.filter(l => l.duelo !== partida.lance.duelo).flatMap(l => l.acciones) : [];
  const acciones = [...anteriores, ...partida.vista.acciones];
  if (!acciones.some(a => a.tipo === "paso-flor")) return {};
  const posiciones = [0];
  acciones.forEach((a, i) => { if (a.tipo !== "paso-flor") posiciones.push(i + 1); });
  posiciones[posiciones.length - 1] = acciones.length;
  return { posicionesDeReporte: posiciones };
}

/** También lee recibos anteriores usando exclusivamente la proyección del asiento en esa versión. */
export function normalizarPartida(partida: SinRepartirRecibida): PartidaSinRepartir;
export function normalizarPartida(partida: SimpleRecibida): Partida;
export function normalizarPartida(partida: TercetosRecibida): PartidaTercetos;
export function normalizarPartida(partida: RespuestaPartida): PartidaJugador;
export function normalizarPartida(entrada: RespuestaPartida): PartidaJugador {
  if (entrada.vista === null) {
    return { ...entrada, contexto: entrada.contexto ?? { versionVista: 1, fase: "sin-repartir" } };
  }
  const partida = entrada.accionesPublicas ? entrada : { ...historialAnterior(entrada), ...posicionesDeReporte(entrada) };
  const contexto: Contexto<FaseRepartida> = partida.contexto ?? {
    versionVista: 1,
    fase: partida.ganadorPartida != null ? "chico-terminado" : partida.vista.resultado ? "reparto-cerrado" : "en-juego",
  };
  if (partida.formato === "triples") return { ...partida, contexto };
  const lance: LanceSimple = partida.lance ?? {
    tipo: "simple", duelo: null, activos: partida.vista.equipoPorAsiento.map((_, i) => i as Asiento),
  };
  return { ...partida, contexto, lance };
}
