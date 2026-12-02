import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool, PoolClient } from "pg";
import { consecuenciaDeAbandono, consecuenciaDesactualizada } from "@eltruco/cliente/abandono.ts";
import { historialDeRecibo, normalizarPartida, type PartidaJugador } from "@eltruco/motor/partida-jugador.ts";
import type { Asiento } from "@eltruco/motor/reparto.ts";
import {
  iniciarOnline, marcadorOnline, repartirOnline, versionReglasOnline, vistaOnline,
} from "@eltruco/motor/mesa-online.ts";
import { crearIndicacionPie, pieQueResponde, textoFrasePie, versionSenasPie } from "@eltruco/motor/senas-pie.ts";
import { confirmarJugadaPieDB, continuarAlPie, destinosAtendidos, guardarPalabraPie, pieEsperado, programarBotPie, vistaPiePrivada } from "./partidas-pie.ts";
import { aDecidir } from "@eltruco/motor/cantos-online.ts";
import { turnosParaPresentar } from "@eltruco/motor/historial-publico.ts";
import { indicacionesParaPresentar, vistaParaPresentar } from "./tablero-espectador.ts";
import { jugadorDeSesion } from "./auth.ts";
import { origenValido } from "./sesion.ts";
import { ErrorPeticion, leerJson, responderJson } from "./http.ts";
import { exigirSinSalida, formatoMesa, leerMesa, textoDeSalida, verificarPerfil, type FormatoMesa, type VistaMesa } from "./mesas.ts";
import { confirmar, guardarAcciones, jugarComputadoras, leerAccion, prepararTurno, restaurar,
  type Confirmada, type ManoPublicable } from "./turnos.ts";
import {
  confirmarTurnoTercetosDB, proyectarTercetos, registrarPendienteTercetos,
  repartirTercetosDB, restaurarTercetosDB, type RegistroTercetos,
} from "./partidas-tercetos.ts";
import { incumbent } from "../training/seat/index.ts";
import { programarTurno } from "./bot-pendiente.ts";
import { seatsFor, signalVersionFor, type Format } from "../training/contracts/index.ts";
import { decisionReplay, guardarDecisionesReplayDB, guardarSalidaReplayDB, iniciarReplayDB, type DecisionReplay } from "./replay-db.ts";
import type { Motivo } from "./replay-chico.ts";
import { asientosQueTraban, efectoDeSalida, type Efecto } from "./abandono.ts";
import { crearEsperas } from "./esperas.ts";
import { retirarSinReparto } from "./retiro.ts";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const rutaPartida = /^\/api\/mesas\/([^/]+)\/(partida|acciones|siguiente|indicaciones|abandonar|reemplazar)$/;
export const esRutaPartida = (path: string) => rutaPartida.test(path);
type Operacion = "acciones" | "siguiente" | "indicaciones";
type Tanteador = [number, number];

interface Comando {
  id: string;
  version: number;
  operacion: Operacion;
  accion?: Confirmada;
  indicacion?: { destinatario: number; frase: string; vuelta: number; carta?: string };
}

/** Los clientes anteriores envían {} o un POST sin cuerpo. */
async function leerConfirmacionAbandono(req: IncomingMessage, jugador: string): Promise<string | undefined> {
  if (!req.headers["transfer-encoding"] && Number(req.headers["content-length"] ?? 0) === 0) return;
  const datos = await leerJson(req);
  const campos = Object.keys(datos);
  if (!campos.length) return;
  if (typeof datos.consecuenciaAbandono !== "string" || campos.some(k => k !== "consecuenciaAbandono" && k !== "jugadorId")) {
    throw new ErrorPeticion(400, "Se esperaba la consecuencia confirmada.");
  }
  if (datos.jugadorId !== undefined && datos.jugadorId !== jugador) throw new ErrorPeticion(401, "Cambió la sesión del jugador.");
  return datos.consecuenciaAbandono;
}

