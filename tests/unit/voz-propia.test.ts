import assert from "node:assert/strict";
import test from "node:test";
import { createHash, createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Pool } from "pg";
import { FalloLiveKit, type ConfigLiveKit, type Participante, type Salas } from "../../api/livekit.ts";
import type { VistaMesa } from "../../api/mesas.ts";
import { atenderWebhook, crearVozPropia, EsperaVoz, firmaDeOcupante, vistaConVozPropia } from "../../api/voz-propia.ts";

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
  assert.deepEqual(JSON.parse(carga.metadata), { firma: firmaDeOcupante(c, id, 2, "j2") });
  assert.notEqual(firmaDeOcupante(c, id, 2, "j2"), firmaDeOcupante(c, id, 2, "j9"));
  assert.notEqual(firmaDeOcupante(c, id, 2, "j2"), firmaDeOcupante(c, id, 1, "j2"));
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

type Ocupante = { asiento: number; jugador: string };
interface EstadoMesa { cancelada?: boolean; vencida?: boolean; ocupantes?: Ocupante[] }
/**
 * Base falsa: la consulta del estado de la mesa (con sus ocupantes) y la de los asientos de un jugador.
 * `"error"` hace fallar la consulta de esa mesa; `espera` demora todas las respuestas.
 */
function baseDeMesas(estados: Record<string, EstadoMesa | null | "error">, asientosDe: Record<string, { mesa: string; asiento: number }[]> = {},
  espera?: Promise<void>) {
  return { query: async (sql: string, args: unknown[]) => {
    if (espera) await espera;
    if (sql.includes("FROM juego.mesas")) {
      const estado = estados[String(args[0])];
      if (estado === "error") throw new Error("detalle privado de la base");
      return { rows: estado ? [{ cancelada: false, vencida: false, ocupantes: [], ...estado }] : [] };
    }
    if (sql.includes("FROM juego.asientos")) return { rows: asientosDe[String(args[0])] ?? [] };
    return { rows: [{ cerrada: false }] };
  } } as unknown as Pool;
}

function salasRegistradas(participantes: Record<string, Participante[]> = {}, falla = false) {
  const sacados: [string, string][] = [];
  const cerradas: string[] = [];
  const control = { listarFalla: false };
  const salas: Salas = {
    async crear() {},
    async listar() { if (control.listarFalla) throw new FalloLiveKit(); return Object.keys(participantes); },
    async participantes(sala) { return participantes[sala] ?? []; },
    async sacar(sala, identidad) { if (falla) throw new FalloLiveKit(); sacados.push([sala, identidad]); },
    async cerrar(sala) { if (falla) throw new FalloLiveKit(); cerradas.push(sala); },
  };
  return { salas, sacados, cerradas, control };
}

const sala = `mesa-${id}`;
const otra = "0a1b2c3d-0000-4000-8000-00000000ef01";
const metadatosDe = (asiento: number, jugador: string, mesa = id) => JSON.stringify({ firma: firmaDeOcupante(c, mesa, asiento, jugador) });
const entro = (asiento: number, jugador: string, sid = `PA_${asiento}`, salaSid = "RM_1") =>
  ({ tipo: "entro" as const, sala, salaSid, identidad: `asiento-${asiento}`, sid, metadatos: metadatosDe(asiento, jugador) });
const salio = (asiento: number, sid = `PA_${asiento}`) => ({ tipo: "salio" as const, sala, identidad: `asiento-${asiento}`, sid });
const ocupantes: Ocupante[] = [{ asiento: 0, jugador: "j0" }, { asiento: 1, jugador: "j1" }];
const participante = (asiento: number, jugador: string, mesa = id): Participante =>
  ({ identidad: `asiento-${asiento}`, sid: `PA_${asiento}`, metadatos: metadatosDe(asiento, jugador, mesa) });

test("entrar y salir cambia la presencia y avisa a la mesa", async () => {
  const avisos: string[] = [];
  const voz = crearVozPropia(baseDeMesas({ [id]: { ocupantes } }), c, salasRegistradas().salas, m => avisos.push(m));
  await voz.evento(entro(1, "j1"));
  assert.deepEqual([...voz.enVoz(id)], [1]);
  assert.deepEqual(avisos, [id]);
  await voz.evento(salio(1));
  assert.deepEqual([...voz.enVoz(id)], []);
  assert.deepEqual(avisos, [id, id]);
});

