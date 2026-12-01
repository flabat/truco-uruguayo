import assert from "node:assert/strict";
import test from "node:test";
import { resumirContraModelos, type ChicoContraModelo } from "../../api/contra-modelos.ts";

const pinDuelo = "a".repeat(64);
const pinPie = "b".repeat(64);
const [ana, bruno, carla] = ["ana", "bruno", "carla"];

function chico(modo: ChicoContraModelo["modo"], ganador: 0 | 1, humanos: (string | null)[], extra: Partial<ChicoContraModelo> = {}): ChicoContraModelo {
  // humanos[i] es el jugador del asiento i; null es una computadora.
  return {
    mesa: crypto.randomUUID(), politica: pinDuelo, modo, formato: modo === "1v1" ? "duel" : modo === "2v2" ? "pairs" : "triples", nombre: "Ibirapitá · D3.0",
    publicado: "2026-11-28", activo: true, ganador,
    asientos: humanos.map((jugador, asiento) => ({equipo: (asiento % 2) as 0 | 1, humano: jugador !== null, jugador})),
    ...extra,
  };
}

test("cuenta los chicos ganados y perdidos por las personas contra cada modelo", () => {
  const {resultados, descartadas} = resumirContraModelos([
    chico("1v1", 0, [ana, null]),
    chico("1v1", 1, [ana, null]),
    chico("1v1", 1, [null, bruno]),
    chico("1v1", 1, [null, bruno]),
  ]);
  assert.equal(descartadas, 0);
  assert.equal(resultados.length, 1);
  const [duelo] = resultados;
  assert.deepEqual({...duelo}, {
    modelo: "Ibirapitá · D3.0", politica: pinDuelo, formato: "duel", modo: "1v1", activo: true,
    chicos: 4, ganados: 3, perdidos: 1, personas: 2,
    soloPersonas: {chicos: 4, ganados: 3, perdidos: 1}, conCompanera: {chicos: 0, ganados: 0, perdidos: 0},
  });
});

test("separa las mesas con computadora de compañera y descarta personas en los dos equipos", () => {
  const pie = {politica: pinPie, formato: "pairs-pie" as const, nombre: "Ibirapitá · P3.0"};
  const {resultados, descartadas} = resumirContraModelos([
    // Dos personas juntas contra dos computadoras.
    chico("2v2", 0, [ana, null, bruno, null], pie),
    // Una persona con una computadora de compañera.
    chico("2v2", 1, [null, carla, null, null], pie),
    chico("2v2", 0, [null, carla, null, null], pie),
    // Personas en los dos equipos: no mide al modelo contra personas.
    chico("2v2", 0, [ana, bruno, null, null], pie),
    // Sin computadoras.
    chico("1v1", 0, [ana, bruno]),
  ]);
  assert.equal(descartadas, 2);
  assert.equal(resultados.length, 1);
  const [parejas] = resultados;
  assert.equal(parejas.formato, "pairs-pie");
  assert.equal(parejas.modelo, "Ibirapitá · P3.0");
  assert.equal(parejas.personas, 3);
  assert.deepEqual([parejas.chicos, parejas.ganados, parejas.perdidos], [3, 2, 1]);
  assert.deepEqual(parejas.soloPersonas, {chicos: 1, ganados: 1, perdidos: 0});
  assert.deepEqual(parejas.conCompanera, {chicos: 2, ganados: 1, perdidos: 1});
});

test("agrupa por pin y formato, nombra los bots fijos y ordena primero los activos", () => {
  const {resultados} = resumirContraModelos([
    chico("3v3", 0, [ana, null, bruno, null, carla, null], {politica: "tercetos-basica-v1", nombre: null, publicado: null, activo: false}),
    chico("1v1", 1, [ana, null], {politica: "incumbent-online-v1", nombre: null, publicado: null, activo: false}),
    chico("3v3", 1, [ana, null, null, null, null, null], {politica: pinPie, formato: "triples-pie", nombre: "Ibirapitá · T3.0"}),
    chico("1v1", 0, [ana, null]),
    chico("1v1", 0, [ana, null], {politica: "f".repeat(64), nombre: null, publicado: null, activo: false}),
  ]);
  assert.deepEqual(resultados.map(r => [r.modelo, r.formato, r.activo]), [
    ["Ibirapitá · D3.0", "duel", true],
    ["Ibirapitá · T3.0", "triples-pie", true],
    ["Clásico · D0.0", "duel", false],
    ["ffffffff", "duel", false],
    ["Clásico · TN0.0", "triples", false],
  ]);
  const tercetos = resultados.find(r => r.formato === "triples-pie")!;
  assert.deepEqual(tercetos.conCompanera, {chicos: 1, ganados: 0, perdidos: 1});
  assert.equal(tercetos.personas, 1);
});
