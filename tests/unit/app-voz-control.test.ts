import assert from "node:assert/strict";
import test from "node:test";
import { DisconnectReason } from "@livekit/protocol";
import type { Mesa } from "@eltruco/cliente/cliente.ts";
import { crearControlVoz } from "../../app/src/voz/control.ts";
import { pierdeElAsiento, reducirVoz, vozApagada, type EstadoVoz, type EventoVoz } from "../../app/src/voz/estado.ts";
import {
  aplicarSilenciosParaMi, asientosQueHablan, asientosSilenciados, eventoDeDesconexion, motivosDeDesconexion,
} from "../../app/src/voz/participantes.ts";
import type { SalaVoz } from "../../app/src/voz/sala.ts";

const enSeguida = () => new Promise(r => setImmediate(r));

/** Una sala falsa que anota sus llamadas. */
function salaFalsa() {
  const llamadas: string[] = [];
  const sala: SalaVoz = {
    async silenciar(si) { llamadas.push("silenciar:" + si); },
    silenciarParaMi(asiento, si) { llamadas.push(`para-mi:${asiento}:${si}`); },
    async salir() { llamadas.push("salir"); },
  };
  return { sala, llamadas };
}

/** El control con su estado real, un token inmediato y conexiones que la prueba resuelve a mano. */
function armar() {
  let estado: EstadoVoz = vozApagada;
  const eventos: EventoVoz["tipo"][] = [];
  const conexiones: { resolver(s: SalaVoz): void; senal: AbortSignal; avisar(ev: EventoVoz): void }[] = [];
  const control = crearControlVoz({
    pedirToken: async () => ({ url: "ws://voz", token: "t" }),
    conectar: (_url, _token, avisar, senal) => new Promise(resolver => conexiones.push({ resolver, senal, avisar })),
    despachar: ev => {
      estado = reducirVoz(estado, ev);
      eventos.push(ev.tipo);
    },
    fase: () => estado.fase,
  });
  return { control, eventos, conexiones, estado: () => estado };
}

const mesaConAsiento = { miAsiento: 1, cancelada: false } as Mesa;

test("salir mientras conecta corta la conexión pendiente", async () => {
  const { control, eventos, conexiones, estado } = armar();
  control.entrar();
  await enSeguida();
  assert.equal(conexiones.length, 1);
  control.salir();
  assert.equal(conexiones[0].senal.aborted, true);
  const { sala, llamadas } = salaFalsa();
  conexiones[0].resolver(sala);
  await enSeguida();
  assert.deepEqual(llamadas, ["salir"]);
  assert.deepEqual(eventos, ["entrar", "salir"]);
  assert.equal(estado().fase, "apagada");
});

test("volver a entrar enseguida no deja que la conexión vieja pise la nueva", async () => {
  const { control, eventos, conexiones } = armar();
  control.entrar();
  await enSeguida();
  control.salir();
  control.entrar();
  await enSeguida();
  const nueva = salaFalsa();
  conexiones[1].resolver(nueva.sala);
  const vieja = salaFalsa();
  conexiones[0].resolver(vieja.sala);
  await enSeguida();
  assert.deepEqual(vieja.llamadas, ["salir"]);
  assert.deepEqual(nueva.llamadas, []);
  assert.deepEqual(eventos, ["entrar", "salir", "entrar", "conectada"]);
  // Un aviso de la conexión vieja no llega.
  conexiones[0].avisar({ tipo: "otro-dispositivo" });
  assert.equal(eventos.at(-1), "conectada");
});

test("perder el asiento por abandono o reemplazo (409) apaga la voz", async () => {
  const { control, eventos, conexiones } = armar();
  control.entrar();
  await enSeguida();
  const { sala, llamadas } = salaFalsa();
  conexiones[0].resolver(sala);
  await enSeguida();
  control.informar(mesaConAsiento, null);
  assert.deepEqual(llamadas, []);
  control.informar(mesaConAsiento, { status: 409 });
  assert.deepEqual(llamadas, ["salir"]);
  assert.equal(eventos.at(-1), "sin-asiento");
});

test("perder el asiento también corta una conexión que todavía espera el micrófono", async () => {
  const { control, eventos, conexiones } = armar();
  control.entrar();
  await enSeguida();
  control.informar({ ...mesaConAsiento, miAsiento: null } as Mesa, null);
  assert.equal(conexiones[0].senal.aborted, true);
  assert.equal(eventos.at(-1), "sin-asiento");
});

