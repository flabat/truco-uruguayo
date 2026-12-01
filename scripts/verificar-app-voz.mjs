// Desde el host, contra la pila descartable de scripts/verificar-stack.sh, que corre con el perfil voz y
// VOZ_PROPIA_HABILITADA=1: en la exportación web de la app, dos jugadores de una mesa 2v2 hablan por la voz
// propia con micrófonos falsos de Chromium. Comprueba que cada uno recibe el audio del otro, que la mesa muestra
// quién está en la voz, que ningún servidor ICE es de Google ni de Twilio, que ceder el asiento saca de la voz y
// que, con el servidor de voz caído, la voz avisa que no está disponible y una carta se juega igual. Al final vuelve a
// levantar el servidor de voz para las pruebas que siguen. Necesita Linux: en macOS, Chromium sin ventana espera
// para siempre el permiso del sistema para el micrófono, aunque sea el falso.
// Uso: node scripts/verificar-app-voz.mjs <web> <proyecto de Compose>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chromium, expect } from "@playwright/test";
import { canto } from "@eltruco/cliente/cantos.ts";
import { ingresarDesdeIdentidad } from "./ingreso-local-navegador.mjs";

const [web, proyecto] = process.argv.slice(2);
assert.ok(web && proyecto, "Uso: node scripts/verificar-app-voz.mjs <web> <proyecto de Compose>");
const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
const espera = { timeout: 25_000 };
const boton = (p, name) => p.getByRole("button", { name, exact: true });
const titulo = (p, name) => p.getByRole("heading", { level: 1, name, exact: true });
const movil = { width: 375, height: 760 };
const uuid = "[a-f0-9-]{36}";
const cartasEnMano = p => p.locator('[data-testid^="carta-"]');
const ok = mensaje => console.log("ok " + mensaje);
// La consola de cada página, para entender una falla de WebRTC.
const consolas = new Map();

// Anota los servidores ICE de cada conexión WebRTC, también los que LiveKit cambia al reconectar.
function anotarServidoresIce() {
  const Original = window.RTCPeerConnection;
  const anotados = (window.__servidoresIce = []);
  const anotar = configuracion => anotados.push(JSON.stringify(configuracion?.iceServers ?? []));
  function Envuelta(configuracion, ...resto) {
    anotar(configuracion);
    return new Original(configuracion, ...resto);
  }
  Envuelta.prototype = Original.prototype;
  Object.setPrototypeOf(Envuelta, Original);
  const cambiar = Original.prototype.setConfiguration;
  Original.prototype.setConfiguration = function (configuracion) {
    anotar(configuracion);
    return cambiar.call(this, configuracion);
  };
  window.RTCPeerConnection = Envuelta;
}

async function pagina() {
  const context = await browser.newContext({ baseURL: web, viewport: movil, permissions: ["microphone"] });
  await context.addInitScript(anotarServidoresIce);
  const p = await context.newPage();
  p.setDefaultTimeout(25_000);
  const lineas = [];
  consolas.set(p, lineas);
  p.on("console", m => lineas.push(`[${m.type()}] ${m.text()}`.slice(0, 400)));
  p.on("pageerror", e => lineas.push("[pageerror] " + e.message));
  return p;
}

/** Con la voz conectada, el micrófono propio ofrece silenciarse. */
const conectada = p => expect(p.getByRole("switch", { name: "Silenciar mi micrófono" })).toBeVisible(espera);

async function ingresar(p, usuario, encabezado = "Entrá a jugar") {
  await expect(titulo(p, encabezado)).toBeVisible(espera);
  await boton(p, "Ingresar").click();
  await ingresarDesdeIdentidad(p, usuario);
}

async function api(p, ruta) {
  const r = await p.request.get(ruta);
  assert.equal(r.status(), 200, ruta + " · " + r.status());
  return r.json();
}

async function crearMesa(p, modalidad, computadoras = false) {
  await boton(p, "Crear mesa").click();
  await expect(titulo(p, "Crear una mesa")).toBeVisible();
  await p.getByRole("radio", { name: new RegExp("^" + modalidad) }).click();
  await boton(p, computadoras ? "Jugar con computadoras" : "Crear mesa").click();
}

async function abrirVoz(p) {
  await p.getByRole("tab", { name: /^Voz/ }).click();
  await expect(p.getByTestId("hoja-voz")).toBeVisible(espera);
}

const audiosVivos = p => p.evaluate(() => [...document.querySelectorAll("audio[data-voz-asiento]")]
  .filter(a => a.srcObject?.getAudioTracks().some(t => t.readyState === "live")).length);
const servidoresIce = p => p.evaluate(() => window.__servidoresIce);

