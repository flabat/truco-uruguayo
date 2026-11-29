import assert from "node:assert/strict";
import test from "node:test";
import type { Pool } from "pg";
import { FalloLiveKit, type ConfigLiveKit, type Salas } from "../../api/livekit.ts";
import type { VistaMesa } from "../../api/mesas.ts";
import { crearVozPropia, EsperaVoz } from "../../api/voz-propia.ts";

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