function validar(operacion: Operacion, datos: Record<string, unknown>, asiento: Asiento, formato: FormatoMesa, alPie: boolean): Comando {
  if (typeof datos.id !== "string" || !uuid.test(datos.id) || typeof datos.version !== "number"
      || !Number.isSafeInteger(datos.version) || datos.version < 0) {
    throw new ErrorPeticion(400, "El comando requiere un identificador y una versión válidos.");
  }
  const comando: Comando = { id: datos.id.toLowerCase(), version: datos.version, operacion };
  if (operacion === "indicaciones") {
    const dato = datos.indicacion;
    if (!alPie || Object.keys(datos).length !== 3 || !dato || typeof dato !== "object" || Array.isArray(dato)
      || Object.keys(dato).length !== ("carta" in dato ? 4 : 3)
      || ("carta" in dato && (typeof dato.carta !== "string" || dato.frase !== "juga"))
      || !("destinatario" in dato) || typeof dato.destinatario !== "number" || !Number.isInteger(dato.destinatario)
      || !("vuelta" in dato) || typeof dato.vuelta !== "number" || !Number.isInteger(dato.vuelta)
      || !("frase" in dato) || typeof dato.frase !== "string" || (dato.frase !== "sin-indicacion" && !Object.hasOwn(textoFrasePie, dato.frase))) {
      throw new ErrorPeticion(400, "Se esperaba una indicación del pie para un compañero de esta vuelta.");
    }
    comando.indicacion = { destinatario: dato.destinatario, frase: dato.frase, vuelta: dato.vuelta,
      ...("carta" in dato && typeof dato.carta === "string" && { carta: dato.carta }) };
    return comando;
  }
  if (operacion === "siguiente") {
    if (datos.accion !== undefined) throw new ErrorPeticion(400, "El reparto no lleva una acción.");
    return comando;
  }
  comando.accion = leerAccion(datos.accion, asiento, formato, alPie);
  return comando;
}

function ganador(puntos: Tanteador, meta: number) {
  if (puntos[0] >= meta) return 0;
  if (puntos[1] >= meta) return 1;
  return null;
}

function vista(mano: ManoPublicable, formato: FormatoMesa, numero: number, version: number, asiento: Asiento, esperan: readonly number[]) {
  const pie = mano.indicaciones && { versionSenas: versionSenasPie, indicaciones: indicacionesParaPresentar(mano.estado, mano.indicaciones, asiento),
    pie: vistaPiePrivada(mano, asiento, esperan) };
  // Mientras el pie de la computadora responde el envido, el compañero humano no tiene respuesta que elegir.
  const callar = <V extends { legales: readonly unknown[] }>(v: V): V => pie?.pie?.responde === undefined ? v : { ...v, legales: [] };
  if (formato === "triples") {
    const partida = proyectarTercetos(mano.estado, numero, version, asiento);
    return { ...partida, ...pie, vista: callar(partida.vista) };
  }
  const puntos = marcadorOnline(mano.estado);
  const { meta } = mano.estado;
  const versionSenas = signalVersionFor(formato);
  return normalizarPartida({ accionesPublicas: true, version, formato, manoNumero: numero, puntos, meta, ganadorPartida: ganador(puntos, meta),
    ...pie, ...(!pie && versionSenas && {versionSenas, turnos: turnosParaPresentar(mano.turnos, asiento, mano.estado.mano.reparto.respondenSinFlor)}),
    vista: callar(vistaParaPresentar(mano.estado, vistaOnline(mano.estado, asiento))) });
}

type CierreAbandono = NonNullable<PartidaJugador["cierreAbandono"]>;

/** El cierre por abandono del chico, con quien salió; `undefined` si la partida no se cerró así. */
async function leerCierreAbandono(db: PoolClient, mesa: string): Promise<CierreAbandono | undefined> {
  const { rows: [cierre] } = await db.query<CierreAbandono>(`
    SELECT (s.evento->>'asiento')::integer AS asiento, COALESCE(j.nombre, 'Jugador ' || (a.asiento + 1)) AS nombre,
           s.evento->>'motivo' AS motivo, (c.evento->>'ganador')::integer AS ganador
      FROM juego.eventos_chico c
      JOIN juego.eventos_chico s ON s.mesa = c.mesa AND s.secuencia = c.secuencia - 1
      JOIN juego.asientos a ON a.mesa = c.mesa AND a.asiento = (s.evento->>'asiento')::integer
      LEFT JOIN juego.jugadores j ON j.id = a.jugador
     WHERE c.mesa = $1 AND c.evento->>'tipo' = 'cierre' AND c.evento->>'estado' = 'abandonado'`, [mesa]);
  return cierre;
}

/** La vista de una partida cerrada por abandono: gana el equipo del cierre y nadie tiene jugadas. */
function cerrada(partida: PartidaJugador, cierre: CierreAbandono): PartidaJugador {
  if (!partida.vista) throw new Error("Un cierre por abandono requiere una mano repartida.");
  return { ...partida, ganadorPartida: cierre.ganador, cierreAbandono: cierre,
    contexto: { versionVista: 1, fase: "chico-terminado" }, vista: { ...partida.vista, legales: [] } } as PartidaJugador;
}

/** Humanos para las reglas y el replay, incluidos los asientos cedidos. */
function asientosHumanos(mesa: VistaMesa) {
  return mesa.asientos.filter(a => a.tipo === "humano" || a.cedido).map(a => a.asiento);
}

/** Asientos que esperan a una persona: los cedidos los juega la computadora. */
function asientosQueEsperan(mesa: VistaMesa) {
  return mesa.asientos.filter(a => a.tipo === "humano").map(a => a.asiento);
}

