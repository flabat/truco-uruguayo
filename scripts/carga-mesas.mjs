// Cliente de carga de scripts/medir-capacidad.sh (#526). Corre en la Mac, fuera de la VM limitada, y habla con
// Caddy por HTTPS y WSS como la app. No crea cuentas: recibe sesiones ya cargadas en juego.sesiones.
//
// Modo "humanos": cada mesa tiene un jugador simulado y computadoras en el resto de los asientos. El jugador
// mira la mesa por WebSocket, relee su vista en cada aviso y juega una acción legal al azar después de pensar.
// Al cerrar el chico abre otra mesa. Cada mesa tiene espectadores que consultan /api/salon/mesas/<id> cada dos
// segundos con If-None-Match, igual que el visor de la app: un espectador no usa WebSocket.
// Modo "computadoras": el orquestador crea ensayos entre computadoras, que no pueden ser públicos. Nadie los
// mira, así que el cliente sólo marca el tiempo; la carga sale de juego.inferencias.
import { readFileSync, writeFileSync } from "node:fs";
import { Agent, request } from "node:https";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import WebSocket from "ws";

const { values: o } = parseArgs({ options: {
  base: { type: "string" }, host: { type: "string", default: "mesa.internal" }, ca: { type: "string" },
  sesiones: { type: "string" }, modo: { type: "string", default: "humanos" }, mesas: { type: "string", default: "200" },
  duracion: { type: "string", default: "600" }, espectadores: { type: "string", default: "1" },
  pensar: { type: "string", default: "1500-4000" }, rampa: { type: "string", default: "60" }, salida: { type: "string" },
} });
if (!o.base || !o.ca || !o.sesiones || !["humanos", "computadoras"].includes(o.modo)) {
  console.error("Uso: node scripts/carga-mesas.mjs --base https://127.0.0.1:PUERTO --ca root.crt --sesiones sesiones.json"
    + " [--modo humanos|computadoras] [--mesas 200] [--duracion 600] [--espectadores 1] [--pensar 1500-4000] [--rampa 60] [--salida r.json]");
  process.exit(2);
}
const base = new URL(o.base);
const origin = `https://${o.host}`;
const mesas = Number(o.mesas), duracion = Number(o.duracion) * 1000, rampa = Number(o.rampa) * 1000;
const espectadoresPorMesa = Number(o.espectadores);
const [pensarMin, pensarMax] = o.pensar.split("-").map(Number);
const sesiones = JSON.parse(readFileSync(o.sesiones, "utf8"));
const ca = readFileSync(o.ca);
const agente = new Agent({ keepAlive: true, maxSockets: 1024, ca, servername: o.host });

const inicio = Date.now();
let terminando = false;
let activasAlFinal;
const muestras = { jugada: [], esperaComputadora: [], lectura: [], espectador: [], conexion: [] };
// Las muestras posteriores a la rampa y a un minuto de asentamiento forman el régimen estable.
const estables = Object.fromEntries(Object.keys(muestras).map(k => [k, []]));
function medir(clave, valor) {
  muestras[clave].push(valor);
  if (Date.now() - inicio > rampa + 60_000) estables[clave].push(valor);
}
const cuentas = { jugadas: 0, repartos: 0, indicaciones: 0, chicos: 0, mesasCreadas: 0, lecturas: 0, consultasEspectador: 0,
  noModificadas: 0, desconexiones: 0, reconexiones: 0, refrescos: 0 };
const errores = new Map();
function error(tipo) { errores.set(tipo, (errores.get(tipo) ?? 0) + 1); }
const esperar = ms => new Promise(r => setTimeout(r, ms));
const azar = (a, b) => a + Math.random() * (b - a);

