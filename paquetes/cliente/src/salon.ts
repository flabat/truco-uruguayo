import type { Format } from "@eltruco/motor/contratos.ts";
import type { ConsecuenciaAbandono } from "./abandono.ts";

export interface MesaRetomable {
  id: string;
  modo: "1v1" | "2v2" | "3v3";
  /** Los demás asientos ocupados, en orden de mesa. */
  participantes: string[];
  mano: number | null;
  /** Primero los tantos del equipo propio. */
  puntos: [number, number] | null;
  meta: number;
  teToca: boolean;
  ultimaActividad: string | null;
  /** Una API anterior aún no informa la consecuencia que podría confirmar el jugador. */
  consecuenciaAbandono?: ConsecuenciaAbandono;
}

export interface ResumenMesa {
  id: string;
  modo: "1v1" | "2v2";
  formato: Format;
  origen: "humana" | "exhibicion";
  humanos: number;
  computadoras: number;
  manoNumero: number;
  puntos: [number, number];
  meta: number;
  ultimaActividad: string;
}

export function participantesMesa(mesa: Pick<ResumenMesa, "origen" | "humanos" | "computadoras">) {
  if (mesa.origen === "exhibicion") return "Exhibición · Solo computadoras";
  const personas = mesa.humanos === 1 ? "1 persona" : `${mesa.humanos} personas`;
  const computadoras = mesa.computadoras === 1 ? "1 computadora" : `${mesa.computadoras} computadoras`;
  return `${personas} y ${computadoras}`;
}
