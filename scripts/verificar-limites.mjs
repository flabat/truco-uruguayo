// Desde el contenedor de la API y sobre la base descartable de check:stack: cada tope por cliente (#520)
// responde 429 (o cierra la mesa en vivo con 4429) sin frenar a otro jugador ni a otra conexión.
// Desde 127.0.0.1 la API confía en X-Forwarded-For: cada caso usa direcciones de documentación propias
// para no gastar el tope de la IP con la que llegan los demás scripts.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import pg from "pg";
import { WebSocket } from "ws";
import { configuracionLimites } from "./limites.ts";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const puerto = Number(process.env.PORT || 3001);
const base = "http://127.0.0.1:" + puerto;
const web = new URL(process.env.WEB_ORIGIN);
const topes = configuracionLimites(process.env);
const jugadores = [];
const mesas = [];

async function jugador(nombre) {
  const sesion = randomBytes(32).toString("base64url");
  const { rows: [j] } = await pool.query(
    "INSERT INTO juego.jugadores (emisor,sujeto,nombre) VALUES ('prueba-limites',$1,$2) RETURNING id", [randomUUID(), nombre]);
  await pool.query("INSERT INTO juego.sesiones (clave,jugador) VALUES ($1,$2)",
    [createHash("sha256").update(sesion).digest("hex"), j.id]);
  jugadores.push(j.id);
  return { id: j.id, nombre, cookie: "truco_sesion=" + sesion };
}

/** http.request y no fetch: el ingreso solo cuenta con el Host del juego, y fetch no deja elegirlo. */
function pedir(metodo, ruta, { ip, persona, host, cuerpo, tipo } = {}) {
  const headers = { "X-Forwarded-For": ip, Origin: web.origin, ...(host && { Host: host }) };
  if (persona) headers.Cookie = persona.cookie;
  if (cuerpo !== undefined) Object.assign(headers, { "Content-Type": tipo ?? "application/json", "Content-Length": Buffer.byteLength(cuerpo) });
  return new Promise((resolver, rechazar) => {
    const req = request(base + ruta, { method: metodo, headers }, res => {
      const partes = [];
      res.on("data", parte => partes.push(parte));
      res.on("end", () => resolver({ estado: res.statusCode, headers: res.headers, texto: Buffer.concat(partes).toString("utf8") }));
    });
    req.on("error", rechazar);
    req.end(cuerpo);
  });
}

function rechazado(r, motivo) {
  assert.equal(r.estado, 429, r.texto);
  assert.match(r.headers["retry-after"] ?? "", /^[1-9]\d*$/, "429 con Retry-After en segundos");
  const mensaje = r.headers["content-type"]?.startsWith("application/json") ? JSON.parse(r.texto).error : r.texto;
  assert.match(mensaje, motivo);
  assert.match(mensaje, /Probá de nuevo en (un segundo|\d+ segundos|un minuto|\d+ minutos)\.$/);
}

const crearMesa = (persona, ip) => pedir("POST", "/api/mesas", { ip, persona, cuerpo: JSON.stringify({ modo: "1v1" }) });
async function mesaNueva(persona, ip) {
  const r = await crearMesa(persona, ip);
  assert.equal(r.estado, 201, r.texto);
  const { id } = JSON.parse(r.texto);
  mesas.push(id);
  return id;
}

async function verificarMesas() {
  const [ana, bruno] = [await jugador("Ana tope"), await jugador("Bruno tope")];
  const ip = "198.51.100.10";
  for (let i = 0; i < topes.mesasJugador; i++) await mesaNueva(ana, ip);
  rechazado(await crearMesa(ana, ip), /^Creaste demasiadas mesas seguidas\./);
  // Bruno comparte la conexión de Ana y crea su mesa: el tope de Ana es solo de Ana.
  await mesaNueva(bruno, ip);
  return { ana, bruno };
}

async function verificarIngreso() {
  const ip = "198.51.100.20";
  const ingresar = desde => pedir("GET", "/api/auth/login?volver=/jugar/", { ip: desde, host: web.host });
  for (let i = 0; i < topes.ingresoIp; i++) assert.equal((await ingresar(ip)).estado, 303);
  rechazado(await ingresar(ip), /^Hubo demasiados intentos de ingreso desde tu conexión\./);
  assert.equal((await ingresar("198.51.100.21")).estado, 303, "otra conexión sigue entrando");
}

async function verificarReportes() {
  const [clara, diego] = [await jugador("Clara tope"), await jugador("Diego tope")];
  const ip = "198.51.100.30";
  // El tope se cuenta antes de leer el formulario: uno vacío alcanza para gastarlo.
  const reportar = persona => pedir("POST", "/api/mesas/" + randomUUID() + "/reportes",
    { ip, persona, cuerpo: "", tipo: "application/x-www-form-urlencoded" });
  for (let i = 0; i < topes.reportesJugador; i++) assert.equal((await reportar(clara)).estado, 400);
  rechazado(await reportar(clara), /^Enviaste demasiados reportes seguidos\./);
  assert.equal((await reportar(diego)).estado, 400, "otro jugador sigue pudiendo reportar");
}

function abrirVivo(persona, mesa, ip) {
  const ws = new WebSocket(`ws://127.0.0.1:${puerto}/api/mesas/${mesa}/vivo`, "truco.v1",
    { headers: { Cookie: persona.cookie, Origin: web.origin, "X-Forwarded-For": ip } });
  ws.on("error", () => {});
  return { ws, abierta: once(ws, "open"), cierre: once(ws, "close").then(([codigo, motivo]) => ({ codigo, motivo: String(motivo) })) };
}

async function verificarVivo({ ana, bruno }) {
  const ip = "198.51.100.40";
  const [mesaAna, mesaBruno] = [mesas[0], mesas.at(-1)];
  const abiertas = [];
  try {
    for (let i = 0; i < topes.vivoJugador; i++) {
      const conexion = abrirVivo(ana, mesaAna, ip);
      abiertas.push(conexion);
      await conexion.abierta;
    }
    const sobrante = abrirVivo(ana, mesaAna, ip);
    assert.deepEqual(await sobrante.cierre,
      { codigo: 4429, motivo: "Tenés demasiadas mesas abiertas a la vez. Cerrá alguna y volvé a intentar." });
    const deBruno = abrirVivo(bruno, mesaBruno, ip);
    abiertas.push(deBruno);
    await deBruno.abierta;
  } finally {
    for (const { ws } of abiertas) ws.close();
    await Promise.all(abiertas.map(c => c.cierre));
  }
}

try {
  assert.ok(topes.mesasJugador > 0 && topes.ingresoIp > 0 && topes.reportesJugador > 0 && topes.vivoJugador > 0,
    "check:stack prueba los topes activos");
  const personas = await verificarMesas();
  await verificarIngreso();
  await verificarReportes();
  await verificarVivo(personas);
  console.log(`Topes verificados: ${topes.mesasJugador} mesas, ${topes.reportesJugador} reportes y ${topes.vivoJugador} conexiones por jugador; ${topes.ingresoIp} ingresos por IP.`);
} finally {
  for (const tabla of ["comandos", "manos", "asientos"]) await pool.query("DELETE FROM juego." + tabla + " WHERE mesa = ANY($1::uuid[])", [mesas]);
  await pool.query("DELETE FROM juego.mesas WHERE id = ANY($1::uuid[])", [mesas]);
  await pool.query("DELETE FROM juego.sesiones WHERE jugador = ANY($1::uuid[])", [jugadores]);
  await pool.query("DELETE FROM juego.jugadores WHERE id = ANY($1::uuid[])", [jugadores]);
  await pool.end();
}
