import assert from "node:assert/strict";
import test from "node:test";
import { createHash, createHmac } from "node:crypto";
import { configLiveKit, crearSalas, FalloLiveKit, firmarToken, verificarWebhook, type ConfigLiveKit } from "../../api/livekit.ts";

const c: ConfigLiveKit = {
  clave: "truco-voz", secreto: "s".repeat(64), interna: new URL("http://voz:7880"), publica: "wss://eltru.co/voz",
};
const b64u = (texto: string) => Buffer.from(texto).toString("base64url");
const json = (parte: string) => JSON.parse(Buffer.from(parte, "base64url").toString("utf8"));
const hmac = (secreto: string, datos: string) => createHmac("sha256", secreto).update(datos).digest("base64url");
const pick = (o: Record<string, unknown>, claves: string[]) => Object.fromEntries(claves.map(k => [k, o[k]]));

function jwt(carga: object, secreto = c.secreto) {
  const cab = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const cuerpo = b64u(JSON.stringify(carga));
  return `${cab}.${cuerpo}.${hmac(secreto, cab + "." + cuerpo)}`;
}

test("configLiveKit exige la habilitación y las cuatro variables", () => {
  const env = {
    VOZ_PROPIA_HABILITADA: "1", LIVEKIT_API_KEY: "truco-voz", LIVEKIT_API_SECRET: "s".repeat(64),
    LIVEKIT_URL_INTERNA: "http://voz:7880", LIVEKIT_URL_PUBLICA: "wss://eltru.co/voz",
  };
  assert.deepEqual(configLiveKit(env), c);
  assert.equal(configLiveKit({ ...env, VOZ_PROPIA_HABILITADA: "0" }), undefined);
  assert.equal(configLiveKit({ ...env, VOZ_PROPIA_HABILITADA: undefined }), undefined);
  assert.equal(configLiveKit({ ...env, LIVEKIT_API_SECRET: "" }), undefined);
  assert.equal(configLiveKit({ ...env, LIVEKIT_API_KEY: "" }), undefined);
  assert.equal(configLiveKit({ ...env, LIVEKIT_URL_INTERNA: "no es una url" }), undefined);
  assert.equal(configLiveKit({ ...env, LIVEKIT_URL_PUBLICA: "" }), undefined);
});

test("el token de asiento lleva solo micrófono y vence en 600 s", () => {
  const video = { room: "mesa-abc", roomJoin: true as const, canPublish: true, canPublishSources: ["microphone"],
    canSubscribe: true, canPublishData: false, canUpdateOwnMetadata: false };
  const t = firmarToken(c, { identidad: "asiento-2", nombre: "Ana", metadatos: '{"firma":"abc"}', segundos: 600, video }, 1_000);
  const [cab, carga, firma] = t.split(".");
  assert.deepEqual(json(cab), { alg: "HS256", typ: "JWT" });
  assert.deepEqual(pick(json(carga), ["iss", "sub", "name", "metadata", "nbf", "exp"]),
    { iss: "truco-voz", sub: "asiento-2", name: "Ana", metadata: '{"firma":"abc"}', nbf: 1_000, exp: 1_600 });
  assert.deepEqual(json(carga).video, video);
  assert.equal(firma, hmac(c.secreto, cab + "." + carga));
});

test("las salas llaman a Twirp con un token de administración", async () => {
  const llamadas: { url: string; autorizacion: string; cuerpo: Record<string, unknown> }[] = [];
  const respuestas: Record<string, Response> = {
    CreateRoom: Response.json({ name: "mesa-abc" }),
    ListRooms: Response.json({ rooms: [{ name: "mesa-abc" }, { name: "otra" }] }),
    ListParticipants: Response.json({ participants: [
      { identity: "asiento-0", sid: "PA_0", metadata: '{"firma":"f0"}' }, { identity: "asiento-3", sid: "PA_3" }] }),
    RemoveParticipant: Response.json({ code: "not_found", msg: "participant not found" }, { status: 404 }),
    DeleteRoom: Response.json({}),
  };
  const transporte = (async (url: string | URL, init?: RequestInit) => {
    const metodo = String(url).split("/").pop()!;
    llamadas.push({ url: String(url), autorizacion: String((init?.headers as Record<string, string>).Authorization),
      cuerpo: JSON.parse(String(init?.body)) });
    assert.equal(init?.method, "POST");
    return respuestas[metodo].clone();
  }) as typeof fetch;
  const salas = crearSalas(c, transporte);

  await salas.crear("mesa-abc", 4);
  assert.equal(llamadas[0].url, "http://voz:7880/twirp/livekit.RoomService/CreateRoom");
  assert.deepEqual(llamadas[0].cuerpo, { name: "mesa-abc", empty_timeout: 300, max_participants: 4 });
  const admin = json(llamadas[0].autorizacion.replace(/^Bearer /, "").split(".")[1]);
  assert.equal(admin.iss, "truco-voz");
  assert.equal(admin.exp - admin.nbf, 60);
  assert.equal(admin.video.roomCreate, true);

  assert.deepEqual(await salas.listar(), ["mesa-abc", "otra"]);
  assert.equal(json(llamadas[1].autorizacion.replace(/^Bearer /, "").split(".")[1]).video.roomList, true);

  assert.deepEqual(await salas.participantes("mesa-abc"), [
    { identidad: "asiento-0", sid: "PA_0", metadatos: '{"firma":"f0"}' }, { identidad: "asiento-3", sid: "PA_3", metadatos: "" }]);
  const lista = json(llamadas[2].autorizacion.replace(/^Bearer /, "").split(".")[1]).video;
  assert.deepEqual([lista.roomAdmin, lista.room], [true, "mesa-abc"]);

  await salas.sacar("mesa-abc", "asiento-3");
  assert.deepEqual(llamadas[3].cuerpo, { room: "mesa-abc", identity: "asiento-3" });

  await salas.cerrar("mesa-abc");
  assert.deepEqual(llamadas[4].cuerpo, { room: "mesa-abc" });
});

