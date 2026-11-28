// Corre contra la API y PostgreSQL de check:stack. El vector de pico también se usa en los tests del motor.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { repartirTercetosDB } from "./partidas-tercetos.ts";
import { iniciarReplayDB } from "./replay-db.ts";

const pico = JSON.parse(process.argv[2]);
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const salon = "/salon/mesas";
const asientos = [0, 1, 2, 3, 4, 5];
const redondilla = {
  versionReparto: "online-2", reglaFlor: "inmediata-v2", dador: 5, mano: 0, muestra: "copas-06",
  manos: [
    ["copas-02", "bastos-01", "oros-04"], ["bastos-06", "copas-03", "oros-06"],
    ["copas-04", "espadas-06", "oros-07"], ["oros-12", "bastos-07", "espadas-07"],
    ["oros-02", "espadas-12", "bastos-03"], ["oros-10", "espadas-04", "copas-07"],
  ],
};

async function cuenta() {
  const token = randomUUID();
  const { rows: [fila] } = await pool.query("INSERT INTO juego.jugadores(emisor,sujeto,nombre) VALUES ('mirar-tercetos',$1,'Nombre reservado') RETURNING id", [token]);
  await pool.query("INSERT INTO juego.sesiones(clave,jugador) VALUES ($1,$2)", [createHash("sha256").update(token).digest("hex"), fila.id]);
  return { id: fila.id, cookie: "truco_sesion=" + token };
}
const personas = await Promise.all([...asientos, 6].map(cuenta));
const lector = personas[6];
const detalle = id => salon + "/" + id + "?vista=2";
const partidaDelAsiento = (id, asiento) => json(personas[asiento], "/mesas/" + id + "/partida");

async function pedir(persona, ruta, datos, tag) {
  return fetch("http://127.0.0.1:3001/api" + ruta, {
    method: datos ? "POST" : "GET",
    headers: { Origin: process.env.WEB_ORIGIN, "Content-Type": "application/json", ...(persona && { Cookie: persona.cookie }),
      ...(tag && { "If-None-Match": tag }) },
    body: datos && JSON.stringify(datos),
  });
}

async function json(persona, ruta, datos, status = 200) {
  const respuesta = await pedir(persona, ruta, datos);
  const cuerpo = await respuesta.json();
  assert.equal(respuesta.status, status, ruta + " " + JSON.stringify(cuerpo));
  return cuerpo;
}

async function mirar(ruta, persona = lector) {
  const r = await pedir(persona, ruta);
  const cuerpo = await r.text();
  assert.equal(r.status, 200, ruta + " " + cuerpo);
  const datos = JSON.parse(cuerpo);
  const tag = r.headers.get("etag");
  assert.equal(r.headers.get("cache-control"), "private, no-cache");
  assert.equal(tag, '"' + datos.versionPublica + '"');
  return { cuerpo, datos, tag };
}

// #483 instala el lector antes del alta pública. La prueba llena una mesa humana privada real y
// habilita su publicación en la base descartable antes de escribir el primer evento de reparto.
async function crear(alPie = false) {
  const m = await json(personas[0], "/mesas", { modo: "3v3", meta: pico.meta, ...(alPie && { versionSenas: "senas-pie-v1" }) }, 201);
  const token = new URL(m.invitacion).searchParams.get("invitacion");
  for (const a of asientos.slice(1)) await json(personas[a], "/invitaciones/" + token + "/unirse", {});
  await pool.query("UPDATE juego.mesas SET publica=true WHERE id=$1", [m.id]);
  return m.id;
}

async function repartir(id, numero, version, puntos, reparto, alPie = false) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const estado = await repartirTercetosDB(db, id, numero, version, puntos, pico.meta, asientos, reparto, alPie);
    await iniciarReplayDB(db, id, "triples", asientos, estado, numero);
    await db.query("COMMIT");
  } catch (e) { await db.query("ROLLBACK"); throw e; } finally { db.release(); }
}

