// Ejecutar desde api con node --input-type=module en una base descartable.
// Sin argumentos (modo simulado) monta las rutas de la mesa con las salas de LiveKit en memoria.
// «preparar» y «comprobar» usan la API y el servicio voz reales: los ejecuta scripts/verificar-voz-propia-real.sh.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import pg from "pg";
import { configLiveKit, crearSalas } from "./livekit.ts";
import { crearRutasMesas } from "./mesas.ts";
import { crearVozPropia } from "./voz-propia.ts";

const modo = process.argv[2] ?? "simulado";
const real = modo !== "simulado";
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
const origen = new URL(process.env.WEB_ORIGIN);
const config = real ? configLiveKit() : {
  clave: "ensayo-voz", secreto: "s".repeat(64), interna: new URL("http://voz.invalid"), publica: "wss://voz.invalid/voz",
};
if (!config) throw Error("Falta la configuración de la voz propia (VOZ_PROPIA_HABILITADA=1 y LIVEKIT_*).");

/** Salas de LiveKit en memoria: registran lo que la API pide y aceptan fallas a pedido. */
function salasSimuladas() {
  const salas = new Map();
  const fallos = { crear: false };
  return {
    salas: {
      async crear(sala, maximo) {
        if (fallos.crear) throw new (await import("./livekit.ts")).FalloLiveKit();
        if (!salas.has(sala)) salas.set(sala, { maximo, participantes: new Map() });
      },
      async listar() { return [...salas.keys()]; },
      async participantes(sala) { return [...(salas.get(sala)?.participantes.values() ?? [])]; },
      async sacar(sala, identidad) { salas.get(sala)?.participantes.delete(identidad); },
      async cerrar(sala) { salas.delete(sala); },
    },
    fallos, mapa: salas,
  };
}

const sim = real ? null : salasSimuladas();
const salas = sim?.salas ?? crearSalas(config);
const avisos = [];
const vozPropia = crearVozPropia(pool, config, salas, mesa => avisos.push(mesa));
const rutasConVoz = crearRutasMesas(pool, origen, () => {}, undefined, false, undefined, vozPropia);
const rutasSinVoz = crearRutasMesas(pool, origen, () => {}, undefined, false);

async function servir(rutas) {
  const server = createServer((req, res) => { rutas(req, res).catch(() => res.writeHead(503).end()); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { server, base: "http://127.0.0.1:" + server.address().port };
}
// En los modos reales, las rutas son las del server.ts que corre en el mismo contenedor.
const conVoz = real ? { server: null, base: "http://127.0.0.1:" + (process.env.PORT ?? 3001) } : await servir(rutasConVoz);
const sinVoz = real ? { server: null } : await servir(rutasSinVoz);
const emisor = "ensayo-voz-propia-" + randomUUID();

async function persona() {
  const secreto = randomBytes(32).toString("base64url");
  const { rows: [j] } = await pool.query(`INSERT INTO juego.jugadores(emisor,sujeto,nombre)
    VALUES ($1,$2,'Prueba automática') RETURNING id`, [emisor, randomUUID()]);
  await pool.query("INSERT INTO juego.sesiones(clave,jugador) VALUES ($1,$2)", [createHash("sha256").update(secreto).digest("hex"), j.id]);
  return { cookie: "truco_sesion=" + secreto, id: j.id };
}
async function post(base, ruta, cookie, datos = {}, origin = origen.origin) {
  const r = await fetch(base + ruta, { method: "POST", headers: { origin, ...(cookie && { cookie }), "content-type": "application/json" },
    body: JSON.stringify(datos), signal: AbortSignal.timeout(30000) });
  return { status: r.status, retry: r.headers.get("retry-after"), body: await r.json().catch(() => ({})) };
}
async function leer(base, ruta, cookie) {
  const r = await fetch(base + ruta, { headers: { cookie }, signal: AbortSignal.timeout(30000) });
  assert.equal(r.status, 200, ruta);
  return r.json();
}
const carga = token => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));