function http(sesion, metodo, ruta, cuerpo, extra = {}) {
  const datos = cuerpo === undefined ? undefined : JSON.stringify(cuerpo);
  return new Promise((resolve, reject) => {
    const r = request({ agent: agente, host: base.hostname, port: base.port, servername: o.host, method: metodo, path: ruta,
      timeout: 30_000, headers: { Host: o.host, Origin: origin, Cookie: `truco_sesion=${sesion}`, ...extra,
        ...(datos && { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(datos) }) } }, res => {
      const partes = [];
      res.on("data", p => partes.push(p));
      res.on("end", () => {
        const texto = Buffer.concat(partes).toString();
        let json = null;
        try { json = texto ? JSON.parse(texto) : null; } catch { /* Caddy puede responder texto. */ }
        resolve({ status: res.statusCode, json, etag: res.headers.etag });
      });
    });
    r.on("timeout", () => r.destroy(new Error("timeout")));
    r.on("error", reject);
    r.end(datos);
  });
}

async function api(sesion, metodo, ruta, cuerpo) {
  let r;
  try { r = await http(sesion, metodo, ruta, cuerpo); } catch (e) { error(`red ${metodo} ${tipoRuta(ruta)}: ${e.message}`); throw e; }
  if (r.status >= 300) {
    error(`HTTP ${r.status} ${metodo} ${tipoRuta(ruta)}${r.json?.error ? ": " + r.json.error : ""}`);
    throw new Error(`HTTP ${r.status}`);
  }
  return r.json;
}
const tipoRuta = ruta => ruta.replace(/[0-9a-f-]{36}/g, ":id");

function accionAlAzar(vista) {
  const posibles = vista.legales.filter(t => t !== "mazo");
  const tipo = (posibles.length ? posibles : vista.legales)[Math.floor(Math.random() * (posibles.length || vista.legales.length))];
  return tipo === "carta" ? { tipo, carta: vista.cartas[Math.floor(Math.random() * vista.cartas.length)] } : { tipo };
}

/** Un jugador que crea su mesa, la mira por WebSocket y juega a ritmo humano hasta que termina la prueba. */
async function jugador(indice) {
  const sesion = sesiones[indice];
  await esperar(rampa * indice / mesas);
  while (!terminando) {
    try { await jugarChico(sesion, indice); } catch { await esperar(5_000); }
  }
}

async function crearMesa(sesion, indice) {
  const duelo = indice % 2 === 0;
  const mesa = await api(sesion, "POST", "/api/mesas", duelo ? { modo: "1v1", publica: true }
    : { modo: "2v2", formato: "pairs-private-senas", versionSenas: "senas-pie-v1", publica: true });
  for (let asiento = 1; asiento < (duelo ? 2 : 4); asiento++) {
    await api(sesion, "POST", `/api/mesas/${mesa.id}/computadoras`, { asiento });
  }
  cuentas.mesasCreadas++;
  activas.add(mesa.id);
  return mesa.id;
}

const activas = new Set();

