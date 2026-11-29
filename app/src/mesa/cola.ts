import type { Partida, PartidaTercetos } from "@eltruco/cliente/cliente.ts";
import { canto } from "@eltruco/cliente/cantos.ts";
import { recorridoContinuo, tieneLosDuelosAnteriores } from "@eltruco/cliente/recorrido-tercetos.ts";
import { repartoDelAsiento } from "@eltruco/cliente/presentacion-tercetos.ts";
import { continuaLance } from "@eltruco/cliente/pasos-de-lance.ts";
import { entreCartas, vueltaCompleta, type Paso, type PasosNuevos } from "@eltruco/cliente/secuencia-de-mesa.ts";
import { vozDeIndicacion, type Nombre } from "@eltruco/cliente/textos.ts";
import { vocesEnAccion, type Voz } from "@eltruco/cliente/voces.ts";
import type { CardId } from "@eltruco/motor/cartas.ts";
import { textoDeIndicacion, type FrasePie } from "@eltruco/motor/senas-pie.ts";
import { ganadorDelChicoObservado, repartoDelVisor, type ObservadaVersionada } from "./modelo.ts";
import { duracionDelReparto } from "./movimiento.ts";

export const entreCartasLiviano = 250;
export const vueltaCompletaLiviana = 1200;

type Versionada = EntradaDeMesa | undefined;

export interface Cola<T> {
  recibida: T;
  reconexion: number;
  /** Cambia cuando la posición debe reemplazarse en silencio. */
  base: number;
  /** Identifica el paso activo aunque una lectura equivalente actualice sus datos. */
  turno: number;
  pasos: Paso<T>[];
  /** El paso con `antesDelResultado` cuyo naipe ya está en el paño: muestra su `partida`. */
  cargado: Paso<T> | null;
}

export function colaInicial<T extends Versionada>(actual: T, presencio: boolean, reconexion: number,
    pasosNuevos: PasosNuevos<T>): Cola<T> {
  return { recibida: actual, reconexion, base: 0, turno: 0, pasos: pasosNuevos(undefined, actual, presencio), cargado: null };
}

/**
 * Devuelve la misma cola si no llegó nada nuevo, así el gancho puede compararla por identidad.
 * Una lectura nueva de la misma versión (por ejemplo, otro `pie`) reemplaza a la recibida
 * también en los pasos que la mostraban al día.
 */
export function recibir<T extends Versionada>(c: Cola<T>, actual: T, presencio: boolean, reconexion: number,
    pasosNuevos: PasosNuevos<T>): Cola<T> {
  if (actual === c.recibida && reconexion === c.reconexion) return c;
  const lectura = c.recibida && actual ? compararLecturas(c.recibida, actual) : undefined;
  if (reconexion !== c.reconexion || (c.recibida && (!actual || lectura === "salto"))) {
    return { recibida: actual, reconexion, base: c.base + 1, turno: c.turno + 1, pasos: [], cargado: null };
  }
  if (lectura === "anterior") return c;
  if (actual && c.recibida && mismaPosicion(c.recibida, actual)) {
    let cargado = c.cargado;
    const pasos = c.pasos.map(p => {
      if (p.partida !== c.recibida) return p;
      const alDia = { ...p, partida: actual };
      if (p === c.cargado) cargado = alDia;
      return alDia;
    });
    return { ...c, recibida: actual, pasos, cargado };
  }
  const pasos = pasosNuevos(c.recibida, actual, presencio, c.pasos);
  const turno = pasos[0] === c.pasos[0] ? c.turno : c.turno + 1;
  return { recibida: actual, reconexion, base: c.base, turno, pasos, cargado: pasos[0] === c.cargado ? c.cargado : null };
}

export function avanzar<T>(c: Cola<T>): Cola<T> {
  const paso = c.pasos[0];
  if (!paso) return c;
  if (paso.antesDelResultado && c.cargado !== paso) return { ...c, cargado: paso };
  return { ...c, turno: c.turno + 1, pasos: c.pasos.slice(1), cargado: null };
}

export function enPantalla<T>(c: Cola<T>): { partida: T; presentando: boolean; cierrePresentado?: true; voz?: Voz } {
  const paso = c.pasos[0];
  const presentando = Boolean(paso && (paso.partida !== c.recibida || paso.antesDelResultado));
  const pantalla = paso?.antesDelResultado && paso !== c.cargado ? paso.antesDelResultado : paso?.partida;
  return { partida: presentando && pantalla !== undefined ? pantalla : c.recibida, presentando, ...(paso?.cierre && { cierrePresentado: paso.cierre }), voz: paso?.voz };
}

