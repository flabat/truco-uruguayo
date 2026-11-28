// Desde el contenedor de la API y sobre la base descartable de check:stack.
// Corre después de registrar las políticas de ensayo, para que exista una política de duelo en cola.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import WebSocket from "ws";
import { consecuenciaDesactualizada } from "@eltruco/cliente/abandono.ts";
import { crearPartidas } from "./partidas.ts";
import { leerMesa } from "./mesas.ts";
import { elegirAccionOnline, iniciarOnline } from "@eltruco/motor/mesa-online.ts";
import { iniciarReplayDB } from "./replay-db.ts";
import { reproducirChico } from "./replay-chico.ts";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const web = new URL(process.env.WEB_ORIGIN);
const servicio = crearPartidas(pool, web);
const base = "http://127.0.0.1:" + (process.env.PORT || 3001);
const comando = (version, accion) => ({ id: randomUUID(), version, ...(accion && { accion }) });
const abandono = "Abandonaste esta partida.";
const terminada = "La partida ya terminó.";
const noVencida = "Ese jugador volvió o todavía no pasó el minuto.";
const plazo = Number(process.env.PLAZO_ESPERA_MS);
const dormir = ms => new Promise(r => setTimeout(r, ms));

async function jugador(nombre) {
  const sujeto = nombre + "-" + randomUUID();
  const { rows: [j] } = await pool.query(`INSERT INTO juego.jugadores (emisor,sujeto,nombre) VALUES ('prueba-abandono',$1,$1)
    ON CONFLICT (emisor,sujeto) DO UPDATE SET nombre=EXCLUDED.nombre RETURNING id`, [sujeto]);
  const sesion = randomUUID();
  await pool.query("INSERT INTO juego.sesiones (clave,jugador) VALUES ($1,$2)", [createHash("sha256").update(sesion).digest("hex"), j.id]);
  return { id: j.id, nombre: sujeto, cookie: "truco_sesion=" + sesion };
}
async function resultadoEnPerfil(persona, id) {
  const res = await fetch(base + "/api/perfil", { headers: { cookie: persona.cookie } });
  assert.equal(res.status, 200);
  return (await res.json()).partidas.find(p => p.id === id)?.resultado;
}
async function mesa(modo, creador, asientos, { meta = 4, politica = "incumbent-online-v1", perfil = null } = {}) {
  const { rows: [m] } = await pool.query(`INSERT INTO juego.mesas (modo, creador, invitacion, meta, politica, perfil_tercetos)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, invitacion`, [modo, creador.id, randomUUID(), meta, politica, perfil]);
  for (const [asiento, persona] of asientos.entries()) {
    if (persona !== undefined) await pool.query("INSERT INTO juego.asientos (mesa,asiento,jugador,computadora) VALUES ($1,$2,$3,$4)",
      [m.id, asiento, persona?.id ?? null, persona === null]);
  }
  return m;
}
const abandonar = (persona, id, datos) => fetch(base + "/api/mesas/" + id + "/abandonar", {
  method: "POST",
  headers: { cookie: persona?.cookie ?? "", origin: web.origin, ...(datos && { "content-type": "application/json" }) },
  body: JSON.stringify(datos),
});
const reemplazar = (persona, id, asiento) => fetch(base + "/api/mesas/" + id + "/reemplazar", {
  method: "POST", headers: { cookie: persona.cookie, origin: web.origin, "content-type": "application/json" },
  body: JSON.stringify({ asiento }) });
/** La partida como la lee el servidor real, que sabe quién está conectado. */
async function leerPorHttp(persona, id) {
  const respuesta = await fetch(base + "/api/mesas/" + id + "/partida", { headers: { cookie: persona.cookie } });
  assert.equal(respuesta.status, 200);
  return respuesta.json();
}
/** Una conexión en vivo a la mesa; `avisos` cuenta los «actualizar» recibidos. */
async function conectar(persona, id) {
  const ws = new WebSocket(base.replace("http", "ws") + "/api/mesas/" + id + "/vivo", "truco.v1",
    { headers: { cookie: persona.cookie, origin: web.origin } });
  const conexion = { ws, avisos: 0 };
  ws.on("message", datos => { if (JSON.parse(datos.toString()).tipo === "actualizar") conexion.avisos++; });
  await new Promise((listo, fallo) => { ws.once("open", listo); ws.once("error", fallo); });
  assert.ok(await esperar(async () => conexion.avisos > 0, 2000), "la conexión recibe su vista inicial");
  return conexion;
}
async function desconectar({ ws }) {
  if (ws.readyState === WebSocket.CLOSED) return;
  await new Promise(listo => { ws.once("close", listo); ws.close(); });
}
async function rechazo(respuesta, status, error) {
  assert.equal(respuesta.status, status);
  assert.equal((await respuesta.json()).error, error);
}
async function replayDe(id) {
  const { rows: [fila] } = await pool.query("SELECT replay FROM juego.replays_chico_v1 WHERE mesa=$1", [id]);
  return fila?.replay;
}
async function miMesa(persona, id) {
  const respuesta = await fetch(base + "/api/mis-mesas", { headers: { cookie: persona.cookie } });
  assert.equal(respuesta.status, 200);
  return (await respuesta.json()).mesas.find(m => m.id === id);
}
const salidas = async id => Number((await pool.query(
  "SELECT count(*) FROM juego.eventos_chico WHERE mesa=$1 AND evento->>'tipo'='salida'", [id])).rows[0].count);