test("un aviso terminal de la sala la suelta y salir no la cierra dos veces", async () => {
  const { control, eventos, conexiones } = armar();
  control.entrar();
  await enSeguida();
  const { sala, llamadas } = salaFalsa();
  conexiones[0].resolver(sala);
  await enSeguida();
  conexiones[0].avisar({ tipo: "otro-dispositivo" });
  control.salir();
  assert.deepEqual(llamadas, []);
  assert.deepEqual(eventos, ["entrar", "conectada", "otro-dispositivo", "salir"]);
});

test("una falla al conectar avisa una sola vez y cerrar al desmontar no avisa", async () => {
  let estado: EstadoVoz = vozApagada;
  const eventos: EventoVoz[] = [];
  const control = crearControlVoz({
    pedirToken: async () => { throw Object.assign(new Error("denegado"), { name: "NotAllowedError" }); },
    conectar: () => Promise.reject(new Error("no debería conectar")),
    despachar: ev => { estado = reducirVoz(estado, ev); eventos.push(ev); },
    fase: () => estado.fase,
  });
  control.entrar();
  await enSeguida();
  assert.deepEqual(eventos.map(e => e.tipo), ["entrar", "error"]);
  assert.equal(estado.aviso, "Sin permiso para el micrófono. Activalo en Ajustes.");
  control.cerrar();
  assert.equal(eventos.length, 2);
});

test("quien pierde el asiento: sin asiento, mesa cancelada o un rechazo de la mesa, pero no una sesión vencida", () => {
  assert.equal(pierdeElAsiento(mesaConAsiento, null), false);
  assert.equal(pierdeElAsiento(undefined, null), false);
  assert.equal(pierdeElAsiento({ ...mesaConAsiento, miAsiento: null } as Mesa, null), true);
  assert.equal(pierdeElAsiento({ ...mesaConAsiento, cancelada: true } as Mesa, null), true);
  for (const status of [403, 404, 409, 410]) assert.equal(pierdeElAsiento(mesaConAsiento, { status }), true, String(status));
  // La sesión se renueva sola: un 401 no es perder el asiento.
  assert.equal(pierdeElAsiento(mesaConAsiento, { status: 401 }), false);
});

test("cada motivo de desconexión de LiveKit se traduce a la voz", () => {
  assert.deepEqual(motivosDeDesconexion, {
    pedida: DisconnectReason.CLIENT_INITIATED, duplicada: DisconnectReason.DUPLICATE_IDENTITY,
    sacado: DisconnectReason.PARTICIPANT_REMOVED, salaCerrada: DisconnectReason.ROOM_DELETED,
  });
  assert.equal(eventoDeDesconexion(DisconnectReason.CLIENT_INITIATED), null);
  assert.deepEqual(eventoDeDesconexion(DisconnectReason.DUPLICATE_IDENTITY), { tipo: "otro-dispositivo" });
  assert.deepEqual(eventoDeDesconexion(DisconnectReason.PARTICIPANT_REMOVED), { tipo: "sin-asiento" });
  assert.deepEqual(eventoDeDesconexion(DisconnectReason.ROOM_DELETED), { tipo: "sin-asiento" });
  assert.deepEqual(eventoDeDesconexion(DisconnectReason.SERVER_SHUTDOWN), { tipo: "error", causa: "servidor" });
  assert.deepEqual(eventoDeDesconexion(undefined), { tipo: "error", causa: "servidor" });
});

test("se silenció solo quien publicó su micrófono y lo silenció; quien recién entra no", () => {
  assert.deepEqual(asientosSilenciados([
    { identidad: "asiento-1", microfono: null },
    { identidad: "asiento-2", microfono: { silenciado: true } },
    { identidad: "asiento-3", microfono: { silenciado: false } },
    { identidad: "otro", microfono: { silenciado: true } },
  ]), [2]);
});

test("quien se fue de la sala deja de contar como que habla", () => {
  const presentes = new Set(["asiento-0", "asiento-2"]);
  assert.deepEqual(asientosQueHablan(["asiento-2", "asiento-1", "asiento-0"], presentes), [0, 2]);
  assert.deepEqual(asientosQueHablan(["asiento-1"], presentes), []);
});

test("silenciar para mí deja de recibir el micrófono de ese asiento y lo vuelve a recibir", () => {
  const recibidos = new Map<string, boolean>();
  const participante = (identidad: string, conMicrofono = true) => ({
    identidad, microfono: conMicrofono ? { setEnabled: (si: boolean) => recibidos.set(identidad, si) } : undefined,
  });
  const participantes = [participante("asiento-1"), participante("asiento-2"), participante("asiento-3", false)];
  aplicarSilenciosParaMi(participantes, new Set([2]));
  assert.deepEqual([...recibidos], [["asiento-1", true], ["asiento-2", false]]);
  aplicarSilenciosParaMi(participantes, new Set());
  assert.equal(recibidos.get("asiento-2"), true);
});
