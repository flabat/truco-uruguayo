import assert from "node:assert/strict";
import test from "node:test";
import { pasosDeTercetos } from "@eltruco/cliente/presentacion-tercetos.ts";
import { aplicarOnline, iniciarOnline, type AccionOnline } from "@eltruco/motor/mesa-online.ts";
import { esRepartoOnline } from "@eltruco/motor/reparto.ts";
import { proyectarTercetos } from "../../api/partidas-tercetos.ts";
import fixture from "../fixtures/pico-tercetos-v2.json" with { type: "json" };

const reparto: unknown = fixture.reparto;
assert.ok(esRepartoOnline(reparto));
const estados = [iniciarOnline(reparto, [12, 11], fixture.meta, fixture.numero)];
for (const accion of fixture.acciones) {
  const paso = aplicarOnline(estados[estados.length - 1], accion as AccionOnline);
  assert.ok(paso.ok);
  estados.push(paso.estado);
}

test("el mazo archivado muestra su cobro antes de que la persona en espera reciba las cartas del duelo 2", () => {
  const anterior = proyectarTercetos(estados[2], fixture.numero, 3, 0);
  const posterior = proyectarTercetos(estados[4], fixture.numero, 5, 0);
  assert.equal(anterior.vista.estado, "esperando");
  assert.equal(posterior.vista.estado, "jugando");
  const pasos = pasosDeTercetos(anterior, posterior, false);
  const viejos = pasos.filter(p => p.partida.lance.duelo === 1);
  assert.deepEqual(viejos.map(p => p.voz?.texto ?? "cierre"), ["Me voy al mazo", "cierre"]);
  for (const { partida } of viejos) {
    assert.equal(partida.vista.estado, "esperando");
    assert.ok(!("cartas" in partida.vista));
    assert.ok(!("tantosPropios" in partida.vista));
    assert.deepEqual(partida.vista.legales, []);
    assert.equal(partida.vista.pruebasDeTantos, undefined);
  }
  assert.deepEqual(viejos.at(-1)?.partida.puntos, [15, 11]);
  assert.equal(viejos.at(-1)?.partida.vista.resultado?.motivo, "mazo");
  // La primera acción en el segundo duelo fue un botón propio: no se repite su canto.
  assert.equal(pasos.some(p => p.voz?.texto === "Flor"), false);
});

test("un lote que termina el chico en el duelo 2 presenta su cierre una sola vez y nunca anuncia el tercero", () => {
  const anterior = proyectarTercetos(estados[0], fixture.numero, 1, 4);
  const final = proyectarTercetos(estados.at(-1)!, fixture.numero, estados.length, 4);
  const pasos = pasosDeTercetos(anterior, final, false);
  assert.ok(pasos.some(p => p.partida.lance.duelo === 1 && p.partida.vista.resultado));
  assert.ok(pasos.every(p => p.partida.lance.duelo !== 3));
  assert.equal(pasos.filter(p => p.partida.ganadorPartida != null).length, 1);
  assert.equal(pasos.at(-1)?.partida, final);
  assert.deepEqual(final.puntos, [26, 11]);
  assert.equal(pasosDeTercetos(final, structuredClone(final), false, pasos), pasos);
});

test("el último canto que habilita la respuesta conserva el turno y los legales del asiento", () => {
  const anterior = proyectarTercetos(estados[0], fixture.numero, 1, 2);
  const actual = proyectarTercetos(estados[1], fixture.numero, 2, 2);
  const pasos = pasosDeTercetos(anterior, actual, false);
  assert.equal(pasos.at(-1)?.partida, actual);
  assert.ok(actual.vista.legales.some(a => a === "quiero"));
});
