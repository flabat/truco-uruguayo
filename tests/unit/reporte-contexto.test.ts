import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import { iniciarOnline, marcadorOnline, type AccionOnline, type EstadoOnline } from "@eltruco/motor/mesa-online.ts";
import { esRepartoOnline } from "@eltruco/motor/reparto.ts";
import { dueloFlor } from "../fixtures/duelo-mazo.ts";
import pico from "../fixtures/pico-tercetos-v2.json" with { type: "json" };
import { repartida, tras } from "./fixtures/audio-publico.ts";
import { posicionDeReporte, prepararReporte, type CursorReporte } from "../../api/reporte-contexto.ts";

const mesa = "00000000-0000-4000-8000-000000000001";
const reporte = "12345678-1234-4000-8000-abcdef123456";
const web = new URL("https://eltru.co/jugar/?invitacion=secreto");
const cursor: CursorReporte = { mano: 2, posicion: 1, vuelta: 1, puntos: "4-0", fase: "jugada", cliente: "" };
const flor = { asiento: 0, tipo: "flor", duelo: null };
const mano = {
  modo: "1v1", meta: 40, politica: "incumbent-online-v1", perfil: "duel",
  version_reglas: 1, version_reparto: "online-1", regla_flor: "inmediata-v2", responden_sin_flor: null, tipo_reparto: null,
  mano: 0, dador: 1, computadoras: [false, true], cobros: [{ equipo: 0, tantos: 3, motivo: "flor" }],
  muestra: "bastos-01", puntos_inicio: [1, 0], puntos: [4, 0], build: "sha256:" + "a".repeat(64),
  secuencia: "8", acciones: [flor], indicaciones: [],
};

function lectura(actual: Record<string, unknown> | null, anteriores = [{ numero: 1, puntos_inicio: [0, 0] }]) {
  const parametros: unknown[][] = [];
  const filas = [actual ? [actual] : [], anteriores];
  const db = { query: async (_sql: string, args: unknown[]) => {
    parametros.push(args);
    return { rows: filas.shift() };
  } } as unknown as PoolClient;
  return { db, parametros };
}

test("el borrador asocia la flor y el tanteador al asiento y al prefijo exacto", async () => {
  const { db, parametros } = lectura({ ...mano, acciones: [{ ...flor, sena: "privada" }],
    invitacion: "secreto", reparto: { manos: [["oros-04"]] }, nombre: "Nombre Privado" });
  const borrador = await prepararReporte(db, mesa, 0, cursor, web, reporte);
  assert.ok(borrador);
  assert.equal(borrador.secuencia, 8);
  assert.deepEqual(parametros, [[mesa, 2, 1], [mesa, 2, 24]]);
  const url = new URL(borrador.url);
  assert.equal(url.origin + url.pathname, "https://github.com/flabat/truco-uruguayo/issues/new");
  assert.match(url.searchParams.get("title")!, /mano 2, vuelta 1/);
  const texto = url.searchParams.get("body")!;
  for (const parte of [mesa, reporte, "secuencia: 8", "posición 1", "Asiento del reporte: A0", "inicio de mano: 1-0",
    "confirmado: 4-0", "Mano 1: 0-0 → 1-0", "V1 · A0 · Flor", "Cobros de la jugada: E0 +3 por flor", "A0 persona, A1 computadora · mano: A0 · dador: A1", "inmediata-v2", "As de bastos", mano.build]) {
    assert.ok(texto.includes(parte), parte);
  }
  assert.doesNotMatch(texto, /privada|secreto|oros-04|Nombre Privado|invitacion/i);
});

test("al pasar de 39 a 40 se acredita un tanto de los tres de la flor", async () => {
  const { db } = lectura({ ...mano, puntos_inicio: [39, 0], puntos: [40, 0] });
  const borrador = await prepararReporte(db, mesa, 0, { ...cursor, puntos: "39-0", fase: "presentacion" }, web, reporte);
  const texto = new URL(borrador!.url).searchParams.get("body")!;
  assert.match(texto, /visible: 39-0 · confirmado: 40-0/);
  assert.match(texto, /E0 \+1 por flor \(valor 3\)/);
  assert.doesNotMatch(texto, /E0 \+3/);
});

test("el historial público identifica cada vuelta y reinicia la cuenta en cada duelo del pico", async () => {
  const acciones = [
    { tipo: "carta", carta: "copas-02", asiento: 1, duelo: 1 },
    { tipo: "carta", carta: "espadas-03", asiento: 4, duelo: 1 },
    { tipo: "truco", asiento: 1, duelo: 1 },
    { tipo: "no-quiero", asiento: 4, duelo: 1 },
    { tipo: "carta", carta: "bastos-04", asiento: 2, duelo: 2 },
  ];
  const { db } = lectura({ ...mano, modo: "3v3", acciones, tipo_reparto: "pico-a-pico" });
  const borrador = await prepararReporte(db, mesa, 2, { ...cursor, posicion: 5, duelo: 2, fase: "presentacion", voz: 1 }, web, reporte);
  const texto = new URL(borrador!.url).searchParams.get("body")!;
  assert.match(texto, /duelo 2 · posición 5 · vuelta visible 1 · presentacion, voz 1/);
  assert.match(texto, /2\. D1 · V1 · A4 · 3 de espadas\n3\. D1 · V2 · A1 · Truco\n4\. D1 · V2 · A4 · No quiero\n5\. D2 · V1 · A2 · 4 de bastos/);
});

