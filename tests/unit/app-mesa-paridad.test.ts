import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { pasosDeTercetos } from "@eltruco/cliente/presentacion-tercetos.ts";
import { pasosDeVueltas } from "@eltruco/cliente/presentacion-vueltas.ts";
import type { PasosNuevos } from "@eltruco/cliente/secuencia-de-mesa.ts";
import { iniciarOnline, marcadorOnline, vistaOnline, type AccionOnline, type EstadoOnline } from "@eltruco/motor/mesa-online.ts";
import { normalizarPartida, type Partida } from "@eltruco/motor/partida-jugador.ts";
import { esRepartoOnline } from "@eltruco/motor/reparto.ts";
import { crearIndicacionPie, type IndicacionPie } from "@eltruco/motor/senas-pie.ts";
import { proyectarTercetos } from "../../api/partidas-tercetos.ts";
import { tableroEspectador, vistaParaPresentar } from "../../api/tablero-espectador.ts";
import { avanzar, colaInicial, enPantalla, eventosEnPantalla, recibir, type EntradaDeMesa, type Evento } from "../../app/src/mesa/cola.ts";
import { despacharEfectos, type DestinoDeEfectos } from "../../app/src/mesa/efectos.ts";
import { crearEventos } from "../../app/src/mesa/eventos.ts";
import { mesaDeEspectador, mesaDeJugador, pasosDelEspectador, versionarObservada, type MesaObservada, type MesaVisible } from "../../app/src/mesa/modelo.ts";
import pico from "../fixtures/pico-tercetos-v2.json" with { type: "json" };
import { dueloFlor, primeraParda } from "../fixtures/duelo-mazo.ts";
import { reparto as tresFlores, hastaLaSubida } from "../fixtures/flor-querida.ts";
import { mesaDe } from "./fixtures/app-mesa.ts";
import { repartida, tras } from "./fixtures/audio-publico.ts";

interface Lectura {
  estado: EstadoOnline;
  indicaciones?: IndicacionPie[];
  manoNumero?: number;
}

function jugadas(estado: EstadoOnline, acciones: readonly AccionOnline[]): Lectura[] {
  const lecturas = [{ estado }];
  for (const accion of acciones) {
    estado = tras(estado, accion);
    lecturas.push({ estado });
  }
  return lecturas;
}

function marcador(lectura: Lectura) {
  const { estado, manoNumero = 1 } = lectura;
  const puntos = marcadorOnline(estado);
  const ganadorPartida: 0 | 1 | null = puntos[0] >= estado.meta ? 0 : puntos[1] >= estado.meta ? 1 : null;
  return { manoNumero, puntos, meta: estado.meta, ganadorPartida };
}

function jugar(lectura: Lectura): Partida {
  return normalizarPartida({ ...marcador(lectura), accionesPublicas: true, version: lectura.estado.acciones.length + 1,
    indicaciones: lectura.indicaciones, vista: vistaParaPresentar(lectura.estado, vistaOnline(lectura.estado, 0)) });
}

function mirar(lectura: Lectura) {
  const { estado } = lectura;
  const { ganadorPartida, ...publico } = marcador(lectura);
  const asientos = estado.mano.reparto.manos.map((_, asiento) => ({
    asiento, equipo: asiento % 2, nombre: `Jugador ${asiento + 1}`, tipo: "humano" as const,
  }));
  const esDuelo = asientos.length === 2;
  const mesa: MesaObservada = {
    ...publico, id: "mesa-publica", modo: esDuelo ? "1v1" : "2v2", formato: esDuelo ? "duel" : "pairs-private-senas",
    estado: ganadorPartida == null ? "en-juego" : "terminada", origen: "humana", humanos: asientos.length, computadoras: 0,
    ultimaActividad: "2026-11-28T12:00:00Z", asientos,
    ...(ganadorPartida != null && { cierreChico: { ganador: ganadorPartida } }),
    tablero: tableroEspectador(estado, lectura.indicaciones),
  };
  return versionarObservada(mesa);
}

