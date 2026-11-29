import assert from "node:assert/strict";
import { join } from "node:path";
import { expect } from "@playwright/test";

const rutaMisMesas = "**/api/mis-mesas";
const boton = (vista, name) => vista.getByRole("button", { name, exact: true });
const propias = p => p.getByRole("region", { name: "Mis mesas" });
const fila = (p, id) => propias(p).getByTestId("mi-mesa-" + id);
const rutaAbandono = id => `/api/mesas/${id}/abandonar`;

async function abrirConfirmacion(p, id) {
  await fila(p, id).getByRole("button", { name: /^Abandonar mesa/ }).click();
  const cuadro = p.getByRole("dialog", { name: new RegExp(id.slice(-8), "i") });
  await expect(cuadro).toBeVisible();
  return cuadro;
}

async function probarAnfitriona(p, jugadorId, sala, dueloAjeno) {
  const lectura = await p.request.get("/api/mis-mesas");
  const { mesas } = await lectura.json();
  assert.equal(mesas.find(m => m.id === sala).consecuenciaAbandono, "cancelar-sala");
  const rechazo = await p.request.post(rutaAbandono(dueloAjeno), {
    headers: { Origin: new URL(p.url()).origin }, data: { jugadorId, consecuenciaAbandono: "perder-duelo" },
  });
  assert.equal(rechazo.status(), 404, "hace falta un asiento propio aun con sesión");

  const cuadro = await abrirConfirmacion(p, sala);
  await expect(cuadro).toContainText(/se cancela para todos/i);
  await boton(cuadro, "Cancelar").click();
  await expect(fila(p, sala)).toBeVisible();
  await abrirConfirmacion(p, sala);
  const [respuesta] = await Promise.all([
    p.waitForResponse(r => new URL(r.url()).pathname === rutaAbandono(sala) && r.request().method() === "POST"),
    boton(cuadro, "Abandonar").click(),
  ]);
  assert.equal(respuesta.status(), 204);
  await expect(fila(p, sala)).toHaveCount(0);
  assert.equal(new URL(p.url()).pathname, "/jugar/");
  const despues = await (await p.request.get("/api/mis-mesas")).json();
  assert.deepEqual(despues.mesas.map(m => m.id).sort(), mesas.filter(m => m.id !== sala).map(m => m.id).sort());
}

function mesa(numero, modo, consecuenciaAbandono, participantes) {
  const espera = consecuenciaAbandono === "liberar-asiento";
  return {
    id: `10000000-0000-4000-8000-00000000000${numero}`, modo, participantes, consecuenciaAbandono,
    mano: espera ? null : 2, puntos: espera ? null : [3, 1], meta: 40, teToca: false,
    ultimaActividad: new Date(Date.UTC(2026, 10, 28 - numero)).toISOString(),
  };
}