function jugarBotsConReplay(mano: ManoPublicable, formato: Format, humanos: readonly number[], decisiones: DecisionReplay[],
    esperan: readonly number[] = humanos) {
  return jugarComputadoras(mano, formato, humanos, false, (paso, propuesta, correccion) => decisiones.push(decisionReplay(paso, propuesta, undefined, correccion)), esperan);
}

async function repartir(db: PoolClient, mesa: string, formato: FormatoMesa, { humanos, esperan }: { humanos: number[]; esperan: number[] }, numero: number,
    version: number, puntos: Tanteador, meta: number, dador?: number, diferida = false, politicaPie?: string) {
  const alPie = politicaPie !== undefined;
  const cantidad = formato === "triples" ? 6 : seatsFor(formato);
  const computadoras = Array.from({ length: cantidad }, (_, i) => i as Asiento).filter(i => !humanos.includes(i));
  const reparto = repartirOnline(cantidad, dador, computadoras);
  if (formato === "triples") {
    const estado = await repartirTercetosDB(db, mesa, numero, version, puntos, meta, humanos, reparto, alPie);
    await iniciarReplayDB(db, mesa, formato, humanos, estado, numero);
    const mano = { estado, turnos: [], politicaPie };
    return alPie ? continuarAlPie(db, mesa, numero, mano, esperan, []) : mano;
  }
  const inicial = { estado: iniciarOnline(reparto, puntos, meta), turnos: [], politicaPie };
  const decisiones: DecisionReplay[] = [];
  const mano = (diferida || alPie) ? inicial : jugarBotsConReplay(inicial, formato, humanos, decisiones, esperan);
  await db.query(`INSERT INTO juego.manos (mesa, numero, version, version_reglas, reparto, puntos_inicio, acciones, version_senas)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [mesa, numero, version, versionReglasOnline, reparto, puntos,
    JSON.stringify(guardarAcciones(mano)), alPie ? versionSenasPie : signalVersionFor(formato)]);
  await iniciarReplayDB(db, mesa, formato, humanos, inicial.estado, numero);
  await guardarDecisionesReplayDB(db, mesa, decisiones, meta);
  if (alPie) return continuarAlPie(db, mesa, numero, mano, esperan, []);
  if (diferida) await programarTurno(db, mesa, mano, humanos);
  return mano;
}

async function ultimaMano(db: PoolClient, id: string) {
  const {rows: [fila]} = await db.query<RegistroTercetos>("SELECT * FROM juego.manos WHERE mesa=$1 ORDER BY numero DESC LIMIT 1", [id]);
  return fila;
}

export function recuperarMano(fila: RegistroTercetos, formato: FormatoMesa, meta: number, humanos: readonly number[]): ManoPublicable {
  if (formato === "triples") {
    const estado = restaurarTercetosDB(fila);
    if (estado.meta !== meta) throw new Error("La meta del reparto difiere de la pactada.");
    return { estado, turnos: [], ...(fila.version_senas === versionSenasPie && { indicaciones: fila.indicaciones ?? [], pasesPie: fila.pases_pie ?? [] }) };
  }
  return restaurar(fila, formato, meta, humanos);
}

export type MesaComputadoras = Pick<VistaMesa, "id" | "modo" | "meta" | "politica"> & {
  version_senas: string | null; perfil_tercetos: string | null;
};

/** La mesa está bloqueada por el llamador. Devuelve si el chico llegó a la meta. */
export async function avanzarManoComputadoras(db: PoolClient, mesa: MesaComputadoras) {
  verificarPerfil(mesa.modo, mesa.perfil_tercetos);
  const formato = formatoMesa(mesa.modo, mesa.version_senas);
  const asientos = await db.query(`SELECT asiento FROM juego.asientos WHERE mesa=$1 AND computadora ORDER BY asiento`, [mesa.id]);
  const capacidad = formato === "triples" ? 6 : seatsFor(formato);
  if (asientos.rows.length !== capacidad || asientos.rows.some((a, i) => a.asiento !== i)) {
    throw new Error("El ensayo requiere un asiento de computadora por posición.");
  }
  const fila = await ultimaMano(db, mesa.id);
  const previo = fila && recuperarMano(fila, formato, mesa.meta, []);
  const puntos: Tanteador = previo ? marcadorOnline(previo.estado) : [0, 0];
  if (previo && !previo.estado.resultado) {
    if (formato === "triples") await registrarPendienteTercetos(db, mesa.id, previo.estado, []);
    else await programarTurno(db, mesa.id, previo, []);
    return false;
  }
  let final = ganador(puntos, mesa.meta) !== null;
  if (!final) {
    const dador = fila ? (fila.reparto.dador + 1) % capacidad : undefined;
    const mano = await repartir(db, mesa.id, formato, { humanos: [], esperan: [] }, (fila?.numero ?? 0) + 1,
      (fila?.version ?? 0) + 1, puntos, mesa.meta, dador, true, mesa.version_senas === versionSenasPie ? mesa.politica : undefined);
    final = ganador(marcadorOnline(mano.estado), mesa.meta) !== null;
  }
  return final;
}

/** Un único paso de una mesa de laboratorio. El servidor reanuda los ensayos reservados en PostgreSQL. */
export async function avanzarEnsayo(pool: Pool) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const {rows: [mesa]} = await db.query<MesaComputadoras>(`SELECT id, modo, meta, politica, version_senas, perfil_tercetos FROM juego.mesas
      WHERE solo_computadoras AND cupo_exhibicion IS NULL AND NOT ensayo_terminado
      AND NOT EXISTS (SELECT 1 FROM juego.turnos_bot t WHERE t.mesa=juego.mesas.id) ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1`);
    if (mesa) {
      if (await avanzarManoComputadoras(db, mesa)) await db.query("UPDATE juego.mesas SET ensayo_terminado=true WHERE id=$1", [mesa.id]);
    }
    await db.query("COMMIT");
    return Boolean(mesa);
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

/**
 * La mesa está bloqueada por el llamador. Después de ceder un asiento, juega o programa el turno
 * si ahora corresponde a la computadora, igual que después de una jugada humana.
 */
export async function reanudarComputadoras(db: PoolClient, id: string) {
  const { rows: [registro] } = await db.query<MesaComputadoras & { politica: string }>(
    "SELECT id, modo, meta, version_senas, perfil_tercetos, politica FROM juego.mesas WHERE id=$1", [id]);
  const fila = registro && await ultimaMano(db, id);
  if (!fila) return;
  verificarPerfil(registro.modo, registro.perfil_tercetos);
  const formato = formatoMesa(registro.modo, registro.version_senas);
  const { rows: asientos } = await db.query<{ asiento: number; computadora: boolean; cedido: boolean }>(
    "SELECT asiento, computadora, cedido FROM juego.asientos WHERE mesa=$1", [id]);
  const humanos = asientos.filter(a => !a.computadora).map(a => a.asiento);
  const esperan = asientos.filter(a => !a.computadora && !a.cedido).map(a => a.asiento);
  const mano = recuperarMano(fila, formato, registro.meta, humanos);
  if (registro.version_senas === versionSenasPie) mano.politicaPie = registro.politica;
  if (mano.estado.resultado) return;
  if (registro.version_senas === versionSenasPie) await programarBotPie(db, id, mano, esperan);
  else if (formato === "triples") await registrarPendienteTercetos(db, id, mano.estado, humanos);
  else if (registro.politica !== incumbent.id) await programarTurno(db, id, mano, humanos);
  else {
    const decisiones: DecisionReplay[] = [];
    const nueva = jugarBotsConReplay(mano, formato, humanos, decisiones, esperan);
    if (!decisiones.length) return;
    await db.query("UPDATE juego.manos SET version=version+1, acciones=$3 WHERE mesa=$1 AND numero=$2",
      [id, fila.numero, JSON.stringify(guardarAcciones(nueva))]);
    await guardarDecisionesReplayDB(db, id, decisiones, registro.meta);
  }
}

/**
 * La mesa está bloqueada por el llamador y el chico empezó sin cierre. Registra la salida del asiento y,
 * según quién queda, una computadora lo juega o la partida se cierra a favor del otro equipo.
 */
export async function salirDeMesa(db: PoolClient, mesa: string, asiento: number, motivo: Motivo): Promise<Efecto> {
  const { rows: [registro] } = await db.query<MesaComputadoras>(
    "SELECT id, modo, meta, politica, version_senas, perfil_tercetos FROM juego.mesas WHERE id=$1", [mesa]);
  await db.query("UPDATE juego.asientos SET salida=$3, salida_fecha=now() WHERE mesa=$1 AND asiento=$2", [mesa, asiento, motivo]);
  const { rows: asientos } = await db.query<{ asiento: number; activo: boolean; computadora: boolean }>(`
    SELECT asiento, computadora, NOT computadora AND NOT cedido AND salida IS NULL AS activo
      FROM juego.asientos WHERE mesa=$1`, [mesa]);
  const efecto = efectoDeSalida(registro.modo, asientos, asiento);
  if (efecto.tipo === "ceder") {
    await db.query("UPDATE juego.asientos SET cedido = true WHERE mesa=$1 AND asiento=$2", [mesa, asiento]);
    await guardarSalidaReplayDB(db, mesa, asiento, motivo);
    await reanudarComputadoras(db, mesa);
    return efecto;
  }
  verificarPerfil(registro.modo, registro.perfil_tercetos);
  const fila = await ultimaMano(db, mesa);
  const humanos = asientos.filter(a => !a.computadora).map(a => a.asiento);
  const { estado } = recuperarMano(fila, formatoMesa(registro.modo, registro.version_senas), registro.meta, humanos);
  await guardarSalidaReplayDB(db, mesa, asiento, motivo, { ganador: efecto.ganador, puntos: marcadorOnline(estado) });
  // Una computadora programada no juega después del cierre.
  await db.query("DELETE FROM juego.turnos_bot WHERE mesa=$1", [mesa]);
  return efecto;
}

/**
 * `conectados` da los jugadores con una conexión en vivo a la mesa. Sin él, nadie traba la mesa
 * y las partidas no llevan `esperas`.
 */
export function crearPartidas(pool: Pool, web: URL, alCambiar: (mesaId: string) => void = () => {},
    conectados?: (mesa: string) => ReadonlySet<string>, esperas = crearEsperas()) {
  /** Recalcula quién traba la mesa y desde cuándo. La mesa está bloqueada por el llamador. */
  async function actualizarEsperas(db: PoolClient, mesa: VistaMesa, mano: ManoPublicable) {
    if (!conectados) return;
    const activos = asientosQueEsperan(mesa);
    const { rows } = await db.query<{ asiento: number }>("SELECT asiento FROM juego.asientos WHERE mesa=$1 AND jugador = ANY($2)",
      [mesa.id, [...conectados(mesa.id)]]);
    // Con señas al pie, la computadora al pie responde el envido aunque haya compañeros humanos.
    const respondePie = mesa.versionSenas === versionSenasPie && pieQueResponde(mano.estado, activos) !== undefined;
    const posibles = respondePie ? [] : aDecidir(mano.estado);
    const trabando = asientosQueTraban(posibles, pieEsperado(mano, activos), activos, rows.map(r => r.asiento));
    return esperas.actualizar(mesa.id, trabando).map(({ asiento, desde, disponible, restante }) => ({
      asiento, nombre: mesa.asientos[asiento].nombre ?? `Jugador ${asiento + 1}`,
      desde: new Date(desde).toISOString(), disponible: new Date(disponible).toISOString(), restanteMs: restante }));
  }

  /**
   * La vista de una lectura suma quiénes traban la mesa, y nada si no se espera a nadie. Quien lee no se
   * espera a sí mismo: una lectura antes de abrir la conexión en vivo no le muestra su propio aviso.
   */
  async function conEsperas(db: PoolClient, mesa: VistaMesa, mano: ManoPublicable, partida: PartidaJugador) {
    const lista = (await actualizarEsperas(db, mesa, mano) ?? []).filter(e => e.asiento !== partida.vista?.asiento);
    return lista.length ? { ...partida, esperas: lista } : partida;
  }

  async function resolver(db: PoolClient, id: string, jugador: string, op?: Operacion, datos: Record<string, unknown> = {}) {
    if (!uuid.test(id)) throw new ErrorPeticion(404, "No se encontró tu mesa.");
    // Compartido con la toma de asientos: hay un solo reparto inicial y un único escritor por mesa.
    const lock = await db.query(`SELECT m.id FROM juego.mesas m JOIN juego.asientos a ON a.mesa=m.id
      WHERE m.id=$1 AND a.jugador=$2 FOR UPDATE OF m`, [id, jugador]);
    if (!lock.rowCount) throw new ErrorPeticion(404, "No se encontró tu mesa.");
    const mesa = await leerMesa(db, id, jugador, web);
    if (!mesa) await exigirSinSalida(db, id, jugador);
    if (!mesa) throw new ErrorPeticion(404, "No se encontró tu mesa.");
    if (mesa.cancelada) throw new ErrorPeticion(409, "La mesa se canceló.");
    const asiento = mesa.miAsiento as Asiento;
    const diferida = mesa.politica !== incumbent.id;
    const alPie = mesa.versionSenas === versionSenasPie;
    const politicaPie = alPie ? mesa.politica : undefined;
    const comando = op && validar(op, datos, asiento, mesa.formato, alPie);
    if (!mesa.lista) {
      if (comando) throw new ErrorPeticion(409, "La mesa todavía tiene asientos libres.");
      return { cambio: false, partida: normalizarPartida({ version: 0, formato: mesa.formato, manoNumero: 0,
        puntos: [0, 0], meta: mesa.meta, ganadorPartida: null, vista: null, ...(alPie && { versionSenas: versionSenasPie }) }) };
    }
    if (comando) {
      const { rows: [previo] } = await db.query(`SELECT respuesta, peticion = $4::jsonb AS coincide
        FROM juego.comandos WHERE mesa=$1 AND jugador=$2 AND id=$3`, [id, jugador, comando.id, comando]);
      if (previo) {
        if (!previo.coincide) throw new ErrorPeticion(409, "El identificador corresponde a otro comando.");
        // Un recibo anterior a la privacidad de equipo puede contener señas rivales.
        const respuesta = previo.respuesta;
        const partida = historialDeRecibo(respuesta, asiento);
        return { cambio: false, partida };
      }
    }
    // Un comando ya aplicado conserva su recibo; uno nuevo no se aplica después de un cierre por abandono.
    const cierre = await leerCierreAbandono(db, id);
    if (cierre && comando) throw new ErrorPeticion(409, "La partida ya terminó.");
    const humanos = asientosHumanos(mesa);
    const esperan = asientosQueEsperan(mesa);
    const fila = await ultimaMano(db, id);
    if (!fila) {
      if (comando) throw new ErrorPeticion(409, "Actualizá la mesa para recibir tu mano.");
      const mano = await repartir(db, id, mesa.formato, { humanos, esperan }, 1, 1, [0, 0], mesa.meta, undefined, diferida, politicaPie);
      return { cambio: true, partida: await conEsperas(db, mesa, mano, vista(mano, mesa.formato, 1, 1, asiento, esperan)) };
    }
    if ((fila.version_senas ?? undefined) !== mesa.versionSenas) throw new ErrorPeticion(503, "La mano y la mesa tienen versiones de señas diferentes.");
    const mano = recuperarMano(fila, mesa.formato, mesa.meta, humanos);
    mano.politicaPie = politicaPie;
    const estado = mano.estado;
    if (cierre) {
      esperas.actualizar(mesa.id, []);
      return { cambio: false, partida: cerrada(vista(mano, mesa.formato, fila.numero, fila.version, asiento, humanos), cierre) };
    }
    if (!comando) {
      // Una mano guardada antes de esta regla puede estar esperando la salida humana.
      if (mesa.formato === "duel" && estado.antesDeSalida !== undefined) {
        if (diferida) await programarTurno(db, id, mano, humanos);
        else {
          const decisiones: DecisionReplay[] = [];
          const nueva = jugarBotsConReplay(mano, mesa.formato, humanos, decisiones, esperan);
          await db.query("UPDATE juego.manos SET version=version+1, acciones=$3 WHERE mesa=$1 AND numero=$2",
            [id, fila.numero, JSON.stringify(guardarAcciones(nueva))]);
          await guardarDecisionesReplayDB(db, id, decisiones, mesa.meta);
          return { cambio: true, partida: await conEsperas(db, mesa, nueva, vista(nueva, mesa.formato, fila.numero, fila.version + 1, asiento, esperan)) };
        }
      }
      return { cambio: false, partida: await conEsperas(db, mesa, mano, vista(mano, mesa.formato, fila.numero, fila.version, asiento, esperan)) };
    }
    // Hablar no depende de cartas o cantos simultáneos de otros asientos. La versión
    // de apertura y la vuelta impiden que una petición vieja se aplique a otro reparto.
    const pase = comando.indicacion?.frase === "sin-indicacion";
    const desde = comando.operacion === "indicaciones" && !pase ? fila.version - fila.acciones.length : fila.version;
    if (comando.version < desde || comando.version > fila.version) throw new ErrorPeticion(409, "La mesa cambió. Actualizá la partida.");
    const version = fila.version + 1;
    let partida;
    if (comando.operacion === "indicaciones") {
      const { destinatario, frase, vuelta, carta } = comando.indicacion!;
      if (pase) {
        const pie = vistaPiePrivada(mano, asiento, esperan);
        if (pie?.esperando === undefined || pie.esperando !== destinatario || pie.vuelta !== vuelta) {
          throw new ErrorPeticion(409, "El compañero no está esperando tu indicación en esta vuelta.");
        }
        const permiso = { vuelta, destinatario: pie.esperando };
        await db.query("UPDATE juego.manos SET pases_pie=pases_pie || $3::jsonb WHERE mesa=$1 AND numero=$2",
          [id, fila.numero, JSON.stringify([permiso])]);
        mano.pasesPie = [...(mano.pasesPie ?? []), permiso];
      } else {
        const palabra = crearIndicacionPie(estado, asiento, destinatario, frase, vuelta, destinosAtendidos(mano), carta);
        if (!palabra) {
          const enVuelta = estado.mano.vueltas[vuelta - 1] ?? (vuelta === estado.mano.vueltas.length + 1 ? estado.mano.vueltaActual : null);
          if (enVuelta?.jugadas.some(j => j.asiento === destinatario)) throw new ErrorPeticion(409, "El compañero ya jugó su carta.");
          throw new ErrorPeticion(409, "No podés dar esa indicación en esta vuelta.");
        }
        await guardarPalabraPie(db, id, fila.numero, palabra);
        mano.indicaciones!.push(palabra);
      }
      await programarBotPie(db, id, mano, esperan);
      partida = vista(mano, mesa.formato, fila.numero, fila.version, asiento, esperan);
    } else if (comando.operacion === "siguiente") {
      const puntos = marcadorOnline(estado);
      if (!estado.resultado || ganador(puntos, mesa.meta) !== null) throw new ErrorPeticion(409, "No corresponde repartir otra mano.");
      const dador = (fila.reparto.dador + 1) % mesa.asientos.length;
      const nueva = await repartir(db, id, mesa.formato, { humanos, esperan }, fila.numero + 1, version, puntos, mesa.meta, dador, diferida, politicaPie);
      partida = vista(nueva, mesa.formato, fila.numero + 1, version, asiento, esperan);
    } else if (alPie) {
      const nueva = await confirmarJugadaPieDB(db, fila, mano, comando.accion!, esperan);
      partida = vista(nueva, mesa.formato, fila.numero, version, asiento, esperan);
    } else if (mesa.formato === "triples") {
      const nuevo = await confirmarTurnoTercetosDB(db, fila, estado, comando.accion!, asientosHumanos(mesa));
      partida = proyectarTercetos(nuevo, fila.numero, version, asiento);
    } else {
      let paso: ManoPublicable;
      try {
        paso = confirmar(mano, mesa.formato, comando.accion!);
      } catch (error) {
        if (!(error instanceof RangeError || error instanceof TypeError)) throw error;
        throw new ErrorPeticion(409, "La acción no está permitida en este turno.");
      }
      const decisiones = [decisionReplay(paso)];
      const siguiente = diferida ? prepararTurno(paso, humanos) : jugarBotsConReplay(paso, mesa.formato, humanos, decisiones, esperan);
      if (diferida) await programarTurno(db, id, siguiente, humanos);
      await db.query("UPDATE juego.manos SET version=$3, acciones=$4 WHERE mesa=$1 AND numero=$2",
        [id, fila.numero, version, JSON.stringify(guardarAcciones(siguiente))]);
      await guardarDecisionesReplayDB(db, id, decisiones, mesa.meta);
      partida = vista(siguiente, mesa.formato, fila.numero, version, asiento, esperan);
    }
    await db.query("INSERT INTO juego.comandos (mesa,jugador,id,peticion,respuesta) VALUES ($1,$2,$3,$4,$5)",
      [id, jugador, comando.id, comando, partida]);
    return { cambio: !pase, partida };
  }

  /** Abandono pedido por el propio jugador. Sin reparto, equivale a retirarse de la mesa. */
  async function abandonar(db: PoolClient, id: string, jugador: string, esperada?: string) {
    if (!uuid.test(id)) throw new ErrorPeticion(404, "No se encontró tu mesa.");
    // El mismo bloqueo que las jugadas y el retiro: un único escritor por mesa.
    const { rows: [mesa] } = await db.query<Pick<VistaMesa, "id" | "modo"> & { creador: string; cancelada: Date | null }>(`
      SELECT m.id, m.modo, m.creador, m.cancelada FROM juego.mesas m JOIN juego.asientos a ON a.mesa=m.id
       WHERE m.id=$1 AND a.jugador=$2 FOR UPDATE OF m`, [id, jugador]);
    if (!mesa) throw new ErrorPeticion(404, "No se encontró tu mesa.");
    if (mesa.cancelada) throw new ErrorPeticion(409, "La mesa se canceló.");
    const { rows: [propio] } = await db.query(`
      SELECT a.asiento, a.cedido, a.salida,
             EXISTS (SELECT 1 FROM juego.asientos otro WHERE otro.mesa=a.mesa AND otro.asiento<>a.asiento
                      AND NOT otro.computadora AND NOT otro.cedido AND otro.salida IS NULL) AS queda_otro_humano,
             EXISTS (SELECT 1 FROM juego.manos h WHERE h.mesa = a.mesa) AS empezada,
             EXISTS (SELECT 1 FROM juego.eventos_chico e WHERE e.mesa = a.mesa AND e.evento->>'tipo' = 'cierre') AS terminada
        FROM juego.asientos a WHERE a.mesa=$1 AND a.jugador=$2`, [id, jugador]);
    // Otra petición pudo liberar el asiento antes de que obtuviéramos el bloqueo.
    if (!propio) throw new ErrorPeticion(404, "No se encontró tu mesa.");
    const salida = textoDeSalida(propio);
    if (salida) throw new ErrorPeticion(409, salida);
    if (propio.terminada) throw new ErrorPeticion(409, "La partida ya terminó.");
    if (esperada !== undefined && esperada !== consecuenciaDeAbandono({
      modo: mesa.modo, empezada: propio.empezada, anfitrion: mesa.creador === jugador,
      quedaOtroHumano: propio.queda_otro_humano,
    })) throw new ErrorPeticion(409, consecuenciaDesactualizada);
    if (propio.empezada) await salirDeMesa(db, id, propio.asiento, "abandonada");
    else await retirarSinReparto(db, mesa, jugador);
  }

  /**
   * Un humano activo pide que una computadora tome el asiento de quien traba la mesa desde hace el plazo.
   * El plazo se recalcula con la mesa bloqueada: dos pedidos simultáneos producen una sola salida.
   */
  async function reemplazar(db: PoolClient, id: string, jugador: string, datos: Record<string, unknown>) {
    const { asiento } = datos;
    if (typeof asiento !== "number" || !Number.isInteger(asiento) || Object.keys(datos).length !== 1) {
      throw new ErrorPeticion(400, "Se esperaba el asiento a reemplazar.");
    }
    if (!uuid.test(id)) throw new ErrorPeticion(404, "No se encontró tu mesa.");
    const lock = await db.query(`SELECT m.id FROM juego.mesas m JOIN juego.asientos a ON a.mesa=m.id
      WHERE m.id=$1 AND a.jugador=$2 FOR UPDATE OF m`, [id, jugador]);
    if (!lock.rowCount) throw new ErrorPeticion(404, "No se encontró tu mesa.");
    const mesa = await leerMesa(db, id, jugador, web);
    if (!mesa) throw new ErrorPeticion(409, "Solo quien sigue en la mesa puede reemplazar a otro jugador.");
    if (mesa.cancelada) throw new ErrorPeticion(409, "La mesa se canceló.");
    if (asiento === mesa.miAsiento) throw new ErrorPeticion(400, "Se esperaba el asiento de otro jugador.");
    if (await leerCierreAbandono(db, id)) throw new ErrorPeticion(409, "La partida ya terminó.");
    const fila = await ultimaMano(db, id);
    if (fila) {
      const mano = recuperarMano(fila, mesa.formato, mesa.meta, asientosHumanos(mesa));
      if (mesa.versionSenas === versionSenasPie) mano.politicaPie = mesa.politica;
      await actualizarEsperas(db, mesa, mano);
    }
    if (!fila || !esperas.vencida(mesa.id, asiento)) throw new ErrorPeticion(409, "Ese jugador volvió o todavía no pasó el minuto.");
    await salirDeMesa(db, mesa.id, asiento, "desconectada");
    return (await resolver(db, id, jugador)).partida;
  }

  async function enTransaccion<T>(trabajo: (db: PoolClient) => Promise<T>) {
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      const resultado = await trabajo(db);
      await db.query("COMMIT");
      return resultado;
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
  }

  async function transaccion(id: string, jugador: string, op?: Operacion, datos?: Record<string, unknown>) {
    const resultado = await enTransaccion(db => resolver(db, id, jugador, op, datos));
    if (resultado.cambio) alCambiar(id);
    return resultado.partida;
  }

  async function atender(req: IncomingMessage, res: ServerResponse) {
    try {
      const ruta = rutaPartida.exec((req.url ?? "").split("?")[0]);
      if (!ruta) throw new ErrorPeticion(404, "Ruta desconocida.");
      const jugador = await jugadorDeSesion(pool, req);
      if (!jugador) throw new ErrorPeticion(401, "Ingresá al juego para jugar.");
      const [, id, op] = ruta;
      if (op === "partida" && req.method === "GET") {
        responderJson(res, 200, await transaccion(id, jugador.id));
        return;
      }
      if (op === "partida" || req.method !== "POST") throw new ErrorPeticion(405, "Método no permitido.");
      if (!origenValido(req, web)) throw new ErrorPeticion(403, "El origen no corresponde al juego.");
      if (op === "reemplazar") {
        const datos = await leerJson(req);
        const partida = await enTransaccion(db => reemplazar(db, id, jugador.id, datos));
        alCambiar(id);
        responderJson(res, 200, partida);
        return;
      }
      if (op === "abandonar") {
        const esperada = await leerConfirmacionAbandono(req, jugador.id);
        await enTransaccion(db => abandonar(db, id, jugador.id, esperada));
        alCambiar(id);
        res.writeHead(204).end();
        return;
      }
      responderJson(res, 200, await transaccion(id, jugador.id, op as Operacion, await leerJson(req)));
    } catch (error) {
      if (!(error instanceof ErrorPeticion)) throw error;
      responderJson(res, error.status, { error: error.message });
    }
  }
  return { leer: (id: string, jugador: string) => transaccion(id, jugador),
    ejecutar: (id: string, jugador: string, op: Operacion, datos: Record<string, unknown>) => transaccion(id, jugador, op, datos), atender };
}
