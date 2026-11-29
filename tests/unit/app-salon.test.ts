import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { versionSenasPie } from "@eltruco/motor/senas-pie.ts";
import { nombreDeModo, participantesMesa, type MesaRetomable } from "@eltruco/cliente/salon.ts";
import { directorioVigente } from "../../app/src/salon/actividad.ts";
import { cuerpoDeMesaNueva, modalidadesOfrecidas, textoDeMeta } from "../../app/src/salon/mesa-nueva.ts";
import { destinoDeEnlace, destinoPendiente, enlaceParaCompartir, rutaDe, tokenDeInvitacion } from "../../app/src/salon/enlaces.ts";
import { faltanParaRepartir, papelDelAsiento } from "../../app/src/salon/asientos.ts";
import { estadoDeMiMesa, misMesasVisibles } from "../../app/src/salon/mis-mesas.ts";
import { crearConsulta, type Lectura, type VistaConsulta } from "../../app/src/salon/consulta.ts";
import { compartirInvitacion } from "../../app/src/salon/compartir.ts";

const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";

test("el salón identifica las modalidades de ambos contratos públicos", () => {
  assert.deepEqual(nombreDeModo, { "1v1": "Duelo", "2v2": "Parejas", "3v3": "Tercetos" });
});

test("el salón compartido describe a los participantes", () => {
  assert.deepEqual(nombreDeModo, { "1v1": "Duelo", "2v2": "Parejas", "3v3": "Tercetos" });
  assert.equal(participantesMesa({ origen: "exhibicion", humanos: 0, computadoras: 4 }), "Exhibición · Solo computadoras");
  assert.equal(participantesMesa({ origen: "humana", humanos: 1, computadoras: 3 }), "1 persona y 3 computadoras");
  assert.equal(participantesMesa({ origen: "humana", humanos: 2, computadoras: 1 }), "2 personas y 1 computadora");
});

test("el directorio vence cada mesa entre sondeos y la redescubre al recibir una actividad nueva", () => {
  const inicio = Date.UTC(2026, 10, 28, 12);
  const ultimaActividad = new Date(inicio).toISOString();
  const humana = { origen: "humana", ultimaActividad } as const;
  const expo = { origen: "exhibicion", ultimaActividad } as const;
  const lista = [humana, expo];
  assert.deepEqual(directorioVigente(lista, inicio + 60_000), { vigentes: lista, proximoVencimiento: inicio + 60_001 });
  assert.deepEqual(directorioVigente(lista, inicio + 60_001), { vigentes: [humana], proximoVencimiento: inicio + 300_001 });
  assert.deepEqual(directorioVigente(lista, inicio + 300_001), { vigentes: [], proximoVencimiento: Infinity });
  const nueva = { ...humana, ultimaActividad: new Date(inicio + 301_000).toISOString() };
  assert.deepEqual(directorioVigente([nueva], inicio + 315_000).vigentes, [nueva]);
});

test("2 contra 2 siempre lleva señas automáticas al pie", () => {
  const cuerpo = cuerpoDeMesaNueva({ modo: "2v2", meta: 40, publica: true, salonHabilitado: true, senasPie: [] });
  assert.deepEqual(cuerpo, { modo: "2v2", publica: true, formato: "pairs-private-senas", versionSenas: versionSenasPie });
});

test("1 contra 1 no lleva formato ni señas y respeta la visibilidad", () => {
  assert.deepEqual(
    cuerpoDeMesaNueva({ modo: "1v1", meta: 40, publica: true, salonHabilitado: false, senasPie: ["2v2"] }),
    { modo: "1v1", publica: false },
  );
  assert.deepEqual(
    cuerpoDeMesaNueva({ modo: "1v1", meta: 30, publica: false, salonHabilitado: true, senasPie: [] }),
    { modo: "1v1", publica: false, meta: 30 },
  );
});

test("con un servidor anterior los tercetos siguen privados y llevan solo las señas ofrecidas", () => {
  assert.deepEqual(
    cuerpoDeMesaNueva({ modo: "3v3", meta: 50, publica: true, salonHabilitado: true, senasPie: ["2v2", "3v3"] }),
    { modo: "3v3", publica: false, formato: "triples", versionSenas: versionSenasPie },
  );
  assert.deepEqual(
    cuerpoDeMesaNueva({ modo: "3v3", meta: 50, publica: false, salonHabilitado: true, senasPie: ["2v2"] }),
    { modo: "3v3", publica: false, formato: "triples" },
  );
});