test("quien entra con la firma de otro ocupante, sin firma o sin asiento sale de la sala", async () => {
  for (const evento of [entro(1, "j9"), { ...entro(1, "j1"), metadatos: "" }, { ...entro(1, "j1"), metadatos: "{no es json" },
    entro(2, "j2")]) {
    const avisos: string[] = [];
    const { salas, sacados } = salasRegistradas();
    const voz = crearVozPropia(baseDeMesas({ [id]: { ocupantes } }), c, salas, m => avisos.push(m));
    await voz.evento(evento);
    assert.deepEqual(sacados, [[sala, evento.identidad]], evento.metadatos);
    assert.deepEqual([...voz.enVoz(id)], []);
    assert.equal(avisos.length, 0);
  }
});

test("entrar a la sala de una mesa cancelada o con la sobremesa vencida la cierra", async () => {
  for (const estado of [{ cancelada: true, ocupantes }, { vencida: true, ocupantes }, null]) {
    const { salas, cerradas } = salasRegistradas();
    const voz = crearVozPropia(baseDeMesas({ [id]: estado }), c, salas, () => {});
    await voz.evento(entro(1, "j1"));
    assert.deepEqual(cerradas, [sala], JSON.stringify(estado));
    assert.deepEqual([...voz.enVoz(id)], []);
  }
});

test("los webhooks repetidos o fuera de orden no rompen la presencia", async () => {
  const avisos: string[] = [];
  const voz = crearVozPropia(baseDeMesas({ [id]: { ocupantes } }), c, salasRegistradas().salas, m => avisos.push(m));
  // La salida de una conexión que llega antes que su entrada deja el asiento afuera: esa conexión ya se fue.
  await voz.evento(salio(1, "PA_ida"));
  await voz.evento(entro(1, "j1", "PA_ida"));
  assert.deepEqual([...voz.enVoz(id)], []);
  await voz.evento(entro(1, "j1"));
  await voz.evento(entro(1, "j1"));
  assert.deepEqual([...voz.enVoz(id)], [1]);
  assert.equal(avisos.length, 1);
  await voz.evento({ ...entro(1, "j1"), sala: "otra-sala" });
  await voz.evento({ ...entro(1, "j1"), identidad: "espectador" });
  assert.deepEqual([...voz.enVoz(id)], [1]);
  await voz.evento({ tipo: "cerrada", sala, salaSid: "RM_1" });
  assert.deepEqual([...voz.enVoz(id)], []);
  assert.equal(avisos.length, 2);
});

test("un aviso viejo no pisa la conexión nueva del mismo asiento", async () => {
  const voz = crearVozPropia(baseDeMesas({ [id]: { ocupantes } }), c, salasRegistradas().salas, () => {});
  await voz.evento(entro(1, "j1", "PA_vieja"));
  await voz.evento(entro(1, "j1", "PA_nueva"));
  await voz.evento(salio(1, "PA_vieja"));
  assert.deepEqual([...voz.enVoz(id)], [1]);
  await voz.evento({ tipo: "cerrada", sala, salaSid: "RM_anterior" });
  assert.deepEqual([...voz.enVoz(id)], [1]);
  await voz.evento(salio(1, "PA_nueva"));
  assert.deepEqual([...voz.enVoz(id)], []);
});

test("una salida que llega mientras se verifica la entrada gana", async () => {
  let soltar = () => {};
  const espera = new Promise<void>(resolve => { soltar = resolve; });
  const voz = crearVozPropia(baseDeMesas({ [id]: { ocupantes } }, {}, espera), c, salasRegistradas().salas, () => {});
  const entrada = voz.evento(entro(1, "j1", "PA_x"));
  await voz.evento(salio(1, "PA_x"));
  soltar();
  await entrada;
  assert.deepEqual([...voz.enVoz(id)], []);
});