async function probarMesaConVoz() {
  const eva = await pagina();
  await eva.goto("/jugar/");
  await ingresar(eva, "eva");
  await expect(titulo(eva, "Mesas en juego")).toBeVisible(espera);
  await crearMesa(eva, "2 contra 2");
  await eva.waitForURL(new RegExp(`/jugar/sala/${uuid}\\?nueva=1$`));
  const id = new URL(eva.url()).pathname.replace("/jugar/sala/", "");
  const enlace = await eva.getByRole("textbox", { name: "Enlace de invitación" }).inputValue();
  await boton(eva, "Agregar computadora al asiento 2").click();
  await expect(eva.getByText("Faltan 2 jugadores para repartir.")).toBeVisible(espera);
  const diego = await pagina();
  await diego.goto(enlace);
  await ingresar(diego, "diego", "Te invitaron a una mesa");
  await boton(diego, "Ocupar mi asiento").click();
  await diego.waitForURL(new RegExp(`/jugar/sala/${id}$`));
  await boton(eva, "Agregar computadora al asiento 4").click();
  await Promise.all([eva, diego].map(p => p.waitForURL(`/jugar/mesa?id=${id}`, espera)));
  await Promise.all([eva, diego].map(p => expect(p.getByTestId("mesa")).toBeVisible(espera)));

  const ruta = "/api/mesas/" + id;
  const [mesaEva, mesaDiego] = await Promise.all([api(eva, ruta), api(diego, ruta)]);
  assert.equal(mesaEva.vozPropiaDisponible, true, "La API no ofrece la voz propia");
  const asientoEva = mesaEva.miAsiento;
  const asientoDiego = mesaDiego.miAsiento;

  // Antes de entrar, la hoja ofrece la voz propia con su nota de alcance.
  await abrirVoz(eva);
  await expect(eva.getByText("Te escuchan solo quienes están sentados en esta mesa. No se graba.")).toBeVisible();
  await boton(eva, "Hablar con la mesa").click();
  await conectada(eva);
  // Diego ve el punto en la pestaña Voz y el micrófono de Eva en su rótulo.
  await expect(diego.getByTestId("aviso-pestana-voz")).toBeVisible(espera);
  await expect(diego.getByTestId("voz-asiento-" + asientoEva)).toBeVisible(espera);
  ok("la mesa ve quién está en la voz antes de entrar");

  await abrirVoz(diego);
  await expect(diego.getByText("En la voz: Eva.", { exact: false })).toBeVisible();
  await boton(diego, "Hablar con la mesa").click();
  await conectada(diego);
  // El asiento propio puede no tener rótulo (el 2 contra 2 del teléfono): el estado propio lo muestra el micrófono.
  for (const [p, otro] of [[eva, asientoDiego], [diego, asientoEva]]) {
    await expect.poll(() => audiosVivos(p), espera).toBe(1);
    await expect(p.getByTestId("voz-asiento-" + otro)).toBeVisible(espera);
  }
  ok("cada jugador recibe el audio del otro y ve su micrófono en la mesa");
  const enVoz = (await api(eva, ruta)).asientos.filter(a => a.enVoz).map(a => a.asiento).sort();
  assert.deepEqual(enVoz, [asientoEva, asientoDiego].sort());

  for (const p of [eva, diego]) {
    const servidores = await servidoresIce(p);
    assert.ok(servidores.length > 0, "No se registró ninguna conexión WebRTC");
    for (const s of servidores) assert.doesNotMatch(s, /google|twilio/i, "Servidor ICE de terceros: " + s);
  }
  ok("ningún servidor ICE es de Google ni de Twilio");

  // Silenciar el micrófono propio se ve en el rótulo de quien está en la voz.
  await eva.getByTestId("boton-microfono").click();
  await expect(diego.getByTestId("voz-asiento-" + asientoEva)).toHaveText("🔇", espera);
  await eva.getByTestId("boton-microfono").click();
  await expect(diego.getByTestId("voz-asiento-" + asientoEva)).toHaveText("🎙", espera);
  // Quien habla con el micrófono abierto no figura silenciado para el otro.
  await expect(eva.getByTestId("voz-asiento-" + asientoDiego)).toHaveText("🎙", espera);
  ok("silenciar el micrófono propio se ve en la mesa");

  // Eva entra a la voz desde otro dispositivo: la primera conexión sale con su aviso y no reintenta.
  const otra = await pagina();
  await otra.goto("/jugar/");
  await ingresar(otra, "eva");
  await otra.goto(`/jugar/mesa?id=${id}`);
  await expect(otra.getByTestId("mesa")).toBeVisible(espera);
  await abrirVoz(otra);
  await boton(otra, "Hablar con la mesa").click();
  await conectada(otra);
  await expect(eva.getByText("Entraste a la voz desde otro dispositivo.").first()).toBeVisible(espera);
  await expect(eva.getByTestId("boton-microfono")).toHaveCount(0);
  await expect.poll(() => audiosVivos(eva), espera).toBe(0);
  await eva.waitForTimeout(3_000);
  await expect(eva.getByTestId("boton-microfono")).toHaveCount(0);
  await expect.poll(() => audiosVivos(otra), espera).toBe(1);
  await boton(otra, "Salir de la voz").click();
  await otra.context().close();
  await boton(eva, "Hablar con la mesa").click();
  await conectada(eva);
  await expect.poll(() => audiosVivos(eva), espera).toBe(1);
  ok("entrar desde otro dispositivo saca a la primera conexión sin reintento");

  // Diego cede su asiento: la voz lo saca y su micrófono desaparece de la mesa de Eva.
  const estado = await diego.evaluate(async ruta => (await fetch(ruta + "/abandonar", {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ consecuenciaAbandono: "ceder-asiento" }),
  })).status, ruta);
  assert.equal(estado, 204, "Diego no pudo ceder su asiento");
  await expect.poll(() => audiosVivos(diego), espera).toBe(0);
  await expect.poll(() => audiosVivos(eva), espera).toBe(0);
  await expect(eva.getByTestId("voz-asiento-" + asientoDiego)).toHaveCount(0, espera);
  ok("ceder el asiento saca de la voz y borra su micrófono");

  await boton(eva, "Salir de la voz").click();
  await expect(eva.getByTestId("boton-microfono")).toHaveCount(0);
  await diego.context().close();
  return eva;
}