test("una consulta de flor histórica se omite sin cambiar la posición de las jugadas públicas", async () => {
  const { db } = lectura({ ...mano, acciones: [{ ...flor, tipo: "paso-flor" }, flor] });
  const borrador = await prepararReporte(db, mesa, 0, { ...cursor, posicion: 2 }, web, reporte);
  const texto = new URL(borrador!.url).searchParams.get("body")!;
  assert.doesNotMatch(texto, /Yo no canto|paso-flor/);
  assert.match(texto, /2\. V1 · A0 · Flor/);
});

test("en el pico, la flor que rechaza la contraflor rival se anota como «Con flor me achico»", async () => {
  const acciones = [
    { tipo: "contraflor-al-resto", asiento: 2, duelo: 1 },
    { tipo: "flor", asiento: 5, duelo: 1 },
    { tipo: "truco", asiento: 2, duelo: 1 },
    { tipo: "contraflor-al-resto", asiento: 3, duelo: 2 },
    { tipo: "flor", asiento: 3, duelo: 3 },
  ];
  const { db } = lectura({ ...mano, modo: "3v3", acciones, tipo_reparto: "pico-a-pico" });
  const borrador = await prepararReporte(db, mesa, 0, { ...cursor, posicion: 5, duelo: 3 }, web, reporte);
  const texto = new URL(borrador!.url).searchParams.get("body")!;
  assert.match(texto, /2\. D1 · V1 · A5 · Con flor me achico\n3\. D1 · V1 · A2 · Truco/);
  assert.match(texto, /5\. D3 · V1 · A3 · Flor$/m);
});

test("con la regla de flor anterior, «Flor» ante una subida no se anota como rechazo", async () => {
  const acciones = [{ ...flor, tipo: "contraflor-al-resto" }, { ...flor, asiento: 1 }];
  const { db } = lectura({ ...mano, regla_flor: "inmediata", acciones });
  const borrador = await prepararReporte(db, mesa, 0, { ...cursor, posicion: 2 }, web, reporte);
  const texto = new URL(borrador!.url).searchParams.get("body")!;
  assert.match(texto, /2\. V1 · A1 · Flor$/m);
});

test("el reporte incluye «Yo no canto» solo cuando el reparto hace pública la respuesta de ese asiento", async () => {
  const acciones = [flor, { tipo: "paso-flor", asiento: 1, duelo: null }];
  for (const asientos of [[1], [0], null]) {
    const { db } = lectura({ ...mano, acciones, responden_sin_flor: asientos });
    const borrador = await prepararReporte(db, mesa, 0, { ...cursor, posicion: 2 }, web, reporte);
    const texto = new URL(borrador!.url).searchParams.get("body")!;
    if (asientos?.includes(1)) assert.match(texto, /1\. V1 · A0 · Flor\n2\. V1 · A1 · Yo no canto/);
    else assert.doesNotMatch(texto, /Yo no canto/);
  }
});

test("un reparto anterior al replay conserva sus coordenadas y no inventa la secuencia", async () => {
  const { db } = lectura({ ...mano, build: null, puntos: null, secuencia: null, acciones: [] }, []);
  const borrador = await prepararReporte(db, mesa, 1, { ...cursor, mano: 1, posicion: 0 }, web, reporte);
  assert.ok(borrador);
  assert.equal(borrador.secuencia, null);
  const texto = new URL(borrador.url).searchParams.get("body")!;
  assert.match(texto, /secuencia: sin evento de replay/);
  assert.match(texto, /confirmado: 1-0/);
  assert.match(texto, /Sin cartas jugadas/);
});

test("las manos y jugadas omitidas se pueden localizar desde un borrador de longitud acotada", async () => {
  const anteriores = Array.from({ length: 24 }, (_, i) => ({ numero: 10000 - i, puntos_inicio: [i % 40, 0] }));
  const acciones = Array.from({ length: 80 }, (_, i) => ({ ...flor, tipo: "contraflor-al-resto", asiento: i % 6 }));
  const { db, parametros } = lectura({ ...mano, acciones }, anteriores);
  const borrador = await prepararReporte(db, mesa, 0, { ...cursor, mano: 10001, posicion: 80 }, web, reporte);
  assert.deepEqual(parametros[1], [mesa, 10001, 24]);
  assert.ok(borrador!.url.length <= 3500);
  const texto = new URL(borrador!.url).searchParams.get("body")!;
  assert.match(texto, /10000 manos anteriores en el registro/);
  assert.match(texto, /jugadas anteriores en el registro/);
  assert.match(texto, /80\. V1 · A1 · Contraflor al resto/);
  for (const ubicacion of [mesa, reporte, "Mano 10001", "posición 80", "secuencia: 8"]) assert.ok(texto.includes(ubicacion));
});