test("los tercetos públicos requieren un alta habilitada y la elección explícita del creador", () => {
  const pedido = { modo: "3v3" as const, meta: 26, salonHabilitado: true, tercetosPublicos: true, senasPie: ["3v3" as const], publica: true };
  assert.deepEqual(cuerpoDeMesaNueva(pedido), { modo: "3v3", formato: "triples", meta: 26, versionSenas: versionSenasPie, publica: true });
  assert.equal(cuerpoDeMesaNueva({ ...pedido, publica: false }).publica, false);
  assert.equal(cuerpoDeMesaNueva({ ...pedido, tercetosPublicos: false }).publica, false);
  assert.equal(cuerpoDeMesaNueva({ ...pedido, salonHabilitado: false }).publica, false);
});

test("3 contra 3 se ofrece solo con admisión", () => {
  assert.deepEqual(modalidadesOfrecidas(["1v1", "2v2"]), ["1v1", "2v2"]);
  assert.deepEqual(modalidadesOfrecidas(["3v3", "2v2", "1v1"]), ["1v1", "2v2", "3v3"]);
});

test("la meta del chico es un par desde 2", () => {
  assert.deepEqual(textoDeMeta("31"), { meta: 31, valida: false, ayuda: "Elegí un número par desde 2." });
  assert.equal(textoDeMeta("").valida, false);
  const valida = textoDeMeta("30");
  assert.equal(valida.valida, true);
  assert.match(valida.ayuda, /15/);
});

test("un enlace para mirar nunca ocupa un asiento", () => {
  assert.deepEqual(destinoDeEnlace({ mirar: uuid, invitacion: "abc", mesa: uuid }), { tipo: "mirar", id: uuid });
  assert.equal(destinoDeEnlace({ mirar: "no-es-un-id", invitacion: "abc" }), null);
});

test("los enlaces de mesa e invitación se validan", () => {
  assert.deepEqual(destinoDeEnlace({ invitacion: "a_b-1" }), { tipo: "invitacion", token: "a_b-1" });
  assert.deepEqual(destinoDeEnlace({ invitacion: ["tok", "otro"] }), { tipo: "invitacion", token: "tok" });
  assert.equal(destinoDeEnlace({ invitacion: "con espacio" }), null);
  assert.deepEqual(destinoDeEnlace({ mesa: uuid.toUpperCase() }), { tipo: "mesa", id: uuid.toUpperCase() });
  assert.equal(destinoDeEnlace({ mesa: "x" }), null);
  assert.equal(destinoDeEnlace({}), null);
  assert.equal(rutaDe({ tipo: "mirar", id: uuid }), "/mirar/" + uuid);
  assert.equal(rutaDe({ tipo: "mesa", id: uuid }), "/sala/" + uuid);
  assert.equal(rutaDe({ tipo: "invitacion", token: "a_b" }), "/invitacion/a_b");
});

test("la invitación se comparte con la dirección de la app en la web", () => {
  const delServidor = "https://eltru.co/jugar/?invitacion=Tok_en-1";
  assert.equal(tokenDeInvitacion(delServidor), "Tok_en-1");
  assert.equal(tokenDeInvitacion("no es un enlace"), null);
  assert.equal(enlaceParaCompartir(delServidor, "http://localhost:18081"), "http://localhost:18081/jugar/?invitacion=Tok_en-1");
  assert.equal(enlaceParaCompartir(delServidor, null), delServidor);
});

test("el destino de un enlace sobrevive al ingreso una sola vez", () => {
  let valor: string | null = null;
  const guardado = { leer: () => valor, guardar: (v: string | null) => { valor = v; } };
  const destino = { tipo: "invitacion", token: "tok" } as const;
  assert.deepEqual(destinoPendiente(guardado, destino), destino);
  assert.deepEqual(destinoPendiente(guardado, null), destino);
  assert.equal(destinoPendiente(guardado, null), null);
  valor = "basura";
  assert.equal(destinoPendiente(guardado, null), null);
});