/**
 * Juega en la mesa de Eva hasta que una carta propia queda en la mano jugada. Mientras se presenta la jugada de la
 * computadora la app rechaza el toque aunque la API ya la ofrezca: se reintenta hasta que la versión cambia. Si la mano
 * termina sin una carta de Eva (un «No quiero» al truco, la computadora al mazo), reparte otra y cuenta desde que se ve.
 */
async function jugarUnaCarta(p, id) {
  const leer = () => api(p, `/api/mesas/${id}/partida`);
  const propias = vista => vista.acciones.filter(a => a.tipo === "carta" && a.asiento === vista.asiento).length;
  let { vista } = await leer();
  // Cartas de Eva en la mano en curso al empezar; null mientras se ve una mano terminada.
  let inicial = vista.resultado ? null : propias(vista);
  for (let intento = 0; intento < 120; intento++) {
    const leida = await leer();
    vista = leida.vista;
    if (inicial !== null && propias(vista) > inicial) return;
    let control = null;
    if (vista.resultado) {
      inicial = null;
      control = boton(p, "Repartir otra mano");
    } else {
      inicial ??= propias(vista);
      const respuesta = ["no-quiero", "paso-flor", "flor"].find(t => vista.legales.includes(t));
      control = vista.legales.includes("carta") ? cartasEnMano(p).first() : respuesta ? boton(p, canto[respuesta]) : null;
    }
    if (!control) {
      await p.waitForTimeout(500);
      continue;
    }
    await control.click({ timeout: 3_000 }).catch(() => {});
    await expect.poll(async () => (await leer()).version, { timeout: 3_000 }).not.toBe(leida.version).catch(() => {});
  }
  const { legales, resultado, pendiente } = vista;
  assert.fail("Eva no llegó a jugar una carta: " + JSON.stringify({ legales, resultado, pendiente, cartas: propias(vista), inicial }));
}

async function probarServidorCaido(eva) {
  const contenedor = execFileSync("docker", ["ps", "-q", "--filter", `label=com.docker.compose.project=${proyecto}`,
    "--filter", "label=com.docker.compose.service=voz"], { encoding: "utf8" }).trim();
  assert.ok(contenedor, "No encontré el servicio voz del proyecto " + proyecto);
  execFileSync("docker", ["stop", contenedor], { stdio: "ignore" });
  try {
    await mesaSinServidor(eva);
  } finally {
    execFileSync("docker", ["start", contenedor], { stdio: "ignore" });
  }
}

async function mesaSinServidor(eva) {
  await eva.goto("/jugar/");
  await expect(titulo(eva, "Mesas en juego")).toBeVisible(espera);
  await crearMesa(eva, "1 contra 1", true);
  await eva.waitForURL(new RegExp(`/jugar/mesa\\?id=${uuid}$`), espera);
  await expect(eva.getByTestId("mesa")).toBeVisible(espera);
  const id = new URL(eva.url()).searchParams.get("id");
  await abrirVoz(eva);
  await boton(eva, "Hablar con la mesa").click();
  await expect(eva.getByText("La voz no está disponible. El juego sigue.").first()).toBeVisible(espera);
  await eva.getByRole("button", { name: "Cerrar la hoja" }).first().click();
  await jugarUnaCarta(eva, id);
  ok("con el servidor de voz caído, la voz avisa y una carta se juega igual");
}

try {
  const eva = await probarMesaConVoz();
  await probarServidorCaido(eva);
  console.log("ok voz propia en la app web");
} catch (error) {
  for (const [i, lineas] of [...consolas.values()].entries()) {
    console.error(`--- consola de la página ${i + 1} (últimas 40 líneas)`);
    for (const l of lineas.slice(-40)) console.error(l);
  }
  throw error;
} finally {
  await browser.close();
}
