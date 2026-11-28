import assert from "node:assert/strict";
import test from "node:test";
import { claveDeMesa, codigoModelo, edicionDeMesa, edicionFija, identificadorCorto, letraDeClave, nombreModelo, textoModelo } from "../../paquetes/cliente/src/modelos.ts";

const duelo3 = "5ddfce0cc19f1dafca5da1770be32c4cff95542c235fba952018a7e9413ccc96";

test("el código junta la letra de la mesa, la generación y la revisión", () => {
  assert.equal(codigoModelo("duel", 3, 0), "D3.0");
  assert.equal(codigoModelo("pairs-private-senas", 1, 1), "PS1.1");
  assert.equal(nombreModelo("Ibirapitá", "D3.0"), "Ibirapitá · D3.0");
  assert.deepEqual(letraDeClave, { duel: "D", "pairs-pie": "P", "triples-pie": "T", "pairs-private-senas": "PS",
    pairs: "PN", "pairs-senas": "PP", triples: "TN" });
});

test("el identificador corto deja 8 caracteres de un pin", () => {
  assert.equal(identificadorCorto(duelo3), "5ddfce0c");
  assert.equal(identificadorCorto("bot-v1"), "bot-v1");
  assert.equal(identificadorCorto("experimental-con-un-nombre-largo"), "experimental…re-largo");
});

test("los bots escritos a mano son la generación Clásico según la mesa", () => {
  assert.deepEqual(edicionFija("incumbent-online-v1", "duel"), { nombre: "Clásico · D0.0", publicado: "2026-11-19" });
  assert.deepEqual(edicionFija("incumbent-online-v1", "pairs-private-senas"), { nombre: "Clásico · PS0.0", publicado: "2026-11-19" });
  assert.deepEqual(edicionFija("pie-clasico-v1", "triples-pie"), { nombre: "Clásico · T0.0", publicado: null });
  assert.deepEqual(edicionFija("pie-clasico-v1", "pairs-pie"), { nombre: "Clásico · P0.0", publicado: null });
  assert.deepEqual(edicionFija("pie-parejas-v2", "pairs-pie"), { nombre: "Clásico · P0.1", publicado: null });
  assert.deepEqual(edicionFija("tercetos-basica-v1", "triples"), { nombre: "Clásico · TN0.0", publicado: "2026-11-19" });
  assert.deepEqual(edicionFija("incumbent-online-v1"), { nombre: "Clásico · D0.0", publicado: "2026-11-19" });
  assert.equal(edicionFija("bot-v1", "duel"), undefined);
  assert.equal(edicionFija(duelo3, "duel"), undefined);
});

test("la clave de una mesa distingue las mesas al pie", () => {
  assert.equal(claveDeMesa("duel", false), "duel");
  assert.equal(claveDeMesa("pairs-private-senas", false), "pairs-private-senas");
  assert.equal(claveDeMesa("pairs-private-senas", true), "pairs-pie");
  assert.equal(claveDeMesa("triples", true), "triples-pie");
  assert.equal(claveDeMesa("triples", false), "triples");
});

test("la mesa muestra la publicación o, si juega un bot escrito a mano, su nombre fijo", () => {
  assert.deepEqual(edicionDeMesa(duelo3, "duel", "Ibirapitá · D3.0", "2026-11-28"), { nombre: "Ibirapitá · D3.0", publicado: "2026-11-28" });
  assert.deepEqual(edicionDeMesa("incumbent-online-v1", "pairs-private-senas", null, null), { nombre: "Clásico · PS0.0", publicado: "2026-11-19" });
  assert.equal(edicionDeMesa(duelo3, "duel", null, null), undefined);
});

test("sin publicación, la mesa muestra el identificador corto", () => {
  assert.equal(textoModelo("Ibirapitá · D3.0", duelo3), "Ibirapitá · D3.0");
  assert.equal(textoModelo(undefined, duelo3), "5ddfce0c");
  assert.equal(textoModelo(undefined, undefined), "Sin informar");
});