async function probarFilasYRefrescos(p, jugadorId) {
  const invitada = mesa(1, "2v2", "liberar-asiento", ["Ana"]);
  const duelo = mesa(2, "1v1", "perder-duelo", ["Beto"]);
  const parejas = mesa(3, "2v2", "ceder-asiento", ["Celia", "Diego", "Computadora 4"]);
  const tercetos = mesa(4, "3v3", "perder-equipo", Array.from({ length: 5 }, (_, i) => "Computadora " + (i + 2)));
  let mesas = [invitada, duelo, parejas, tercetos];
  let demorarLectura = false;
  let entregarLectura;
  await p.route(rutaMisMesas, async r => {
    const respuesta = { json: { jugadorId, mesas } };
    if (!demorarLectura) return r.fulfill(respuesta);
    demorarLectura = false;
    entregarLectura = () => r.fulfill(respuesta);
  });

  const envios = [];
  let aceptarReintento;
  await p.route("**/api/mesas/*/abandonar", async r => {
    const solicitud = r.request();
    assert.equal(solicitud.method(), "POST");
    const id = new URL(solicitud.url()).pathname.split("/").at(-2);
    envios.push({ id, ...solicitud.postDataJSON() });
    if (envios.length === 1) return r.fulfill({ status: 503, json: { error: "Error temporal al salir." } });
    const aceptar = () => {
      mesas = mesas.filter(m => m.id !== id);
      return r.fulfill({ status: 204 });
    };
    if (id === invitada.id) aceptarReintento = aceptar;
    else await aceptar();
  });

  await p.clock.install();
  await p.goto("/jugar/");
  const misMesas = propias(p);
  const verTodas = boton(misMesas, "Ver mis 4 mesas");
  await expect(verTodas).toBeVisible();
  await expect(misMesas.getByRole("listitem")).toHaveCount(3);
  for (const [mesa, consecuencia] of [[duelo, /gana tu rival/i], [parejas, /computadora va a jugar en tu lugar/i]]) {
    const cuadro = await abrirConfirmacion(p, mesa.id);
    await expect(cuadro).toContainText(mesa.participantes[0]);
    await expect(cuadro).toContainText("Abandonada en tu historial");
    await expect(cuadro).toContainText(consecuencia);
    await boton(cuadro, "Cancelar").click();
    await expect(fila(p, mesa.id)).toBeVisible();
  }
  assert.deepEqual(envios, [], "cancelar conserva la mesa sin enviar el abandono");
  const cuadro = await abrirConfirmacion(p, invitada.id);
  await expect(cuadro).toContainText("Ana");
  await expect(cuadro).toContainText(/tu asiento queda libre/i);
  await boton(cuadro, "Abandonar").click();
  await expect(cuadro.getByRole("alert")).toHaveText("Error temporal al salir.");
  await expect(p.getByTestId("mi-mesa-" + invitada.id)).toBeAttached();

  // El sondeo ya leyó cuatro mesas antes de que el reintento consiga liberar el asiento.
  demorarLectura = true;
  await p.clock.fastForward(15_100);
  await expect.poll(() => typeof entregarLectura, { timeout: 25_000 }).toBe("function");
  const reintentar = boton(cuadro, "Reintentar");
  await reintentar.evaluate(nodo => { nodo.click(); nodo.click(); });
  await expect.poll(() => envios.length).toBe(2);
  await expect(cuadro.getByRole("button", { name: /Reintentar|Abandonar/ })).toBeDisabled();
  await aceptarReintento();
  await expect(cuadro).toHaveCount(0);
  await expect(fila(p, invitada.id)).toHaveCount(0);
  await entregarLectura();
  await p.clock.runFor(100);
  await expect(fila(p, invitada.id)).toHaveCount(0);
  await expect(misMesas.getByRole("heading", { name: "Mis mesas (3)" })).toBeVisible();
  await expect(verTodas).toHaveCount(0);
  assert.deepEqual(envios, Array(2).fill({ id: invitada.id, jugadorId, consecuenciaAbandono: "liberar-asiento" }));

  // Una invitación posterior puede devolver esa misma sala al directorio de la cuenta.
  mesas = [invitada, ...mesas];
  await p.clock.fastForward(15_100);
  await expect(verTodas).toBeVisible();
  await expect(fila(p, invitada.id)).toBeVisible();
  await verTodas.click();
  const ultima = await abrirConfirmacion(p, tercetos.id);
  await expect(ultima).toContainText("Tercetos");
  await expect(ultima).toContainText("Computadora 6");
  await expect(ultima).toContainText(/gana el equipo rival/i);
  await expect(ultima).toContainText("Abandonada en tu historial");
  if (process.env.TRUCO_MEDICIONES) {
    await p.screenshot({ path: join(process.env.TRUCO_MEDICIONES, `salon-abandonar-tercetos-${p.viewportSize().width}.png`) });
  }
  await boton(ultima, "Abandonar").click();
  await expect(ultima).toHaveCount(0);
  await expect(fila(p, tercetos.id)).toHaveCount(0);
  await expect(misMesas.getByRole("heading", { name: "Mis mesas (3)" })).toBeVisible();
  await expect(misMesas.getByRole("listitem")).toHaveCount(3);
  assert.deepEqual(envios.at(-1), { id: tercetos.id, jugadorId, consecuenciaAbandono: "perder-equipo" });
  assert.equal(new URL(p.url()).pathname, "/jugar/");

  // Se reparte mientras la invitada lee la confirmación de liberar el asiento.
  const sinReparto = await abrirConfirmacion(p, invitada.id);
  await expect(sinReparto).toContainText(/tu asiento queda libre/i);
  mesas = mesas.map(m => m.id === invitada.id ? {
    ...m, mano: 1, puntos: [0, 0], consecuenciaAbandono: "ceder-asiento",
  } : m);
  await p.clock.fastForward(15_100);
  await expect(sinReparto).toHaveCount(0);
  await expect(misMesas.getByRole("status")).toContainText(/cambió la mesa/i);
  const conReparto = await abrirConfirmacion(p, invitada.id);
  await expect(conReparto).toContainText(/computadora va a jugar en tu lugar/i);
  await boton(conReparto, "Cancelar").click();
  assert.equal(envios.length, 3, "el cambio de consecuencia exige otra confirmación");
}

/** Clara sigue en su salón después de cambiar de cuenta desde otra pestaña. */
export async function probarAbandonoDesdeElSalon(p, jugadorId, sala, dueloAjeno) {
  await probarAnfitriona(p, jugadorId, sala, dueloAjeno);
  const browser = p.context().browser();
  const storageState = await p.context().storageState();
  const baseURL = new URL(p.url()).origin;
  for (const viewport of [{ width: 375, height: 760 }, { width: 1280, height: 800 }]) {
    const pagina = await browser.newPage({ baseURL, storageState, viewport });
    try {
      await probarFilasYRefrescos(pagina, jugadorId);
    } finally {
      await pagina.close();
    }
  }
}