test("una posición inexistente no genera un enlace ni consulta otro reparto", async () => {
  const { db, parametros } = lectura(null);
  assert.equal(await prepararReporte(db, mesa, 0, cursor, web, reporte), null);
  assert.deepEqual(parametros, [[mesa, 2, 1]]);
});

test("dos indicaciones antes de la misma carta conservan el orden y la secuencia que vio el reportero", async () => {
  const fila = { ...mano, modo: "3v3", acciones: [], indicaciones: [
    { emisor: 4, destinatario: 0, frase: "veni", vuelta: 1, indiceAccion: 0 },
    { emisor: 4, destinatario: 2, frase: "juga", carta: "beso", vuelta: 1, indiceAccion: 0 },
  ] };
  async function pantalla(cantidad: number) {
    return prepararReporte(lectura(fila).db, mesa, 1, { ...cursor, posicion: 0, indicaciones: cantidad }, web, reporte);
  }
  for (const cantidad of [0, 1, 2]) {
    const borrador = await pantalla(cantidad);
    assert.equal(borrador?.secuencia, 8 + cantidad);
    const texto = new URL(borrador!.url).searchParams.get("body")!;
    assert.equal(texto.includes("A4 le dijo a A0 «Vení»"), cantidad >= 1);
    assert.equal(texto.includes("A4 le dijo a A2 «Jugá»"), cantidad === 2);
    assert.equal(texto.includes("de la muestra»"), false);
  }
  assert.equal(await pantalla(3), null);
});

/** La consulta de traducción sólo toma de cada decisión lo que hace falta para ubicar el cuadro público. */
function filaParaCursor(estado: EstadoOnline, acciones: readonly AccionOnline[]) {
  const { puntosInicio, mano: { reparto } } = estado;
  return { puntos_inicio: puntosInicio, responden_sin_flor: reparto.respondenSinFlor ?? null, indicaciones: [],
    acciones: acciones.map(accion => {
      estado = tras(estado, accion);
      return { tipo: accion.tipo, asiento: accion.asiento, puntos: marcadorOnline(estado) };
    }) };
}

test("el formulario nuevo ubica la carta posterior al pase privado y el anterior conserva su posición cruda", async () => {
  const fila = filaParaCursor(iniciarOnline(dueloFlor.reparto), dueloFlor.acciones);
  const carta = { ...cursor, posicion: 2, puntos: fila.acciones[2].puntos.join("-") };
  assert.equal(await posicionDeReporte(lectura(fila).db, mesa, { ...carta, coordenadas: "publicas-v1" }), 3);
  const vieja = lectura(null);
  assert.equal(await posicionDeReporte(vieja.db, mesa, carta), 2);
  assert.deepEqual(vieja.parametros, []);

  const publicada = filaParaCursor(iniciarOnline({ ...dueloFlor.reparto, reglaFlor: "inmediata-v2",
    respondenSinFlor: [1] }), dueloFlor.acciones);
  assert.equal(await posicionDeReporte(lectura(publicada).db, mesa, { ...carta, coordenadas: "publicas-v1" }), 2,
    "el Yo no canto pronunciado ocupa su posición pública");
  assert.equal(await posicionDeReporte(lectura(fila).db, mesa, { ...carta, coordenadas: "publicas-v1", posicion: 8 }), null);
});

test("un reporte antes y después del envido tardío usa la misma posición pública y su propio tanteador", async () => {
  const fila = filaParaCursor(repartida, [{ tipo: "envido", asiento: 1 }, { tipo: "quiero", asiento: 2 },
    { tipo: "paso-flor", asiento: 3 }, { tipo: "paso-flor", asiento: 0 }]);
  const querido = { ...cursor, coordenadas: "publicas-v1", posicion: 2 } as const;
  assert.equal(await posicionDeReporte(lectura(fila).db, mesa, { ...querido, puntos: "0-0" }), 2);
  assert.equal(await posicionDeReporte(lectura(fila).db, mesa, { ...querido, puntos: "0-2" }), 4);
});

test("la posición pública del segundo duelo cuenta sólo los actos pronunciados del primero", async () => {
  const reparto: unknown = pico.reparto;
  assert.ok(esRepartoOnline(reparto));
  const fila = filaParaCursor(iniciarOnline(reparto, [12, 11], pico.meta, pico.numero),
    [{ tipo: "mazo", asiento: 5 }, { tipo: "paso-flor", asiento: 2 }, { tipo: "flor", asiento: 0 }]);
  assert.equal(await posicionDeReporte(lectura(fila).db, mesa,
    { ...cursor, mano: pico.numero, duelo: 2, coordenadas: "publicas-v1", posicion: 2, puntos: "13-11" }), 3);
});