/** Una mesa 1v1 con dos personas sentadas. */
async function mesaDeDos() {
  const a = await persona();
  const b = await persona();
  const creada = await post(conVoz.base, "/api/mesas", a.cookie, { modo: "1v1", publica: false });
  assert.equal(creada.status, 201);
  const invitacion = new URL(creada.body.invitacion).searchParams.get("invitacion");
  assert.equal((await post(conVoz.base, "/api/invitaciones/" + invitacion + "/unirse", b.cookie)).status, 200);
  return { id: creada.body.id, a, b, ruta: "/api/mesas/" + creada.body.id };
}

async function probarToken() {
  const { id, a, b, ruta } = await mesaDeDos();
  const ajeno = await persona();
  const voz = ruta + "/voz-propia";

  assert.equal((await post(conVoz.base, voz, null)).status, 401);
  assert.equal((await post(conVoz.base, voz, a.cookie, {}, "https://example.invalid")).status, 403);
  const sinAsiento = await post(conVoz.base, voz, ajeno.cookie);
  assert.deepEqual([sinAsiento.status, sinAsiento.body.error], [404, "No se encontró tu mesa."]);

  const vista = await leer(conVoz.base, ruta, a.cookie);
  assert.equal(vista.vozPropiaDisponible, true);
  assert.ok(vista.asientos.every(asiento => asiento.enVoz === false));

  const r = await post(conVoz.base, voz, a.cookie);
  assert.equal(r.status, 200);
  assert.equal(r.body.url, config.publica);
  assert.ok(Date.parse(r.body.vence) > Date.now());
  const claims = carga(r.body.token);
  assert.equal(claims.sub, "asiento-" + vista.miAsiento);
  assert.equal(claims.video.room, "mesa-" + id);
  if (sim) assert.equal(sim.mapa.get("mesa-" + id).maximo, 2);

  const apagada = await post(sinVoz.base, voz, a.cookie);
  assert.deepEqual([apagada.status, apagada.body.error], [503, "La voz de la mesa está desactivada."]);
  const vistaSinVoz = await leer(sinVoz.base, ruta, a.cookie);
  assert.equal("vozPropiaDisponible" in vistaSinVoz, false);
  assert.ok(vistaSinVoz.asientos.every(asiento => !("enVoz" in asiento)));

  // La sobremesa se mide desde la fecha del cierre del chico.
  await pool.query(`INSERT INTO juego.eventos_chico(mesa,mano,posicion,secuencia,build,evento)
    VALUES ($1,1,1,1,'prueba',jsonb_build_object('tipo','cierre','fecha',now()-interval '29 minutes'))`, [id]);
  assert.equal((await post(conVoz.base, voz, b.cookie)).status, 200);
  await pool.query(`UPDATE juego.eventos_chico SET evento=evento||jsonb_build_object('fecha',now()-interval '31 minutes')
    WHERE mesa=$1`, [id]);
  const vencida = await post(conVoz.base, voz, b.cookie);
  assert.deepEqual([vencida.status, vencida.body.error], [410, "Terminó la sobremesa de voz de esta partida."]);

  if (sim) {
    const otra = await mesaDeDos();
    sim.fallos.crear = true;
    const caida = await post(conVoz.base, otra.ruta + "/voz-propia", otra.a.cookie);
    assert.deepEqual([caida.status, caida.body.error], [503, "La voz no está disponible. El juego sigue."]);
    await leer(conVoz.base, otra.ruta, otra.a.cookie);
    sim.fallos.crear = false;

    for (let i = 0; i < 5; i++) assert.equal((await post(conVoz.base, otra.ruta + "/voz-propia", otra.a.cookie)).status, 200);
    const espera = await post(conVoz.base, otra.ruta + "/voz-propia", otra.a.cookie);
    assert.equal(espera.status, 429);
    assert.ok(Number(espera.retry) >= 1);

    await pool.query("UPDATE juego.asientos SET cedido=true WHERE mesa=$1 AND jugador=$2", [otra.id, otra.b.id]);
    assert.equal((await post(conVoz.base, otra.ruta + "/voz-propia", otra.b.cookie)).status, 404);
  }
}

async function probarCancelada() {
  const { id, a, ruta } = await mesaDeDos();
  await pool.query("UPDATE juego.mesas SET cancelada=now() WHERE id=$1", [id]);
  const r = await post(conVoz.base, ruta + "/voz-propia", a.cookie);
  assert.deepEqual([r.status, r.body.error], [409, "La mesa se canceló."]);
}

