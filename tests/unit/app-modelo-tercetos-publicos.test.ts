import assert from "node:assert/strict";
import test from "node:test";
import { pasosDeTercetos } from "@eltruco/cliente/presentacion-tercetos.ts";
import { aplicarOnline, iniciarOnline, marcadorOnline, type AccionOnline, type EstadoOnline,
  type RepartoOnline } from "@eltruco/motor/mesa-online.ts";
import { esRepartoOnline } from "@eltruco/motor/reparto.ts";
import { proyectarTercetos } from "../../api/partidas-tercetos.ts";
import { tercetosEspectador } from "../../api/tablero-espectador.ts";
import { datosDelEspectador, entradaDeGeometria, mesaDeEspectador, mesaDeTercetos, pasosDelEspectador, versionarObservada,
  type MesaObservadaTercetos } from "../../app/src/mesa/modelo.ts";
import fixture from "../fixtures/pico-tercetos-v2.json" with { type: "json" };
import { mesaTercetosDe } from "./fixtures/app-mesa.ts";

const dado: unknown = fixture.reparto;
assert.ok(esRepartoOnline(dado));
const reparto = dado;
const nombres = ["Clara", "Diego", "Ana", "Beto", "Eli", "Fede"];
const asientos = [0, 1, 2, 3, 4, 5] as const;

function mirar(estado: EstadoOnline, numero = 2): MesaObservadaTercetos {
  const puntos = marcadorOnline(estado);
  const ganador = puntos[0] >= estado.meta ? 0 : puntos[1] >= estado.meta ? 1 : null;
  return {
    id: "mesa", origen: "humana", formato: "triples", modo: "3v3", humanos: 6, computadoras: 0,
    meta: estado.meta, puntos, manoNumero: numero, ultimaActividad: "2026-11-28T00:00:00Z",
    asientos: asientos.map(asiento => ({ asiento, equipo: asiento % 2, tipo: "humano", nombre: nombres[asiento] })),
    estado: ganador === null ? "en-juego" : "terminada", ...(ganador !== null && { cierreChico: { ganador } }),
    ...tercetosEspectador(estado),
  };
}

function jugar(estado: EstadoOnline, accion: AccionOnline) {
  const paso = aplicarOnline(estado, accion);
  assert.ok(paso.ok, JSON.stringify(accion));
  return paso.estado;
}

test("redondilla: Jugar y Mirar coinciden en el turno, la muestra y las seis cartas de una parda", () => {
  const r: RepartoOnline = { ...reparto, dador: 5, mano: 0, muestra: "oros-06", reglaFlor: "inmediata-v2", manos: [
    ["oros-03", "bastos-12", "bastos-11"], ["espadas-03", "copas-12", "copas-11"],
    ["bastos-04", "espadas-06", "bastos-06"], ["copas-04", "copas-06", "espadas-05"],
    ["bastos-05", "bastos-07", "espadas-04"], ["copas-05", "copas-07", "bastos-10"],
  ] };
  let estado = iniciarOnline(r, [0, 0], 50, 1);
  for (const asiento of asientos) {
    const antes = mesaDeEspectador(mirar(estado, 1));
    assert.equal(antes.asientos.find(a => a.turno)?.asiento, asiento);
    estado = jugar(estado, { asiento, tipo: "carta", carta: r.manos[asiento][0] });
  }
  const observada = mirar(estado, 1);
  const visor = mesaDeEspectador(observada);
  const jugador = mesaDeTercetos(mesaTercetosDe(2), proyectarTercetos(estado, 1, 7, 2), { presentando: false });
  assert.deepEqual(visor.lance, { tipo: "redondilla" });
  assert.equal(visor.etiquetaLance, "Reparto 1 · Redondilla · Vuelta 1");
  assert.equal(visor.muestra, jugador.muestra);
  assert.deepEqual(visor.asientos.map(a => [a.jugada, a.parda, a.ganadora]), jugador.asientos.map(a => [a.jugada, a.parda, a.ganadora]));
  assert.ok(visor.asientos.every(a => a.parda && a.enMano === 2));
  const hojas = datosDelEspectador(observada, visor);
  assert.equal(hojas.vueltas[0].ganador, "Parda");
  assert.deepEqual(hojas.reparto, []);
});