interface Hecho {
  evento: Evento;
  puntos: readonly number[];
}

// Recorrer los cuadros de useCola y su suscriptor de efectos. Un mismo poll puede requerir varios
// cuadros: en particular la carta que completa la vuelta debe estar en el paño antes del veredicto.
function trazar<T extends EntradaDeMesa | undefined>(lecturas: T[], pasos: PasosNuevos<T>, asiento: number | null) {
  const hechos: Hecho[] = [];
  const sonidos: unknown[] = [];
  const vibraciones: string[] = [];
  const destino: DestinoDeEfectos = {
    vibrar: v => { vibraciones.push(v); },
    reproducirEfecto: (efecto, opciones) => { sonidos.push({ efecto, ...opciones }); },
    reproducirVoz: (asiento, frase) => { sonidos.push({ asiento, frase }); },
  };
  const emisor = crearEventos();
  emisor.escuchar(e => despacharEfectos(e, true, destino));
  let cola = colaInicial(lecturas[0], false, 0, pasos);
  let previo = enPantalla(cola);
  for (const lectura of lecturas.slice(1)) {
    cola = recibir(cola, lectura, false, 0, pasos);
    for (;;) {
      const actual = enPantalla(cola);
      const p = actual.partida;
      assert.ok(p);
      const porPaso = cola.pasos.length > 0;
      for (const evento of eventosEnPantalla(previo, actual, porPaso, asiento)) {
        hechos.push({ evento, puntos: "mesa" in p ? p.mesa.puntos : p.puntos });
        emisor.emitir(evento);
      }
      previo = actual;
      if (!porPaso) break;
      cola = avanzar(cola);
    }
  }
  return { hechos, sonidos, vibraciones };
}

const recorridos = {
  Jugar: (lecturas: Lectura[]) => trazar(lecturas.map(jugar), pasosDeVueltas, 0),
  Mirar: (lecturas: Lectura[]) => trazar(lecturas.map(mirar), pasosDelEspectador, null),
};

// En ambos recorridos también llega un 200 idéntico reconstruido desde el motor después del último poll.
function comprobarLote(lecturas: Lectura[], recorrido: (lecturas: Lectura[]) => ReturnType<typeof trazar>) {
  const ultima = lecturas.at(-1)!;
  const deAUna = recorrido([...lecturas, ultima]);
  const juntas = recorrido([lecturas[0], ultima, ultima]);
  assert.deepEqual(juntas, deAUna, "la distribución en lecturas no modifica voces, orden, cobros ni tanteador");
  return juntas;
}