/** Simulado: los webhooks llegan como eventos y la revisión usa la base real para decidir a quién sacar. */
async function probarPresencia() {
  const { id, a, b, ruta } = await mesaDeDos();
  const sala = "mesa-" + id;
  let n = 0;
  /** Entra a la sala simulada con los metadatos del token que la API le dio a esa persona. */
  async function entrar(persona) {
    const r = await post(conVoz.base, ruta + "/voz-propia", persona.cookie);
    assert.equal(r.status, 200);
    const claims = carga(r.body.token);
    const conexion = { identidad: claims.sub, sid: "PA_" + ++n, metadatos: claims.metadata };
    sim.mapa.get(sala).participantes.set(conexion.identidad, conexion);
    await vozPropia.evento({ tipo: "entro", sala, salaSid: "RM_1", ...conexion });
    return conexion;
  }
  const yo = (await leer(conVoz.base, ruta, a.cookie)).miAsiento;
  const otro = (await leer(conVoz.base, ruta, b.cookie)).miAsiento;
  await entrar(a);
  const deB = await entrar(b);
  assert.ok(avisos.includes(id), "entrar a la voz avisa a la mesa");
  const vistaB = await leer(conVoz.base, ruta, b.cookie);
  assert.deepEqual([vistaB.asientos[yo].enVoz, vistaB.asientos[otro].enVoz], [true, true]);

  // b se va antes del reparto y una persona nueva ocupa su asiento: el token viejo de b ya no sirve.
  await pool.query("DELETE FROM juego.asientos WHERE mesa=$1 AND jugador=$2", [id, b.id]);
  const c = await persona();
  const invitacion = (await pool.query("SELECT invitacion FROM juego.mesas WHERE id=$1", [id])).rows[0].invitacion;
  assert.equal((await post(conVoz.base, "/api/invitaciones/" + invitacion + "/unirse", c.cookie)).status, 200);
  assert.equal((await leer(conVoz.base, ruta, c.cookie)).miAsiento, otro, "la persona nueva ocupa el asiento libre");
  await vozPropia.revisarMesa(id);
  assert.deepEqual([...vozPropia.enVoz(id)], [yo]);
  assert.equal(sim.mapa.get(sala).participantes.has("asiento-" + otro), false, "la revisión saca a b de la sala");
  // b vuelve a entrar con sus metadatos viejos: la entrada lo saca y la mesa no lo marca.
  sim.mapa.get(sala).participantes.set(deB.identidad, { ...deB, sid: "PA_reingreso" });
  await vozPropia.evento({ tipo: "entro", sala, salaSid: "RM_1", ...deB, sid: "PA_reingreso" });
  assert.equal(sim.mapa.get(sala).participantes.has("asiento-" + otro), false, "el reingreso con el token viejo sale de la sala");
  assert.deepEqual([...vozPropia.enVoz(id)], [yo]);
  await entrar(c);
  assert.deepEqual([...vozPropia.enVoz(id)].sort(), [yo, otro].sort(), "la persona nueva entra con su propio token");

  await pool.query("UPDATE juego.asientos SET cedido=true WHERE mesa=$1 AND jugador=$2", [id, c.id]);
  await vozPropia.revisarMesa(id);
  assert.deepEqual([...vozPropia.enVoz(id)], [yo]);

  await vozPropia.sacarJugador(a.id);
  assert.deepEqual([...vozPropia.enVoz(id)], []);
  assert.equal(sim.mapa.get(sala).participantes.size, 0);

  await entrar(a);
  await pool.query("UPDATE juego.mesas SET cancelada=now() WHERE id=$1", [id]);
  await vozPropia.revisarMesa(id);
  assert.equal(sim.mapa.has(sala), false, "la sala de una mesa cancelada se cierra");
  assert.deepEqual([...vozPropia.enVoz(id)], []);
}

