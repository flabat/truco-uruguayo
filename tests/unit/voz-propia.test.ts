import assert from "node:assert/strict";
import test from "node:test";
import { createHash, createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Pool } from "pg";
import { FalloLiveKit, type ConfigLiveKit, type Salas } from "../../api/livekit.ts";
import type { VistaMesa } from "../../api/mesas.ts";
import { atenderWebhook, crearVozPropia, EsperaVoz } from "../../api/voz-propia.ts";

const c: ConfigLiveKit = {
  clave: "truco-voz", secreto: "s".repeat(64), interna: new URL("http://voz:7880"), publica: "wss://eltru.co/voz",
};
const id = "0a1b2c3d-0000-4000-8000-00000000abcd";
const json = (parte: string) => JSON.parse(Buffer.from(parte, "base64url").toString("utf8"));

function mesa(cambios: Partial<VistaMesa> = {}): VistaMesa {
  return {
    id, modo: "2v2", meta: 30, publica: false, cancelada: false, creadorId: "j0", formato: "pairs", versionReglas: 1,
    politica: "p", miAsiento: 2, invitacion: "x", lista: true,
    asientos: [0, 1, 2, 3].map(asiento => ({ asiento, equipo: (asiento % 2) as 0 | 1, tipo: "humano" as const, nombre: `Jugador ${asiento}` })),
    ...cambios,
  } as VistaMesa;
}

/** Una base falsa que contesta la consulta de la sobremesa. */
function base(cerrada = false) {
  const consultas: unknown[][] = [];
  const pool = { query: async (_sql: string, args: unknown[]) => {
    consultas.push(args);
    return { rows: [{ cerrada }] };
  } } as unknown as Pool;
  return { pool, consultas };
}

function salasEnMemoria(falla = false) {
  const creadas: [string, number][] = [];
  const salas: Salas = {
    async crear(sala, maximo) { if (falla) throw new FalloLiveKit(); creadas.push([sala, maximo]); },
    async listar() { return []; },
    async participantes() { return []; },
    async sacar() {},
    async cerrar() {},
  };
  return { salas, creadas };
}

test("el token apunta a la sala de la mesa con la identidad del asiento", async () => {
  const { pool, consultas } = base();
  const { salas, creadas } = salasEnMemoria();
  const voz = crearVozPropia(pool, c, salas, () => {});
  const antes = Date.now();
  const r = await voz.token(mesa(), "j2");
  assert.deepEqual(creadas, [[`mesa-${id}`, 4]]);
  assert.deepEqual(consultas, [[id]]);
  assert.equal(r.url, "wss://eltru.co/voz");
  const carga = json(r.token.split(".")[1]);
  assert.equal(carga.sub, "asiento-2");
  assert.equal(carga.name, "Jugador 2");
  assert.equal(carga.exp - carga.nbf, 600);
  assert.deepEqual(carga.video, { room: `mesa-${id}`, roomJoin: true, canPublish: true, canPublishSources: ["microphone"],
    canSubscribe: true, canPublishData: false, canUpdateOwnMetadata: false });
  const vence = Date.parse(r.vence);
  assert.ok(vence >= antes + 599_000 && vence <= Date.now() + 601_000);
});

test("la sala admite tantos participantes como asientos tiene la mesa", async () => {
  const { salas, creadas } = salasEnMemoria();
  const voz = crearVozPropia(base().pool, c, salas, () => {});
  const asientos = (n: number) => mesa({ miAsiento: 0, asientos: mesa().asientos.slice(0, 1).concat(
    Array.from({ length: n - 1 }, (_, i) => ({ ...mesa().asientos[0], asiento: i + 1 }))) });
  await voz.token(asientos(2), "a");
  await voz.token(asientos(6), "b");
  assert.deepEqual(creadas.map(([, maximo]) => maximo), [2, 6]);
});

test("la mesa cancelada o la sobremesa vencida no dan token", async () => {
  const { salas, creadas } = salasEnMemoria();
  await assert.rejects(crearVozPropia(base().pool, c, salas, () => {}).token(mesa({ cancelada: true }), "j2"),
    { status: 409, message: "La mesa se canceló." });
  await assert.rejects(crearVozPropia(base(true).pool, c, salas, () => {}).token(mesa(), "j2"),
    { status: 410, message: "Terminó la sobremesa de voz de esta partida." });
  assert.deepEqual(creadas, []);
});

test("más de seis pedidos por minuto del mismo jugador esperan", async () => {
  const voz = crearVozPropia(base().pool, c, salasEnMemoria().salas, () => {});
  for (let i = 0; i < 6; i++) await voz.token(mesa(), "j2");
  await assert.rejects(voz.token(mesa(), "j2"), (e: EsperaVoz) =>
    e instanceof EsperaVoz && e.status === 429 && e.espera >= 1 && e.espera <= 60);
  await voz.token(mesa({ miAsiento: 1 }), "j1");
});