test("la sala dice cuántos faltan y qué papel tiene cada asiento", () => {
  assert.equal(faltanParaRepartir(0), "La mesa está completa.");
  assert.equal(faltanParaRepartir(1), "Falta un jugador para repartir.");
  assert.equal(faltanParaRepartir(3), "Faltan 3 jugadores para repartir.");
  const asiento = (n: number) => ({ asiento: n, equipo: (n % 2) as 0 | 1, tipo: "vacio" as const, nombre: null });
  assert.equal(papelDelAsiento({ modo: "1v1", miAsiento: 0 }, asiento(0)), "Tu asiento");
  assert.equal(papelDelAsiento({ modo: "1v1", miAsiento: 0 }, asiento(1)), "Rival");
  assert.equal(papelDelAsiento({ modo: "2v2", miAsiento: 0 }, asiento(3)), "Equipo 2");
});

const mesaPropia = (id: string, ultimaActividad: string | null, teToca = false): MesaRetomable => ({
  id, ultimaActividad, teToca, modo: "1v1", participantes: [], mano: null, puntos: null, meta: 40,
});

test("antes del reparto distingue un asiento libre de una mesa lista para jugar", () => {
  const cupos = [["1v1", 2], ["2v2", 4], ["3v3", 6]] as const;
  for (const [modo, cantidad] of cupos) {
    const participantes = Array.from({ length: cantidad - 1 }, (_, i) => "Jugador " + (i + 2));
    const mesa = { ...mesaPropia("mesa", null), participantes, modo };
    assert.equal(estadoDeMiMesa({ ...mesa, participantes: participantes.slice(1) }), "Esperando jugadores");
    assert.equal(estadoDeMiMesa(mesa), "Lista para jugar");
    assert.equal(estadoDeMiMesa({ ...mesa, mano: 3 }), "Mano 3");
  }
});

test("el resumen ocupa hasta tres filas y la lista completa incluye todas", () => {
  for (const cantidad of [0, 1, 3, 4, 80]) {
    const mesas = Array.from({ length: cantidad }, (_, i) => mesaPropia(String(i), null));
    assert.deepEqual(misMesasVisibles(mesas, false), mesas.slice(0, 3));
    assert.deepEqual(misMesasVisibles(mesas, true), mesas);
  }
});

test("los turnos antiguos preceden a las demás mesas y cada grupo conserva los empates y deja al final las fechas ausentes", () => {
  const espera = mesaPropia("espera", "2026-11-20T11:59:00Z");
  const otraEspera = mesaPropia("otra espera", "2026-10-03T08:00:00Z");
  const turno = mesaPropia("turno", "2026-11-19T12:00:00Z", true);
  const mismoTurno = mesaPropia("misma fecha", turno.ultimaActividad, true);
  const turnoAntiguo = mesaPropia("turno antiguo", "2024-10-10T12:00:00Z", true);
  const turnoSinFecha = mesaPropia("turno sin fecha", null, true);
  const sinFecha = mesaPropia("sin fecha", null);
  const mesas = Object.freeze([turnoSinFecha, sinFecha, otraEspera, turnoAntiguo, turno, espera, mismoTurno]);

  assert.deepEqual(misMesasVisibles(mesas, false), [turno, mismoTurno, turnoAntiguo]);
  assert.deepEqual(misMesasVisibles(mesas, true), [turno, mismoTurno, turnoAntiguo, turnoSinFecha, espera, otraEspera, sinFecha]);
});

function consultaDePrueba(respuestas: Array<Lectura<number> | Error>) {
  mock.timers.enable({ apis: ["setTimeout"] });
  const vistas: VistaConsulta<number>[] = [];
  const nuevasBases: boolean[] = [];
  const etags: Array<string | null> = [];
  const consulta = crearConsulta<number>({
    intervalo: 1000,
    alCambiar: (vista, nuevaBase) => {
      vistas.push(vista);
      if (vista.estado === "listo") nuevasBases.push(nuevaBase);
    },
    leer: async etag => {
      etags.push(etag);
      const r = respuestas.shift();
      if (!r) return new Promise<never>(() => {});
      if (r instanceof Error) throw r;
      return r;
    },
  });
  return { consulta, vistas, etags, nuevasBases };
}
const pausa = () => new Promise(resolver => setImmediate(resolver));