export function duracion(paso: Pick<Paso<unknown>, "espera">, liviano: boolean): number {
  if (!liviano) return paso.espera;
  if (paso.espera === entreCartas) return entreCartasLiviano;
  if (paso.espera === vueltaCompleta) return vueltaCompletaLiviana;
  return paso.espera;
}

/** Lo que tarda el reparto que anuncian `eventos`, o 0 si no hay. La cola no avanza mientras tanto. */
export function esperaDelReparto(eventos: readonly Evento[], partida: EntradaDeMesa | undefined, liviano: boolean): number {
  if (!partida || !eventos.some(e => e.tipo === "reparto")) return 0;
  return duracionDelReparto(liviano, paraEventos(partida).vista.equipoPorAsiento.length);
}

/** Cuánto queda en pantalla `paso`: su espera más lo que falte del reparto que termina en `repartoHasta`. */
export function esperaDelPaso(paso: Pick<Paso<unknown>, "espera">, liviano: boolean, repartoHasta: number, ahora: number): number {
  return duracion(paso, liviano) + Math.max(0, repartoHasta - ahora);
}

export type Evento =
  | { tipo: "reparto"; dador: number }
  | { tipo: "carta"; asiento: number; carta: CardId; propia: boolean }
  | { tipo: "canto"; asiento: number; texto: string; paraMi: boolean }
  | { tipo: "frase"; emisor: number; destinatario: number; pie: FrasePie; texto: string; paraMi: boolean }
  | { tipo: "vuelta"; ganador: number | null; nuestra: boolean }
  | { tipo: "cobro"; equipo: number; tantos: number; nuestro: boolean }
  | { tipo: "chico"; nuestro: boolean; espectador?: true };

export type EntradaDeMesa = Partida | PartidaTercetos | ObservadaVersionada;

/** Sólo los hechos que se pueden anunciar a la mesa. Mirar carece de asiento propio. */
interface Mostrada {
  manoNumero: number;
  lance: Pick<Partida["lance"] | PartidaTercetos["lance"], "tipo" | "duelo">;
  vista: Pick<Partida["vista"], "dador" | "acciones" | "vueltas" | "cobros" | "indiceCobroLateral" | "resultado">
    & { equipoPorAsiento: readonly number[] };
  indicaciones?: Partida["indicaciones"];
  ganadorPartida: number | null;
}

function paraEventos(partida: EntradaDeMesa): Mostrada {
  if (!("mesa" in partida)) return partida;
  const { mesa } = partida;
  const { dador, acciones, vueltas, cobros, indicaciones, resultado, indiceCobroLateral } = mesa.tablero;
  return {
    manoNumero: mesa.manoNumero,
    lance: mesa.formato === "triples" ? mesa.lance : { tipo: "simple", duelo: null },
    vista: { dador, acciones, vueltas, cobros, resultado, indiceCobroLateral, equipoPorAsiento: mesa.asientos.map(a => a.equipo) },
    indicaciones,
    ganadorPartida: ganadorDelChicoObservado(mesa),
  };
}

function repartoDe(p: EntradaDeMesa) {
  if ("mesa" in p) return p.mesa.formato === "triples" ? repartoDelVisor(p.mesa) : undefined;
  return p.formato === "triples" ? repartoDelAsiento(p) : undefined;
}

/** Compara las lecturas autorizadas, antes de construir o consumir los pasos intermedios. */
function compararLecturas(anterior: EntradaDeMesa, actual: EntradaDeMesa): "continua" | "anterior" | "salto" {
  if (("mesa" in anterior) !== ("mesa" in actual)) return "salto";
  if ("mesa" in anterior && "mesa" in actual && (anterior.mesa.id !== actual.mesa.id
      || (actual.mesa.estado === "interrumpida" && anterior.mesa.estado !== "interrumpida"))) return "salto";
  const a = paraEventos(anterior);
  const b = paraEventos(actual);
  const repartoA = repartoDe(anterior), repartoB = repartoDe(actual);
  if (!!repartoA !== !!repartoB) return "salto";
  if (a.manoNumero !== b.manoNumero) {
    return b.manoNumero === a.manoNumero + 1 && a.vista.resultado != null && a.ganadorPartida == null
      && (!repartoB || tieneLosDuelosAnteriores(repartoB)) ? "continua" : "salto";
  }
  if (repartoA && repartoB && !recorridoContinuo(repartoA, repartoB)) return "salto";
  const previo = { ...a.vista, indicaciones: a.indicaciones };
  if (a.lance.tipo === b.lance.tipo && a.lance.duelo === b.lance.duelo) {
    if (!continuaLance(previo, { ...b.vista, indicaciones: b.indicaciones })) return "salto";
    const mismoCursor = a.vista.acciones.length === b.vista.acciones.length
      && (a.indicaciones?.length ?? 0) === (b.indicaciones?.length ?? 0);
    if (!mismoCursor) return "continua";
    // Un pase de flor privado o un abandono pueden confirmar el cobro o el cierre sin sumar
    // una acción pública. La instantánea previa no puede deshacer esa confirmación.
    const chicoPrevio = "mesa" in anterior ? anterior.mesa.estado === "terminada" : a.ganadorPartida != null;
    const chicoActual = "mesa" in actual ? actual.mesa.estado === "terminada" : b.ganadorPartida != null;
    const nuevoCierre = (chicoActual && !chicoPrevio) || (b.vista.resultado != null && a.vista.resultado == null);
    const perdioConfirmacion = b.vista.cobros.length < a.vista.cobros.length
      || (a.vista.resultado != null && b.vista.resultado == null) || (chicoPrevio && !chicoActual);
    if (perdioConfirmacion && !nuevoCierre
        && cobrosNuevos(a.vista.cobros, b.vista.cobros).length === 0) return "anterior";
    return "continua";
  }
  return repartoA && repartoB ? "continua" : "salto";
}