for (const [ruta, recorrido] of Object.entries(recorridos)) {
  test(`${ruta}: envido querido, Son buenas, cobro y fin de chico ocurren en ese orden una sola vez`, () => {
    const inicio = iniciarOnline({ ...repartida.mano.reparto, reglaFlor: "inmediata-v2" }, [0, 0], 2);
    const { hechos, sonidos } = comprobarLote(jugadas(inicio, [
      { tipo: "envido", asiento: 1 }, { tipo: "quiero", asiento: 2 },
    ]), recorrido);
    assert.deepEqual(hechos.map(h => h.evento.tipo), ["canto", "canto", "canto", "canto", "canto", "cobro", "chico"]);
    const voces = hechos.flatMap(h => h.evento.tipo === "canto" ? [[h.evento.asiento, h.evento.texto]] : []);
    assert.deepEqual(voces, [[1, "Envido"], [2, "Quiero"], [1, "7 de envido"], [2, "Son buenas"], [0, "Son buenas"]]);
    assert.deepEqual(hechos.map(h => h.puntos), [[0,0],[0,0],[0,0],[0,0],[0,0],[0,2],[0,2]]);
    assert.deepEqual(sonidos, [
      { asiento: 1, frase: { tipo: "canto", canto: "envido" } }, { asiento: 2, frase: { tipo: "canto", canto: "quiero" } },
      { asiento: 1, frase: { tipo: "tantos", motivo: "envido", total: 7 } }, { asiento: 2, frase: { tipo: "son-buenas" } },
      { asiento: 0, frase: { tipo: "son-buenas" } }, { efecto: "ficha" },
      ...(ruta === "Mirar" ? [{ efecto: "festejo" }] : []),
    ]);
  });

  test(`${ruta}: dos consejos públicos con la misma ancla se oyen antes de la carta`, () => {
    const primera = crearIndicacionPie(repartida, 3, 1, "veni", 1, []);
    assert.ok(primera);
    const segunda = crearIndicacionPie(repartida, 0, 2, "veni", 1, [primera]);
    assert.ok(segunda);
    const ambas = [primera, segunda];
    const conCarta = tras(repartida, { asiento: 1, tipo: "carta", carta: "oros-07" });
    const { hechos, sonidos, vibraciones } = comprobarLote([{ estado: repartida },
      { estado: repartida, indicaciones: [primera] }, { estado: repartida, indicaciones: ambas },
      { estado: conCarta, indicaciones: ambas }], recorrido);
    assert.deepEqual(hechos.map(h => h.evento.tipo), ["frase", "frase", "carta"]);
    assert.deepEqual(sonidos, [{ asiento: 3, frase: { tipo: "pie", frase: "veni" } },
      { asiento: 0, frase: { tipo: "pie", frase: "veni" } }, { efecto: "naipe", volumen: 0.5 }]);
    assert.deepEqual(vibraciones, [], "el destinatario es el único que puede recibir el aviso");
  });

  test(`${ruta}: la declaración de flor corresponde al primer Quiero y cada premio a su propia acción`, () => {
    const lecturas = jugadas(iniciarOnline(tresFlores), [...hastaLaSubida,
      { asiento: 0, tipo: "quiero" }, { asiento: 0, tipo: "no-quiero" }]);
    const { hechos } = comprobarLote(lecturas, recorrido);
    const voces = hechos.flatMap(({ evento, puntos }) =>
      evento.tipo === "canto" && evento.texto.endsWith(" de flor") ? [[evento.asiento, evento.texto, puntos]] : []);
    assert.deepEqual(voces, [[2, "30 de flor", [0,0]], [3, "36 de flor", [0,0]], [0, "32 de flor", [0,0]]]);
    const cobros = hechos.flatMap(({ evento, puntos }) => evento.tipo === "cobro" ? [[evento.equipo, evento.tantos, puntos]] : []);
    assert.deepEqual(cobros, [[1, 5, [0,5]], [1, 1, [0,6]]]);
  });

  test(`${ruta}: la carta que emparda precede al veredicto y a la salida de la siguiente vuelta`, () => {
    const lecturas = jugadas(iniciarOnline(primeraParda.reparto), primeraParda.acciones);
    const { hechos } = comprobarLote(lecturas, recorrido);
    const cartasYVueltas = hechos.flatMap(({ evento }) => {
      if (evento.tipo === "carta") return [evento.carta];
      if (evento.tipo === "vuelta") return [evento.ganador == null ? "parda" : "ganada"];
      return [];
    });
    assert.deepEqual(cartasYVueltas, ["copas-03", "oros-03", "parda", "bastos-03"]);
  });

  test(`${ruta}: reparto presenciado seguido por carta y canto en un solo sondeo`, () => {
    const anterior = iniciarOnline({ ...repartida.mano.reparto, dador: 3, mano: 0, reglaFlor: "inmediata-v2" });
    const fin = tras(tras(anterior, { asiento: 0, tipo: "truco" }), { asiento: 1, tipo: "no-quiero" });
    assert.ok(fin.resultado);
    const siguiente = iniciarOnline(repartida.mano.reparto, marcadorOnline(fin));
    const lecturas = jugadas(siguiente, [{ asiento: 1, tipo: "carta", carta: "oros-07" }, { asiento: 2, tipo: "truco" }]);
    const { hechos } = comprobarLote([{ estado: fin }, ...lecturas.map(l => ({ ...l, manoNumero: 2 }))], recorrido);
    assert.deepEqual(hechos.map(h => h.evento.tipo), ["reparto", "carta", "canto"]);
  });
}