test("si LiveKit falla, el token responde 503 y no filtra detalles", async () => {
  const voz = crearVozPropia(base().pool, c, salasEnMemoria(true).salas, () => {});
  await assert.rejects(voz.token(mesa(), "j2"), { status: 503, message: "La voz no está disponible. El juego sigue." });
});

test("una mesa nueva no tiene a nadie en la voz", () => {
  const voz = crearVozPropia(base().pool, c, salasEnMemoria().salas, () => {});
  assert.deepEqual([...voz.enVoz(id)], []);
});

// --- Presencia, revocación y webhook (B3) ---

interface EstadoMesa { cancelada?: boolean; vencida?: boolean; activos?: number[] }
/** Base falsa: la consulta del estado de la mesa y la de los asientos de un jugador. */
function baseDeMesas(estados: Record<string, EstadoMesa | null>, asientosDe: Record<string, { mesa: string; asiento: number }[]> = {}) {
  const pool = { query: async (sql: string, args: unknown[]) => {
    if (sql.includes("FROM juego.mesas")) {
      const estado = estados[String(args[0])];
      return { rows: estado ? [{ cancelada: false, vencida: false, activos: [], ...estado }] : [] };
    }
    if (sql.includes("FROM juego.asientos")) return { rows: asientosDe[String(args[0])] ?? [] };
    return { rows: [{ cerrada: false }] };
  } } as unknown as Pool;
  return pool;
}

function salasRegistradas(participantes: Record<string, string[]> = {}, falla = false) {
  const sacados: [string, string][] = [];
  const cerradas: string[] = [];
  const salas: Salas = {
    async crear() {},
    async listar() { return Object.keys(participantes); },
    async participantes(sala) { return participantes[sala] ?? []; },
    async sacar(sala, identidad) { if (falla) throw new FalloLiveKit(); sacados.push([sala, identidad]); },
    async cerrar(sala) { if (falla) throw new FalloLiveKit(); cerradas.push(sala); },
  };
  return { salas, sacados, cerradas };
}

const sala = `mesa-${id}`;

test("entrar y salir cambia la presencia y avisa a la mesa", () => {
  const avisos: string[] = [];
  const voz = crearVozPropia(baseDeMesas({}), c, salasRegistradas().salas, m => avisos.push(m));
  voz.evento({ tipo: "entro", sala, identidad: "asiento-1" });
  assert.deepEqual([...voz.enVoz(id)], [1]);
  assert.deepEqual(avisos, [id]);
  voz.evento({ tipo: "salio", sala, identidad: "asiento-1" });
  assert.deepEqual([...voz.enVoz(id)], []);
  assert.deepEqual(avisos, [id, id]);
});

test("los webhooks repetidos o fuera de orden no rompen la presencia", () => {
  const avisos: string[] = [];
  const voz = crearVozPropia(baseDeMesas({}), c, salasRegistradas().salas, m => avisos.push(m));
  voz.evento({ tipo: "salio", sala, identidad: "asiento-1" });
  assert.deepEqual([...voz.enVoz(id)], []);
  voz.evento({ tipo: "entro", sala, identidad: "asiento-1" });
  voz.evento({ tipo: "entro", sala, identidad: "asiento-1" });
  assert.deepEqual([...voz.enVoz(id)], [1]);
  assert.equal(avisos.length, 1);
  voz.evento({ tipo: "entro", sala: "otra-sala", identidad: "asiento-1" });
  voz.evento({ tipo: "entro", sala, identidad: "espectador" });
  assert.deepEqual([...voz.enVoz(id)], [1]);
  voz.evento({ tipo: "cerrada", sala });
  assert.deepEqual([...voz.enVoz(id)], []);
  assert.equal(avisos.length, 2);
});

test("la revisión saca a quien ya no tiene asiento activo", async () => {
  const avisos: string[] = [];
  const { salas, sacados, cerradas } = salasRegistradas();
  const voz = crearVozPropia(baseDeMesas({ [id]: { activos: [0] } }), c, salas, m => avisos.push(m));
  voz.evento({ tipo: "entro", sala, identidad: "asiento-0" });
  voz.evento({ tipo: "entro", sala, identidad: "asiento-1" });
  await voz.revisarMesa(id);
  assert.deepEqual(sacados, [[sala, "asiento-1"]]);
  assert.deepEqual(cerradas, []);
  assert.deepEqual([...voz.enVoz(id)], [0]);
  assert.equal(avisos.length, 3);
});

test("la revisión no consulta la base si nadie de la mesa está en la voz", async () => {
  let consultas = 0;
  const pool = { query: async () => { consultas++; return { rows: [] }; } } as unknown as Pool;
  await crearVozPropia(pool, c, salasRegistradas().salas, () => {}).revisarMesa(id);
  assert.equal(consultas, 0);
});

