// Desde el host, contra la web del stack descartable: en la exportación web de la app (/jugar/), eva crea una
// mesa de parejas (siempre con señas automáticas al pie), diego entra por la invitación sin sesión, clara
// la mira desde el salón y las computadoras completan la mesa. También: volver a la mesa, los enlaces
// ?mesa= y ?mirar=, los viejos /app/… y /volver/?mesa=, la precarga de las cartas y un duelo con computadoras en escritorio.
// Además, lo que la app suma para no perder nada de la pantalla anterior (#403): ?crear=1, los conteos de
// /eventos/, el aviso de la comunidad, el enlace a «Mis partidas» y el aviso sin red.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import { mazo } from "@eltruco/motor/cartas.ts";
import { versionSenasPie } from "@eltruco/motor/senas-pie.ts";
import { ingresarDesdeIdentidad } from "./ingreso-local-navegador.mjs";
import { probarAbandonoDesdeElSalon } from "./probar-abandono-salon.mjs";
import { probarSalonEnVivo } from "./probar-salon-en-vivo.mjs";

const [web, proyecto] = process.argv.slice(2);
assert.match(proyecto ?? "", /^truco-check-\d+-\d+$/, "Se necesita el stack descartable para la comprobación de inactividad.");
const browser = await chromium.launch();
const espera = { timeout: 25_000 };
const boton = (p, name) => p.getByRole("button", { name, exact: true });
const titulo = (p, name) => p.getByRole("heading", { level: 1, name, exact: true });
const movil = { width: 375, height: 760 };
const uuid = "[a-f0-9-]{36}";

async function pagina(viewport = movil) {
  const context = await browser.newContext({ baseURL: web, viewport });
  const p = await context.newPage();
  p.setDefaultTimeout(25_000);
  return p;
}

/** Ingresa desde la pantalla de ingreso de la app, con el título que corresponda al enlace. */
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

const idDeLaRuta = (p, prefijo) => new URL(p.url()).pathname.replace(prefijo, "");

async function crearMesa(p, { modalidad, meta, computadoras = false }) {
  await boton(p, "Crear mesa").click();
  await expect(titulo(p, "Crear una mesa")).toBeVisible();
  // Nunca se ofrece la seña elegida a mano: la única casilla es la del salón.
  await expect(p.getByRole("checkbox")).toHaveCount(1);
  await expect(p.getByRole("checkbox", { name: "Mostrar en el salón" })).toHaveAttribute("aria-checked", "true");
  const { modos } = await api(p, "/api/modalidades");
  await expect(p.getByRole("radio")).toHaveCount(modos.includes("3v3") ? 3 : 2);
  await p.getByRole("radio", { name: new RegExp("^" + modalidad) }).click();
  await expect(p.getByRole("radio", { name: new RegExp("^" + modalidad) })).toHaveAttribute("aria-checked", "true");
  const campo = p.getByRole("textbox", { name: "Tantos para ganar el chico" });
  await campo.fill("31");
  await expect(p.getByText("Elegí un número par desde 2.")).toBeVisible();
  await expect(boton(p, "Crear mesa")).toHaveAttribute("aria-disabled", "true");
  await campo.fill(String(meta));
  await expect(p.getByText(`${meta / 2} malas y ${meta / 2} buenas`)).toBeVisible();
  await boton(p, computadoras ? "Jugar con computadoras" : "Crear mesa").click();
}