function mismaPosicion(anterior: EntradaDeMesa, actual: EntradaDeMesa) {
  if (anterior.version !== actual.version || anterior.manoNumero !== actual.manoNumero
      || anterior.indicaciones?.length !== actual.indicaciones?.length) return false;
  if ("mesa" in anterior && "mesa" in actual) {
    const a = anterior.mesa, b = actual.mesa;
    return (a.formato !== "triples" || b.formato === "triples" && a.lance.duelo === b.lance.duelo)
      && a.estado === b.estado && a.puntos[0] === b.puntos[0] && a.puntos[1] === b.puntos[1]
      && a.tablero.cobros.length === b.tablero.cobros.length && !!a.tablero.resultado === !!b.tablero.resultado;
  }
  return !("mesa" in anterior) && !("mesa" in actual) && anterior.ganadorPartida === actual.ganadorPartida;
}

// Solo estos cantos esperan una respuesta de quien los recibe.
const piden = ["truco", "retruco", "vale-cuatro", "envido", "real-envido", "falta-envido",
  "flor", "con-flor-envido", "contraflor-al-resto"] as const;
const pidenRespuesta = new Set<string>(piden.map(t => canto[t]));

function equipoDe(p: Mostrada, asiento: number | null): number | null {
  return asiento == null ? null : p.vista.equipoPorAsiento[asiento] ?? null;
}

function esPropia(voz: Voz, miAsiento: number | null) {
  return voz.indice === 0 && voz.asiento === miAsiento;
}

export function cantoDeVoz(partida: Mostrada, voz: Voz, miAsiento: number | null): Evento {
  const mio = equipoDe(partida, miAsiento);
  const paraMi = mio != null && voz.indice === 0 && pidenRespuesta.has(voz.texto)
    && equipoDe(partida, voz.asiento) !== mio;
  return { tipo: "canto", asiento: voz.asiento, texto: voz.texto, paraMi };
}

// En tercetos cada duelo del pico a pico trae sus propias acciones. No se compara el largo
// de `historialLances`: el paso que cierra un duelo ya lo archiva y todavía muestra sus acciones.
function mismoLance(antes: Mostrada, despues: Mostrada) {
  return antes.manoNumero === despues.manoNumero && antes.lance.tipo === despues.lance.tipo
    && antes.lance.duelo === despues.lance.duelo && antes.vista.acciones.length <= despues.vista.acciones.length;
}

// El cobro del truco puede cambiar la posición de los demás cobros al terminar la mano.
function cobrosNuevos(antes: Mostrada["vista"]["cobros"], despues: Mostrada["vista"]["cobros"]) {
  const vistos = [...antes];
  return despues.filter(c => {
    const i = vistos.findIndex(v => v.motivo === c.motivo && v.equipo === c.equipo && v.tantos === c.tantos);
    if (i < 0) return true;
    vistos.splice(i, 1);
    return false;
  });
}

/**
 * Compara dos estados mostrados. En otra mano o en otro duelo todo lo de después es nuevo.
 * Los cantos propios no suenan: el jugador ya los tocó (sí sus tantos, que declara el árbitro).
 */