test("la revisión saca a quien ya no tiene asiento activo", async () => {
  const estados: Record<string, EstadoMesa> = { [id]: { ocupantes } };
  const avisos: string[] = [];
  const { salas, sacados, cerradas } = salasRegistradas();
  const voz = crearVozPropia(baseDeMesas(estados), c, salas, m => avisos.push(m));
  await voz.evento(entro(0, "j0"));
  await voz.evento(entro(1, "j1"));
  estados[id] = { ocupantes: [ocupantes[0]] };
  await voz.revisarMesa(id);
  assert.deepEqual(sacados, [[sala, "asiento-1"]]);
  assert.deepEqual(cerradas, []);
  assert.deepEqual([...voz.enVoz(id)], [0]);
  assert.equal(avisos.length, 3);
});

test("la revisión saca a quien ocupa un asiento que ahora es de otra persona", async () => {
  const estados: Record<string, EstadoMesa> = { [id]: { ocupantes } };
  const { salas, sacados } = salasRegistradas();
  const voz = crearVozPropia(baseDeMesas(estados), c, salas, () => {});
  await voz.evento(entro(1, "j1"));
  estados[id] = { ocupantes: [ocupantes[0], { asiento: 1, jugador: "j9" }] };
  await voz.revisarMesa(id);
  assert.deepEqual(sacados, [[sala, "asiento-1"]]);
  assert.deepEqual([...voz.enVoz(id)], []);
});

test("la revisión no consulta la base si nadie de la mesa está en la voz", async () => {
  let consultas = 0;
  const pool = { query: async () => { consultas++; return { rows: [] }; } } as unknown as Pool;
  await crearVozPropia(pool, c, salasRegistradas().salas, () => {}).revisarMesa(id);
  assert.equal(consultas, 0);
});

test("la revisión cierra la sala de una mesa cancelada o con la sobremesa vencida", async () => {
  for (const estado of [{ cancelada: true, ocupantes }, { vencida: true, ocupantes }, null]) {
    const estados: Record<string, EstadoMesa | null> = { [id]: { ocupantes } };
    const { salas, cerradas } = salasRegistradas();
    const avisos: string[] = [];
    const voz = crearVozPropia(baseDeMesas(estados), c, salas, m => avisos.push(m));
    await voz.evento(entro(0, "j0"));
    estados[id] = estado;
    await voz.revisarMesa(id);
    assert.deepEqual(cerradas, [sala], JSON.stringify(estado));
    assert.deepEqual([...voz.enVoz(id)], []);
    assert.equal(avisos.length, 2);
  }
});

test("la reconciliación reemplaza la presencia con lo que dice LiveKit y saca a los impostores", async () => {
  const avisos: string[] = [];
  const { salas, sacados, cerradas } = salasRegistradas({
    [sala]: [participante(0, "j0"), participante(1, "j9")],
    [`mesa-${otra}`]: [participante(3, "j3", otra)],
    manual: [participante(0, "j0")],
  });
  const voz = crearVozPropia(baseDeMesas({ [id]: { ocupantes }, [otra]: { ocupantes: [{ asiento: 3, jugador: "j3" }] } }),
    c, salas, m => avisos.push(m));
  await voz.evento(entro(1, "j1"));
  avisos.length = 0;
  const detener = voz.iniciarRevision();
  try {
    await voz.reconciliar();
  } finally {
    detener();
  }
  assert.deepEqual(sacados, [[sala, "asiento-1"]]);
  assert.deepEqual([...voz.enVoz(id)], [0]);
  assert.deepEqual([...voz.enVoz(otra)], [3]);
  assert.deepEqual(new Set(avisos), new Set([id, otra]));
  assert.deepEqual(cerradas, [], "una sala que no es de una mesa nunca se cierra");
});

test("una mesa que falla no frena la reconciliación de las demás", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { salas } = salasRegistradas({ [sala]: [participante(0, "j0")], [`mesa-${otra}`]: [participante(3, "j3", otra)] });
  const voz = crearVozPropia(baseDeMesas({ [id]: "error", [otra]: { ocupantes: [{ asiento: 3, jugador: "j3" }] } }), c, salas, () => {});
  await voz.reconciliar();
  assert.deepEqual([...voz.enVoz(otra)], [3]);
});

test("tres reconciliaciones fallidas seguidas vacían la presencia", async (t) => {
  t.mock.method(console, "warn", () => {});
  const avisos: string[] = [];
  const { salas, control } = salasRegistradas();
  const voz = crearVozPropia(baseDeMesas({ [id]: { ocupantes } }), c, salas, m => avisos.push(m));
  await voz.evento(entro(1, "j1"));
  control.listarFalla = true;
  await voz.reconciliar();
  await voz.reconciliar();
  assert.deepEqual([...voz.enVoz(id)], [1]);
  await voz.reconciliar();
  assert.deepEqual([...voz.enVoz(id)], []);
  assert.equal(avisos.length, 2);
});

