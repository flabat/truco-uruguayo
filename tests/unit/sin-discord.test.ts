import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

// Discord se retiró (#558): la voz es la propia, el ingreso es con Google, Apple o correo
// y la comunidad ya no tiene enlace. Las migraciones viejas lo nombran y quedan como historia.
const raiz = new URL("../../", import.meta.url).pathname;
const revisar = ["api", "app/src", "app/app.config.ts", "src", "paquetes", "infra", "compose.yaml", "compose.production.yaml", "package.json"];
const fuera = new Set(["api/migrations", "node_modules"]);
// «Discordantes» es estadística, no Discord.
const nombra = /discord(?!ant)/i;

function archivos(ruta: string): string[] {
  const absoluta = join(raiz, ruta);
  if (fuera.has(ruta) || ruta.endsWith("/node_modules")) return [];
  if (!statSync(absoluta).isDirectory()) return [ruta];
  return readdirSync(absoluta).flatMap(nombre => archivos(relative(raiz, join(absoluta, nombre))));
}

test("ni la API, ni la web, ni la app, ni la infraestructura nombran a Discord", () => {
  const conDiscord = revisar.flatMap(archivos).filter(ruta => nombra.test(readFileSync(join(raiz, ruta), "utf8")));
  assert.deepEqual(conDiscord, []);
});
