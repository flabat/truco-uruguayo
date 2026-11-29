import assert from "node:assert/strict";
import test from "node:test";
import { pasosDeTercetos } from "@eltruco/cliente/presentacion-tercetos.ts";
import type { PasosNuevos } from "@eltruco/cliente/secuencia-de-mesa.ts";
import { vueltaAlCerrar } from "@eltruco/cliente/vuelta-en-mesa.ts";
import { aplicarOnline, iniciarOnline, marcadorOnline, type AccionOnline, type EstadoOnline } from "@eltruco/motor/mesa-online.ts";
import { esRepartoOnline } from "@eltruco/motor/reparto.ts";
import { proyectarTercetos } from "../../api/partidas-tercetos.ts";
import { tercetosEspectador } from "../../api/tablero-espectador.ts";
import { avanzar, colaInicial, enPantalla, eventosEnPantalla, recibir, type EntradaDeMesa, type Evento } from "../../app/src/mesa/cola.ts";
import { pasosDelEspectador, versionarObservada, type MesaObservadaTercetos } from "../../app/src/mesa/modelo.ts";
import pico from "../fixtures/pico-tercetos-v2.json" with { type: "json" };

const reparto: unknown = pico.reparto;
assert.ok(esRepartoOnline(reparto));
const asientos = [0, 1, 2, 3, 4, 5].map(asiento => ({ asiento, equipo: asiento % 2,
  nombre: "Jugador " + asiento, tipo: "humano" as const }));

function historial(inicial: EstadoOnline, acciones: readonly AccionOnline[]) {
  const estados = [inicial];
  for (const accion of acciones) {
    const proximo = aplicarOnline(estados.at(-1)!, accion);
    assert.ok(proximo.ok);
    estados.push(proximo.estado);
  }
  return estados;
}

function observar(e: EstadoOnline) {
  const puntos = marcadorOnline(e);
  const ganador = puntos.indexOf(e.meta);
  const m: MesaObservadaTercetos = { id: "seis", modo: "3v3", formato: "triples", origen: "humana", humanos: 6,
    computadoras: 0, asientos, ultimaActividad: "2026-11-28T10:00:00Z", manoNumero: 2, meta: e.meta, puntos,
    estado: ganador < 0 ? "en-juego" : "terminada", ...tercetosEspectador(e) };
  return versionarObservada(m);
}

function hecho(e: Evento) {
  switch (e.tipo) {
    case "canto": return [e.tipo, e.asiento, e.texto];
    case "carta": return [e.tipo, e.asiento, e.carta];
    case "vuelta": return [e.tipo, e.ganador];
    case "cobro": return [e.tipo, e.equipo, e.tantos];
    default: return [e.tipo];
  }
}

function recorrer<T extends EntradaDeMesa | undefined>(lecturas: T[], pasos: PasosNuevos<T>, asiento: number | null) {
  let cola = colaInicial(lecturas[0], false, 0, pasos);
  let vista = enPantalla(cola);
  const publicos: unknown[][] = [], cierres: unknown[][] = [];
  for (const lectura of lecturas.slice(1)) {
    cola = recibir(cola, lectura, false, 0, pasos);
    for (;;) {
      const cuadro = enPantalla(cola);
      const mostrada = cuadro.partida!;
      const lance = "mesa" in mostrada ? (mostrada.mesa as MesaObservadaTercetos).lance : mostrada.lance;
      const tablero = "mesa" in mostrada ? mostrada.mesa.tablero : mostrada.vista;
      const puntos = "mesa" in mostrada ? mostrada.mesa.puntos : mostrada.puntos;
      for (const e of eventosEnPantalla(vista, cuadro, !!cola.pasos.length, asiento)) publicos.push([lance.duelo, ...hecho(e), puntos]);
      if (cuadro.cierrePresentado && tablero.resultado) {
        cierres.push([lance.duelo, tablero.resultado.motivo, puntos, vueltaAlCerrar(tablero)?.jugadas ?? []]);
      }
      vista = cuadro;
      if (!cola.pasos.length) break;
      cola = avanzar(cola);
    }
  }
  return { publicos, cierres };
}

const tresDuelos = historial(iniciarOnline(reparto, [0, 0], 50, 2), [
  ...pico.acciones as AccionOnline[], { tipo: "carta", asiento: 0, carta: "copas-05" }, { tipo: "mazo", asiento: 3 },
  { tipo: "carta", asiento: 1, carta: "oros-03" }, { tipo: "truco", asiento: 4 },
  { tipo: "quiero", asiento: 1 }, { tipo: "mazo", asiento: 4 },
]);