/** Real, primera parte: la API crea la sala en LiveKit y LiveKit acepta sus tokens. Imprime los datos de la mesa. */
async function prepararReal() {
  const mesa = await mesaDeDos();
  const ajeno = await persona();
  assert.equal((await post(conVoz.base, mesa.ruta + "/voz-propia", ajeno.cookie)).status, 404);
  const jugadores = [];
  for (const p of [mesa.a, mesa.b]) {
    const asiento = (await leer(conVoz.base, mesa.ruta, p.cookie)).miAsiento;
    const r = await post(conVoz.base, mesa.ruta + "/voz-propia", p.cookie);
    assert.equal(r.status, 200);
    const validado = await fetch(new URL("/rtc/validate?access_token=" + encodeURIComponent(r.body.token), config.interna));
    assert.equal(validado.status, 200, "LiveKit rechazó el token que emitió la API");
    jugadores.push({ ...p, asiento, metadatos: carga(r.body.token).metadata });
  }
  assert.ok((await salas.listar()).includes("mesa-" + mesa.id), "La API no creó la sala en LiveKit");
  return { id: mesa.id, ruta: mesa.ruta, sala: "mesa-" + mesa.id, jugadores };
}

async function esperar(condicion, ms, mensaje) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    if (await condicion()) return;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.fail(mensaje);
}

/**
 * Real, segunda parte, con la reconciliación periódica apagada (VOZ_REVISION_MS largo): la presencia solo puede
 * llegar por los webhooks firmados de LiveKit, y la salida del asiento solo por la revisión que dispara la mesa.
 */
async function comprobarReal({ id, ruta, sala, jugadores: [a, b] }) {
  const enVoz = async () => JSON.stringify((await leer(conVoz.base, ruta, a.cookie)).asientos
    .filter(asiento => asiento.enVoz).map(asiento => asiento.asiento).sort());
  await esperar(async () => await enVoz() === JSON.stringify([a.asiento, b.asiento].sort()), 20_000,
    "Los webhooks de LiveKit no marcaron a los dos asientos en la voz");
  const salida = await post(conVoz.base, ruta + "/abandonar", b.cookie);
  assert.equal(salida.status, 204, "El segundo jugador no pudo dejar la mesa");
  await esperar(async () => !await estaEnLaSala(sala, b.asiento), 15_000,
    "Dejar la mesa no sacó de la sala de voz a ese asiento");
  await esperar(async () => await enVoz() === JSON.stringify([a.asiento]), 15_000,
    "La vista sigue mostrando en la voz al asiento que dejó la mesa");
  assert.ok(await estaEnLaSala(sala, a.asiento), "El otro asiento sigue en la sala");
}

async function estaEnLaSala(sala, asiento) {
  return (await salas.participantes(sala)).some(p => p.identidad === "asiento-" + asiento);
}

/** Real, tercera parte: quien dejó la mesa vuelve a entrar con su token viejo y la API lo vuelve a sacar. */
async function comprobarReingreso({ ruta, sala, jugadores: [a, b] }) {
  await esperar(async () => !await estaEnLaSala(sala, b.asiento), 15_000, "El reingreso con el token viejo sigue en la sala");
  await new Promise(resolve => setTimeout(resolve, 3000));
  assert.equal(await estaEnLaSala(sala, b.asiento), false, "El reingreso con el token viejo volvió a la sala");
  const enVoz = (await leer(conVoz.base, ruta, a.cookie)).asientos.filter(asiento => asiento.enVoz).map(asiento => asiento.asiento);
  assert.deepEqual(enVoz, [a.asiento], "La mesa marca en la voz a quien reingresó con el token viejo");
}

let fallo = false;
try {
  if (modo === "preparar") console.log(JSON.stringify(await prepararReal()));
  else if (modo === "comprobar") await comprobarReal(JSON.parse(process.argv[3]));
  else if (modo === "reingreso") {
    await comprobarReingreso(JSON.parse(process.argv[3]));
    console.log("ok voz propia con LiveKit");
  } else {
    await probarToken();
    await probarCancelada();
    await probarPresencia();
    console.log("ok voz propia simulada");
  }
} catch (e) {
  fallo = true;
  console.error("Falló la verificación de la voz propia:", e instanceof assert.AssertionError ? e.message : String(e?.message));
} finally {
  for (const { server } of [conVoz, sinVoz]) if (server) await new Promise(resolve => server.close(resolve));
  await pool.end();
}
if (fallo) process.exitCode = 1;