test("sacarJugador saca al jugador solo de las salas que existen", async () => {
  const vieja = "0a1b2c3d-0000-4000-8000-0000000000aa";
  const { salas, sacados } = salasRegistradas({ [sala]: [], [`mesa-${otra}`]: [] });
  const voz = crearVozPropia(baseDeMesas({ [id]: { ocupantes: [{ asiento: 2, jugador: "j7" }] } },
    { j7: [{ mesa: id, asiento: 2 }, { mesa: otra, asiento: 5 }, { mesa: vieja, asiento: 1 }] }), c, salas, () => {});
  await voz.evento(entro(2, "j7"));
  await voz.sacarJugador("j7");
  assert.deepEqual(sacados, [[sala, "asiento-2"], [`mesa-${otra}`, "asiento-5"]]);
  assert.deepEqual([...voz.enVoz(id)], []);
});

test("una revocación que falla se registra y no lanza", async (t) => {
  const avisosConsola = t.mock.method(console, "warn", () => {});
  const estados: Record<string, EstadoMesa> = { [id]: { ocupantes: [{ asiento: 2, jugador: "j7" }] } };
  const voz = crearVozPropia(baseDeMesas(estados, { j7: [{ mesa: id, asiento: 2 }] }), c,
    salasRegistradas({ [sala]: [] }, true).salas, () => {});
  await voz.evento(entro(2, "j7"));
  estados[id] = { ocupantes: [] };
  await voz.revisarMesa(id);
  await voz.sacarJugador("j7");
  assert.ok(avisosConsola.mock.callCount() >= 2);
  assert.ok(avisosConsola.mock.calls.every(llamada =>
    !JSON.stringify(llamada.arguments).includes(c.secreto) && !JSON.stringify(llamada.arguments).includes("privado")));
});

test("el webhook sin firma válida responde 401 y no cambia nada", async () => {
  const avisos: string[] = [];
  const voz = crearVozPropia(baseDeMesas({ [id]: { ocupantes } }), c, salasRegistradas().salas, m => avisos.push(m));
  const server = createServer((req, res) => { void atenderWebhook(c, voz, req, res); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/interno/voz-propia`;
  try {
    const cuerpo = JSON.stringify({ event: "participant_joined", room: { name: sala, sid: "RM_1" },
      participant: { identity: "asiento-1", sid: "PA_1", metadata: metadatosDe(1, "j1") } });
    const sinFirma = await fetch(url, { method: "POST", body: cuerpo });
    assert.equal(sinFirma.status, 401);
    const ahora = Math.floor(Date.now() / 1000);
    const firmar = (carga: object) => {
      const partes = [{ alg: "HS256", typ: "JWT" }, carga].map(p => Buffer.from(JSON.stringify(p)).toString("base64url"));
      return partes.join(".") + "." + createHmac("sha256", c.secreto).update(partes.join(".")).digest("base64url");
    };
    const autorizacion = firmar({ iss: c.clave, nbf: ahora, exp: ahora + 300, sha256: createHash("sha256").update(cuerpo).digest("base64") });
    const falsa = await fetch(url, { method: "POST", headers: { authorization: autorizacion }, body: cuerpo.replace("PA_1", "PA_2") });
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

test("toda vista de la mesa lleva la voz propia, no solo la lectura", () => {
  const vista = { id: "m1", asientos: [{ asiento: 0, nombre: "Ana" }, { asiento: 1, nombre: "Beto" }] };
  assert.equal(vistaConVozPropia(vista, undefined), vista);
  const conVoz = vistaConVozPropia(vista, { enVoz: () => new Set([1]) });
  assert.equal(conVoz.vozPropiaDisponible, true);
  assert.deepEqual(conVoz.asientos.map(a => a.enVoz), [false, true]);
  // Una mesa sin nadie en la voz igual la ofrece: el conjunto vacío no la apaga.
  assert.deepEqual(vistaConVozPropia(vista, { enVoz: () => new Set() }).asientos.map(a => a.enVoz), [false, false]);
});