for (const [ruta, recorrido] of Object.entries(recorridos)) {
  test(`${ruta}: solo el paso de flor pronunciado llega al reproductor`, () => {
    for (const publico of [false, true]) {
      const reparto = publico
        ? { ...dueloFlor.reparto, reglaFlor: "inmediata-v2" as const, respondenSinFlor: [1] as const }
        : dueloFlor.reparto;
      const { sonidos } = recorrido(jugadas(iniciarOnline(reparto), dueloFlor.acciones.slice(0, 2)));
      const respuesta = { asiento: 1, frase: { tipo: "canto", canto: "paso-flor" } };
      assert.equal(sonidos.filter(s => isDeepStrictEqual(s, respuesta)).length, publico ? 1 : 0);
    }
  });
}

for (const [ruta, recorrido] of Object.entries(recorridos)) {
  test(`${ruta}: el Quiero ya oído no se repite al liquidar el envido tras los pases de flor privados`, () => {
    const lecturas = jugadas(repartida, [{ asiento: 1, tipo: "envido" }, { asiento: 2, tipo: "quiero" },
      { asiento: 3, tipo: "paso-flor" }, { asiento: 0, tipo: "paso-flor" }]);
    const { hechos } = comprobarLote(lecturas, recorrido);
    const traza = hechos.map(({ evento }) => evento.tipo === "canto" ? [evento.asiento, evento.texto] : evento.tipo);
    assert.deepEqual(traza, [[1, "Envido"], [2, "Quiero"], [1, "7 de envido"], [2, "Son buenas"], [0, "Son buenas"], "cobro"]);
    const antesDelCobro = lecturas[2];
    const cobrada = lecturas.at(-1)!;
    const revalidada = recorrido([...lecturas, antesDelCobro, cobrada]);
    assert.deepEqual(revalidada.hechos, hechos, "una lectura anterior con las mismas acciones públicas no vuelve a abrir el cobro");
  });
}

test("Mirar conserva el cierre ya confirmado al revalidar y acepta una base nueva al reconectar", () => {
  const activa = mirar({ estado: repartida });
  const fin = versionarObservada({ ...activa.mesa, estado: "terminada", cierreChico: { ganador: 0 } });
  const cola = recibir(colaInicial(activa, false, 0, pasosDelEspectador), fin, false, 0, pasosDelEspectador);
  assert.equal(recibir(cola, activa, false, 0, pasosDelEspectador), cola, "un estado anterior no cambia el paso en pantalla");
  const corregida = versionarObservada({ ...fin.mesa, politica: "corregida" });
  assert.equal(recibir(cola, corregida, false, 0, pasosDelEspectador).recibida, corregida);
  const nueva = recibir(cola, activa, false, 1, pasosDelEspectador);
  assert.equal(nueva.recibida, activa);
  assert.deepEqual(nueva.pasos, []);
  const inaccesible = recibir(cola, undefined, false, 0, pasosDelEspectador);
  assert.equal(inaccesible.recibida, undefined);
  assert.deepEqual(inaccesible.pasos, []);
});