const versionMano = async id => (await pool.query(
  "SELECT version FROM juego.manos WHERE mesa=$1 ORDER BY numero DESC LIMIT 1", [id])).rows[0].version;
const esperar = async (condicion, ms = 20000) => {
  const fin = Date.now() + ms;
  while (Date.now() < fin) { if (await condicion()) return true; await new Promise(r => setTimeout(r, 200)); }
  return false;
};

/** B juega hasta el final del chico; la computadora juega el asiento cedido de A. */
async function jugarHastaElFinal(id, b, asientoB) {
  let partida = await servicio.leer(id, b.id);
  for (let pasos = 0; partida.ganadorPartida === null; pasos++) {
    assert.ok(pasos < 500, "el chico debe terminar");
    if (partida.vista.resultado) {
      partida = await servicio.ejecutar(id, b.id, "siguiente", comando(partida.version));
      continue;
    }
    const elegida = elegirAccionOnline(partida.vista);
    if (!elegida) {
      const version = partida.version;
      assert.ok(await esperar(async () => (await servicio.leer(id, b.id)).version !== version), "la computadora juega el asiento cedido");
      partida = await servicio.leer(id, b.id);
      continue;
    }
    const { asiento, ...accion } = elegida;
    assert.equal(asiento, asientoB);
    partida = await servicio.ejecutar(id, b.id, "acciones", comando(partida.version, accion));
  }
  return partida;
}

/** Arranca la mano y su replay con un reparto conocido antes de probar una salida concreta. */
async function repartirFijo(id, reparto, formato, humanos, meta, versionSenas = null) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query(`INSERT INTO juego.manos(mesa,numero,version,version_reglas,version_senas,reparto,puntos_inicio,acciones)
      VALUES ($1,1,1,1,$2,$3,ARRAY[0,0],'[]')`, [id, versionSenas, reparto]);
    await iniciarReplayDB(db, id, formato, humanos, iniciarOnline(reparto, [0, 0], meta), 1);
    await db.query("COMMIT");
  } catch (error) { await db.query("ROLLBACK"); throw error; } finally { db.release(); }
}

/** Lleva la mano a una carta que solo puede jugar A; los demás humanos juegan, reparten o esperan. */
async function llevarAlTurno(id, a, otros) {
  for (let pasos = 0; ; pasos++) {
    assert.ok(pasos < 200, "la mano debe llegar al turno de A");
    const deA = await servicio.leer(id, a.id);
    const vistas = await Promise.all(otros.map(o => servicio.leer(id, o.id)));
    if (!deA.vista.resultado && elegirAccionOnline(deA.vista) && !vistas.some(v => elegirAccionOnline(v.vista))) {
      // Una respuesta pendiente la puede dar también el compañero de A; se espera una carta que solo juega A.
      if (deA.vista.legales.includes("carta")) return deA;
      const { asiento: _, ...accion } = elegirAccionOnline(deA.vista);
      await servicio.ejecutar(id, a.id, "acciones", comando(deA.version, accion));
      continue;
    }
    if (deA.vista.resultado) {
      if (deA.ganadorPartida !== null) throw new Error("El chico terminó antes del turno de A.");
      await servicio.ejecutar(id, otros[0].id, "siguiente", comando(vistas[0].version));
      continue;
    }
    const juega = vistas.findIndex(v => elegirAccionOnline(v.vista));
    if (juega >= 0) {
      const { asiento: _, ...accion } = elegirAccionOnline(vistas[juega].vista);
      await servicio.ejecutar(id, otros[juega].id, "acciones", comando(vistas[juega].version, accion));
    } else {
      const version = deA.version;
      assert.ok(await esperar(async () => (await servicio.leer(id, a.id)).version !== version), "las computadoras juegan antes del turno de A");
    }
  }
}