test("un fallo del proveedor no filtra detalles", async () => {
  const caido = crearSalas(c, (async () => { throw new Error("detalle privado de transporte"); }) as typeof fetch);
  await assert.rejects(caido.crear("mesa-abc", 2), (e: Error) =>
    e instanceof FalloLiveKit && !e.message.includes("privado") && e.message === "La voz no está disponible. El juego sigue.");
  const roto = crearSalas(c, (async () => Response.json({ msg: "detalle privado" }, { status: 500 })) as typeof fetch);
  await assert.rejects(roto.listar(), (e: Error) => e instanceof FalloLiveKit && !e.message.includes("privado"));
  const ausente = crearSalas(c, (async () => Response.json({}, { status: 404 })) as typeof fetch);
  await assert.rejects(ausente.crear("mesa-abc", 2), FalloLiveKit);
});

test("verificarWebhook acepta solo la firma y el hash del cuerpo", () => {
  const ahora = Math.floor(Date.now() / 1000);
  const evento = (event: string, extra: object = {}) =>
    JSON.stringify({ event, room: { name: "mesa-abc", sid: "RM_1" }, ...extra });
  const participante = { identity: "asiento-1", sid: "PA_1", metadata: '{"firma":"f1"}' };
  const firmar = (cuerpo: string, carga: object = {}, secreto = c.secreto) => jwt({
    iss: "truco-voz", nbf: ahora - 5, exp: ahora + 300,
    sha256: createHash("sha256").update(cuerpo).digest("base64"), ...carga,
  }, secreto);

  const entro = evento("participant_joined", { participant: participante });
  assert.deepEqual(verificarWebhook(c, firmar(entro), entro),
    { tipo: "entro", sala: "mesa-abc", salaSid: "RM_1", identidad: "asiento-1", sid: "PA_1", metadatos: '{"firma":"f1"}' });
  const salio = evento("participant_left", { participant: participante });
  assert.deepEqual(verificarWebhook(c, firmar(salio), salio), { tipo: "salio", sala: "mesa-abc", identidad: "asiento-1", sid: "PA_1" });
  const cortado = evento("participant_connection_aborted", { participant: participante });
  assert.deepEqual(verificarWebhook(c, firmar(cortado), cortado), { tipo: "salio", sala: "mesa-abc", identidad: "asiento-1", sid: "PA_1" });
  const cerrada = evento("room_finished");
  assert.deepEqual(verificarWebhook(c, firmar(cerrada), cerrada), { tipo: "cerrada", sala: "mesa-abc", salaSid: "RM_1" });
  const sinMetadatos = evento("participant_joined", { participant: { identity: "asiento-1", sid: "PA_2" } });
  assert.equal((verificarWebhook(c, firmar(sinMetadatos), sinMetadatos) as { metadatos: string }).metadatos, "");

  assert.equal(verificarWebhook(c, firmar(entro), entro.replace("asiento-1", "asiento-2")), null);
  assert.equal(verificarWebhook(c, firmar(entro, {}, "otro".repeat(16)), entro), null);
  assert.equal(verificarWebhook(c, firmar(entro, { iss: "otra-clave" }), entro), null);
  assert.equal(verificarWebhook(c, undefined, entro), null);
  assert.equal(verificarWebhook(c, "no-es-un-jwt", entro), null);
  assert.equal(verificarWebhook(c, firmar(entro, { exp: ahora - 120 }), entro), null);
  const otro = evento("track_published", { participant: participante });
  assert.equal(verificarWebhook(c, firmar(otro), otro), null);
});
