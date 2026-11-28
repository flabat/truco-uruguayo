import type { EdicionModelo } from "@eltruco/cliente/cliente.ts";
import { edicionFija, esClaveModelo, identificadorCorto } from "@eltruco/cliente/modelos.ts";
export type { EdicionModelo };

// Los modelos aprendidos los nombra la base al activarlos; acá quedan Ceibo, por si falta su publicación,
// y la práctica local del sitio. Los bots escritos a mano se nombran en @eltruco/cliente/modelos.ts.
const ediciones = new Map<string, EdicionModelo>([
  ["d2146e8dd1b79dd3ca50c38029b0f35f7377a0c627d4b3078a1475d2f9043ac3", { nombre: "Ceibo · D1.0", publicado: "2026-11-20" }],
  ["6167e85c55fad708de425839d3ff51ca05eb7af5c5f9ae94252bb5513071d2e2", { nombre: "Ceibo · PN1.0", publicado: "2026-11-20" }],
  ["d2b2293d4d8c9ee4f067ee74c1d6d5983eb5c8ad3a4ebce57bbdb561f946b78b", { nombre: "Ceibo · PS1.0", publicado: "2026-11-20" }],
  ["bot-v1", { nombre: "Práctica v1", publicado: "2026-11-18" }],
]);

const nombresPorFormato = new Map([
  ["duel", "Modelo de duelo"],
  ["pairs", "Modelo de parejas"],
  ["pairs-private-senas", "Modelo de parejas con señas"],
  ["pairs-senas", "Modelo de parejas con señas"],
  ["triples", "Modelo de tercetos"],
]);

export function edicionModelo(id: string, formato?: string): EdicionModelo {
  const conocida = ediciones.get(id) ?? edicionFija(id, esClaveModelo(formato) ? formato : undefined);
  if (conocida) return conocida;
  const nombre = nombresPorFormato.get(formato ?? "") ?? "Modelo de mesa";
  return { nombre: `${nombre} · ${identificadorCorto(id)}`, publicado: null };
}

const fechaPublicacion = new Intl.DateTimeFormat("es-UY", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});

export function fechaModelo(iso: string): string {
  return fechaPublicacion.format(new Date(iso)).replace(".", "");
}
