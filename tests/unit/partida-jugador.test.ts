import assert from "node:assert/strict";
import test from "node:test";
import { proyectarTercetos } from "../../api/partidas-tercetos.ts";
import { aplicarOnline, iniciarOnline, marcadorOnline, vistaOnline, type AccionOnline, type EstadoOnline } from "@eltruco/motor/mesa-online.ts";
import { turnosHasta, turnosParaPresentar } from "@eltruco/motor/historial-publico.ts";
import { historialDeRecibo, normalizarPartida } from "@eltruco/motor/partida-jugador.ts";
import { esRepartoOnline } from "@eltruco/motor/reparto.ts";
import { dueloMazo } from "../fixtures/duelo-mazo.ts";
import pico from "../fixtures/pico-tercetos-v2.json" with { type: "json" };

const puntos: [number, number] = [0, 0];
const marcador = { version: 1, manoNumero: 1, puntos, meta: 40, ganadorPartida: null };

test("la vista previa al reparto omite el lance en los tres modos, incluso al leer una respuesta anterior", () => {
  for (const formato of ["duel", "pairs", "pairs-private-senas", "triples"] as const) {
    const anterior = { ...marcador, version: 0, manoNumero: 0, formato, vista: null };
    const esperada = { ...anterior, contexto: { versionVista: 1, fase: "sin-repartir" } };
    assert.deepEqual(normalizarPartida(anterior), esperada);
    assert.deepEqual(normalizarPartida(normalizarPartida(anterior)), esperada);
  }
});

function jugar(estado: EstadoOnline, accion: AccionOnline) {
  const paso = aplicarOnline(estado, accion);
  assert.ok(paso.ok);
  return paso.estado;
}

test("el lance simple conserva las cartas propias al cerrar y la fase distingue al equipo cero ganador", () => {
  const reparto = { ...dueloMazo.reparto, dador: 1, mano: 0 } as const;
  const inicio = iniciarOnline(reparto);
  function rechazarTruco(estado: EstadoOnline) {
    return jugar(jugar(estado, { tipo: "truco", asiento: 0 }), { tipo: "no-quiero", asiento: 1 });
  }
  const cierre = rechazarTruco(inicio);
  const fin = rechazarTruco(iniciarOnline(reparto, [39, 0], 40));
  for (const [estado, fase] of [
    [inicio, "en-juego"], [cierre, "reparto-cerrado"], [fin, "chico-terminado"],
  ] as const) {
    for (const asiento of [0, 1] as const) {
      const vista = vistaOnline(estado, asiento);
      const puntos = marcadorOnline(estado);
      const anterior = { ...marcador, puntos, ganadorPartida: puntos[0] === 40 ? 0 as const : null, vista };
      const normal = normalizarPartida(anterior);
      assert.deepEqual(normal.lance, { tipo: "simple", duelo: null, activos: [0, 1] });
      assert.deepEqual(normal.contexto, { versionVista: 1, fase });
      assert.deepEqual(normal.vista.cartas, dueloMazo.reparto.manos[asiento]);
      assert.equal(normal.vista, vista);
      assert.deepEqual(normalizarPartida(normal), normal);
    }
  }
});

test("el contexto del pico y su cierre anticipado se recuperan con la vista autorizada de cada asiento", () => {
  const reparto: unknown = pico.reparto;
  assert.ok(esRepartoOnline(reparto));
  let estado = iniciarOnline(reparto, [12, 11], pico.meta, pico.numero);
  function comprobar() {
    for (const asiento of [0, 1, 2, 3, 4, 5] as const) {
      const actual = proyectarTercetos(estado, pico.numero, 9, asiento);
      const { contexto, ...anterior } = actual;
      assert.deepEqual(contexto, { versionVista: 1, fase: estado.resultado ? "chico-terminado" : "en-juego" });
      assert.deepEqual(actual.lance, estado.lance);
      assert.deepEqual(normalizarPartida(anterior), actual);
      if (estado.resultado || !actual.lance.activos.includes(asiento)) {
        assert.equal("cartas" in actual.vista || "tantosPropios" in actual.vista, false);
        assert.deepEqual(actual.vista.legales, []);
      }
    }
  }
  comprobar();
  for (const accion of pico.acciones) {
    estado = jugar(estado, accion as AccionOnline);
    comprobar();
  }
  assert.ok(estado.resultado);
});

test("una consulta de flor antigua no cambia la secuencia pública ni el lugar de las señas privadas", () => {
  const acciones = [
    { tipo: "envido", asiento: 0 }, { tipo: "paso-flor", asiento: 2 }, { tipo: "quiero", asiento: 1 },
  ] as const;
  const turnos = acciones.map((action, i) => ({ action, awards: [], ...(i > 0 && { signal: "cejas" as const }) }));
  const crear = (asiento: 0 | 1) => ({ ...marcador, formato: "pairs-private-senas" as const, turnos,
    vista: { ...vistaOnline(iniciarOnline(dueloMazo.reparto), asiento), acciones } });
  const anterior = crear(0);
  const companero = normalizarPartida(anterior);
  const rival = normalizarPartida(crear(1));
  assert.deepEqual(companero.vista.acciones, [acciones[0], acciones[2]]);
  assert.deepEqual(rival.vista.acciones, companero.vista.acciones);
  assert.deepEqual(rival.turnos, [turnos[0], turnos[2]]);
  assert.deepEqual(turnosHasta(companero.turnos!, 1), [turnos[0], { ...turnos[1], trasAcciones: 1 }]);
  assert.deepEqual(turnosHasta(rival.turnos!, 1), [turnos[0]]);
  assert.equal(companero.turnos?.at(-1)?.signal, undefined);
  assert.deepEqual(historialDeRecibo(anterior, 1).vista?.acciones, rival.vista.acciones);

  const actual = { ...anterior, accionesPublicas: true as const };
  assert.deepEqual(normalizarPartida(actual).vista.acciones, acciones, "el servidor actual certificó Yo no canto");
  const guardado = { ...actual, turnos: turnosParaPresentar(turnos, 2, [2]) };
  const recuperado = historialDeRecibo(guardado, 1);
  assert.ok("turnos" in recuperado);
  assert.equal(recuperado.turnos?.length, 3);
  assert.equal(recuperado.turnos?.[1].signal, undefined);
  assert.ok(!("lance" in recuperado) && !("contexto" in recuperado), "un recibo conserva su formato histórico");
});