function jugarChico(sesion, indice) {
  return crearMesa(sesion, indice).then(id => new Promise(resolve => {
    const raiz = `/api/mesas/${id}`;
    const dadas = new Set();
    const miAsiento = 0; // Quien crea la mesa se sienta en el asiento 0.
    let ws, leyendo = false, pendiente = false, programado = false, enviado = null, finDeJugada = null, cerrado = false;
    let refresco;
    const terminar = () => {
      if (cerrado) return;
      cerrado = true;
      clearInterval(refresco);
      activas.delete(id);
      ws?.close();
      resolve();
    };
    const parar = setInterval(() => { if (terminando) { clearInterval(parar); terminar(); } }, 1_000);

    async function leer() {
      if (leyendo) { pendiente = true; return; }
      leyendo = true;
      try {
        do {
          pendiente = false;
          const t = performance.now();
          const partida = await api(sesion, "GET", `${raiz}/partida`);
          medir("lectura", performance.now() - t);
          cuentas.lecturas++;
          decidir(partida);
        } while (pendiente && !cerrado);
      } catch { /* Ya contado. El próximo aviso o el refresco vuelven a leer. */ }
      finally { leyendo = false; }
    }

    function decidir(partida) {
      if (cerrado || programado || enviado) return;
      if (partida.ganadorPartida != null || partida.contexto?.fase === "chico-terminado") {
        cuentas.chicos++;
        return terminar();
      }
      const vista = partida.vista;
      // Al pie, si la computadora compañera espera la indicación del humano, el jugador simulado la deja pasar.
      // Si la vista le ofrece una frase para un compañero, la da una vez por vuelta, como alguien atento: la
      // computadora puede esperarla aunque la vista no lo marque.
      const esperando = partida.pie?.esperando;
      const clave = d => `${partida.manoNumero}:${partida.pie.vuelta}:${d}`;
      const frase = partida.pie?.pie === miAsiento && partida.pie.opciones?.find(op => op.frases?.length && !dadas.has(clave(op.destinatario)));
      const reparte = vista?.resultado && partida.ganadorPartida == null;
      const juega = vista && !vista.resultado && vista.legales?.length;
      if (esperando === undefined && !reparte && !juega && !frase) return;
      if (finDeJugada !== null) { medir("esperaComputadora", performance.now() - finDeJugada); finDeJugada = null; }
      programado = true;
      setTimeout(() => {
        programado = false;
        if (cerrado || ws.readyState !== WebSocket.OPEN) return;
        const id = randomUUID(), version = partida.version;
        let comando;
        if (esperando !== undefined) {
          comando = { tipo: "indicacion", id, version, indicacion: { destinatario: esperando, frase: "sin-indicacion", vuelta: partida.pie.vuelta } };
        } else if (reparte || juega) {
          comando = reparte ? { tipo: "siguiente", id, version } : { tipo: "accion", id, version, accion: accionAlAzar(vista) };
        } else {
          dadas.add(clave(frase.destinatario));
          comando = { tipo: "indicacion", id, version,
            indicacion: { destinatario: frase.destinatario, frase: frase.frases[0], vuelta: partida.pie.vuelta } };
        }
        enviado = { id, t: performance.now(), tipo: comando.tipo };
        ws.send(JSON.stringify(comando));
      }, azar(pensarMin, pensarMax));
    }

    function conectar() {
      const url = `wss://${base.host}${raiz}/vivo`;
      const t = performance.now();
      ws = new WebSocket(url, "truco.v1", { ca, servername: o.host, origin, headers: { Host: o.host, Cookie: `truco_sesion=${sesion}` },
        handshakeTimeout: 15_000 });
      ws.on("open", () => medir("conexion", performance.now() - t));
      ws.on("message", texto => {
        let m;
        try { m = JSON.parse(texto.toString()); } catch { return error("WS: mensaje inválido"); }
        if (m.tipo === "actualizar") return void leer();
        if (enviado && m.id === enviado.id) {
          if (m.tipo === "confirmacion") {
            medir("jugada", performance.now() - enviado.t);
            if (enviado.tipo === "siguiente") cuentas.repartos++;
            else if (enviado.tipo === "indicacion") cuentas.indicaciones++;
            else cuentas.jugadas++;
            finDeJugada = performance.now();
            enviado = null;
            return decidir(m.partida);
          }
          error(`WS error: ${m.mensaje}`);
          enviado = null;
          return void leer();
        }
      });
      ws.on("unexpected-response", (_, res) => { error(`WS HTTP ${res.statusCode}`); res.resume(); });
      ws.on("error", e => error(`WS: ${e.message}`));
      ws.on("close", codigo => {
        if (cerrado) return;
        cuentas.desconexiones++;
        error(`WS cerrado ${codigo}`);
        enviado = null;
        setTimeout(() => { if (!cerrado) { cuentas.reconexiones++; conectar(); } }, 2_000);
      });
    }
    conectar();
    // Red de seguridad: si se perdiera un aviso, la mesa no queda colgada.
    refresco = setInterval(() => { if (!enviado && !programado) { cuentas.refrescos++; void leer(); } }, 20_000);
  }));
}