/** Una mesa nueva en el turno de A, reintentando si un falta envido cierra el chico antes. */
async function mesaEnTurnoDeA(modo, asientos, a, otros) {
  for (let intento = 1; ; intento++) {
    const m = await mesa(modo, a, asientos(), { meta: 12 });
    try {
      await llevarAlTurno(m.id, a, otros);
      return m;
    } catch (error) {
      if (intento === 3 || !(error instanceof Error) || error.message !== "El chico terminó antes del turno de A.") throw error;
    }
  }
}

/** Parejas con A (0) y B (1) rivales: A se desconecta en su turno y B lo reemplaza después del plazo. */
async function probarReemplazoParejas() {
  const a = await jugador("a"), b = await jugador("b");
  const m = await mesaEnTurnoDeA("2v2", () => [a, b, null, null], a, [b]);
  const enVivo = await conectar(b, m.id);
  const antes = await leerPorHttp(b, m.id);
  const { esperas: [espera, ...otras] } = antes;
  assert.deepEqual(otras, []);
  assert.equal(espera.asiento, 0);
  assert.equal(espera.nombre, a.nombre);
  assert.equal(Date.parse(espera.disponible) - Date.parse(espera.desde), plazo);
  assert.ok(espera.restanteMs > 0 && espera.restanteMs <= plazo, `restanteMs ${espera.restanteMs}`);
  assert.deepEqual((await leerPorHttp(a, m.id)).esperas, undefined, "quien lee sin conexión en vivo no se espera a sí mismo");
  await rechazo(await reemplazar(b, m.id, 0), 409, noVencida);
  await dormir(plazo / 2);
  const recargada = (await leerPorHttp(b, m.id)).esperas[0];
  assert.equal(recargada.desde, espera.desde, "releer no reinicia la espera");
  assert.ok(recargada.restanteMs < espera.restanteMs, "releer a mitad de la espera trae lo que falta");
  await dormir(plazo / 2 + 300);
  assert.equal((await leerPorHttp(b, m.id)).esperas[0].restanteMs, 0);
  const respuesta = await reemplazar(b, m.id, 0);
  assert.equal(respuesta.status, 200);
  const deB = await respuesta.json();
  assert.ok(await esperar(async () => await versionMano(m.id) > antes.version, 5000), "la computadora juega el asiento reemplazado");
  assert.equal(deB.ganadorPartida, null);
  assert.equal(deB.esperas, undefined, "la computadora ya juega el asiento de A");
  const { rows: [asiento] } = await pool.query("SELECT cedido, salida FROM juego.asientos WHERE mesa=$1 AND asiento=0", [m.id]);
  assert.deepEqual(asiento, { cedido: true, salida: "desconectada" });
  assert.equal(await resultadoEnPerfil(a, m.id), "desconectada");
  assert.equal(await salidas(m.id), 1);
  await assert.rejects(servicio.leer(m.id, a.id), { status: 409, message: "Una computadora te reemplazó porque te desconectaste." });
  await rechazo(await reemplazar(a, m.id, 1), 409, "Solo quien sigue en la mesa puede reemplazar a otro jugador.");
  await desconectar(enVivo);
}

/**
 * Lleva la mano hasta que B (rival) canta truco o envido y el canto queda esperando al equipo de A,
 * donde también podría responder su compañero computadora.
 */
async function llevarAlCantoDeB(id, a, b) {
  for (let pasos = 0; pasos < 200; pasos++) {
    const deA = await servicio.leer(id, a.id), deB = await servicio.leer(id, b.id);
    if (deB.vista.resultado) {
      if (deB.ganadorPartida !== null) return false;
      await servicio.ejecutar(id, b.id, "siguiente", comando(deB.version));
      continue;
    }
    const canto = ["envido", "truco"].find(t => deB.vista.legales.includes(t));
    if (canto) {
      const respuesta = await servicio.ejecutar(id, b.id, "acciones", comando(deB.version, { tipo: canto }));
      const ahora = await servicio.leer(id, a.id);
      if (ahora.vista.legales.includes("quiero") && !elegirAccionOnline(respuesta.vista)) return true;
      continue;
    }
    const [quien, vista] = elegirAccionOnline(deB.vista) ? [b, deB] : elegirAccionOnline(deA.vista) ? [a, deA] : [];
    if (quien) {
      const { asiento: _, ...accion } = elegirAccionOnline(vista.vista);
      await servicio.ejecutar(id, quien.id, "acciones", comando(vista.version, accion));
    } else {
      const version = deB.version;
      assert.ok(await esperar(async () => (await servicio.leer(id, b.id)).version !== version), "las computadoras juegan");
    }
  }
  return false;
}

