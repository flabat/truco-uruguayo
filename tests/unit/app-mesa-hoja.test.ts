import assert from "node:assert/strict";
import test from "node:test";
import { respuestaConFlor } from "@eltruco/cliente/cantos.ts";
import { avisoDePestanaVoz, vistaDeVozPropia } from "../../app/src/voz/vista.ts";
import { vozApagada } from "../../app/src/voz/estado.ts";
import { avisoDeCanto, hojaDeCantos, hojaDeLaMesa, transicionDeHoja, verboDeCanto, type Canto, type EntradaHoja } from "../../app/src/mesa/hoja-cantos.ts";

const base: EntradaHoja = {
  legales: [],
  pendiente: null,
  trucoPendiente: null,
  porDeclararFlor: null,
  miAsiento: 0,
  nombre: asiento => ["Vos", "Diego", "Ana", "Beto"][asiento],
};

test("verboDeCanto agrupa los cantos por verbo", () => {
  for (const t of ["truco", "retruco", "vale-cuatro"] as const) assert.equal(verboDeCanto(t), "gritó");
  for (const t of ["envido", "real-envido", "falta-envido"] as const) assert.equal(verboDeCanto(t), "tocó");
  for (const t of ["flor", "con-flor-envido", "contraflor-al-resto"] as const) assert.equal(verboDeCanto(t), "cantó");
  for (const t of ["quiero", "no-quiero", "con-flor-quiero", "paso-flor", "mazo"] as const) assert.equal(verboDeCanto(t), "dijo");
});

test("avisoDeCanto arma la frase con el verbo y el canto en minúscula", () => {
  assert.equal(avisoDeCanto("Diego", "envido"), "Diego tocó envido");
  assert.equal(avisoDeCanto("Diego", "truco"), "Diego gritó truco");
  assert.equal(avisoDeCanto("Diego", "flor"), "Diego cantó flor");
  assert.equal(avisoDeCanto("Diego", "quiero"), "Diego dijo quiero");
});

test("sin cantos legales no hay hoja", () => {
  assert.equal(hojaDeCantos(base), null);
  assert.equal(hojaDeCantos({ ...base, legales: ["carta"] }), null);
});

test("si responde el compañero no hay hoja", () => {
  assert.equal(hojaDeCantos({ ...base, legales: ["carta"], pendiente: { asiento: 1, tipo: "envido" } }), null);
});

test("en turno propio ofrece los cantos legales agrupados", () => {
  const h = hojaDeCantos({ ...base, legales: ["carta", "envido", "truco", "mazo"], tantosPropios: { total: 33, modalidad: "envido" } });
  assert.deepEqual(h, {
    modo: "propia",
    cerrable: true,
    encabezado: "Cantos",
    detalle: "Tenés 33 de envido",
    respuestas: [],
    grupos: [{ nombre: "Envido", opciones: ["envido"] }, { nombre: "Truco", opciones: ["truco"] }],
    mazo: true,
    notas: [],
  });
});

test("sin tantos propios no hay detalle", () => {
  assert.equal(hojaDeCantos({ ...base, legales: ["truco"] })?.detalle, null);
});

test("cuando te tocan envido pide respuesta y ofrece las subidas", () => {
  const h = hojaDeCantos({
    ...base,
    legales: ["quiero", "no-quiero", "real-envido", "falta-envido"],
    pendiente: { asiento: 1, tipo: "envido" },
    tantosPropios: { total: 33, modalidad: "envido" },
  });
  assert.equal(h?.modo, "respuesta");
  assert.equal(h?.cerrable, false);
  assert.equal(h?.encabezado, "Diego tocó envido");
  assert.equal(h?.detalle, null);
  assert.deepEqual(h?.respuestas, ["quiero", "no-quiero", "real-envido", "falta-envido"]);
  assert.deepEqual(h?.grupos, []);
  assert.equal(h?.mazo, false);
});

test("avisa el truco que queda pendiente bajo un envido", () => {
  const h = hojaDeCantos({
    ...base,
    legales: ["quiero", "no-quiero"],
    pendiente: { asiento: 1, tipo: "envido" },
    trucoPendiente: { asiento: 1, tipo: "truco" },
  });
  assert.ok(h?.notas.includes("Queda pendiente el truco de Diego."));
});

