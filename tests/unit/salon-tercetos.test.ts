import assert from "node:assert/strict";
import test from "node:test";
import { vocesEnAccion } from "@eltruco/cliente/voces.ts";
import { aDecidir, aplicarOnline, iniciarOnline, marcadorOnline, type AccionOnline, type EstadoOnline,
  type RepartoOnline } from "@eltruco/motor/mesa-online.ts";
import { esRepartoOnline } from "@eltruco/motor/reparto.ts";
import { vistaDelPie } from "@eltruco/motor/senas-pie.ts";
import { proyectarTercetos } from "../../api/partidas-tercetos.ts";
import { tercetosEspectador } from "../../api/tablero-espectador.ts";
import fixture from "../fixtures/pico-tercetos-v2.json" with { type: "json" };

const dado: unknown = fixture.reparto;
assert.ok(esRepartoOnline(dado));
const reparto = dado;
const asientos = [0, 1, 2, 3, 4, 5] as const;

function jugar(estado: EstadoOnline, accion: AccionOnline) {
  const paso = aplicarOnline(estado, accion);
  assert.ok(paso.ok, JSON.stringify(accion));
  return paso.estado;
}

function permutar(a: number, b: number, r = reparto): RepartoOnline {
  const manos = [...r.manos];
  [manos[a], manos[b]] = [manos[b], manos[a]];
  return { ...r, manos };
}

const clavesPublicas = new Set([
  "tablero", "lance", "historialLances", "activos", "duelo", "tipo", "acciones", "asiento", "carta", "vueltas",
  "vueltaActual", "valorTruco", "resultado", "puntos", "cobros", "resumenTantos", "indiceCobroLateral", "comparacionFlor",
  "comparacionEnvido", "participantes", "indiceAccion", "total", "totales", "equipo", "tantos", "motivo", "valor",
  "tantoGanador", "dador", "mano", "muestra", "turnoDeCartas", "salida", "jugadas", "indicaciones",
  "emisor", "destinatario", "frase", "vuelta",
]);

function comprobarClaves(dato: unknown) {
  if (Array.isArray(dato)) return dato.forEach(comprobarClaves);
  if (dato === null || typeof dato !== "object") return;
  for (const [clave, valor] of Object.entries(dato)) {
    assert.ok(clavesPublicas.has(clave), `campo fuera del contrato público: ${clave}`);
    comprobarClaves(valor);
  }
}

function comprobar(estado: EstadoOnline, numero: number) {
  const lectura = tercetosEspectador(estado);
  comprobarClaves(lectura);
  assert.deepEqual(lectura.lance, estado.lance);
  const acciones = [...lectura.historialLances.flatMap(l => l.acciones), ...lectura.tablero.acciones];
  const texto = JSON.stringify(lectura);
  for (const carta of estado.mano.reparto.manos.flat()) {
    if (!acciones.some(a => a.tipo === "carta" && a.carta === carta)) assert.ok(!texto.includes(carta), carta);
  }
  for (const asiento of asientos) {
    const partida = proyectarTercetos(estado, numero, 1, asiento);
    assert.deepEqual(partida.puntos, marcadorOnline(estado));
    assert.deepEqual(lectura.tablero.acciones, partida.vista.acciones);
    assert.deepEqual(lectura.tablero.cobros, partida.vista.cobros);
    assert.deepEqual(lectura.tablero.resultado, partida.vista.resultado);
    assert.deepEqual(lectura.tablero.vueltas, partida.vista.vueltas);
    assert.deepEqual(lectura.tablero.resumenTantos, partida.vista.resumenTantos);
    assert.deepEqual(lectura.historialLances.map(l => l.duelo),
      partida.historialLances.filter(l => l.duelo !== partida.lance.duelo).map(l => l.duelo));
  }
  return lectura;
}

