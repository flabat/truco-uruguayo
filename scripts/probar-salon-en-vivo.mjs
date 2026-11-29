import assert from "node:assert/strict";
import { join } from "node:path";
import { expect } from "@playwright/test";

/** Como el servidor, ofrece Tercetos solo a un lector que pide la vista ampliada. */
export async function probarSalonEnVivo(pagina) {
  for (const width of [360, 1280]) {
    const p = await pagina({ width, height: 800 });
    try {
      let abierto = true;
      let directorio = "cargando";
      let completarCarga;
      const carga = new Promise(resolve => { completarCarga = resolve; });
      const jugador = { id: "c6668d21-befa-4169-ac76-4545a088890d", nombre: "Sol" };
      const modos = [
        ["1v1", "duel", "Duelo", "humana", 1, 1],
        ["2v2", "pairs-private-senas", "Parejas", "exhibicion", 0, 4],
        ["3v3", "triples", "Tercetos", "humana", 4, 2],
      ];
      const servidor = new Date("2026-11-28T12:00:00Z");
      const mesas = modos.map(([modo, formato, , origen, humanos, computadoras], i) => ({
        id: `a1168d21-befa-4169-ac76-4545a088890${i}`, modo, formato, origen, humanos, computadoras,
        manoNumero: 3, puntos: [8, 4], meta: 30, ultimaActividad: servidor.toISOString(),
      }));
      let consultas = 0;
      let vistaAmpliada = false;
      await p.clock.install({ time: servidor });
      await p.route("**/api/jugador", r => r.fulfill({ json: { ...jugador, salonHabilitado: abierto } }));
      await p.route("**/api/mis-mesas", r => r.fulfill({ json: { jugadorId: jugador.id, mesas: [{
        id: "b2268d21-befa-4169-ac76-4545a0888905", modo: "1v1", participantes: [],
        mano: null, puntos: null, meta: 30, teToca: false, ultimaActividad: null, consecuenciaAbandono: "cancelar-sala",
      }] } }));
      await p.route(url => url.pathname === "/api/salon/mesas", async r => {
        vistaAmpliada = new URL(r.request().url()).searchParams.get("vista") === "2";
        consultas++;
        if (directorio === "cargando") await carga;
        if (directorio === "error") return r.fulfill({ status: 503, json: { error: "Sin conexión" } });
        const disponibles = mesas.filter(m => vistaAmpliada || m.modo !== "3v3");
        return r.fulfill({ headers: { Date: servidor.toUTCString() }, json: {
          mesas: directorio === "vacio" ? [] : disponibles, versionPublica: directorio,
          ...(vistaAmpliada && { versionVista: 2 }),
        } });
      });
      await p.goto("/jugar/");
      const titulo = p.getByRole("heading", { level: 1, name: "Mesas en juego" });
      const crear = p.getByRole("button", { name: "Crear mesa", exact: true });
      const propias = p.getByRole("region", { name: "Mis mesas" });
      const mirar = p.getByRole("region", { name: "Mirar en vivo" });
      const comunidad = p.getByRole("region", { name: "Comunidad de Discord" });
      await expect(crear).toBeInViewport();
      await expect(p.getByText("Hola, Sol", { exact: true })).toBeVisible();
      await expect(p.getByRole("link", { name: "Tu perfil" })).toBeVisible();
      await expect(mirar.getByRole("heading", { level: 2, name: "Mirar en vivo" })).toBeVisible();
      await expect(mirar.getByText("Entrá como espectador y seguí la partida en vivo")).toBeVisible();
      await expect(mirar.getByRole("status")).toHaveText("Buscando mesas…");
      await expect(comunidad.getByRole("link", { name: "Ahora no" })).toBeVisible();
      const [h, c, m, v, d] = await Promise.all([titulo, crear, propias, mirar, comunidad].map(l => l.boundingBox()));
      if (width === 360) assert.ok(c.y >= h.y + h.height, "Crear queda debajo del título");
      else assert.ok(c.x >= h.x + h.width && c.y < h.y + h.height, "Crear queda junto al título");
      assert.ok(c.y + c.height <= m.y && m.y + m.height <= v.y && v.y + v.height <= d.y);

      directorio = "vacio";
      completarCarga();
      await expect(mirar.getByText("Todavía no hay mesas en juego.")).toBeVisible();
      directorio = "error";
      await p.clock.fastForward(15_001);
      await expect(mirar.getByRole("status")).toHaveText("Reconectando con el salón…");
      directorio = "activo";
      await mirar.getByRole("button", { name: "Reintentar" }).click();
      const filas = mirar.getByRole("list", { name: "Mesas públicas" }).getByRole("listitem");
      const ofrecidos = modos.filter(([modo]) => vistaAmpliada || modo !== "3v3");
      await expect(filas).toHaveCount(ofrecidos.length);
      for (const [i, [, , nombre]] of ofrecidos.entries()) {
        await expect(filas.nth(i).getByRole("heading", { level: 3, name: nombre })).toBeVisible();
        await expect(filas.nth(i)).toContainText("Mano 3 · 8 a 4 de 30");
      }
      const exhibicion = filas.nth(1);
      await expect(exhibicion).toContainText("Exhibición · Solo computadoras");
      const botonMirar = exhibicion.getByRole("button", { name: /^Mirar partida 2, Parejas, Exhibición/ });
      await expect(botonMirar).toHaveText("Mirar partida");
      if (process.env.TRUCO_MEDICIONES) {
        await p.screenshot({ path: join(process.env.TRUCO_MEDICIONES, `mirar-en-vivo-${width}.png`), fullPage: true });
      }
      await botonMirar.focus();
      await p.keyboard.press("Enter");
      await p.waitForURL(`/jugar/mirar/${mesas[1].id}`);

      abierto = false;
      const antes = consultas;
      await p.goto("/jugar/");
      await expect(mirar.getByText(/El salón está cerrado/)).toBeVisible();
      await expect(mirar.getByRole("list")).toHaveCount(0);
      assert.equal(consultas, antes, "cerrado, el salón no consulta el directorio");
      await expect(crear).toBeInViewport();
      await crear.click();
      await expect(p.getByRole("heading", { level: 1, name: "Crear una mesa" })).toBeVisible();
      await expect(p.getByRole("checkbox", { name: "Mostrar en el salón" })).toHaveCount(0);
    } finally {
      await p.context().close();
    }
  }
}
