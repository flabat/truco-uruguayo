import assert from "node:assert/strict";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { iniciarOnline, marcadorOnline, vistaOnline } from "@eltruco/motor/mesa-online.ts";
import { repartida, tras } from "../tests/unit/fixtures/audio-publico.ts";
import { mesaDe } from "../tests/unit/fixtures/app-mesa.ts";

async function comprobarGrupo(hoja, nombres, columnas, letra) {
  const botones = hoja.getByRole("button");
  await expect(botones).toHaveText(nombres);
  await expect(async () => {
    const celdas = await botones.evaluateAll(elementos => elementos.map(b => {
      const { x, y, width, height } = b.getBoundingClientRect();
      const t = b.firstElementChild;
      const { fontFamily, fontSize, color } = getComputedStyle(t);
      return { x, y, width, height, fontFamily, fontSize, color, fondo: getComputedStyle(b).backgroundColor };
    }));
    const primera = celdas[0];
    assert.equal(primera.fontSize, letra + "px");
    assert.ok(primera.height >= 52);
    for (const [i, c] of celdas.entries()) {
      const { x, y, ...estilo } = c;
      const { x: inicioX, y: inicioY, ...estiloComun } = primera;
      assert.deepEqual(estilo, estiloComun);
      assert.ok(Math.abs(x - inicioX - (i % columnas) * (c.width + 8)) < 1);
      assert.ok(Math.abs(y - inicioY - Math.floor(i / columnas) * (c.height + 8)) < 1);
    }
  }).toPass({ timeout: 15000 });
  await botones.first().focus();
  for (let i = 1; i < nombres.length; i++) {
    await hoja.page().keyboard.press("Tab");
    await expect(botones.nth(i)).toBeFocused();
  }
}

export async function probarRespuestasCantos(pagina) {
  const p = await pagina({ width: 360, height: 640 });
  const mesa = { ...mesaDe("1v1", 0), id: "00000000-0000-4000-8000-000000000504" };
  mesa.asientos[1].tipo = "computadora";
  mesa.asientos[1].nombre = "Computadora 4";
  const reparto = repartida.mano.reparto;
  let estado = iniciarOnline({ ...reparto, manos: reparto.manos.slice(0, 2), reglaFlor: "inmediata-v2" }, [0, 0], mesa.meta);
  estado = tras(estado, { tipo: "envido", asiento: 1 });
  const acciones = [];
  await p.route("**/api/jugador", r => r.fulfill({ json: { id: "j0", nombre: "Ana" } }));
  await p.route("**/api/mesas/*", r => r.fulfill({ json: mesa }));
  await p.route("**/api/mesas/*/partida", r => r.fulfill({ json: {
    version: estado.acciones.length, manoNumero: 1, puntos: marcadorOnline(estado), meta: mesa.meta,
    ganadorPartida: null, vista: vistaOnline(estado, mesa.miAsiento),
  } }));
  await p.routeWebSocket("**/api/mesas/*/vivo", () => {});
  await p.route("**/api/mesas/*/acciones", async r => {
    const { accion } = r.request().postDataJSON();
    acciones.push(accion);
    estado = tras(estado, { ...accion, asiento: 0 });
    if (accion.tipo === "no-quiero") estado = tras(estado, { tipo: "truco", asiento: 1 });
    await r.fulfill({ json: {} });
  });

  const capturas = process.env.CAPTURAS_MESA ?? process.env.TRUCO_MEDICIONES;
  const capturar = nombre => capturas && p.screenshot({ path: join(capturas, nombre + ".png") });
  const escalar = porcentaje => p.evaluate(t => { document.documentElement.style.fontSize = t; }, porcentaje);
  try {
    await p.goto("/jugar/mesa?id=" + mesa.id);
    const envido = p.getByLabel("Computadora 4 tocó envido", { exact: true });
    const cinco = ["Quiero", "No quiero", "Envido", "Real envido", "Falta envido"];
    await comprobarGrupo(envido, cinco, 2, 17);
    await escalar("250%");
    await comprobarGrupo(envido, cinco, 1, 42.5);
    await envido.getByRole("button").last().scrollIntoViewIfNeeded();
    await expect(envido.getByRole("button").last()).toBeInViewport();
    await expect.poll(() => envido.locator("*").evaluateAll(ns => ns.some(n => n.scrollTop > 0))).toBe(true);
    await capturar("cantos-envido-letra-grande");
    await escalar("100%");
    await envido.getByRole("button", { name: "No quiero", exact: true }).click();

    const hoja = p.getByLabel("Computadora 4 gritó truco", { exact: true });
    const tres = ["Quiero", "No quiero", "Retruco"];
    for (const [width, height] of [[360, 640], [1280, 800]]) {
      await p.setViewportSize({ width, height });
      await comprobarGrupo(hoja, tres, 3, 17);
      await p.keyboard.press("Escape");
      await p.mouse.click(width / 2, height / 3);
      await expect(hoja).toBeInViewport();
      await expect(async () => {
        const carta = await p.locator('[data-testid^="carta-"]').first().boundingBox();
        const rect = await hoja.boundingBox();
        assert.ok(carta && rect && carta.y >= 0 && carta.y + carta.height <= rect.y + 1);
        if (width === 1280) assert.ok(rect.x > 0 && rect.x + rect.width < width);
      }).toPass({ timeout: 15000 });
      await capturar("cantos-truco-" + width);
    }
    await p.setViewportSize({ width: 360, height: 640 });
    await escalar("200%");
    await comprobarGrupo(hoja, tres, 1, 34);
    await capturar("cantos-truco-letra-grande");
    await hoja.getByRole("button", { name: "Retruco", exact: true }).click();
    await expect(hoja).toHaveCount(0);
    assert.deepEqual(acciones, [{ tipo: "no-quiero" }, { tipo: "retruco" }]);
  } finally {
    await p.context().close();
  }
}