/** Parejas: B canta y espera la respuesta del equipo de A; la computadora compañera no responde por A desconectado. */
async function probarCantoSinRespuesta() {
  let a, b, m;
  for (let intento = 1; ; intento++) {
    a = await jugador("a"); b = await jugador("b");
    m = await mesa("2v2", a, [a, b, null, null], { meta: 12 });
    if (await llevarAlCantoDeB(m.id, a, b)) break;
    assert.ok(intento < 5, "B llega a cantar y esperar la respuesta del equipo de A");
  }
  const enVivo = await conectar(b, m.id);
  assert.deepEqual((await leerPorHttp(b, m.id)).esperas.map(e => e.asiento), [0]);
  await dormir(plazo + 300);
  const respuesta = await reemplazar(b, m.id, 0);
  assert.equal(respuesta.status, 200);
  assert.equal((await respuesta.json()).esperas, undefined);
  const { rows: [asiento] } = await pool.query("SELECT cedido, salida FROM juego.asientos WHERE mesa=$1 AND asiento=0", [m.id]);
  assert.deepEqual(asiento, { cedido: true, salida: "desconectada" });
  await desconectar(enVivo);
}

/**
 * Señas al pie: la computadora en el asiento 1 espera la indicación de su pie humano (3), que se desconecta.
 * El rival (0) ve la espera del pie, lo reemplaza y la computadora sigue jugando.
 */
async function probarPieDesconectado() {
  const personas = [await jugador("rival"), null, await jugador("companero"), await jugador("pie")];
  const [rival, , companero, pie] = personas;
  const crear = await fetch(base + "/api/mesas", { method: "POST",
    headers: { cookie: rival.cookie, origin: web.origin, "content-type": "application/json" },
    body: JSON.stringify({ modo: "2v2", meta: 50, formato: "pairs-private-senas", versionSenas: "senas-pie-v1", publica: false }) });
  assert.equal(crear.status, 201);
  const m = await crear.json();
  const postear = (persona, ruta, datos) => fetch(base + "/api" + ruta, { method: "POST",
    headers: { cookie: persona.cookie, origin: web.origin, "content-type": "application/json" }, body: JSON.stringify(datos) });
  assert.equal((await postear(rival, "/mesas/" + m.id + "/computadoras", { asiento: 1 })).status, 200);
  const token = new URL(m.invitacion).searchParams.get("invitacion");
  for (const persona of [companero, pie]) assert.equal((await postear(persona, "/invitaciones/" + token + "/unirse", {})).status, 200);
  // Con los dos seises y el tres, la computadora en el asiento 1 espera la indicación de su pie.
  const reparto = { versionReparto: "online-1", reglaFlor: "inmediata-v2", mano: 0, dador: 3, muestra: "copas-06",
    manos: [["copas-02", "bastos-01", "oros-04"], ["bastos-06", "copas-03", "oros-06"],
      ["copas-04", "espadas-06", "oros-07"], ["oros-12", "bastos-07", "espadas-07"]], respondenSinFlor: [1] };
  await repartirFijo(m.id, reparto, "pairs-private-senas", [0, 2, 3], 50, "senas-pie-v1");
  const jugada = await postear(rival, "/mesas/" + m.id + "/acciones",
    { id: randomUUID(), version: 1, accion: { tipo: "carta", carta: "oros-04" } });
  assert.equal(jugada.status, 200);
  const enVivo = await conectar(rival, m.id);
  const antes = await leerPorHttp(rival, m.id);
  assert.deepEqual(antes.esperas.map(e => e.asiento), [3], "el pie desconectado traba la mesa");
  await dormir(plazo + 300);
  const respuesta = await reemplazar(rival, m.id, 3);
  assert.equal(respuesta.status, 200);
  assert.equal((await respuesta.json()).esperas, undefined);
  assert.ok(await esperar(async () => (await leerPorHttp(rival, m.id)).version > antes.version, 10000),
    "la computadora sigue sin esperar al pie reemplazado");
  await desconectar(enVivo);
}

/** Duelo con A desconectado en su turno: B cobra la partida. */
async function probarCobroDuelo() {
  const a = await jugador("a"), b = await jugador("b");
  const m = await mesaEnTurnoDeA("1v1", () => [a, b], a, [b]);
  const enVivo = await conectar(b, m.id);
  assert.deepEqual((await leerPorHttp(b, m.id)).esperas.map(e => e.asiento), [0]);
  await dormir(plazo + 300);
  const respuesta = await reemplazar(b, m.id, 0);
  assert.equal(respuesta.status, 200);
  const deB = await respuesta.json();
  assert.equal(deB.ganadorPartida, 1);
  assert.deepEqual(deB.cierreAbandono, { asiento: 0, nombre: a.nombre, motivo: "desconectada", ganador: 1 });
  assert.equal(reproducirChico(await replayDe(m.id), 1).ganador, 1);
  const cobrada = "Tu rival cobró la partida porque te desconectaste.";
  await assert.rejects(servicio.leer(m.id, a.id), { status: 409, message: cobrada });
  await rechazo(await fetch(base + "/api/mesas/" + m.id, { headers: { cookie: a.cookie } }), 409, cobrada);
  await rechazo(await fetch(base + "/api/mesas/" + m.id + "/partida", { headers: { cookie: a.cookie } }), 409, cobrada);
  await desconectar(enVivo);
}