test("pico: el puesto 0 sigue visible mientras juegan 5 y 2, con dorsos que persisten en el segundo duelo", () => {
  let estado = jugar(iniciarOnline(reparto, [0, 0], 50, 2), { asiento: 5, tipo: "carta", carta: "bastos-01" });
  const visor = mesaDeEspectador(mirar(estado));
  assert.equal(visor.propio, null);
  assert.equal(visor.vistaDesde, 0);
  assert.deepEqual(visor.manoPropia, []);
  assert.deepEqual(visor.legales, []);
  assert.equal(visor.puedeJugarCarta, false);
  assert.deepEqual(visor.asientos.map(a => a.nombre), nombres);
  assert.deepEqual(visor.asientos.map(a => a.estadoPico), ["Duelo 2", "Duelo 3", "En duelo", "Duelo 2", "Duelo 3", "En duelo"]);
  assert.equal(visor.etiquetaLance, "Pico a pico · Duelo 1 de 3");
  assert.equal(visor.asientos[5].jugada, "bastos-01");
  const geometria = entradaDeGeometria(visor, { ancho: 360, alto: 780 }, null);
  assert.equal(geometria.propio, null);
  assert.deepEqual(geometria.lance, { tipo: "pico", activos: [5, 2] });
  assert.deepEqual(geometria.cartas, [3, 3, 3, 3, 3, 2]);
  estado = jugar(estado, { asiento: 2, tipo: "mazo" });
  const segunda = mirar(estado);
  const enDuelo = mesaDeEspectador(segunda);
  assert.deepEqual(enDuelo.lance, { tipo: "pico", duelo: 2, activos: [0, 3] });
  assert.deepEqual(enDuelo.asientos.map(a => a.estadoPico), ["En duelo", "Duelo 3", "Ya jugó", "En duelo", "Duelo 3", "Ya jugó"]);
  assert.deepEqual(enDuelo.asientos.map(a => a.enMano), geometria.cartas);
  assert.equal(mesaDeTercetos(mesaTercetosDe(0), proyectarTercetos(estado, 2, 3, 0), { presentando: false }).asientos[5].enMano, 2);
  const hojas = datosDelEspectador(segunda, enDuelo);
  assert.equal(hojas.cuenta, null);
  assert.equal(hojas.reparto?.length, 1);
  assert.ok(hojas.reparto[0].historial.some(t => t.includes("Fede jugó as de bastos")));
});

test("cierre por mazo: el último naipe se ve también al entrar, y el panel reúne los tres duelos y sus tantos", () => {
  const acciones: AccionOnline[] = [
    { asiento: 5, tipo: "carta", carta: "bastos-01" }, { asiento: 2, tipo: "mazo" },
    { asiento: 0, tipo: "flor" }, { asiento: 3, tipo: "flor" }, { asiento: 3, tipo: "quiero" }, { asiento: 0, tipo: "mazo" },
    { asiento: 1, tipo: "carta", carta: "oros-03" }, { asiento: 4, tipo: "mazo" },
  ];
  const estado = acciones.reduce(jugar, iniciarOnline(reparto, [8, 6], 50, 2));
  const fin = mirar(estado);
  const visor = mesaDeEspectador(fin);
  const sentado = mesaDeTercetos(mesaTercetosDe(4), proyectarTercetos(estado, 2, 9, 4), { presentando: false });
  assert.equal(sentado.asientos[1].jugada, "oros-03");
  assert.equal(visor.asientos[1].jugada, sentado.asientos[1].jugada);
  assert.ok(visor.asientos.every(a => a.estadoPico === "Ya jugó"));
  assert.deepEqual([visor.tanteador.nos, visor.tanteador.ellos], [11, 9]);
  assert.deepEqual(visor.fin?.cobros, [{ equipo: "Equipo 1", texto: "+3 tantos" }, { equipo: "Equipo 2", texto: "+3 tantos" }]);
  assert.equal(visor.fin?.tituloCobros, "Tantos de este reparto");
  assert.equal(visor.fin?.boton, undefined);
  assert.deepEqual(visor.fin?.pruebas, []);
  const hojas = datosDelEspectador(fin, visor);
  assert.deepEqual(hojas.reparto?.map(l => l.titulo), ["Duelo 1 de 3", "Duelo 2 de 3", "Duelo 3 de 3"]);
  assert.equal(hojas.reparto[1].tantos, "Equipo 1 +3 tantos · Equipo 2 +1 tanto");
  assert.match(hojas.reparto[1].historial.join(" "), /Clara cantó 38/);
  assert.equal(hojas.reparto[2].historial.length, 0);
  assert.match(hojas.historial.join(" "), /Diego jugó 3 de oros/);
  assert.deepEqual(hojas.cobrados.filas, visor.fin?.cobros);
});

