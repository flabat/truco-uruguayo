import type { IncomingMessage, ServerResponse } from "node:http";

type Registrar = (...datos: unknown[]) => void;

/**
 * Registra un error que ningún manejador atendió y responde 503.
 * Solo anota el método, la ruta sin parámetros y el error: nunca cookies, encabezados ni cuerpos.
 */
export function responderErrorInesperado(
  request: IncomingMessage,
  response: ServerResponse,
  error: unknown,
  registrar: Registrar = console.error,
) {
  const ruta = (request.url ?? "").split("?")[0];
  // El formato es fijo: la ruta viene del pedido y no debe interpretarse como formato de console.error.
  registrar("Error inesperado en %s %s:", request.method ?? "?", ruta, error);
  if (response.headersSent) response.destroy();
  else response.writeHead(503).end("El servicio de jugadores no está disponible.");
}