/** A vuelve antes del plazo; con dos conexiones, cerrar una no lo desconecta. */
async function probarRegreso() {
  const a = await jugador("a"), b = await jugador("b");
  const m = await mesaEnTurnoDeA("1v1", () => [a, b], a, [b]);
  const enVivo = await conectar(b, m.id);
  assert.deepEqual((await leerPorHttp(b, m.id)).esperas.map(e => e.asiento), [0]);
  let avisos = enVivo.avisos;
  const primera = await conectar(a, m.id);
  assert.ok(await esperar(async () => enVivo.avisos > avisos, 2000), "la mesa relee cuando A se conecta");
  assert.deepEqual((await leerPorHttp(b, m.id)).esperas, undefined);
  await dormir(plazo + 300);
  await rechazo(await reemplazar(b, m.id, 0), 409, noVencida);
  const segunda = await conectar(a, m.id);
  await desconectar(primera);
  await dormir(300);
  assert.deepEqual((await leerPorHttp(b, m.id)).esperas, undefined, "A sigue conectado por la otra conexión");
  avisos = enVivo.avisos;
  await desconectar(segunda);
  assert.ok(await esperar(async () => enVivo.avisos > avisos, 2000), "la mesa relee cuando A cierra su última conexión");
  assert.deepEqual((await leerPorHttp(b, m.id)).esperas.map(e => e.asiento), [0]);
  await desconectar(enVivo);
}

/** B y C piden a la vez reemplazar a A: uno lo consigue y el otro recibe 409. */
async function probarReemplazoSimultaneo() {
  const a = await jugador("a"), b = await jugador("b"), c = await jugador("c");
  const m = await mesaEnTurnoDeA("2v2", () => [a, b, null, c], a, [b, c]);
  const enVivo = await conectar(b, m.id);
  assert.deepEqual((await leerPorHttp(b, m.id)).esperas.map(e => e.asiento), [0]);
  await dormir(plazo + 300);
  const respuestas = await Promise.all([reemplazar(b, m.id, 0), reemplazar(c, m.id, 0)]);
  assert.deepEqual(respuestas.map(r => r.status).sort(), [200, 409]);
  assert.equal((await respuestas.find(r => r.status === 409).json()).error, noVencida);
  assert.equal(await salidas(m.id), 1);
  await desconectar(enVivo);
}

/** Duelo contra una computadora en cola: la partida se cierra y la computadora programada ya no juega. */
async function probarDueloComputadora(pin) {
  const a = await jugador("a");
  const m = await mesa("1v1", a, [a, null], { politica: pin, meta: 12 });
  await servicio.leer(m.id, a.id);
  await pool.query("INSERT INTO juego.turnos_bot (mesa) VALUES ($1) ON CONFLICT DO NOTHING", [m.id]);
  assert.equal((await miMesa(a, m.id)).consecuenciaAbandono, "perder-duelo");
  assert.equal((await abandonar(a, m.id)).status, 204);
  // La computadora en cola puede jugar antes del abandono; desde el cierre, la mano queda quieta.
  const antes = await versionMano(m.id);
  assert.equal(await miMesa(a, m.id), undefined, "la mesa abandonada sale de las mesas de A");
  await assert.rejects(servicio.leer(m.id, a.id), { status: 409, message: abandono });
  await rechazo(await fetch(base + "/api/mesas/" + m.id, { headers: { cookie: a.cookie } }), 409, abandono);
  assert.equal(await leerMesa(pool, m.id, a.id, web), null);
  const { rows: [asiento] } = await pool.query("SELECT cedido, salida, salida_fecha FROM juego.asientos WHERE mesa=$1 AND asiento=0", [m.id]);
  assert.equal(asiento.cedido, false);
  assert.equal(asiento.salida, "abandonada");
  assert.ok(asiento.salida_fecha);
  const replay = await replayDe(m.id);
  assert.ok(replay, "el replay sigue completo");
  assert.equal(reproducirChico(replay, 1).ganador, 1);
  assert.equal(await resultadoEnPerfil(a, m.id), "abandonada");
  assert.deepEqual(replay.eventos.slice(-2).map(e => [e.tipo, e.estado ?? e.motivo]), [["salida", "abandonada"], ["cierre", "abandonado"]]);
  assert.equal(Number((await pool.query("SELECT count(*) FROM juego.turnos_bot WHERE mesa=$1", [m.id])).rows[0].count), 0);
  await new Promise(r => setTimeout(r, 1000));
  assert.equal(await versionMano(m.id), antes, "la computadora no juega después del cierre");
  assert.deepEqual((await replayDe(m.id)).eventos.slice(-1).map(e => e.tipo), ["cierre"], "nada se suma al replay después del cierre");
  // Un reintento del pedido no duplica la salida.
  await rechazo(await abandonar(a, m.id), 409, abandono);
  assert.equal(await salidas(m.id), 1);
}