test("una redondilla pública preserva las seis posiciones, la vuelta parda y las cartas tapadas", () => {
  const r: RepartoOnline = { ...reparto, dador: 5, mano: 0, muestra: "oros-06", reglaFlor: "inmediata-v2", manos: [
    ["oros-03", "bastos-12", "bastos-11"], ["espadas-03", "copas-12", "copas-11"],
    ["bastos-04", "espadas-06", "bastos-06"], ["copas-04", "copas-06", "espadas-05"],
    ["bastos-05", "bastos-07", "espadas-04"], ["copas-05", "copas-07", "bastos-10"],
  ] };
  let estado = iniciarOnline(r, [0, 0], 50, 1);
  assert.deepEqual(comprobar(estado, 1).lance, { tipo: "redondilla", duelo: null, activos: asientos });
  for (const asiento of asientos) {
    assert.equal(tercetosEspectador(estado).tablero.turnoDeCartas, asiento);
    estado = jugar(estado, { asiento, tipo: "carta", carta: r.manos[asiento][0] });
    comprobar(estado, 1);
  }
  const [vuelta] = tercetosEspectador(estado).tablero.vueltas;
  assert.deepEqual(vuelta.resultado, { tipo: "parda" });
  assert.deepEqual(vuelta.jugadas.map(j => j.asiento), asientos);
});

test("una sola lectura recupera los tres duelos y sus voces sin duplicar el lance terminado", () => {
  let estado = iniciarOnline(reparto, [0, 0], 50, 2);
  assert.deepEqual(comprobar(estado, 2).lance.activos, [5, 2]);
  const secuencia: AccionOnline[] = [...fixture.acciones.slice(0, 5) as AccionOnline[],
    { asiento: 3, tipo: "quiero" }, { asiento: 0, tipo: "mazo" }, { asiento: 1, tipo: "truco" }, { asiento: 4, tipo: "no-quiero" }];
  for (const accion of secuencia) {
    estado = jugar(estado, accion);
    comprobar(estado, 2);
  }
  const fin = tercetosEspectador(estado);
  assert.deepEqual(fin.historialLances.map(l => [l.duelo, l.activos, l.puntos]), [[1, [5, 2], [3, 0]], [2, [0, 3], [6, 1]]]);
  assert.deepEqual(fin.lance, { tipo: "pico-a-pico", duelo: 3, activos: [1, 4] });
  const lances = [...fin.historialLances, fin.tablero];
  assert.deepEqual(lances.flatMap(l => l.acciones.map((a, i) => vocesEnAccion(l, i)[0].asiento)), secuencia.map(a => a.asiento));
  assert.deepEqual(new Set(secuencia.map(a => a.asiento)), new Set(asientos));
  assert.deepEqual(fin.historialLances[0].cobros[0].comparacionEnvido, { indiceAccion: 1,
    participantes: [{ asiento: 5, total: 4 }, { asiento: 2, total: 37 }] });
  assert.equal(JSON.stringify(tercetosEspectador(estado)), JSON.stringify(fin));
});

test("un resto cierra el chico en el duelo real, con un único cobro limitado a la meta", () => {
  for (const duelo of [1, 2] as const) {
    const r = duelo === 1 ? permutar(5, 3, permutar(2, 0)) : reparto;
    const acciones: AccionOnline[] = duelo === 2 ? fixture.acciones as AccionOnline[] : [
      { asiento: 5, tipo: "flor" }, { asiento: 2, tipo: "flor" }, { asiento: 2, tipo: "contraflor-al-resto" }, { asiento: 5, tipo: "quiero" },
    ];
    const estado = acciones.reduce(jugar, iniciarOnline(r, [12, 11], 26, 2));
    const lectura = comprobar(estado, 2);
    assert.deepEqual(marcadorOnline(estado), [26, 11]);
    assert.equal(lectura.lance.duelo, duelo);
    assert.deepEqual(lectura.historialLances.map(l => l.duelo), duelo === 1 ? [] : [1]);
    assert.equal(lectura.tablero.resultado?.motivo, "flor");
    assert.deepEqual(lectura.tablero.cobros.map(c => [c.valor, c.tantos]), [[15, duelo === 1 ? 14 : 11]]);
    assert.equal(lectura.tablero.turnoDeCartas, null);
    assert.equal(aDecidir(estado).length, 0);
  }
});