test("no avisa pendiente cuando el truco es el propio lance pendiente", () => {
  const h = hojaDeCantos({
    ...base,
    legales: ["quiero", "no-quiero", "retruco"],
    pendiente: { asiento: 1, tipo: "truco" },
    trucoPendiente: { asiento: 1, tipo: "truco" },
  });
  assert.deepEqual(h?.notas, []);
  assert.deepEqual(h?.respuestas, ["quiero", "no-quiero", "retruco"]);
  assert.deepEqual(h?.grupos, []);
});

test("cuando te toca declarar la flor explica con flor quiero", () => {
  const h = hojaDeCantos({
    ...base,
    legales: ["flor", "con-flor-quiero", "paso-flor"],
    pendiente: { asiento: 1, tipo: "envido" },
    porDeclararFlor: 0,
  });
  assert.equal(h?.modo, "flor");
  assert.equal(h?.cerrable, false);
  assert.equal(h?.encabezado, "Te toca declarar");
  assert.deepEqual(h?.respuestas, ["flor", "con-flor-quiero", "paso-flor"]);
  assert.ok(h?.notas.includes(respuestaConFlor));
});

test("la falta envido en tercetos muestra cuánto cobra cada equipo", () => {
  const nota = "Falta envido · Si gana tu equipo, cobra 12 tantos. Si ganan los rivales, cobran 18 tantos.";
  const legal = hojaDeCantos({ ...base, legales: ["falta-envido"], falta: { propio: 12, rival: 18 } });
  assert.ok(legal?.notas.includes(nota));
  const pendiente = hojaDeCantos({
    ...base,
    legales: ["quiero", "no-quiero"],
    pendiente: { asiento: 1, tipo: "falta-envido" },
    falta: { propio: 12, rival: 18 },
  });
  assert.ok(pendiente?.notas.includes(nota));
  assert.ok(!hojaDeCantos({ ...base, legales: ["falta-envido"] })?.notas.some(n => n.startsWith("Falta envido")));
});

test("la hoja sube sola y avisa una vez al entrar en respuesta o flor", () => {
  const propia = hojaDeCantos({ ...base, legales: ["envido"] });
  const respuesta = hojaDeCantos({ ...base, legales: ["quiero", "no-quiero"], pendiente: { asiento: 1, tipo: "envido" } });
  const flor = hojaDeCantos({ ...base, legales: ["flor", "paso-flor"], porDeclararFlor: 0 });
  assert.deepEqual(transicionDeHoja(null, respuesta, false), { abierta: true, avisar: true });
  assert.deepEqual(transicionDeHoja(propia, respuesta, false), { abierta: true, avisar: true });
  assert.deepEqual(transicionDeHoja(respuesta, flor, true), { abierta: true, avisar: true });
  assert.deepEqual(transicionDeHoja(respuesta, respuesta, true), { abierta: true, avisar: false });
  assert.deepEqual(transicionDeHoja(respuesta, null, true), { abierta: false, avisar: false });
  assert.deepEqual(transicionDeHoja(null, null, false), { abierta: false, avisar: false });
  assert.deepEqual(transicionDeHoja(propia, propia, true), { abierta: true, avisar: false });
  assert.deepEqual(transicionDeHoja(propia, propia, false), { abierta: false, avisar: false });
});

test("al responder, la hoja forzada se cierra aunque siga tu turno", () => {
  const propia = hojaDeCantos({ ...base, legales: ["truco"] });
  const respuesta = hojaDeCantos({ ...base, legales: ["quiero", "no-quiero"], pendiente: { asiento: 1, tipo: "envido" } });
  const flor = hojaDeCantos({ ...base, legales: ["flor", "paso-flor"], porDeclararFlor: 0 });
  assert.deepEqual(transicionDeHoja(respuesta, propia, true), { abierta: false, avisar: false });
  assert.deepEqual(transicionDeHoja(flor, propia, true), { abierta: false, avisar: false });
});