/** Duelo entre dos personas: quien se queda gana en el momento. */
async function probarDueloHumano() {
  const a = await jugador("a"), b = await jugador("b");
  const m = await mesa("1v1", a, [a, b], { meta: 12 });
  await pool.query("UPDATE juego.mesas SET publica=true WHERE id=$1", [m.id]);
  // La sala ya está llena; el primer reparto después de abrir la confirmación cambia su consecuencia.
  const antes = (await miMesa(a, m.id)).consecuenciaAbandono;
  assert.equal(antes, "cancelar-sala");
  let inicial = await servicio.leer(m.id, b.id);
  await rechazo(await abandonar(a, m.id, { consecuenciaAbandono: antes }), 409, consecuenciaDesactualizada);
  assert.equal(await salidas(m.id), 0);
  const actual = (await miMesa(a, m.id)).consecuenciaAbandono;
  assert.equal(actual, "perder-duelo");
  // Las dos cuentas tienen el mismo efecto, pero una confirmación de A no autoriza a B a salir.
  await rechazo(await abandonar(b, m.id, { consecuenciaAbandono: actual, jugadorId: a.id }), 401, "Cambió la sesión del jugador.");
  // B hace una jugada antes del cierre; su reintento después del cierre recibe el mismo recibo.
  // A puede seguir decidiendo después de su primera acción, o cerrar la mano y repartir otra.
  for (let pasos = 0; !elegirAccionOnline(inicial.vista); pasos++) {
    assert.ok(pasos < 10, "B debe llegar a decidir");
    const deA = await servicio.leer(m.id, a.id);
    if (deA.vista.resultado) await servicio.ejecutar(m.id, a.id, "siguiente", comando(deA.version));
    else {
      const { asiento: _, ...accion } = elegirAccionOnline(deA.vista);
      await servicio.ejecutar(m.id, a.id, "acciones", comando(deA.version, accion));
    }
    inicial = await servicio.leer(m.id, b.id);
  }
  const { asiento: _, ...accion } = elegirAccionOnline(inicial.vista);
  const pedido = comando(inicial.version, accion);
  const recibo = await servicio.ejecutar(m.id, b.id, "acciones", pedido);
  inicial = await servicio.leer(m.id, b.id);
  assert.equal((await abandonar(a, m.id, { consecuenciaAbandono: actual, jugadorId: a.id })).status, 204);
  assert.deepEqual(await servicio.ejecutar(m.id, b.id, "acciones", pedido), recibo, "el reintento conserva su recibo");
  const deB = await servicio.leer(m.id, b.id);
  assert.equal(deB.ganadorPartida, 1);
  assert.deepEqual(deB.cierreAbandono, { asiento: 0, nombre: a.nombre, motivo: "abandonada", ganador: 1 });
  const espectador = await jugador("lector");
  const respuesta = await fetch(base + "/api/salon/mesas/" + m.id, { headers: { Cookie: espectador.cookie } });
  assert.equal(respuesta.status, 200);
  const publica = await respuesta.json();
  assert.equal(publica.estado, "terminada");
  assert.deepEqual(publica.cierreChico, { ganador: 1, salida: { asiento: 0, motivo: "abandonada" } });
  assert.deepEqual(publica.puntos, deB.puntos);
  assert.ok(!JSON.stringify(publica).includes(a.nombre));
  assert.equal(deB.contexto.fase, "chico-terminado");
  assert.deepEqual(deB.vista.legales, []);
  assert.deepEqual(deB.puntos, inicial.puntos);
  await assert.rejects(servicio.ejecutar(m.id, b.id, "siguiente", comando(deB.version)), { status: 409, message: terminada });
  await assert.rejects(servicio.ejecutar(m.id, a.id, "siguiente", comando(deB.version)), { status: 409, message: abandono });
  await rechazo(await abandonar(b, m.id), 409, terminada);
  assert.equal(await salidas(m.id), 1);
  for (const asiento of [0, 1]) assert.equal(reproducirChico(await replayDe(m.id), asiento).ganador, 1);
  assert.equal(await resultadoEnPerfil(a, m.id), "abandonada");
  assert.equal(await resultadoEnPerfil(b, m.id), "ganada");
}