test("la consulta de flor privada conserva su ancla pública antes y después de archivar el duelo", () => {
  let estado = iniciarOnline(permutar(5, 3), [0, 0], 50, 2);
  estado = jugar(estado, { asiento: 5, tipo: "flor" });
  estado = jugar(estado, { asiento: 2, tipo: "paso-flor" });
  const actual = comprobar(estado, 2).tablero;
  assert.equal(estado.indiceCobroLateral, 1);
  assert.equal(actual.indiceCobroLateral, 0);
  assert.deepEqual(actual.acciones, [{ asiento: 5, tipo: "flor" }]);
  estado = jugar(estado, { asiento: 5, tipo: "mazo" });
  const [anterior] = comprobar(estado, 2).historialLances;
  assert.equal(anterior.indiceCobroLateral, 0);
  assert.deepEqual(anterior.acciones.slice(0, 1), actual.acciones);
  assert.deepEqual(anterior.cobros[0], actual.cobros[0]);
});

test("los gestos distintos del equipo y los metadatos privados no cambian ningún byte del lector", () => {
  const inicio = iniciarOnline(reparto, [0, 0], 50, 1);
  const distinto = iniciarOnline(permutar(0, 1), [0, 0], 50, 1);
  assert.notDeepEqual(vistaDelPie(inicio, 0, []), vistaDelPie(distinto, 0, []));
  assert.equal(JSON.stringify(tercetosEspectador(inicio)), JSON.stringify(tercetosEspectador(distinto)));

  const estado = (fixture.acciones as AccionOnline[]).reduce(jugar, iniciarOnline(reparto, [12, 11], 26, 2));
  const marcado = structuredClone(estado);
  const privado = { sena: "cejas", semilla: 419, legales: ["mazo"], invitacion: "token-secreto", bot: { propuesta: "flor" } };
  Object.assign(marcado, privado);
  for (const lance of [marcado, ...marcado.historialLances!]) {
    Object.assign(lance, privado);
    for (const campo of [...lance.acciones, ...lance.cobros, lance.resultado]) Object.assign(campo!, privado);
  }
  assert.equal(JSON.stringify(tercetosEspectador(marcado)), JSON.stringify(tercetosEspectador(estado)));
});

test("Son buenas conserva el asiento, su ancla pública y el mismo cuerpo para distintos tantos privados", () => {
  const r: RepartoOnline = { ...reparto, mano: 0, dador: 5, muestra: "copas-01", manos: [
    ["oros-04", "espadas-03", "copas-10"], ["oros-11", "oros-12", "bastos-02"],
    ["bastos-10", "oros-02", "copas-11"], ["oros-06", "espadas-06", "bastos-11"],
    ["bastos-07", "espadas-04", "espadas-11"], ["copas-05", "oros-10", "bastos-03"],
  ] };
  function envido(manos: RepartoOnline["manos"]) {
    let estado = iniciarOnline({ ...r, manos }, [9, 35], 50, 1);
    estado = jugar(estado, { asiento: 0, tipo: "real-envido" });
    estado = jugar(estado, { asiento: aDecidir(estado)[0], tipo: "quiero" });
    while (estado.consultaFlor.length) estado = jugar(estado, { asiento: estado.consultaFlor[0], tipo: "paso-flor" });
    const lectura = comprobar(estado, 1);
    assert.ok(estado.acciones.length > lectura.tablero.acciones.length);
    assert.equal(lectura.tablero.indiceCobroLateral, 1);
    assert.deepEqual(lectura.tablero.cobros[0].comparacionEnvido, { indiceAccion: 1, participantes: [
      { asiento: 0, total: 31 }, { asiento: 1, total: null }, { asiento: 3, total: null }, { asiento: 5, total: null },
    ] });
    const vista = proyectarTercetos(estado, 1, 3, 1).vista;
    assert.equal(vista.estado, "jugando");
    return { total: vista.tantosPropios.total, bytes: JSON.stringify(lectura) };
  }
  const cambiadas = [...r.manos];
  cambiadas[1] = ["copas-03", "oros-12", "bastos-02"];
  const primero = envido(r.manos), otro = envido(cambiadas);
  assert.notEqual(primero.total, otro.total);
  assert.equal(primero.bytes, otro.bytes);
});
