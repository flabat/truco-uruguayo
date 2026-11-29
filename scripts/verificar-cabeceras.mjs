// Lee las cabeceras de seguridad del sitio, de /jugar/ y, si se pide, de la API y del ingreso de Keycloak (#521).
// Uso: node scripts/verificar-cabeceras.mjs <origen> [--hsts] [--api] [--identidad]
// Escribe la CSP en modo informe de la portada para comparar servidores. Corre también por stdin dentro del
// contenedor de la API (check:production), así que no importa nada del repositorio.
import assert from "node:assert/strict";

const [origen, ...opciones] = process.argv.slice(2);
assert.ok(origen && opciones.every(o => ["--hsts", "--api", "--identidad"].includes(o)),
  "Uso: verificar-cabeceras.mjs <origen> [--hsts] [--api] [--identidad]");
const hsts = opciones.includes("--hsts");

async function cabeceras(ruta, estado) {
  const respuesta = await fetch(new URL(ruta, origen), { redirect: "manual", signal: AbortSignal.timeout(10000) });
  await respuesta.body?.cancel();
  assert.equal(respuesta.status, estado, `${ruta}: estado ${respuesta.status}`);
  return respuesta.headers;
}

// fetch une con «, » las cabeceras repetidas: una sola aparición prueba que no se duplicaron.
function exacta(h, nombre, valor, ruta) {
  assert.equal(h.get(nombre), valor, `${ruta}: ${nombre}`);
}

function comunes(h, ruta) {
  if (hsts) assert.match(h.get("strict-transport-security") ?? "", /^max-age=\d{7,}/, `${ruta}: Strict-Transport-Security`);
  exacta(h, "x-content-type-options", "nosniff", ruta);
  assert.ok(h.get("referrer-policy"), `${ruta}: Referrer-Policy`);
  assert.doesNotMatch(h.get("referrer-policy"), /,/, `${ruta}: Referrer-Policy repetida`);
}

function propias(h, ruta) {
  comunes(h, ruta);
  exacta(h, "x-frame-options", "DENY", ruta);
  exacta(h, "content-security-policy", "frame-ancestors 'none'", ruta);
}

// Lo que la CSP en modo informe no puede dejar de lado: CanvasKit, los trabajadores y la conexión a la API.
const directivas = ["default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "connect-src 'self'",
  "worker-src 'self' blob:", "object-src 'none'", "frame-ancestors 'none'"];

let informe;
for (const ruta of ["/", "/aprender/", "/jugar/", "/jugar/mesa"]) {
  const h = await cabeceras(ruta, 200);
  propias(h, ruta);
  const csp = h.get("content-security-policy-report-only") ?? "";
  for (const d of directivas) assert.ok(csp.split(/;\s*/).includes(d), `${ruta}: la CSP en modo informe no tiene «${d}»`);
  informe ??= csp;
  assert.equal(csp, informe, `${ruta}: la CSP en modo informe difiere de la portada`);
}

if (opciones.includes("--api")) {
  const h = await cabeceras("/api/version", 200);
  propias(h, "/api/version");
  assert.equal(h.get("content-security-policy-report-only"), null, "/api/version no lleva la CSP del sitio");
}

if (opciones.includes("--identidad")) {
  // El ingreso pasa de la API a la pantalla de Keycloak, que manda sus propias cabeceras: no se pisan ni se duplican.
  const login = await fetch(new URL("/api/auth/login", origen), { redirect: "manual", signal: AbortSignal.timeout(10000) });
  await login.body?.cancel();
  assert.match(String(login.status), /^30[237]$/, "/api/auth/login redirige");
  const pantalla = new URL(login.headers.get("location"), origen);
  assert.equal(pantalla.origin, new URL(origen).origin, "El ingreso queda en el mismo origen");
  const ruta = pantalla.pathname;
  const h = await cabeceras(pantalla.href, 200);
  comunes(h, ruta);
  exacta(h, "x-frame-options", "SAMEORIGIN", ruta);
  assert.match(h.get("content-security-policy") ?? "", /frame-ancestors 'self'/, `${ruta}: CSP de Keycloak`);
  assert.doesNotMatch(h.get("content-security-policy"), /frame-ancestors 'none'/, `${ruta}: CSP repetida`);
  assert.equal(h.get("content-security-policy-report-only"), null, `${ruta}: Keycloak no lleva la CSP del sitio`);
}

console.log(informe);