/** Parejas: A (0) y B (2) compañeros contra dos computadoras. La computadora juega el asiento de A y B termina el chico. */
async function probarParejas() {
  const a = await jugador("a"), b = await jugador("b");
  const m = await mesa("2v2", a, [a, null, b, null], { meta: 12 });
  // A es mano. Al cederse, las computadoras juegan dos treses y le toca a B con el chico 0 a 0.
  const reparto = { versionReparto: "online-1", reglaFlor: "inmediata-v2", dador: 3, mano: 0, muestra: "copas-06",
    manos: [["oros-03", "espadas-12", "oros-01"], ["copas-03", "oros-12", "copas-01"],
      ["bastos-04", "espadas-05", "oros-07"], ["oros-04", "bastos-05", "espadas-07"]] };
  await repartirFijo(m.id, reparto, "pairs", [0, 2], 12);
  const partida = await servicio.leer(m.id, a.id);
  const antes = (await miMesa(a, m.id)).consecuenciaAbandono;
  assert.equal(antes, "ceder-asiento");
  assert.equal((await abandonar(a, m.id, { consecuenciaAbandono: antes })).status, 204);
  assert.equal(await miMesa(a, m.id), undefined, "la mesa abandonada sale de las mesas de A");
  assert.equal((await miMesa(b, m.id)).consecuenciaAbandono, "perder-equipo", "B sigue viendo la mesa como único humano");
  const { rows: [asiento] } = await pool.query("SELECT cedido, salida FROM juego.asientos WHERE mesa=$1 AND asiento=0", [m.id]);
  assert.deepEqual(asiento, { cedido: true, salida: "abandonada" });
  // La computadora jugó enseguida el turno de A.
  const despues = await versionMano(m.id);
  assert.ok(despues > partida.version);
  // Un comando viejo de A (otra pestaña) no se aplica.
  const { asiento: _, ...accion } = elegirAccionOnline(partida.vista);
  await assert.rejects(servicio.ejecutar(m.id, a.id, "acciones", comando(partida.version, accion)), { status: 409, message: abandono });
  assert.equal(await versionMano(m.id), despues);
  await rechazo(await abandonar(a, m.id), 409, abandono);
  assert.equal(await salidas(m.id), 1);
  const deB = await servicio.leer(m.id, b.id);
  assert.equal(deB.ganadorPartida, null);
  assert.equal(deB.cierreAbandono, undefined);
  const final = await jugarHastaElFinal(m.id, b, 2);
  assert.notEqual(final.ganadorPartida, null);
  const replay = await replayDe(m.id);
  assert.ok(replay, "el replay sigue completo después de la salida");
  assert.equal(replay.eventos.at(-1).estado, "terminado");
  assert.equal(await resultadoEnPerfil(a, m.id), "abandonada", "A figura abandonada aunque su equipo gane");
  for (const s of [0, 1, 2, 3]) reproducirChico(replay, s);
  assert.ok(replay.eventos.findIndex(e => e.tipo === "salida") < replay.eventos.findLastIndex(e => e.tipo === "reparto"),
    "la secuencia de la mano siguiente cuenta el evento de salida");
}

