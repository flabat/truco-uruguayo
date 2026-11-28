import test from "node:test";
import assert from "node:assert/strict";
import { tableroEspectador, vistaParaPresentar } from "../../api/tablero-espectador.ts";
import { restaurar, type Registro } from "../../api/turnos.ts";
import { vistaOnline } from "@eltruco/motor/mesa-online.ts";
import { dueloFlor, dueloMazo } from "../fixtures/duelo-mazo.ts";

test("el cierre por mazo conserva la flor pública sin revelar las cartas que prueban los tantos", () => {
  let anterior: string | undefined;
  for (const [a, b] of [["espadas-01", "espadas-02"], ["espadas-03", "espadas-10"]] as const) {
    const fila: Registro = { ...dueloFlor,
      reparto: { ...dueloFlor.reparto, muestra: "oros-11", manos: [["espadas-06", a, b], ["copas-04", "copas-05", "oros-02"]] },
      acciones: [
        { tipo: "flor", asiento: 0 }, { tipo: "flor", asiento: 1 }, { tipo: "quiero", asiento: 1 },
        { tipo: "carta", asiento: 0, carta: "espadas-06" }, { tipo: "carta", asiento: 1, carta: "copas-04" },
        { tipo: "mazo", asiento: 1 },
      ],
    };
    const { estado } = restaurar(fila, "duel", 40);
    assert.ok(vistaOnline(estado, 0).pruebasDeTantos?.length);
    const tablero = tableroEspectador(estado);
    assert.equal(tablero.resultado?.motivo, "mazo");
    assert.deepEqual(tablero.comparacionFlor, [{ asiento: 0, total: 29 }, { asiento: 1, total: 39 }]);
    const [cobro] = tablero.cobros;
    assert.deepEqual(cobro.comparacionFlor, { indiceAccion: 2, participantes: tablero.comparacionFlor });
    assert.deepEqual(vistaParaPresentar(estado, vistaOnline(estado, 1)).cobros, tablero.cobros);
    const json = JSON.stringify(tablero);
    for (const oculta of [a, b, "copas-05", "oros-02"]) assert.ok(!json.includes(oculta));
    if (anterior) assert.equal(json, anterior);
    anterior = json;
  }
});

test("el envido que cierra el chico muestra los tantos y ninguna carta de la mano", () => {
  const fila: Registro = { ...dueloMazo, reparto: { ...dueloMazo.reparto, reglaFlor: "inmediata-v2" },
    acciones: [{ tipo: "envido", asiento: 1 }, { tipo: "quiero", asiento: 0 }] };
  const { estado } = restaurar(fila, "duel", 2);
  const tablero = tableroEspectador(estado);
  assert.equal(tablero.resultado?.motivo, "envido");
  assert.equal(tablero.cobros[0].tantos, 2);
  for (const oculta of fila.reparto.manos.flat()) assert.ok(!JSON.stringify(tablero).includes(oculta));
});

test("el espectador ve la respuesta de la computadora en los repartos que la hacen pública", () => {
  const acciones = dueloFlor.acciones.slice(0, 2);
  const historico = restaurar({ ...dueloFlor, acciones }, "duel", 40);
  assert.deepEqual(tableroEspectador(historico.estado).acciones, acciones.slice(0, 1));

  const reparto = { ...dueloFlor.reparto, reglaFlor: "inmediata-v2", respondenSinFlor: [1] } as const;
  const actual = restaurar({ ...dueloFlor, reparto, acciones }, "duel", 40);
  const tablero = tableroEspectador(actual.estado);
  assert.deepEqual(tablero.acciones, acciones);
  assert.deepEqual(tablero.cobros.map(c => c.tantos), [3]);
});

test("el espectador ve lo que dijo cada uno en el envido y no el tanto de quien dijo «son buenas»", () => {
  const fila: Registro = { ...dueloMazo, acciones: [{ tipo: "envido", asiento: 1 }, { tipo: "quiero", asiento: 0 }] };
  const { estado } = restaurar(fila, "duel", 40);
  const [cobro] = tableroEspectador(estado).cobros;
  const vista = vistaOnline(estado, 0).cobros[0];
  assert.deepEqual(cobro.comparacionEnvido, vista.comparacionEnvido);
  assert.equal(cobro.comparacionEnvido?.indiceAccion, 1);
  assert.equal(cobro.comparacionEnvido?.participantes[0].asiento, 1);
});

test("las consultas privadas no ocupan un lugar entre el Quiero, los tantos y la palabra del pie", () => {
  const fila: Registro = { ...dueloMazo, reparto: { versionReparto: "online-1", dador: 1, mano: 2, muestra: "oros-06",
    manos: [["espadas-07", "bastos-04", "copas-11"], ["bastos-07", "espadas-06", "copas-12"],
      ["copas-07", "bastos-06", "espadas-10"], ["oros-07", "espadas-05", "bastos-12"]] },
    version_senas: "senas-pie-v1", puntos_inicio: [39, 39], acciones: [{ tipo: "envido", asiento: 2 }, { tipo: "quiero", asiento: 3 },
      { tipo: "paso-flor", asiento: 0 }, { tipo: "paso-flor", asiento: 1 }] };
  const { estado } = restaurar(fila, "pairs-private-senas", 40);
  const dicho = { emisor: 2, destinatario: 0, frase: "veni", vuelta: 1, indiceAccion: 4 } as const;
  const tablero = tableroEspectador(estado, [dicho]);
  assert.equal(tablero.indicaciones?.[0].indiceAccion, 2);
  assert.deepEqual(tablero.acciones, fila.acciones.slice(0, 2));
  assert.equal(tablero.indiceCobroLateral, 1);
  assert.deepEqual(tablero.cobros[0].comparacionEnvido, { indiceAccion: 1, participantes: [
    { asiento: 2, total: 7 }, { asiento: 3, total: null }, { asiento: 1, total: null }] });
  assert.equal(tablero.cobros[0].tantos, 1);
  assert.equal(tablero.cobros[0].valor, 2);
  assert.equal(tablero.resultado?.tantos, 1);
  assert.deepEqual(tablero.resumenTantos.totales, [1, 0]);
  for (const asiento of [0, 1, 2, 3] as const) {
    const vista = vistaParaPresentar(estado, vistaOnline(estado, asiento));
    assert.deepEqual(vista.acciones, tablero.acciones);
    assert.deepEqual(vista.cobros, tablero.cobros);
    assert.deepEqual(vista.resultado, tablero.resultado);
    assert.deepEqual(vista.cartas, estado.mano.restantes[asiento]);
  }
  assert.equal(estado.acciones.length, 4);
  assert.equal(estado.cobros[0].tantos, 2);
});