test("cierre temprano en el segundo duelo: una apuesta al resto suma sólo los tantos acreditados y el tercero nunca se jugó", () => {
  const estado = (fixture.acciones as AccionOnline[]).reduce(jugar, iniciarOnline(reparto, [12, 11], 26, 2));
  const fin = mirar(estado);
  const visor = mesaDeEspectador(fin);
  assert.equal(visor.fin?.titulo, "El equipo 1 ganó el chico.");
  assert.deepEqual(visor.fin?.cobros, [{ equipo: "Equipo 1", texto: "+14 tantos" }, { equipo: "Equipo 2", texto: "0 tantos" }]);
  assert.deepEqual(visor.asientos.map(a => a.estadoPico), ["Ya jugó", "Sin jugar", "Ya jugó", "Ya jugó", "Sin jugar", "Ya jugó"]);
  const hojas = datosDelEspectador(fin, visor);
  assert.deepEqual(hojas.reparto?.map(l => l.tantos), ["Equipo 1 +3 tantos · Equipo 2 0 tantos", "Equipo 1 +11 tantos · Equipo 2 0 tantos"]);
  assert.match(hojas.reparto[0].historial.join(" "), /Fede dijo «4». Ana dijo «37»/);
  assert.doesNotMatch(JSON.stringify([visor, hojas]), /Ganó tu equipo|Ganaron los rivales|\b(?:Nos|Ellos|Vos)\b/);
});

test("el cierre intermedio muestra el resultado del duelo antes de presentar la pareja siguiente", () => {
  const antes = jugar(iniciarOnline(reparto, [8, 6], 50, 2), { asiento: 5, tipo: "carta", carta: "bastos-01" });
  const despues = jugar(antes, { asiento: 2, tipo: "mazo" });
  const deJugador = pasosDeTercetos(proyectarTercetos(antes, 2, 2, 0), proyectarTercetos(despues, 2, 3, 0), false);
  const deVisor = pasosDelEspectador(versionarObservada(mirar(antes)), versionarObservada(mirar(despues)), false);
  const cierreJugador = deJugador.find(p => p.cierre)?.partida;
  const cierreVisor = deVisor.find(p => p.cierre)?.partida;
  assert.ok(cierreJugador && cierreVisor);
  const p = { presentando: true, cierrePresentado: true } as const;
  const jugador = mesaDeTercetos(mesaTercetosDe(0), cierreJugador, p);
  const visor = mesaDeEspectador(cierreVisor.mesa, p);
  assert.equal(jugador.fin?.titulo, "El rival ganó el duelo 1.");
  assert.equal(visor.fin?.titulo, "El equipo 2 ganó el duelo 1.");
  assert.equal(visor.fin?.tituloCobros, "Tantos de este duelo");
  assert.equal(jugador.fin?.tituloCobros, visor.fin?.tituloCobros);
  assert.deepEqual(jugador.fin?.cobros.map(c => c.texto), visor.fin?.cobros.map(c => c.texto));
  assert.equal(jugador.asientos[5].jugada, "bastos-01");
  assert.equal(visor.asientos[5].jugada, jugador.asientos[5].jugada);
  assert.equal(visor.asientos[0].estadoPico, "Duelo 2");
  assert.deepEqual(datosDelEspectador(cierreVisor.mesa, visor).reparto?.map(l => l.titulo), ["Duelo 1 de 3"]);
});