const jugar = (id, version, { asiento, tipo, carta }) => json(personas[asiento], "/mesas/" + id + "/acciones", {
  id: randomUUID(), version, accion: { tipo, ...(carta && { carta }) },
});

async function huella(id) {
  const tablas = ["mesas", "asientos", "manos", "comandos", "turnos_bot", "inferencias", "eventos_chico", "replays_chico", "voz_discord"];
  return Promise.all(tablas.map(async t => {
    const clave = t === "mesas" ? "id" : "mesa";
    const { rows } = await pool.query(`SELECT xmin::text AS revision, to_jsonb(t) AS fila FROM juego.${t} t WHERE ${clave}=$1 ORDER BY to_jsonb(t)::text`, [id]);
    return rows;
  }));
}

function comprobarPrivacidad(mesa, reparto) {
  const emitidas = new Set([mesa.tablero, ...mesa.historialLances].flatMap(l => l.acciones.filter(a => a.tipo === "carta").map(a => a.carta)));
  const texto = JSON.stringify(mesa);
  for (const carta of reparto.manos.flat()) if (!emitidas.has(carta)) assert.ok(!texto.includes('"' + carta + '"'), "Carta privada: " + carta);
  for (const campo of ["manos", "cartas", "restantes", "reparto", "semilla", "legales", "porDeclararFlor", "pruebasDeTantos", "tantosPropios",
    "pie", "grupos", "gestos", "sena", "invitacion", "token", "bot", "propuesta", "version"]) {
    assert.ok(!texto.includes('"' + campo + '":'), "Campo privado en el cuerpo público: " + campo);
  }
  for (const valor of [...personas.map(p => p.id), "Nombre reservado"]) assert.ok(!texto.includes(valor));
}

async function comparar(id, reparto) {
  const { datos, tag } = await mirar(detalle(id));
  assert.equal(datos.formato, "triples");
  assert.deepEqual(datos.asientos.map(a => a.asiento), asientos);
  comprobarPrivacidad(datos, reparto);
  const jugadores = await Promise.all(asientos.map(a => partidaDelAsiento(id, a)));
  for (const partida of jugadores) {
    assert.deepEqual(datos.lance, partida.lance);
    assert.deepEqual(datos.puntos, partida.puntos);
    for (const clave of ["acciones", "cobros", "resultado", "vueltas", "valorTruco", "resumenTantos", "indiceCobroLateral"]) {
      assert.deepEqual(datos.tablero[clave], partida.vista[clave], "Vigente: " + clave);
    }
    const previos = partida.historialLances.filter(l => l.duelo !== partida.lance.duelo);
    assert.equal(datos.historialLances.length, previos.length);
    for (const [i, archivo] of previos.entries()) {
      for (const clave of ["tipo", "duelo", "activos", "acciones", "cobros", "resultado", "puntos", "vueltas", "indiceCobroLateral"]) {
        assert.deepEqual(datos.historialLances[i][clave], archivo[clave], "Archivo: " + clave);
      }
    }
  }
  assert.equal((await pedir(lector, detalle(id), undefined, tag)).status, 304);
  return { datos, jugadores };
}