test("los tres duelos en un sondeo conservan los cobros, la carta en el paño y el cierre de cada duelo", () => {
  const mirar = tresDuelos.map(observar);
  const jugar = tresDuelos.map((e, i) => proyectarTercetos(e, 2, i + 1, 4));
  const espectador = recorrer(mirar, pasosDelEspectador, null);
  assert.deepEqual(recorrer([mirar[0], mirar.at(-1)!], pasosDelEspectador, null), espectador);
  const jugador = recorrer(jugar, pasosDeTercetos, 4);
  assert.deepEqual(recorrer([jugar[0], jugar.at(-1)!], pasosDeTercetos, 4), jugador);
  assert.deepEqual(new Set(espectador.publicos.filter(f => f[1] === "canto").map(f => f[2])), new Set([0, 1, 2, 3, 4, 5]));
  // El asiento 4 ya pronunció sus propios botones de truco y mazo.
  assert.deepEqual(jugador.publicos, espectador.publicos.filter(f => !(f[1] === "canto" && f[2] === 4)));
  assert.deepEqual(espectador.cierres, [[1, "mazo", [3, 0], []],
    [2, "mazo", [19, 0], [{ asiento: 0, carta: "copas-05" }]],
    [3, "mazo", [19, 2], [{ asiento: 1, carta: "oros-03" }]]]);
  assert.deepEqual(jugador.cierres, espectador.cierres);
  assert.deepEqual(espectador.publicos.filter(f => f[1] === "cobro").map(f => [f[0], f[2], f[3], f[4]]),
    [[1, 0, 2, [2, 0]], [1, 0, 1, [3, 0]], [2, 0, 15, [18, 0]], [2, 0, 1, [19, 0]], [3, 1, 2, [19, 2]]]);
});

test("un cierre en el segundo duelo cancela el tercero y resulta silencioso al entrar o reconectar", () => {
  const estados = historial(iniciarOnline(reparto, [12, 11], 26, 2), pico.acciones as AccionOnline[]);
  const lecturas = estados.map(observar);
  const primera = lecturas[0], final = lecturas.at(-1)!;
  const deUna = recorrer([primera, final], pasosDelEspectador, null);
  assert.deepEqual(deUna, recorrer([...lecturas, structuredClone(final)], pasosDelEspectador, null));
  assert.equal(deUna.publicos.at(-1)?.[1], "chico");
  assert.equal(deUna.publicos.some(f => f[0] === 3 || f[1] === "reparto"), false);
  assert.deepEqual(colaInicial(final, false, 0, pasosDelEspectador).pasos, []);
  const activa = recibir(colaInicial(primera, false, 0, pasosDelEspectador), final, false, 0, pasosDelEspectador);
  assert.ok(activa.pasos.length);
  const reinicio = recibir(activa, final, false, 1, pasosDelEspectador);
  assert.equal(enPantalla(reinicio).partida, final);
  assert.equal(reinicio.base, activa.base + 1);
  assert.deepEqual(reinicio.pasos, []);
});

test("un duelo ausente o un archivo divergente interrumpe los pasos sin emitir el historial", () => {
  const primera = observar(tresDuelos[0]), final = observar(tresDuelos.at(-1)!);
  assert.equal(final.mesa.formato, "triples");
  const { historialLances: archivos } = final.mesa;
  const sinPrimero = versionarObservada({ ...final.mesa, historialLances: archivos.slice(1) });
  const inicial = colaInicial(primera, false, 0, pasosDelEspectador);
  const salto = recibir(inicial, sinPrimero, false, 0, pasosDelEspectador);
  assert.equal(salto.base, 1);
  assert.deepEqual(salto.pasos, []);
  assert.deepEqual(eventosEnPantalla(enPantalla(inicial), enPantalla(salto), false, null), []);
  const activa = recibir(inicial, final, false, 0, pasosDelEspectador);
  const cambiada = versionarObservada({ ...final.mesa, historialLances: [
    { ...archivos[0], puntos: [2, 0] }, archivos[1],
  ] });
  const corte = recibir(activa, cambiada, false, 0, pasosDelEspectador);
  assert.equal(corte.base, 1);
  assert.deepEqual(corte.pasos, []);
});

test("la última carta y el veredicto del duelo archivado se ven antes del punto y la flor del siguiente", () => {
  const inicial = iniciarOnline({ ...reparto, reglaFlor: "inmediata-v2" }, [12, 11], 26, 2);
  const estados = historial(inicial, [
    { asiento: 5, tipo: "carta", carta: "bastos-01" }, { asiento: 2, tipo: "carta", carta: "oros-02" },
    { asiento: 2, tipo: "carta", carta: "bastos-07" }, { asiento: 5, tipo: "carta", carta: "copas-04" },
    { asiento: 0, tipo: "flor" },
  ]).slice(3);
  const miradas = estados.map(observar);
  const lotes = recorrer([miradas[0], miradas.at(-1)!], pasosDelEspectador, null);
  assert.deepEqual(lotes, recorrer(miradas, pasosDelEspectador, null));
  assert.deepEqual(lotes, recorrer(estados.map((e, i) => proyectarTercetos(e, 2, i + 1, 4)), pasosDeTercetos, 4));
  assert.deepEqual(lotes.publicos, [
    [1, "carta", 5, "copas-04", [12, 11]], [1, "vuelta", 2, [12, 11]],
    [1, "cobro", 0, 1, [13, 11]], [2, "canto", 0, "Flor", [13, 11]],
  ]);
});