export function eventosEntre(antes: Mostrada | undefined, despues: Mostrada, miAsiento: number | null,
    nombre?: Nombre): Evento[] {
  if (!antes) return [];
  const eventos: Evento[] = [];
  const mio = equipoDe(despues, miAsiento);
  const vista = despues.vista;
  const otraMano = antes.manoNumero !== despues.manoNumero;
  if (otraMano) eventos.push({ tipo: "reparto", dador: vista.dador });

  const base = mismoLance(antes, despues) ? antes.vista : { acciones: [], vueltas: [], cobros: [] };

  for (let i = base.acciones.length; i < vista.acciones.length; i++) {
    const accion = vista.acciones[i];
    if (accion.tipo === "carta") {
      eventos.push({ tipo: "carta", asiento: accion.asiento, carta: accion.carta,
        propia: miAsiento != null && accion.asiento === miAsiento });
    } else {
      for (const voz of vocesEnAccion(vista, i)) {
        if (!esPropia(voz, miAsiento)) eventos.push(cantoDeVoz(despues, voz, miAsiento));
      }
    }
  }

  const dichas = otraMano ? 0 : antes.indicaciones?.length ?? 0;
  for (const d of despues.indicaciones?.slice(dichas) ?? []) {
    eventos.push({ tipo: "frase", emisor: d.emisor, destinatario: d.destinatario, pie: d.frase,
      texto: nombre ? vozDeIndicacion(d, nombre) : textoDeIndicacion(d),
      paraMi: miAsiento != null && d.destinatario === miAsiento });
  }

  for (const v of vista.vueltas.slice(base.vueltas.length)) {
    const ganada = v.resultado.tipo === "ganada" ? v.resultado : null;
    eventos.push({ tipo: "vuelta", ganador: ganada?.asiento ?? null, nuestra: mio != null && ganada?.equipo === mio });
  }

  for (const c of cobrosNuevos(base.cobros, vista.cobros)) {
    eventos.push({ tipo: "cobro", equipo: c.equipo, tantos: c.tantos, nuestro: mio != null && c.equipo === mio });
  }

  if (antes.ganadorPartida == null && despues.ganadorPartida != null) {
    eventos.push({ tipo: "chico", nuestro: mio != null && despues.ganadorPartida === mio,
      ...(miAsiento == null && { espectador: true as const }) });
  }
  return eventos;
}

interface EnPantalla {
  partida: EntradaDeMesa | undefined;
  voz?: Voz;
}

// Sin un paso que lo presente, una jugada ajena nueva o un cambio de duelo es un salto al presente.
function salto(antes: Mostrada, despues: Mostrada, miAsiento: number | null) {
  if (!mismoLance(antes, despues)) return true;
  return despues.vista.acciones.slice(antes.vista.acciones.length)
    .some(a => a.tipo === "carta" || a.asiento !== miAsiento);
}

/**
 * Lo que se anuncia la primera vez que la pantalla muestra una partida. Si la espera de la mesa
 * se vio en la sala (`presencio`), su primera mano se reparte a la vista; si no, aparece repartida.
 */
export function eventosAlAbrir(partida: EntradaDeMesa | undefined, presencio: boolean): Evento[] {
  if (!presencio || !partida || partida.manoNumero !== 1) return [];
  return [{ tipo: "reparto", dador: paraEventos(partida).vista.dador }];
}

/**
 * Los eventos de un cambio de pantalla. `porPaso` dice si la pantalla nueva la pone un paso
 * de la cola. Un salto sin paso (mano perdida, reparto no presenciado) no anima el pasado:
 * solo avisa el reparto y el chico terminado.
 */
export function eventosEnPantalla(previo: EnPantalla, actual: EnPantalla, porPaso: boolean,
    miAsiento: number | null, nombre?: Nombre): Evento[] {
  const { partida, voz } = actual;
  if (!partida || !previo.partida) return [];
  if (previo.partida === partida && previo.voz === voz) return [];
  if (!porPaso && compararLecturas(previo.partida, partida) !== "continua") return [];
  const antes = paraEventos(previo.partida);
  const despues = paraEventos(partida);
  let eventos = eventosEntre(antes, despues, miAsiento, nombre);
  if (!porPaso && salto(antes, despues, miAsiento)) {
    return eventos.filter(e => e.tipo === "reparto" || e.tipo === "chico");
  }
  if (voz) {
    // Las voces de una misma acción tienen un paso cada una: suena la que está en pantalla.
    const donde = eventos.findIndex(e => e.tipo !== "reparto" && e.tipo !== "carta");
    eventos = eventos.filter(e => e.tipo !== "canto");
    if (voz !== previo.voz) eventos.splice(donde < 0 ? eventos.length : donde, 0, cantoDeVoz(despues, voz, miAsiento));
  }
  return eventos;
}