async function probarRedondilla() {
  const id = await crear(true);
  assert.equal((await pedir(lector, detalle(id))).status, 404);
  await repartir(id, 1, 1, [0, 0], redondilla, true);
  const lista = await mirar(salon + "?vista=2");
  assert.equal(lista.datos.versionVista, 2);
  const fila = lista.datos.mesas.find(m => m.id === id);
  assert.deepEqual([fila.modo, fila.formato, fila.humanos, fila.computadoras], ["3v3", "triples", 6, 0]);
  for (const opcion of ["", "?vista=999"]) {
    const anterior = await mirar(salon + opcion);
    assert.ok(!Object.hasOwn(anterior.datos, "versionVista") && !anterior.datos.mesas.some(m => m.id === id));
    assert.equal((await pedir(lector, salon + "/" + id + opcion, undefined, "*")).status, 404);
    assert.equal((await pedir(lector, salon + "/" + id + "/voz" + opcion, {}, "*")).status, 404);
  }
  const voz = salon + "/" + id + "/voz?vista=2";
  assert.equal((await pedir(lector, voz, {})).status, 503); // check:stack se levanta sin Discord.
  assert.equal((await pedir(null, detalle(id), undefined, "*")).status, 401);
  await json(lector, "/mesas/" + id + "/partida", undefined, 404);
  await json(lector, "/mesas", { modo: "3v3" }, 403);
  const palabra = await json(personas[4], "/mesas/" + id + "/indicaciones", {
    id: randomUUID(), version: 1, indicacion: { destinatario: 0, frase: "veni", vuelta: 1 },
  });
  await jugar(id, palabra.version, { asiento: 0, tipo: "carta", carta: "oros-04" });
  const { datos, jugadores } = await comparar(id, redondilla);
  assert.deepEqual(datos.lance, { tipo: "redondilla", duelo: null, activos: asientos });
  assert.deepEqual(datos.tablero.indicaciones, palabra.indicaciones);
  assert.equal(datos.tablero.indicaciones.length, 1);
  const gesto = p => p.pie.grupos.find(g => g.emisor === 0)?.gestos;
  assert.deepEqual(gesto(jugadores[4]), ["cejas", "labios-derecha"]);
  assert.equal(gesto(jugadores[1]), undefined);

  // Se vuelve a proyectar la misma carta jugada y palabra pública, con una mano privada distinta.
  const anterior = await mirar(detalle(id));
  const antesLista = await mirar(salon + "?vista=2");
  const alterna = structuredClone(redondilla);
  alterna.manos[0] = ["copas-11", "espadas-01", "oros-04"];
  await pool.query("UPDATE juego.manos SET reparto=$2, version=version+1 WHERE mesa=$1 AND numero=1", [id, alterna]);
  const siguiente = await partidaDelAsiento(id, 4);
  assert.notDeepEqual(gesto(siguiente), gesto(jugadores[4]));
  assert.deepEqual((await partidaDelAsiento(id, 0)).vista.cartas, alterna.manos[0].slice(0, 2));
  const huellaAntes = await huella(id);
  assert.deepEqual(await mirar(detalle(id), personas[4]), anterior);
  assert.deepEqual(await mirar(salon + "?vista=2"), antesLista);
  assert.equal((await pedir(lector, detalle(id), undefined, anterior.tag)).status, 304);
  assert.deepEqual(await huella(id), huellaAntes);

  await pool.query("UPDATE juego.mesas SET ultimo_hecho_publico=now()-interval '6 minutes' WHERE id=$1", [id]);
  assert.ok(!(await mirar(salon + "?vista=2")).datos.mesas.some(m => m.id === id));
  const pausa = await mirar(detalle(id));
  assert.deepEqual(pausa.datos.tablero, anterior.datos.tablero);
  assert.equal((await pedir(lector, detalle(id), undefined, pausa.tag)).status, 304);
  assert.equal((await pedir(lector, voz, {})).status, 404);
  await pool.query("UPDATE juego.mesas SET publica=false WHERE id=$1", [id]);
  assert.equal((await pedir(lector, detalle(id), undefined, pausa.tag)).status, 404);
}