async function probarParejas() {
  const eva = await pagina();
  const cartas = new Map();
  eva.on("response", r => {
    const nombre = /\/jugar\/assets\/_public\/img\/cartas\/tatu\/([a-z0-9-]+)\.[a-f0-9]+\.webp$/.exec(new URL(r.url()).pathname)?.[1];
    if (nombre) cartas.set(nombre, r.status());
  });
  await eva.goto("/jugar/");
  await ingresar(eva, "eva");
  await expect(titulo(eva, "Mesas en juego")).toBeVisible(espera);
  assert.deepEqual((await api(eva, "/api/mis-mesas")).mesas, []);
  await expect(eva.getByRole("region", { name: "Mis mesas" })).toHaveCount(0);
  await expect(boton(eva, "Volver a mi mesa")).toHaveCount(0);
  // Las cartas se precargan en el salón, antes de la mesa.
  await expect.poll(() => cartas.size, espera).toBe(41);
  assert.deepEqual([...cartas.keys()].sort(), [...mazo, "reverso"].sort());
  assert.ok([...cartas.values()].every(estado => estado === 200), "todas las cartas responden 200");

  await crearMesa(eva, { modalidad: "2 contra 2", meta: 30 });
  await eva.waitForURL(new RegExp(`/jugar/sala/${uuid}\\?nueva=1$`));
  await expect(titulo(eva, "Esperando jugadores")).toBeVisible();
  const id = idDeLaRuta(eva, "/jugar/sala/");
  const mesa = await api(eva, "/api/mesas/" + id);
  assert.equal(mesa.modo, "2v2");
  assert.equal(mesa.formato, "pairs-private-senas");
  assert.equal(mesa.versionSenas, versionSenasPie);
  assert.equal(mesa.meta, 30);
  assert.equal(mesa.publica, true);
  await expect(eva.getByText("Faltan 3 jugadores para repartir.")).toBeVisible();
  await expect(eva.getByText(/^Señas automáticas al pie/)).toBeVisible();
  const enlace = await eva.getByRole("textbox", { name: "Enlace de invitación" }).inputValue();
  const invitacion = new URL(mesa.invitacion).searchParams.get("invitacion");
  assert.match(invitacion ?? "", /^[A-Za-z0-9_-]+$/);
  assert.equal(enlace, `${web}/jugar/?invitacion=${invitacion}`);

  // Eva y Diego quedan en el mismo equipo. Así controlamos toda respuesta a una
  // apuesta al resto y el chico sigue abierto para probar que se puede retomar.
  await boton(eva, "Agregar computadora al asiento 2").click();
  await expect(eva.getByText("Faltan 2 jugadores para repartir.")).toBeVisible(espera);
  // diego abre la invitación sin sesión: ingresa y vuelve a la invitación.
  const diego = await pagina();
  await diego.goto(enlace);
  await ingresar(diego, "diego", "Te invitaron a una mesa");
  await diego.waitForURL(/\/jugar\/invitacion\//, espera);
  await boton(diego, "Ocupar mi asiento").click();
  await diego.waitForURL(new RegExp(`/jugar/sala/${id}$`));
  await expect(titulo(diego, "Esperando jugadores")).toBeVisible();
  await expect(eva.getByText("Falta un jugador para repartir.")).toBeVisible(espera);
  // La misma invitación, ya sentado, lleva a la sala.
  await diego.goto(enlace);
  await diego.waitForURL(new RegExp(`/jugar/sala/${id}$`), espera);

  // La segunda computadora completa la mesa.
  await boton(eva, "Agregar computadora al asiento 4").click();
  await Promise.all([eva, diego].map(p => p.waitForURL(`/jugar/mesa?id=${id}`, espera)));
  // La mesa carga CanvasKit: con la máquina cargada tarda más que el plazo por defecto.
  await Promise.all([eva, diego].map(p => expect(p.getByTestId("mesa")).toBeVisible(espera)));

  // clara la ve en el salón y la mira.
  const clara = await pagina();
  await clara.goto("/jugar/");
  await ingresar(clara, "clara");
  await expect(titulo(clara, "Mesas en juego")).toBeVisible(espera);
  const fila = clara.getByTestId("mesa-" + id);
  await expect(fila).toBeVisible(espera);
  await expect(fila).toContainText("Parejas");
  await expect(fila).toContainText("2 personas y 2 computadoras");
  await fila.getByRole("button", { name: /^Mirar partida / }).click();
  await clara.waitForURL(`/jugar/mirar/${id}`);
  // La mesa nueva, sin mano ni Cantos: el tanteador nombra a cada pareja.
  await expect(clara.getByTestId("mesa")).toBeVisible(espera);
  await expect(clara.getByRole("heading", { level: 2, name: "La mano en juego" })).toBeVisible(espera);
  await expect(clara.getByText("👁 Mirando")).toBeVisible();
  await expect(boton(clara, "Volver al salón")).toBeVisible();
  await expect(boton(clara, "Cantos")).toHaveCount(0);
  // Las computadoras pueden haber cobrado algo (una flor) mientras clara entraba. Entre las piezas del
  // tanteador van espacios duros (\u00a0): `\s` los acepta.
  await expect(clara.getByLabel("Tanteador")).toHaveText(/^Jugador\s1\sy\sJugador\s3\s\d+\s·\s\d+\sComputadora\s2\sy\sComputadora\s4\s·\sa\s\d+$/);
  // El enlace ?mirar= nunca ocupa un asiento, aunque lleve también una invitación.
  await clara.goto(`/jugar/?mirar=${id}&invitacion=${new URL(enlace).searchParams.get("invitacion")}`);
  await clara.waitForURL(`/jugar/mirar/${id}`, espera);
  assert.equal((await clara.request.get("/api/mesas/" + id)).status(), 404, "mirar no sienta a clara");
  assert.ok(!(await api(clara, "/api/mis-mesas")).mesas.some(m => m.id === id), "mirar no agrega la mesa a la cuenta");

  // eva vuelve al salón y retoma su mesa; las rutas profundas resisten una recarga.
  // Con una hoja que pide respuesta (eva tiene flor o le tocaron envido), «Más» no abre: eva responde primero.
  await expect(async () => {
    for (const respuesta of ["Flor", "Yo no canto", "No quiero"]) {
      if (await boton(eva, respuesta).isVisible()) await boton(eva, respuesta).click();
    }
    await boton(eva, "Más").click({ timeout: 2_000 });
    await boton(eva, "Salir al salón").click({ timeout: 2_000 });
  }).toPass(espera);
  await expect(titulo(eva, "Mesas en juego")).toBeVisible();
  assert.deepEqual((await api(eva, "/api/mis-mesas")).mesas.map(m => m.id), [id]);
  await boton(eva, "Volver a mi mesa").click();
  await eva.waitForURL(`/jugar/mesa?id=${id}`, espera);
  await eva.reload();
  await expect(eva.getByTestId("mesa")).toBeVisible(espera);
  await diego.goto(`/jugar/?mesa=${id}`);
  await diego.waitForURL(`/jugar/mesa?id=${id}`, espera);
  await diego.goto(`/jugar/sala/${id}`);
  await diego.waitForURL(`/jugar/mesa?id=${id}`, espera);
  // Los enlaces ya compartidos llegan a la misma pantalla: la dirección de prueba /app/… y el regreso
  // de Discord /volver/?mesa=, que sienta a quien juega y abre la mesa para mirar a quien no.
  await diego.goto(`/app/?mesa=${id}`);
  await diego.waitForURL(`/jugar/mesa?id=${id}`, espera);
  await diego.goto(`/volver/?mesa=${id}`);
  await diego.waitForURL(`/jugar/mesa?id=${id}`, espera);
  await clara.goto(`/app/mirar/${id}`);
  await clara.waitForURL(`/jugar/mirar/${id}`, espera);
  const desdeDiscord = await pagina();
  await desdeDiscord.goto(`/volver/?mesa=${id}`);
  assert.equal(new URL(desdeDiscord.url()).pathname, "/jugar/");
  await ingresar(desdeDiscord, "clara", "Volvé a tu mesa");
  await desdeDiscord.waitForURL(`/jugar/mirar/${id}`, espera);
  await expect(desdeDiscord.getByText("👁 Mirando")).toBeVisible(espera);
  await Promise.all([eva, diego, clara, desdeDiscord].map(p => p.context().close()));
  return id;
}

async function probarDuelo() {
  const eva = await pagina({ width: 1280, height: 800 });
  await eva.goto("/jugar/");
  await ingresar(eva, "eva");
  await expect(titulo(eva, "Mesas en juego")).toBeVisible(espera);
  await crearMesa(eva, { modalidad: "1 contra 1", meta: 20, computadoras: true });
  await eva.waitForURL(new RegExp(`/jugar/mesa\\?id=${uuid}$`), espera);
  const id = new URL(eva.url()).searchParams.get("id");
  const mesa = await api(eva, "/api/mesas/" + id);
  assert.equal(mesa.modo, "1v1");
  assert.equal(mesa.meta, 20);
  assert.equal(mesa.versionSenas, undefined);
  assert.equal(mesa.lista, true);
  await eva.context().close();
  return id;
}

/** El reloj del teléfono está adelantado. La fila vence entre dos respuestas del directorio. */
async function probarVencimiento(viewport) {
  const p = await pagina(viewport);
  try {
    await p.goto("/jugar/");
    await ingresar(p, "clara");
    await expect(titulo(p, "Mesas en juego")).toBeVisible(espera);
    const servidor = Date.UTC(2026, 10, 28, 12);
    const telefono = servidor + 86_400_000;
    await p.clock.install({ time: telefono });
    await p.clock.pauseAt(telefono + 1000);
    const id = "67f1da44-f8ea-405e-b5a1-43448defb2d2";
    let lecturas = 0;
    await p.route(url => url.pathname === "/api/salon/mesas" && url.searchParams.get("vista") === "2", r => {
      lecturas++;
      const ahora = servidor + (lecturas > 1 ? 15_000 : 0);
      const fecha = lecturas > 1 ? ahora : servidor - 55_000;
      return r.fulfill({ headers: { Date: new Date(ahora).toUTCString() }, json: { versionVista: 2, mesas: [{
        id, modo: "2v2", formato: "pairs-private-senas", origen: "exhibicion",
        humanos: 0, computadoras: 4, manoNumero: 1, puntos: [0,0], meta: 20,
        ultimaActividad: new Date(fecha).toISOString(),
      }] } });
    });
    await p.reload({ waitUntil: "domcontentloaded" });
    // La carga de Expo y el pintado de React pueden requerir cuadros del reloj controlado.
    const fila = p.getByTestId("mesa-" + id);
    await expect(async () => {
      await p.clock.runFor(50);
      assert.ok(await fila.isVisible());
    }).toPass(espera);
    await p.clock.runFor(5100);
    await expect(fila).toHaveCount(0);
    await expect(p.getByRole("region", { name: "Mirar en vivo" }).getByText("Todavía no hay mesas en juego.")).toBeVisible();
    assert.equal(lecturas, 1, "la fila desapareció antes del segundo sondeo");
    await p.clock.runFor(10_000);
    await expect(async () => {
      await p.clock.runFor(50);
      assert.ok(await fila.getByRole("button", { name: /^Mirar partida / }).isVisible());
    }).toPass(espera);
    assert.equal(lecturas, 2, "la nueva actividad se descubrió en el siguiente sondeo");
  } finally {
    await p.context().close();
  }
}

async function capturaTercetos(p, nombre) {
  const medidas = process.env.TRUCO_MEDICIONES;
  const dir = process.env.CAPTURAS_MESA || (medidas && join(medidas, "capturas-tercetos"));
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await p.screenshot({ path: join(dir, nombre + ".png") });
}

/** Sólo se envejece la fila creada por esta prueba en el stack descartable. */
function sqlDeMesa(id, consulta) {
  assert.match(id, /^[a-f0-9-]{36}$/);
  return execFileSync("docker", ["compose", "--project-name", proyecto, "exec", "-T", "db", "psql", "-XqAt",
    "-v", "ON_ERROR_STOP=1", "-v", "mesa=" + id, "-U", "truco", "-d", "truco", "-f", "-"],
    { encoding: "utf8", input: consulta }).trim();
}

async function probarTercetosPublicos() {
  const creadora = await pagina({ width: 1280, height: 800 });
  const lectora = await pagina({ width: 360, height: 760 });
  const jugadores = [];
  const funcion = "/api/gestion/funciones/tercetos";
  const headers = { Origin: new URL(web).origin };
  async function audiencia(valor, ids) {
    const { version } = await api(creadora, funcion);
    const r = await creadora.request.put(funcion, { headers, data: { audiencia: valor, jugadores: ids, version } });
    assert.equal(r.status(), 200, await r.text());
  }
  let original;
  try {
    for (const [p, usuario] of [[creadora, "ana"], [lectora, "clara"]]) {
      await p.goto("/jugar/");
      await ingresar(p, usuario);
      await expect(titulo(p, "Mesas en juego")).toBeVisible(espera);
    }
    // Cinco personas y una computadora: siempre hay un turno humano y no dependemos de qué cartas salieron.
    for (const usuario of ["bruno", "diego", "eva", "luis"]) {
      const c = await browser.newContext({ baseURL: web });
      jugadores.push(c);
      assert.equal((await c.request.post("/api/auth/dev", { headers, data: { usuario } })).status(), 200);
    }
    original = await api(creadora, funcion);
    const habilitados = await Promise.all([creadora, ...jugadores].map(p => api(p, "/api/jugador")));
    await audiencia("seleccionados", habilitados.map(j => j.id));
    assert.ok((await api(creadora, "/api/modalidades")).tercetosPublicos);
    assert.ok(!(await api(lectora, "/api/modalidades")).modos.includes("3v3"));

    async function crear(publica) {
      await creadora.goto("/jugar/crear");
      await creadora.getByRole("radio", { name: /^3 contra 3/ }).click();
      const casilla = creadora.getByRole("checkbox", { name: "Mostrar en el salón" });
      await expect(casilla).not.toBeChecked();
      if (publica) {
        await casilla.check();
        await expect(casilla).toBeChecked();
        await capturaTercetos(creadora, "tercetos-crear-publica-1280");
      }
      await boton(creadora, "Crear mesa").click();
      await creadora.waitForURL(new RegExp(`/jugar/sala/${uuid}\\?nueva=1$`), espera);
      const id = idDeLaRuta(creadora, "/jugar/sala/");
      const mesa = await api(creadora, "/api/mesas/" + id);
      assert.equal(mesa.publica, publica);
      assert.equal(mesa.modo, "3v3");
      const invitacion = new URL(mesa.invitacion).searchParams.get("invitacion");
      for (const j of jugadores) {
        const r = await j.request.post("/api/invitaciones/" + invitacion + "/unirse", { headers, data: {} });
        assert.equal(r.status(), 200, await r.text());
      }
      await boton(creadora, "Agregar computadora al asiento 6").click();
      await creadora.waitForURL("/jugar/mesa?id=" + id, espera);
      await expect(creadora.getByTestId("mesa")).toBeVisible(espera);
      return id;
    }

    const privada = await crear(false);
    const publica = await crear(true);
    const prop = await api(lectora, "/api/mis-mesas");
    await lectora.goto("/jugar/");
    const fila = lectora.getByTestId("mesa-" + publica);
    await expect(fila).toBeVisible(espera);
    await expect(fila).toContainText("Tercetos");
    await expect(fila).toContainText("5 personas y 1 computadora");
    await expect(lectora.getByTestId("mesa-" + privada)).toHaveCount(0);
    await fila.scrollIntoViewIfNeeded();
    await capturaTercetos(lectora, "tercetos-salon-360");
    await fila.getByRole("button", { name: /^Mirar partida \d+, Tercetos,/ }).click();

    async function comprobarVisor(p) {
      await p.waitForURL("/jugar/mirar/" + publica, espera);
      await expect(p.getByText("👁 Mirando", { exact: true })).toBeVisible(espera);
      await expect(p.getByTestId("etiqueta-lance")).toContainText("Redondilla", espera);
      for (let i = 1; i <= 6; i++) {
        const nombre = (i === 6 ? "Computadora " : "Jugador ") + i;
        await expect(p.getByLabel(new RegExp("^" + nombre + ", Equipo "))).toBeVisible(espera);
      }
      await expect(p.locator('[data-testid^="carta-"]')).toHaveCount(0);
      await expect(boton(p, "Cantos")).toHaveCount(0);
    }
    await comprobarVisor(lectora);
    await capturaTercetos(lectora, "tercetos-mirar-360");
    const comoLectora = await creadora.context().newPage();
    await comoLectora.goto("/jugar/?mirar=" + publica);
    await comprobarVisor(comoLectora);
    await capturaTercetos(comoLectora, "tercetos-mirar-1280");
    await comoLectora.close();

    // La computadora puede actuar al comenzar. Esperar su confirmación antes de tocar el reloj de la mesa.
    await expect.poll(() => sqlDeMesa(publica, "SELECT count(*) FROM juego.turnos_bot WHERE mesa=:'mesa';"), espera).toBe("0");
    assert.equal(sqlDeMesa(publica, "UPDATE juego.mesas SET ultimo_hecho_publico=now()-interval '6 minutes' WHERE id=:'mesa' RETURNING id;"), publica);
    await lectora.goto("/jugar/");
    await expect(titulo(lectora, "Mesas en juego")).toBeVisible(espera);
    assert.ok(!(await api(lectora, "/api/salon/mesas?vista=2")).mesas.some(m => m.id === publica));
    await expect(fila).toHaveCount(0);
    await lectora.goto("/jugar/?mirar=" + publica);
    await comprobarVisor(lectora);
    assert.equal((await lectora.request.get("/api/mesas/" + publica)).status(), 404);
    assert.deepEqual((await api(lectora, "/api/mis-mesas")).mesas.map(m => m.id), prop.mesas.map(m => m.id));
    await lectora.goto("/jugar/?mirar=" + privada);
    await expect(lectora.getByText("Esta mesa no está disponible para mirar.", { exact: true })).toBeVisible(espera);
    await expect(lectora.getByTestId("mesa")).toHaveCount(0);
  } finally {
    if (original) await audiencia(original.audiencia, original.jugadores.map(j => j.id));
    await Promise.all([creadora.context(), lectora.context(), ...jugadores].map(c => c.close()));
  }
}

async function probarParidadConJugar() {
  const eva = await pagina();
  const eventos = [];
  eva.on("request", r => {
    const evento = /^\/eventos\/([a-z-]+)\.txt$/.exec(new URL(r.url()).pathname)?.[1];
    if (evento) eventos.push(evento);
  });
  // /jugar/?crear=1 es un retorno permitido del ingreso: lleva a crear la mesa después de ingresar.
  await eva.goto("/jugar/?crear=1");
  await ingresar(eva, "eva", "Entrá con tu jugador");
  await expect(titulo(eva, "Crear una mesa")).toBeVisible(espera);
  await eva.goto("/jugar/");
  await expect(titulo(eva, "Mesas en juego")).toBeVisible(espera);
  // El aviso de la comunidad, como en /jugar/: «Ahora no» lo oculta para este jugador.
  const comunidad = eva.getByRole("region", { name: "Comunidad de Discord" });
  await expect(comunidad).toBeVisible();
  await expect(boton(eva, "Unirme al Discord ↗")).toBeVisible();
  await comunidad.getByText("Ahora no", { exact: true }).click();
  await expect(comunidad).toHaveCount(0);
  await eva.reload();
  await expect(titulo(eva, "Mesas en juego")).toBeVisible(espera);
  await expect(comunidad).toHaveCount(0);
  // «Mis partidas» sigue en el perfil del sitio.
  await eva.getByText("Tu perfil", { exact: true }).click();
  await expect(titulo(eva, "Tu perfil")).toBeVisible(espera);
  await eva.getByText("Ver mis partidas", { exact: true }).click();
  await eva.waitForURL(/\/perfil\/#mis-partidas$/, espera);
  await expect(eva.getByRole("heading", { name: "Mis partidas" })).toBeVisible(espera);
  await eva.goto("/jugar/");
  await expect(titulo(eva, "Mesas en juego")).toBeVisible(espera);
  await crearMesa(eva, { modalidad: "1 contra 1", meta: 20 });
  await eva.waitForURL(new RegExp(`/jugar/sala/${uuid}\\?nueva=1$`), espera);
  await expect(titulo(eva, "Esperando jugadores")).toBeVisible(espera);
  await boton(eva, "Compartir invitación").click();
  await expect.poll(() => eventos).toContain("compartir-mesa");
  // Sin red, la sala lo dice enseguida y vuelve a leer la mesa cuando vuelve la red.
  await eva.context().setOffline(true);
  await expect(eva.getByText("Reconectando con tu mesa…")).toBeVisible();
  await eva.context().setOffline(false);
  await expect(eva.getByText("Reconectando con tu mesa…")).toHaveCount(0, espera);
  const id = idDeLaRuta(eva, "/jugar/sala/");
  await eva.goto("/jugar/perfil");
  await boton(eva, "Cerrar sesión").click();
  await expect(titulo(eva, "Entrá a jugar")).toBeVisible(espera);
  await eva.context().close();
  return id;
}

async function probarMisMesasDesdeOtroDispositivo(parejas, duelo, sala) {
  const nueva = await pagina();
  await nueva.route("**/api/mis-mesas", r => r.fulfill({ status: 503, json: { error: "Temporalmente no disponible" } }), { times: 1 });
  await nueva.goto("/jugar/");
  await ingresar(nueva, "eva");
  const propias = nueva.getByRole("region", { name: "Mis mesas" });
  const fila = id => propias.getByTestId("mi-mesa-" + id);
  await expect(boton(nueva, "Crear mesa")).toBeVisible(espera);
  await expect(propias.getByText("No se pudieron cargar tus mesas.")).toBeVisible(espera);
  await boton(propias, "Reintentar mis mesas").click();
  await expect(propias).toBeVisible(espera);
  await expect(propias.getByRole("listitem")).toHaveCount(3);
  await expect(fila(sala)).toContainText("Esperando jugadores");
  await expect(fila(parejas)).toContainText("Parejas");
  await expect(fila(duelo)).toContainText("Duelo");
  await expect(boton(nueva, "Volver a mi mesa")).toHaveCount(0);
  const capturas = process.env.CAPTURAS_MIS_MESAS;
  if (capturas) {
    await mkdir(capturas, { recursive: true });
    await nueva.screenshot({ path: join(capturas, "mis-mesas-movil.png") });
    await nueva.setViewportSize({ width: 1280, height: 800 });
    await nueva.screenshot({ path: join(capturas, "mis-mesas-escritorio.png") });
  }
  await fila(parejas).getByRole("button", { name: /^Continuar / }).click();
  await nueva.waitForURL(`/jugar/mesa?id=${parejas}`, espera);
  await expect(nueva.getByTestId("mesa")).toBeVisible(espera);

  // Con tres mesas todas siguen a mano y la de espera abre su propia sala.
  await nueva.goto("/jugar/");
  await expect(propias.getByRole("listitem")).toHaveCount(3, espera);
  await expect(propias.getByRole("button", { name: /^Ver mis / })).toHaveCount(0);
  await fila(sala).getByRole("button", { name: /^Continuar / }).focus();
  await nueva.keyboard.press("Enter");
  await nueva.waitForURL(`/jugar/sala/${sala}`, espera);
  await expect(titulo(nueva, "Esperando jugadores")).toBeVisible(espera);
  // Un enlace explícito tiene prioridad incluso si la cuenta tiene más de una mesa.
  await nueva.goto(`/jugar/?mesa=${duelo}`);
  await nueva.waitForURL(`/jugar/mesa?id=${duelo}`, espera);
  await probarResumenMisMesas(nueva);
  await nueva.context().close();
}

async function probarResumenMisMesas(p) {
  const { id: jugadorId } = await api(p, "/api/jugador");
  const todas = Array.from({ length: 8 }, (_, i) => ({
    id: `10000000-0000-4000-8000-00000000000${i}`,
    modo: "1v1", participantes: [`Rival ${i + 1}`], mano: 2, puntos: [3, 1], meta: 40,
    teToca: false, consecuenciaAbandono: "perder-duelo", ultimaActividad: new Date(Date.UTC(2026, 10, 28 - i)).toISOString(),
  }));
  todas[6].ultimaActividad = null;
  todas[7].ultimaActividad = "2024-01-01T12:00:00Z";
  let mesas = [];
  await p.route("**/api/mis-mesas", r => r.fulfill({ json: { jugadorId, mesas } }));
  await p.clock.install();
  const propias = p.getByRole("region", { name: "Mis mesas" });
  const crear = boton(p, "Crear mesa");
  const filas = propias.getByRole("listitem");
  const verTodas = propias.getByRole("button", { name: /^Ver mis / });
  for (const viewport of [movil, { width: 1280, height: 800 }]) {
    await p.setViewportSize(viewport);
    mesas = [];
    await Promise.all([p.waitForResponse("**/api/mis-mesas"), p.goto("/jugar/")]);
    await expect(titulo(p, "Mesas en juego")).toBeVisible(espera);
    await expect(p.getByText("Buscando tus mesas…")).toHaveCount(0);
    await expect(propias).toHaveCount(0);
    await expect(crear).toBeInViewport({ ratio: 1 });
    for (const cantidad of [1, 3, 4, 8]) {
      mesas = todas.slice(0, cantidad);
      await p.clock.fastForward(15_100);
      await expect(filas).toHaveCount(Math.min(3, cantidad), espera);
      await expect(crear).toBeInViewport({ ratio: 1 });
      if (cantidad === 1) await expect(boton(propias, "Volver a mi mesa")).toBeVisible();
      if (cantidad <= 3) await expect(verTodas).toHaveCount(0);
      else await expect(boton(propias, `Ver mis ${cantidad} mesas`)).toHaveAttribute("aria-expanded", "false", espera);
    }
    // La misma pantalla incorpora el turno de la mesa más antigua en su próximo sondeo.
    mesas = todas.map((mesa, i) => ({ ...mesa, teToca: i === 7 }));
    await p.clock.fastForward(15_100);
    await expect(filas.first()).toContainText("Rival 8", espera);
    await expect(filas.first()).toContainText("Te toca");
    await expect(filas.nth(1)).toContainText("Rival 1");
    await expect(filas.nth(2)).toContainText("Rival 2");
    if (process.env.TRUCO_MEDICIONES) {
      await p.screenshot({ path: join(process.env.TRUCO_MEDICIONES, `mis-mesas-${viewport.width}.png`) });
    }
    await verTodas.focus();
    const posicion = await verTodas.boundingBox();
    const historial = await p.evaluate(() => history.length);
    await p.keyboard.press("Space");
    const volver = boton(propias, "Volver al resumen");
    await expect(volver).toHaveAttribute("aria-expanded", "true");
    await expect(volver).toBeFocused();
    await expect(filas).toHaveCount(8);
    await expect(filas.last()).toContainText("Rival 7");
    await p.keyboard.press("Tab");
    await expect(filas.first().getByRole("button", { name: /^Continuar / })).toBeFocused();
    await p.keyboard.press("Shift+Tab");
    await p.keyboard.press("Enter");
    await expect(verTodas).toBeFocused();
    await expect(filas).toHaveCount(3);
    assert.equal(await p.evaluate(() => history.length), historial);
    assert.ok(Math.abs((await verTodas.boundingBox()).y - posicion.y) < 2, "volver al resumen conserva el lugar");
  }
}

async function probarCambioDeCuentaEntrePestanas(dueloDeEva) {
  const primera = await pagina();
  const contexto = primera.context();
  await primera.goto("/jugar/");
  await ingresar(primera, "eva");
  await expect(titulo(primera, "Mesas en juego")).toBeVisible(espera);
  const eva = await api(primera, "/api/jugador");
  await expect(primera.getByText("Hola, " + eva.nombre, { exact: true })).toBeVisible(espera);
  await expect(primera.getByTestId("mi-mesa-" + dueloDeEva)).toBeVisible(espera);

  // En Chromium sin ventana ambas pestañas pueden seguir visibles. Simulamos el aviso
  // del navegador para que el primer salón consulte justo después del cambio de cookie.
  const cambiarVisibilidad = estado => primera.evaluate(visibilidad => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: visibilidad });
    document.dispatchEvent(new Event("visibilitychange"));
  }, estado);
  await cambiarVisibilidad("hidden");
  const segunda = await contexto.newPage();
  await segunda.goto("/jugar/perfil");
  await boton(segunda, "Cerrar sesión").click();
  await expect(titulo(segunda, "Entrá a jugar")).toBeVisible(espera);
  // La sesión de juego ya se cerró. Sin el ingreso previo de Keycloak podemos elegir a Clara.
  await contexto.clearCookies();
  await ingresar(segunda, "clara");
  await expect(titulo(segunda, "Mesas en juego")).toBeVisible(espera);
  const clara = await api(segunda, "/api/jugador");
  assert.notEqual(clara.id, eva.id);
  const crear = await segunda.request.post("/api/mesas", {
    data: { modo: "1v1", publica: false }, headers: { Origin: new URL(web).origin },
  });
  assert.equal(crear.status(), 201);
  const salaDeClara = (await crear.json()).id;

  await primera.bringToFront();
  await cambiarVisibilidad("visible");
  await expect(primera.getByText("Hola, " + clara.nombre, { exact: true })).toBeVisible(espera);
  const propias = primera.getByRole("region", { name: "Mis mesas" });
  await expect(propias.getByTestId("mi-mesa-" + salaDeClara)).toBeVisible(espera);
  await expect(propias.getByTestId("mi-mesa-" + dueloDeEva)).toHaveCount(0);
  const verTodas = propias.getByRole("button", { name: /^Ver mis / });
  if (await verTodas.isVisible()) await verTodas.click();
  const mostradas = await propias.getByRole("listitem").evaluateAll(filas =>
    filas.map(fila => fila.getAttribute("data-testid").slice("mi-mesa-".length)).sort());
  assert.deepEqual(mostradas, (await api(segunda, "/api/mis-mesas")).mesas.map(m => m.id).sort());
  await probarAbandonoDesdeElSalon(primera, clara.id, salaDeClara, dueloDeEva);
  await contexto.close();
}

try {
  await probarSalonEnVivo(pagina);
  const parejas = await probarParejas();
  const duelo = await probarDuelo();
  const sala = await probarParidadConJugar();
  await probarMisMesasDesdeOtroDispositivo(parejas, duelo, sala);
  await probarCambioDeCuentaEntrePestanas(duelo);
  await probarVencimiento({ width: 360, height: 760 });
  await probarVencimiento({ width: 1280, height: 800 });
  await probarTercetosPublicos();
  console.log("App web verificada en /jugar/ · salón, crear mesa con señas al pie, invitación, mirar, volver a la mesa, enlaces viejos, precarga de cartas, ?crear=1, conteos, comunidad y aviso sin red.");
} finally {
  await browser.close();
}
