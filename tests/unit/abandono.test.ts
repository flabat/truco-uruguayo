import assert from "node:assert/strict";
import test from "node:test";
import { asientosQueTraban, efectoDeSalida, type AsientoActivo } from "../../api/abandono.ts";
import { abandonarMesa, consecuenciaDeAbandono } from "@eltruco/cliente/abandono.ts";
import { crearCliente } from "@eltruco/cliente/cliente.ts";

const mesa = (activos: boolean[]): AsientoActivo[] => activos.map((activo, asiento) => ({ asiento, activo }));

test("la consecuencia antes del primer reparto depende de quién creó la sala", () => {
  for (const modo of ["1v1", "2v2", "3v3"] as const) {
    const sala = { modo, empezada: false, quedaOtroHumano: true };
    assert.equal(consecuenciaDeAbandono({ ...sala, anfitrion: true }), "cancelar-sala");
    assert.equal(consecuenciaDeAbandono({ ...sala, anfitrion: false }), "liberar-asiento");
  }
});

test("la confirmación se envía con la cuenta y la consecuencia mostradas", async () => {
  const cliente = crearCliente({ fetch: async (url, opciones) => {
    assert.equal(url, "/api/mesas/duelo/abandonar");
    assert.equal(opciones?.method, "POST");
    assert.deepEqual(JSON.parse(String(opciones?.body)), { consecuenciaAbandono: "perder-duelo", jugadorId: "ana" });
    return new Response(null, { status: 204 });
  } });
  await abandonarMesa(cliente, "duelo", "perder-duelo", "ana");
});

test("en 1v1 la salida cierra la partida a favor del rival", () => {
  assert.deepEqual(efectoDeSalida("1v1", mesa([true, false]), 0), { tipo: "cerrar", ganador: 1 });
  assert.deepEqual(efectoDeSalida("1v1", mesa([true, true]), 1), { tipo: "cerrar", ganador: 0 });
});

test("en 2v2 la salida cede el asiento si queda otro humano activo", () => {
  assert.deepEqual(efectoDeSalida("2v2", mesa([true, false, true, false]), 0), { tipo: "ceder" });
  assert.deepEqual(efectoDeSalida("2v2", mesa([true, true, false, false]), 1), { tipo: "ceder" });
});

test("en 3v3 la salida del único activo cierra a favor del otro equipo", () => {
  assert.deepEqual(efectoDeSalida("3v3", mesa([false, false, false, false, true, false]), 4), {
    tipo: "cerrar",
    ganador: 1,
  });
});

test("traban los asientos que deben decidir y están activos sin conexión", () => {
  assert.deepEqual(asientosQueTraban([0], undefined, [0, 1], [1]), [0]);
  assert.deepEqual(asientosQueTraban([0, 2], undefined, [0, 2], [2]), []);
  // La computadora compañera no responde por A mientras A puede decidir.
  assert.deepEqual(asientosQueTraban([0, 2], undefined, [0], []), [0]);
  // Solo deciden computadoras: juegan ellas.
  assert.deepEqual(asientosQueTraban([1, 3], undefined, [0], []), []);
  assert.deepEqual(asientosQueTraban([0, 2], undefined, [0, 2], []), [0, 2]);
  assert.deepEqual(asientosQueTraban([], undefined, [0, 1], []), []);
});

test("el pie desconectado traba aunque no esté entre los que deciden", () => {
  assert.deepEqual(asientosQueTraban([1], 2, [0, 2], [0]), [2]);
  assert.deepEqual(asientosQueTraban([2], 2, [0, 2], []), [2]);
  assert.deepEqual(asientosQueTraban([1], 2, [0, 2], [0, 2]), []);
});