test("si te toca declarar pero no hay respuestas de flor legales, queda la hoja propia con el mazo", () => {
  const h = hojaDeCantos({ ...base, legales: ["mazo"], porDeclararFlor: 0, pendiente: { asiento: 1, tipo: "envido" } });
  assert.equal(h?.modo, "propia");
  assert.equal(h?.mazo, true);
  assert.deepEqual(h?.respuestas, []);
});

test("si te gritan truco y tenés flor sin declarar, la hoja sube para cantarla", () => {
  // El motor solo deja cantar la flor: sin esta hoja la mesa quedaba sin ninguna jugada posible.
  const h = hojaDeCantos({
    ...base,
    legales: ["flor", "con-flor-envido", "contraflor-al-resto"],
    pendiente: { asiento: 1, tipo: "truco" },
    trucoPendiente: { asiento: 1, tipo: "truco" },
  });
  assert.equal(h?.modo, "flor");
  assert.equal(h?.cerrable, false);
  assert.deepEqual(h?.respuestas, ["flor", "con-flor-envido", "contraflor-al-resto"]);
  assert.deepEqual(h?.grupos, []);
});

test("un corte de conexión no cierra ni vuelve a avisar la hoja de respuesta", () => {
  // La conexión no entra en el cálculo: con el mismo canto pendiente, desconectada y reconectada
  // la mesa recibe la misma hoja. El toque durante el corte lo ignora `bloqueada`.
  const entrada = {
    ...base, legales: ["quiero", "no-quiero"] as const, pendiente: { asiento: 1, tipo: "envido" } as const,
    presentando: false, versionDesconocida: false,
  };
  const abierta = hojaDeLaMesa(entrada);
  const cortada = hojaDeLaMesa(entrada);
  const reconectada = hojaDeLaMesa(entrada);
  assert.deepEqual(transicionDeHoja(null, abierta, false), { abierta: true, avisar: true });
  assert.deepEqual(transicionDeHoja(abierta, cortada, true), { abierta: true, avisar: false });
  assert.deepEqual(transicionDeHoja(cortada, reconectada, true), { abierta: true, avisar: false });
  assert.equal(hojaDeLaMesa({ ...entrada, presentando: true }), null);
  assert.equal(hojaDeLaMesa({ ...entrada, versionDesconocida: true }), null);
});

test("cada apuesta ofrece sus respuestas y subidas legales en orden de nivel", () => {
  const casos: [Canto, Canto[]][] = [
    ["truco", ["retruco"]], ["retruco", ["vale-cuatro"]], ["vale-cuatro", []],
    ["envido", ["envido", "real-envido", "falta-envido"]], ["real-envido", ["falta-envido"]], ["falta-envido", []],
    ["con-flor-envido", ["contraflor-al-resto"]], ["contraflor-al-resto", []],
  ];
  for (const [tipo, subidas] of casos) {
    const respuestas: Canto[] = ["quiero", "no-quiero", ...subidas];
    const hoja = hojaDeCantos({ ...base, pendiente: { asiento: 1, tipo }, legales: respuestas.toReversed() });
    assert.deepEqual(hoja?.respuestas, respuestas, tipo);
    assert.deepEqual(hoja?.grupos, [], tipo);
  }
});

test("interponer envido cambia las respuestas y devuelve el turno de responder al truco", () => {
  const truco = { asiento: 1, tipo: "truco" } as const;
  const entrada = { ...base, trucoPendiente: truco };
  const enTruco = { ...entrada, pendiente: truco };
  const inicial = hojaDeCantos({ ...enTruco, legales: ["real-envido", "envido", "retruco", "no-quiero", "quiero"] });
  assert.deepEqual(inicial?.respuestas, ["quiero", "no-quiero", "retruco"]);
  assert.deepEqual(inicial?.grupos, [{ nombre: "Envido", opciones: ["envido", "real-envido"] }]);
  const envido = hojaDeCantos({ ...entrada, miAsiento: 1, pendiente: { asiento: 0, tipo: "real-envido" },
    legales: ["quiero", "no-quiero", "falta-envido"] });
  assert.deepEqual(envido?.respuestas, ["quiero", "no-quiero", "falta-envido"]);
  assert.deepEqual(envido?.notas, ["Queda pendiente el truco de Diego."]);
  const vuelta = hojaDeCantos({ ...enTruco, legales: ["quiero", "no-quiero", "retruco"] });
  assert.deepEqual(vuelta?.respuestas, inicial?.respuestas);
  assert.deepEqual(vuelta?.grupos, []);
  assert.deepEqual(vuelta?.notas, []);
});