async function probarPico(ultimo) {
  const id = await crear();
  const puntos = ultimo === 3 ? [12, 1] : pico.puntosInicio;
  // El reparto previo rota el dador y su retiro acredita el tanto que abre este vector.
  await repartir(id, 1, 1, [puntos[0], puntos[1] - 1], { ...redondilla, dador: 3, mano: 4 });
  const retiro = await jugar(id, 1, { asiento: 4, tipo: "mazo" });
  assert.deepEqual(retiro.puntos, puntos);
  const reparto = structuredClone(pico.reparto);
  let acciones = pico.acciones;
  if (ultimo === 1) {
    [reparto.manos[0], reparto.manos[2]] = [reparto.manos[2], reparto.manos[0]];
    [reparto.manos[3], reparto.manos[5]] = [reparto.manos[5], reparto.manos[3]];
    reparto.reglaFlor = "inmediata-v2";
    acciones = [[5, "flor"], [2, "flor"], [2, "contraflor-al-resto"], [5, "quiero"]].map(([asiento, tipo]) => ({ asiento, tipo }));
  } else if (ultimo === 3) {
    acciones = [...acciones.slice(0, 2), { asiento: 5, tipo: "carta", carta: "bastos-01" }, { asiento: 2, tipo: "carta", carta: "espadas-06" },
      ...acciones.slice(2, 5), { asiento: 3, tipo: "quiero" }, { asiento: 0, tipo: "mazo" }, { asiento: 1, tipo: "mazo" }, { asiento: 4, tipo: "paso-flor" }];
  }
  let version = retiro.version + 1;
  await repartir(id, pico.numero, version, puntos, reparto);
  const inicio = await comparar(id, reparto);
  assert.deepEqual(inicio.datos.lance, { tipo: "pico-a-pico", duelo: 1, activos: [5, 2] });
  for (const [i, accion] of acciones.entries()) {
    const p = await jugar(id, version, accion);
    version = p.version;
    if (ultimo === 1 && i === 0) {
      const { jugadores } = await comparar(id, reparto);
      assert.deepEqual(jugadores.map(j => j.vista.porDeclararFlor), [null, null, 2, null, null, null]);
    }
  }
  // El lector no sondeó el segundo duelo: esta sola respuesta debe entregarlo entero y una sola vez.
  const { datos, jugadores } = await comparar(id, reparto);
  assert.equal(datos.lance.duelo, ultimo);
  assert.deepEqual(datos.historialLances.map(l => l.duelo), [1, 2].slice(0, ultimo - 1));
  assert.ok(datos.tablero.resultado && jugadores[0].vista.pruebasDeTantos?.length);
  assert.deepEqual(datos.puntos, ultimo === 3 ? [19, 2] : [26, 11]);
  if (ultimo === 3) {
    assert.deepEqual(datos.historialLances[0].vueltas[0].jugadas.map(j => j.carta), ["bastos-01", "espadas-06"]);
    assert.deepEqual(datos.historialLances[0].cobros[0].comparacionEnvido, {
      indiceAccion: 1, participantes: [{ asiento: 5, total: 4 }, { asiento: 2, total: 37 }],
    });
    assert.deepEqual(datos.historialLances[1].cobros[0].comparacionFlor, {
      indiceAccion: 2, participantes: [{ asiento: 0, total: 38 }],
    });
    assert.deepEqual(datos.tablero.acciones, [{ asiento: 1, tipo: "mazo" }]);
    const proximo = await json(personas[0], "/mesas/" + id + "/siguiente", { id: randomUUID(), version });
    const siguiente = await mirar(detalle(id));
    assert.equal(siguiente.datos.manoNumero, 3);
    assert.equal(siguiente.datos.lance.tipo, "redondilla");
    assert.deepEqual(siguiente.datos.historialLances, []);
    assert.deepEqual(siguiente.datos.puntos, proximo.puntos);
  } else {
    assert.equal(datos.estado, "terminada");
    assert.equal(datos.cierreChico.ganador, 0);
    assert.ok(!(await mirar(salon + "?vista=2")).datos.mesas.some(m => m.id === id));
    assert.deepEqual((await mirar(detalle(id))).datos, datos);
  }
}

const { rows: [permiso] } = await pool.query("SELECT audiencia, jugadores FROM juego.funciones WHERE clave='tercetos'");
try {
  await pool.query("UPDATE juego.funciones SET audiencia='seleccionados', jugadores=$1 WHERE clave='tercetos'", [asientos.map(a => personas[a].id)]);
  await probarRedondilla();
  for (const ultimo of [1, 2, 3]) await probarPico(ultimo);
  console.log("Salón de tercetos: seis asientos, privacidad, lecturas condicionales, redondilla y cierres en los tres duelos verificados.");
} finally {
  await pool.query("UPDATE juego.funciones SET audiencia=$1, jugadores=$2 WHERE clave='tercetos'", [permiso.audiencia, permiso.jugadores]);
  await pool.end();
}