/** Un espectador del salón: consulta el tablero público cada dos segundos con ETag, como Visor.tsx. */
async function espectador(indice, sesion, elegir) {
  await esperar(rampa * (indice / (mesas * espectadoresPorMesa)) + 2_000);
  let actual, etag;
  while (!terminando) {
    const id = elegir();
    if (id !== actual) { actual = id; etag = undefined; }
    if (actual) {
      const t = performance.now();
      try {
        const r = await http(sesion, "GET", `/api/salon/mesas/${actual}?vista=2`, undefined, etag ? { "If-None-Match": etag } : {});
        medir("espectador", performance.now() - t);
        cuentas.consultasEspectador++;
        if (r.status === 304) cuentas.noModificadas++;
        else if (r.status === 200) etag = r.etag;
        else if (r.status === 404) actual = undefined; // Terminó y salió del salón: el próximo ciclo elige otra.
        else error(`HTTP ${r.status} GET espectador`);
      } catch (e) { error(`red espectador: ${e.message}`); }
    }
    await esperar(2_000);
  }
}

function percentiles(valores) {
  if (!valores.length) return null;
  const v = [...valores].sort((a, b) => a - b);
  const p = q => Math.round(v[Math.min(v.length - 1, Math.floor(q * v.length))]);
  return { n: v.length, p50: p(0.5), p95: p(0.95), p99: p(0.99), max: Math.round(v.at(-1)) };
}

function resumen() {
  const segundos = (Date.now() - inicio) / 1000;
  return {
    modo: o.modo, mesas, espectadoresPorMesa, pensarMs: [pensarMin, pensarMax], segundos: Math.round(segundos),
    mesasActivas: activasAlFinal ?? activas.size, ...cuentas,
    jugadasPorSegundo: +(cuentas.jugadas / segundos).toFixed(2),
    latenciasMs: Object.fromEntries(Object.entries(muestras).map(([k, v]) => [k, percentiles(v)])),
    latenciasEstablesMs: Object.fromEntries(Object.entries(estables).map(([k, v]) => [k, percentiles(v)])),
    errores: Object.fromEntries([...errores].sort((a, b) => b[1] - a[1])),
  };
}

const tareas = [];
if (o.modo === "humanos") {
  if (sesiones.length < mesas * (1 + espectadoresPorMesa)) throw new Error("Faltan sesiones para jugadores y espectadores.");
  for (let i = 0; i < mesas; i++) tareas.push(jugador(i));
  const ids = () => [...activas];
  for (let i = 0; i < mesas * espectadoresPorMesa; i++) {
    tareas.push(espectador(i, sesiones[mesas + i], () => { const l = ids(); return l[i % mesas] ?? l[i % (l.length || 1)]; }));
  }
}
const progreso = setInterval(() => {
  const r = resumen();
  console.error(`[${r.segundos}s] mesas ${r.mesasActivas}, jugadas ${r.jugadas} (${r.jugadasPorSegundo}/s), chicos ${r.chicos},`
    + ` jugada p95 ${r.latenciasMs.jugada?.p95 ?? "-"} ms, espera p95 ${r.latenciasMs.esperaComputadora?.p95 ?? "-"} ms,`
    + ` espectador p95 ${r.latenciasMs.espectador?.p95 ?? "-"} ms, errores ${[...errores.values()].reduce((a, b) => a + b, 0)}`);
}, 30_000);
await esperar(duracion);
activasAlFinal = activas.size;
terminando = true;
clearInterval(progreso);
await Promise.race([Promise.allSettled(tareas), esperar(15_000)]);
const final = resumen();
const texto = JSON.stringify(final, null, 2);
if (o.salida) writeFileSync(o.salida, texto + "\n");
console.log(texto);
agente.destroy();
process.exit(0);