test("la revisión cierra la sala de una mesa cancelada o con la sobremesa vencida", async () => {
  for (const estado of [{ cancelada: true, activos: [0] }, { vencida: true, activos: [0] }, null]) {
    const { salas, cerradas } = salasRegistradas();
    const avisos: string[] = [];
    const voz = crearVozPropia(baseDeMesas({ [id]: estado }), c, salas, m => avisos.push(m));
    voz.evento({ tipo: "entro", sala, identidad: "asiento-0" });
    await voz.revisarMesa(id);
    assert.deepEqual(cerradas, [sala], JSON.stringify(estado));
    assert.deepEqual([...voz.enVoz(id)], []);
    assert.equal(avisos.length, 2);
  }
});

test("la reconciliación reemplaza la presencia con lo que dice LiveKit", async () => {
  const otra = "0a1b2c3d-0000-4000-8000-00000000ef01";
  const avisos: string[] = [];
  const { salas, cerradas } = salasRegistradas({ [sala]: ["asiento-0"], [`mesa-${otra}`]: ["asiento-3"], manual: ["x"] });
  const voz = crearVozPropia(baseDeMesas({ [id]: { activos: [0, 1] }, [otra]: { activos: [3] } }), c, salas, m => avisos.push(m));
  voz.evento({ tipo: "entro", sala, identidad: "asiento-0" });
  voz.evento({ tipo: "entro", sala, identidad: "asiento-1" });
  avisos.length = 0;
  const detener = voz.iniciarRevision();
  try {
    await voz.reconciliar();
  } finally {
    detener();
  }
  assert.deepEqual([...voz.enVoz(id)], [0]);
  assert.deepEqual([...voz.enVoz(otra)], [3]);
  assert.deepEqual(new Set(avisos), new Set([id, otra]));
  assert.deepEqual(cerradas, [], "una sala que no es de una mesa nunca se cierra");
});

test("sacarJugador saca al jugador de todas sus mesas", async () => {
  const otra = "0a1b2c3d-0000-4000-8000-00000000ef01";
  const { salas, sacados } = salasRegistradas();
  const voz = crearVozPropia(baseDeMesas({}, { j7: [{ mesa: id, asiento: 2 }, { mesa: otra, asiento: 5 }] }), c, salas, () => {});
  voz.evento({ tipo: "entro", sala, identidad: "asiento-2" });
  await voz.sacarJugador("j7");
  assert.deepEqual(sacados, [[sala, "asiento-2"], [`mesa-${otra}`, "asiento-5"]]);
  assert.deepEqual([...voz.enVoz(id)], []);
});

test("una revocación que falla se registra y no lanza", async (t) => {
  const avisosConsola = t.mock.method(console, "warn", () => {});
  const voz = crearVozPropia(baseDeMesas({ [id]: { activos: [] } }, { j7: [{ mesa: id, asiento: 2 }] }), c,
    salasRegistradas({}, true).salas, () => {});
  voz.evento({ tipo: "entro", sala, identidad: "asiento-2" });
  await voz.revisarMesa(id);
  await voz.sacarJugador("j7");
  assert.ok(avisosConsola.mock.callCount() >= 2);
  assert.ok(avisosConsola.mock.calls.every(llamada => !JSON.stringify(llamada.arguments).includes(c.secreto)));
});

test("el webhook sin firma válida responde 401 y no cambia nada", async () => {
  const avisos: string[] = [];
  const voz = crearVozPropia(baseDeMesas({}), c, salasRegistradas().salas, m => avisos.push(m));
  const server = createServer((req, res) => { void atenderWebhook(c, voz, req, res); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/interno/voz-propia`;
  try {
    const cuerpo = JSON.stringify({ event: "participant_joined", room: { name: sala }, participant: { identity: "asiento-1" } });
    const sinFirma = await fetch(url, { method: "POST", body: cuerpo });
    assert.equal(sinFirma.status, 401);
    const ahora = Math.floor(Date.now() / 1000);
    const firmar = (carga: object) => {
      const partes = [{ alg: "HS256", typ: "JWT" }, carga].map(p => Buffer.from(JSON.stringify(p)).toString("base64url"));
      return partes.join(".") + "." + createHmac("sha256", c.secreto).update(partes.join(".")).digest("base64url");
    };
    const autorizacion = firmar({ iss: c.clave, nbf: ahora, exp: ahora + 300, sha256: createHash("sha256").update(cuerpo).digest("base64") });
    const falsa = await fetch(url, { method: "POST", headers: { authorization: autorizacion }, body: cuerpo.replace("asiento-1", "asiento-0") });
    assert.equal(falsa.status, 401);
    assert.deepEqual([...voz.enVoz(id)], []);
    assert.equal(avisos.length, 0);
    const grande = await fetch(url, { method: "POST", headers: { authorization: autorizacion }, body: "x".repeat(70 * 1024) });
    assert.equal(grande.status, 413);
    assert.equal((await fetch(url)).status, 405);
    const buena = await fetch(url, { method: "POST", headers: { authorization: autorizacion }, body: cuerpo });
    assert.equal(buena.status, 200);
    assert.deepEqual([...voz.enVoz(id)], [1]);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