for (const recuperada of [200, 304] as const) {
  test(`el visor toma una base silenciosa al abrir, reanudar y recuperarse con ${recuperada}`, async () => {
    const primera = { estado: 200, datos: 1, etag: "a" } as const;
    const siguiente = { estado: 200, datos: 2, etag: "b" } as const;
    const base = recuperada === 304 ? { estado: 304 } as const : siguiente;
    const { consulta, nuevasBases } = consultaDePrueba([
      primera, siguiente, base, siguiente, new Error("red"), base, siguiente,
    ]);
    async function proxima() {
      mock.timers.tick(1000);
      await pausa();
    }
    try {
      consulta.iniciar();
      await pausa();
      await proxima();
      consulta.suspender();
      consulta.reanudar();
      await pausa();
      await proxima();
      await proxima();
      consulta.reintentar();
      await pausa();
      await proxima();
      assert.deepEqual(nuevasBases, [true, false, true, false, true, false]);
    } finally {
      consulta.detener();
      mock.timers.reset();
    }
  });
}

test("la consulta del salón conserva los datos ante 304 y errores", async () => {
  const { consulta, vistas, etags } = consultaDePrueba([
    { estado: 200, datos: 1, etag: "\"a\"" },
    { estado: 304 },
    new Error("red"),
    { estado: 200, datos: 2, etag: null },
  ]);
  try {
    consulta.iniciar();
    await pausa();
    assert.deepEqual(vistas.at(-1), { datos: 1, estado: "listo" });
    mock.timers.tick(1000);
    await pausa();
    assert.deepEqual(vistas.at(-1), { datos: 1, estado: "listo" });
    mock.timers.tick(1000);
    await pausa();
    assert.deepEqual(vistas.at(-1), { datos: 1, estado: "error" });
    mock.timers.tick(1000);
    await pausa();
    assert.deepEqual(vistas.at(-1), { datos: 2, estado: "listo" });
    assert.deepEqual(etags, [null, "\"a\"", "\"a\"", "\"a\""]);
    consulta.detener();
  } finally {
    mock.timers.reset();
  }
});

test("sin sesión la consulta se detiene", async () => {
  const { consulta, vistas, etags } = consultaDePrueba([{ estado: 401 }, { estado: 200, datos: 1, etag: null }]);
  try {
    consulta.iniciar();
    await pausa();
    assert.deepEqual(vistas.at(-1), { datos: null, estado: "sin-sesion" });
    mock.timers.tick(5000);
    await pausa();
    assert.equal(etags.length, 1);
    consulta.detener();
  } finally {
    mock.timers.reset();
  }
});

test("un abandono descarta el sondeo anterior, actualiza el resumen y admite un asiento recuperado después", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const inicial = { estado: 200, datos: ["duelo", "sala"], etag: "antes" } as const;
  const demorada = Promise.withResolvers<Lectura<readonly string[]>>();
  const posterior = Promise.withResolvers<Lectura<readonly string[]>>();
  const lecturas = [Promise.resolve(inicial), demorada.promise, posterior.promise, Promise.resolve(inicial)];
  const pedidos: { etag: string | null; signal: AbortSignal }[] = [];
  const vistas: VistaConsulta<readonly string[]>[] = [];
  const consulta = crearConsulta<readonly string[]>({
    intervalo: 1000,
    leer(etag, signal) {
      pedidos.push({ etag, signal });
      return lecturas.shift()!;
    },
    alCambiar: vista => vistas.push(vista),
  });
  try {
    consulta.iniciar();
    await pausa();
    mock.timers.tick(1000);
    consulta.invalidar(mesas => mesas.filter(id => id !== "sala"));
    assert.deepEqual(vistas.at(-1)?.datos, ["duelo"]);
    assert.equal(pedidos[1].signal.aborted, true);
    assert.deepEqual(pedidos.map(p => p.etag), [null, "antes", null]);
    demorada.resolve(inicial);
    await pausa();
    assert.deepEqual(vistas.at(-1)?.datos, ["duelo"]);
    posterior.reject(new Error("red"));
    await pausa();
    assert.deepEqual(vistas.at(-1), { estado: "error", datos: ["duelo"] });
    consulta.reintentar();
    await pausa();
    assert.deepEqual(vistas.at(-1)?.datos, ["duelo", "sala"], "una nueva lectura puede acreditar el reingreso");
  } finally {
    consulta.detener();
    mock.timers.reset();
  }
});

test("una mesa que ya no se puede mirar queda no disponible", async () => {
  const { consulta, vistas } = consultaDePrueba([{ estado: 404 }]);
  try {
    consulta.iniciar();
    await pausa();
    assert.deepEqual(vistas.at(-1), { datos: null, estado: "no-disponible" });
    consulta.detener();
  } finally {
    mock.timers.reset();
  }
});

