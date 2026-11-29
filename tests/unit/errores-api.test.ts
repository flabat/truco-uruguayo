import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { format } from "node:util";
import test from "node:test";
import { responderErrorInesperado } from "../../api/errores.ts";

/** Levanta un servidor que atiende como `api/server.ts`: el manejador falla y el catch general responde. */
async function servidor(manejador: (request: IncomingMessage, response: ServerResponse) => Promise<void>) {
  const registros: unknown[][] = [];
  const server = createServer(async (request, response) => {
    try {
      await manejador(request, response);
    } catch (error) {
      responderErrorInesperado(request, response, error, (...datos) => registros.push(datos));
    }
  });
  await new Promise<void>(listo => server.listen(0, "127.0.0.1", listo));
  const { port } = server.address() as AddressInfo;
  return { registros, url: `http://127.0.0.1:${port}`, cerrar: () => new Promise(listo => server.close(listo)) };
}

test("un error inesperado responde 503 y deja el método, la ruta y el motivo en el registro", async t => {
  const falla = new Error("la base no contestó");
  const api = await servidor(async () => { throw falla; });
  t.after(api.cerrar);

  const respuesta = await fetch(`${api.url}/api/perfil?token=secreto`, {
    method: "POST",
    headers: { Cookie: "sesion=galleta-secreta", Authorization: "Bearer clave-secreta", "Content-Type": "application/json" },
    body: JSON.stringify({ apodo: "cuerpo-secreto" }),
  });

  assert.equal(respuesta.status, 503);
  assert.equal(await respuesta.text(), "El servicio de jugadores no está disponible.");
  assert.equal(api.registros.length, 1);
  const [formato, metodo, ruta, error] = api.registros[0];
  assert.equal(formato, "Error inesperado en %s %s:");
  assert.equal(format(formato, metodo, ruta), "Error inesperado en POST /api/perfil:");
  assert.equal(error, falla);
  const linea = api.registros[0].map(dato => dato instanceof Error ? `${dato.message}\n${dato.stack}` : String(dato)).join(" ");
  for (const secreto of ["secreto", "galleta", "clave", "cuerpo"]) assert.ok(!linea.includes(secreto), `El registro filtró «${secreto}»`);
});

test("si la respuesta ya empezó, corta la conexión en vez de volver a escribir los encabezados", async t => {
  const api = await servidor(async (_request, response) => {
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.write("parcial");
    throw new Error("se cayó a mitad de camino");
  });
  t.after(api.cerrar);

  await assert.rejects(fetch(`${api.url}/api/mis-mesas`).then(respuesta => respuesta.text()));
  assert.equal(api.registros.length, 1);
  assert.deepEqual(api.registros[0].slice(1, 3), ["GET", "/api/mis-mesas"]);
});

test("una ruta con signos de formato se registra tal cual", async t => {
  const api = await servidor(async () => { throw new Error("falla"); });
  t.after(api.cerrar);

  const respuesta = await fetch(`${api.url}/api/%25s%25o`);
  assert.equal(respuesta.status, 503);
  const [formato, metodo, ruta] = api.registros[0];
  assert.equal(format(formato, metodo, ruta), "Error inesperado en GET /api/%25s%25o:");
});