function comprobarCierrePendiente<T extends EntradaDeMesa | undefined>(proyectar: (lectura: Lectura) => T,
    pasos: PasosNuevos<T>, mostrar: (pantalla: ReturnType<typeof enPantalla<T>>) => MesaVisible) {
  const inicio = iniciarOnline(tresFlores);
  const ultima = jugadas(inicio, [...hastaLaSubida, { asiento: 0, tipo: "quiero" }, { asiento: 0, tipo: "no-quiero" }]).at(-1)!;
  assert.equal(ultima.estado.resultado?.motivo, "rechazo");
  const siguiente = iniciarOnline({ ...tresFlores, mano: 2, dador: 1 }, marcadorOnline(ultima.estado));

  let cola = colaInicial(proyectar({ estado: inicio }), false, 0, pasos);
  cola = recibir(cola, proyectar(ultima), false, 0, pasos);
  // El servidor ya repartió antes de que el dispositivo termine de presentar los cantos de la mano anterior.
  cola = recibir(cola, proyectar({ estado: siguiente, manoNumero: 2 }), false, 0, pasos);
  const cuadros = [];
  for (;;) {
    const pantalla = enPantalla(cola);
    const m = mostrar(pantalla);
    cuadros.push({ mano: pantalla.partida!.manoNumero, presentando: pantalla.presentando,
      fin: m.fin, voz: pantalla.voz?.texto, puedeJugar: m.puedeJugarCarta });
    if (!cola.pasos.length) break;
    cola = avanzar(cola);
  }
  const anterior = cuadros.filter(c => c.mano === 1);
  const cierres = anterior.filter(c => c.fin);
  assert.ok(anterior.some(c => c.voz?.endsWith(" de flor")), "las declaraciones pendientes se conservan");
  assert.equal(cierres.length, 1, "se presenta una sola tarjeta de la mano saliente");
  const [cierre] = cierres;
  assert.equal(cierre, anterior.at(-1), "el resultado se ve después de la última declaración");
  assert.ok(cierre.presentando);
  assert.ok(cierre.fin?.cobros.length);
  assert.equal(cierre.fin.boton, undefined, "no se puede repartir mientras ya se presenta el próximo reparto");
  assert.equal(cierre.puedeJugar, false);
  assert.equal(cuadros.at(-1)?.mano, 2);
  assert.equal(cuadros.at(-1)?.fin, null);
}

test("Jugar conserva el cierre público de la mano al llegar el siguiente reparto", () => {
  comprobarCierrePendiente(jugar, pasosDeVueltas,
    p => mesaDeJugador(mesaDe("2v2", 0), p.partida!, p));
});

test("Mirar conserva el cierre público de la mano al llegar el siguiente reparto", () => {
  comprobarCierrePendiente(mirar, pasosDelEspectador, p => mesaDeEspectador(p.partida!.mesa, p));
});

test("tercetos: la última carta del duelo archivado, su veredicto y su punto se ven antes de la flor del siguiente", () => {
  const reparto: unknown = pico.reparto;
  assert.ok(esRepartoOnline(reparto));
  const inicio = iniciarOnline({ ...reparto, reglaFlor: "inmediata-v2" }, [12, 11], pico.meta, pico.numero);
  const lecturas = jugadas(inicio, [
    { asiento: 5, tipo: "carta", carta: "bastos-01" }, { asiento: 2, tipo: "carta", carta: "oros-02" },
    { asiento: 2, tipo: "carta", carta: "bastos-07" }, { asiento: 5, tipo: "carta", carta: "copas-04" },
    { asiento: 0, tipo: "flor" },
  ]).map(({ estado }, i) => proyectarTercetos(estado, pico.numero, i + 1, 4));
  assert.equal(lecturas[3].lance.duelo, 1);
  assert.equal(lecturas[4].lance.duelo, 2);
  const deAUna = trazar(lecturas.slice(3), pasosDeTercetos, 4);
  const juntas = trazar([lecturas[3], lecturas[5], structuredClone(lecturas[5])], pasosDeTercetos, 4);
  assert.deepEqual(juntas, deAUna);
  assert.deepEqual(juntas.hechos.map(h => [h.evento.tipo, h.puntos]),
    [["carta", [12,11]], ["vuelta", [12,11]], ["cobro", [13,11]], ["canto", [13,11]]]);
  assert.deepEqual(juntas.sonidos, [{ efecto: "naipe", volumen: 0.5 }, { efecto: "ficha" },
    { asiento: 0, frase: { tipo: "canto", canto: "flor" } }]);
});