test("en segundo plano la consulta se suspende y vuelve a leer al reanudar", async () => {
  const { consulta, etags } = consultaDePrueba([
    { estado: 200, datos: 1, etag: null },
    { estado: 200, datos: 2, etag: null },
    { estado: 200, datos: 3, etag: null },
  ]);
  try {
    consulta.iniciar();
    await pausa();
    consulta.suspender();
    mock.timers.tick(5000);
    await pausa();
    assert.equal(etags.length, 1);
    consulta.reanudar();
    await pausa();
    assert.equal(etags.length, 2);
    consulta.reanudar();
    await pausa();
    assert.equal(etags.length, 2, "no acumula lecturas mientras espera el temporizador");
    consulta.detener();
    mock.timers.tick(5000);
    await pausa();
    assert.equal(etags.length, 2);
  } finally {
    mock.timers.reset();
  }
});

test("reintentar retoma una consulta detenida por falta de sesión", async () => {
  const { consulta, vistas } = consultaDePrueba([{ estado: 401 }, { estado: 200, datos: 7, etag: null }]);
  try {
    consulta.iniciar();
    await pausa();
    consulta.reintentar();
    await pausa();
    assert.deepEqual(vistas.at(-1), { datos: 7, estado: "listo" });
    consulta.detener();
  } finally {
    mock.timers.reset();
  }
});

test("compartir la invitación usa la hoja del sistema y copia si no hay", async () => {
  const enlace = "http://localhost/jugar/?invitacion=t";
  const copiados: string[] = [];
  const copiar = async (e: string) => { copiados.push(e); };
  assert.equal(await compartirInvitacion({ enlace, compartir: async () => "compartida", copiar }), "");
  assert.equal(await compartirInvitacion({ enlace, compartir: async () => "cancelada", copiar }), "");
  assert.deepEqual(copiados, []);
  assert.equal(await compartirInvitacion({ enlace, compartir: async () => { throw new Error(); }, copiar }), "Invitación copiada.");
  assert.equal(await compartirInvitacion({ enlace, copiar }), "Invitación copiada.");
  assert.deepEqual(copiados, [enlace, enlace]);
  assert.equal(
    await compartirInvitacion({ enlace, copiar: async () => { throw new Error(); } }),
    "Copiá el enlace para compartirlo.",
  );
  assert.equal(await compartirInvitacion({ enlace }), "Copiá el enlace para compartirlo.");
});

test("la app empaqueta las 40 cartas y el reverso", async () => {
  const { readFile, access } = await import("node:fs/promises");
  const { mazo } = await import("@eltruco/motor/cartas.ts");
  const archivo = new URL("../../app/src/cartas/imagenes.ts", import.meta.url);
  const texto = await readFile(archivo, "utf8");
  const entradas = [...texto.matchAll(/"([a-z]+(?:-\d{2})?)": require\("([^"]+)"\)/g)];
  assert.deepEqual(entradas.map(e => e[1]).sort(), [...mazo, "reverso"].sort());
  assert.equal(entradas.length, 41);
  for (const [, id, ruta] of entradas) {
    assert.ok(ruta.endsWith("/tatu/" + id + ".webp"), ruta);
    await access(new URL(ruta, archivo));
  }
});

test("la precarga corre una sola vez y se puede reintentar tras un fallo", async () => {
  const { crearPrecarga } = await import("../../app/src/precarga/precarga.ts");
  let corridas = 0;
  let fallar = true;
  const precargar = crearPrecarga(() => [async () => { corridas++; if (fallar) throw new Error("red"); }]);
  await assert.rejects(precargar());
  fallar = false;
  await Promise.all([precargar(), precargar()]);
  await precargar();
  assert.equal(corridas, 2);
});

test("los ganchos de precarga se suman a las cartas", async () => {
  const { crearPrecarga, crearRegistroDePrecarga } = await import("../../app/src/precarga/precarga.ts");
  const registro = crearRegistroDePrecarga();
  const hechas: string[] = [];
  registro.registrar(async () => { hechas.push("canvaskit"); });
  const precargar = crearPrecarga(() => [async () => { hechas.push("cartas"); }, ...registro.tareas()]);
  await precargar();
  assert.deepEqual(hechas.sort(), ["canvaskit", "cartas"]);
});