test("la declaración reúne flor, aceptación y subidas, y respeta la consulta de la versión anterior", () => {
  const entrada = { ...base, porDeclararFlor: 0, pendiente: { asiento: 1, tipo: "con-flor-envido" } as const };
  const hoja = hojaDeCantos({ ...entrada, legales: ["contraflor-al-resto", "con-flor-quiero", "flor"] });
  assert.deepEqual(hoja?.respuestas, ["flor", "con-flor-quiero", "contraflor-al-resto"]);
  assert.deepEqual(hoja?.grupos, []);
  assert.deepEqual(hoja?.notas, [respuestaConFlor]);
  assert.deepEqual(hojaDeCantos({ ...entrada, legales: ["paso-flor"] })?.respuestas, ["paso-flor"]);
});

const asientosDeVoz = [
  { asiento: 0, nombre: "Ana", enVoz: false },
  { asiento: 1, nombre: "Diego", enVoz: true },
  { asiento: 2, nombre: "Beto", enVoz: false },
  { asiento: 3, nombre: "Carla", enVoz: true },
];

test("la hoja ofrece hablar con la mesa solo con voz propia", () => {
  assert.equal(vistaDeVozPropia({ disponible: false, estado: vozApagada, asientos: asientosDeVoz, miAsiento: 0 }), null);
  const apagada = vistaDeVozPropia({ disponible: true, estado: vozApagada, asientos: asientosDeVoz, miAsiento: 0 });
  assert.equal(apagada?.boton, "Hablar con la mesa");
  assert.equal(apagada?.nota, "Te escuchan solo quienes están sentados en esta mesa. No se graba.");
  assert.equal(apagada?.presentes, "En la voz: Diego y Carla.");
  assert.deepEqual(apagada?.lista, []);
  const conectada = vistaDeVozPropia({
    disponible: true, estado: { ...vozApagada, fase: "conectada", silenciadosParaMi: [3] }, asientos: asientosDeVoz, miAsiento: 0,
  });
  assert.equal(conectada?.boton, "Salir de la voz");
  assert.deepEqual(conectada?.lista, [
    { asiento: 1, nombre: "Diego", silenciadoParaMi: false },
    { asiento: 3, nombre: "Carla", silenciadoParaMi: true },
  ]);
  const error = vistaDeVozPropia({
    disponible: true, estado: { ...vozApagada, fase: "error", aviso: "La voz no está disponible. El juego sigue." }, asientos: asientosDeVoz, miAsiento: 0,
  });
  assert.equal(error?.boton, "Hablar con la mesa");
  assert.equal(error?.aviso, "La voz no está disponible. El juego sigue.");
  // Un aviso que apagó la voz se sigue viendo, aunque la mesa ya no la ofrezca.
  const otro = vistaDeVozPropia({ disponible: false, estado: { ...vozApagada, aviso: "Entraste a la voz desde otro dispositivo." }, asientos: asientosDeVoz, miAsiento: 0 });
  assert.equal(otro?.aviso, "Entraste a la voz desde otro dispositivo.");
  assert.equal(otro?.boton, null);
});

test("la pestaña Voz avisa cuando otros hablan y yo no", () => {
  assert.equal(avisoDePestanaVoz(asientosDeVoz, 0, "apagada"), true);
  assert.equal(avisoDePestanaVoz(asientosDeVoz, 0, "conectada"), false);
  assert.equal(avisoDePestanaVoz(asientosDeVoz.map(a => ({ ...a, enVoz: a.asiento === 0 })), 0, "apagada"), false);
});
