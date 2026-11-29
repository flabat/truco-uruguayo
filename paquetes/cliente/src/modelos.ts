// Nombres de los modelos de la computadora (issue #487): «Apodo · código», con el código hecho de la letra
// de la mesa, la generación (el método de entrenamiento) y la revisión. La base nombra los modelos aprendidos
// al activarlos (api/migrations/032-nombres-modelos.sql); acá se nombran los bots escritos a mano.
import type { EdicionModelo } from "./cliente.ts";

export type ClaveModelo = "duel" | "pairs" | "pairs-senas" | "pairs-private-senas" | "pairs-pie" | "triples-pie" | "triples";

// Debe coincidir con juego.letra_modelo en la base.
export const letraDeClave: Readonly<Record<ClaveModelo, string>> = {
  duel: "D", "pairs-pie": "P", "triples-pie": "T", "pairs-private-senas": "PS", pairs: "PN", "pairs-senas": "PP", triples: "TN",
};

export function esClaveModelo(valor: unknown): valor is ClaveModelo {
  return typeof valor === "string" && Object.hasOwn(letraDeClave, valor);
}

export function codigoModelo(clave: ClaveModelo, generacion: number, revision: number): string {
  return `${letraDeClave[clave]}${generacion}.${revision}`;
}

export function nombreModelo(apodo: string, codigo: string): string {
  return `${apodo} · ${codigo}`;
}

export function identificadorCorto(id: string): string {
  if (/^[a-f0-9]{64}$/i.test(id)) return id.slice(0, 8);
  if (id.length > 24) return id.slice(0, 12) + "…" + id.slice(-8);
  return id;
}

// La generación 0 son los bots escritos a mano; la letra sale de la mesa donde juegan.
const apodoClasico = "Clásico";
const bots: Readonly<Record<string, { revision: number; publicado: string | null; mesa: ClaveModelo }>> = {
  "incumbent-online-v1": { revision: 0, publicado: "2026-11-19", mesa: "duel" },
  "pie-clasico-v1": { revision: 0, publicado: null, mesa: "triples-pie" },
  "pie-parejas-v2": { revision: 1, publicado: null, mesa: "pairs-pie" },
  "tercetos-basica-v1": { revision: 0, publicado: "2026-11-19", mesa: "triples" },
};

export function edicionFija(politica: string, clave?: ClaveModelo): EdicionModelo | undefined {
  if (!Object.hasOwn(bots, politica)) return undefined;
  const bot = bots[politica];
  return { nombre: nombreModelo(apodoClasico, codigoModelo(clave ?? bot.mesa, 0, bot.revision)), publicado: bot.publicado };
}

// La clave de una mesa según su formato; las mesas al pie tienen claves propias.
export function claveDeMesa(formato: "duel" | "pairs" | "pairs-senas" | "pairs-private-senas" | "triples", alPie: boolean): ClaveModelo {
  if (!alPie) return formato;
  return formato === "triples" ? "triples-pie" : "pairs-pie";
}

// El modelo de una mesa: su publicación, o el nombre fijo si juega un bot escrito a mano.
export function edicionDeMesa(politica: string, clave: ClaveModelo, nombre: string | null, publicado: string | null): EdicionModelo | undefined {
  return nombre != null ? { nombre, publicado } : edicionFija(politica, clave);
}

// Lo que se lee como modelo de la mesa: su nombre o, si no tiene publicación, el identificador corto.
export function textoModelo(nombre: string | undefined, politica: string | undefined): string {
  return nombre ?? (politica ? identificadorCorto(politica) : "Sin informar");
}