/** Tercetos con A (0) y B (1): A sale y lo juega una computadora; cuando sale B, el último humano, la mesa se cierra. */
async function probarTercetos() {
  const a = await jugador("a"), b = await jugador("b");
  const m = await mesa("3v3", a, [a, b, null, null, null, null], { meta: 50, politica: "tercetos-basica-v1", perfil: "tercetos-v1" });
  await servicio.leer(m.id, a.id);
  const deBAntes = (await miMesa(b, m.id)).consecuenciaAbandono;
  assert.equal(deBAntes, "ceder-asiento");
  assert.equal((await abandonar(a, m.id, {})).status, 204);
  const { rows: [deA] } = await pool.query("SELECT cedido, salida FROM juego.asientos WHERE mesa=$1 AND asiento=0", [m.id]);
  assert.deepEqual(deA, { cedido: true, salida: "abandonada" });
  const sigue = await servicio.leer(m.id, b.id);
  assert.equal(sigue.ganadorPartida, null);
  assert.equal(sigue.cierreAbandono, undefined);
  await rechazo(await abandonar(b, m.id, { consecuenciaAbandono: deBAntes }), 409, consecuenciaDesactualizada);
  assert.equal(await salidas(m.id), 1, "la confirmación anterior no cierra la mesa");
  const deBAhora = (await miMesa(b, m.id)).consecuenciaAbandono;
  assert.equal(deBAhora, "perder-equipo");
  assert.equal((await abandonar(b, m.id, { consecuenciaAbandono: deBAhora })).status, 204);
  const { rows: [deB] } = await pool.query("SELECT cedido, salida FROM juego.asientos WHERE mesa=$1 AND asiento=1", [m.id]);
  assert.deepEqual(deB, { cedido: false, salida: "abandonada" }, "el último humano cierra la mesa en lugar de ceder");
  await assert.rejects(servicio.leer(m.id, b.id), { status: 409, message: abandono });
  assert.equal(await salidas(m.id), 2);
  assert.equal(Number((await pool.query("SELECT count(*) FROM juego.turnos_bot WHERE mesa=$1", [m.id])).rows[0].count), 0);
  const replay = await replayDe(m.id);
  assert.ok(replay, "el replay de tercetos sigue completo");
  const [salida, cierre] = replay.eventos.slice(-2);
  assert.deepEqual([salida.tipo, salida.asiento, cierre.tipo, cierre.estado, cierre.ganador], ["salida", 1, "cierre", "abandonado", 0]);
  for (const asiento of [0, 1, 2, 3, 4, 5]) {
    const fin = reproducirChico(replay, asiento);
    assert.deepEqual([fin.estado, fin.ganador], ["abandonado", 0], "asiento " + asiento);
  }
  assert.equal(await resultadoEnPerfil(a, m.id), "abandonada");
  assert.equal(await resultadoEnPerfil(b, m.id), "abandonada");
}

/** Sin reparto, abandonar es retirarse: libera el asiento y cancela la mesa propia. */
async function probarSinReparto() {
  const a = await jugador("a"), b = await jugador("b"), externo = await jugador("externo");
  const propia = await mesa("2v2", a, [a, b]);
  const delAnfitrion = (await miMesa(a, propia.id)).consecuenciaAbandono;
  assert.equal(delAnfitrion, "cancelar-sala");
  await rechazo(await abandonar(null, propia.id, { consecuenciaAbandono: delAnfitrion }), 401, "Ingresá al juego para jugar.");
  await rechazo(await abandonar(externo, propia.id, { consecuenciaAbandono: delAnfitrion }), 404, "No se encontró tu mesa.");
  await rechazo(await abandonar(b, propia.id, { consecuenciaAbandono: delAnfitrion }), 409, consecuenciaDesactualizada);
  assert.equal((await abandonar(a, propia.id, { consecuenciaAbandono: delAnfitrion })).status, 204);
  const vista = await leerMesa(pool, propia.id, b.id, web);
  assert.equal(vista.cancelada, true);
  assert.equal(vista.asientos[0].tipo, "vacio");
  assert.equal(await salidas(propia.id), 0);
  assert.equal(await resultadoEnPerfil(a, propia.id), undefined);
  const ajena = await mesa("2v2", b, [b, a]);
  const delInvitado = (await miMesa(a, ajena.id)).consecuenciaAbandono;
  assert.equal(delInvitado, "liberar-asiento");
  const pedidos = await Promise.all([abandonar(a, ajena.id, { consecuenciaAbandono: delInvitado }),
    abandonar(a, ajena.id, { consecuenciaAbandono: delInvitado })]);
  assert.deepEqual(pedidos.map(res => res.status).sort(), [204, 404]);
  const libre = await leerMesa(pool, ajena.id, b.id, web);
  assert.equal(libre.cancelada, false);
  assert.equal(libre.asientos[1].tipo, "vacio");
  assert.equal(await salidas(ajena.id), 0);
  assert.equal(await resultadoEnPerfil(a, ajena.id), undefined);
}

try {
  const { rows: [enCola] } = await pool.query("SELECT pin FROM juego.artefactos WHERE contenido->>'format'='duel' LIMIT 1");
  assert.ok(enCola, "falta una política de duelo registrada");
  await probarDueloComputadora(enCola.pin);
  await probarDueloHumano();
  await probarParejas();
  await probarSinReparto();
  await probarTercetos();
  assert.ok(plazo > 0 && plazo <= 5000, "la pila usa un plazo de espera corto (PLAZO_ESPERA_MS)");
  await probarReemplazoParejas();
  await probarCantoSinRespuesta();
  await probarPieDesconectado();
  await probarCobroDuelo();
  await probarRegreso();
  await probarReemplazoSimultaneo();
  console.log("Abandono verificado · duelo cerrado (computadora en cola y humano), parejas cedidas hasta el final, tercetos cerrados al salir el último humano, mesas sin reparto liberadas,"
    + " reemplazo y cobro por desconexión después del plazo (también con un canto sin responder y con el pie esperado), regreso a tiempo y un único reemplazo simultáneo.");
} finally {
  await pool.end();
}
