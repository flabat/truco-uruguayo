import type { MesaRetomable } from "@eltruco/cliente/salon.ts";

const capacidad = { "1v1": 2, "2v2": 4, "3v3": 6 };
export const limiteResumen = 3;

export function estadoDeMiMesa({ mano, participantes, modo }: MesaRetomable) {
  if (mano !== null) return "Mano " + mano;
  return participantes.length + 1 === capacidad[modo] ? "Lista para jugar" : "Esperando jugadores";
}

export function misMesasVisibles(mesas: readonly MesaRetomable[], mostrarTodas: boolean) {
  const ordenadas = [...mesas].sort((a, b) => {
    if (a.teToca !== b.teToca) return a.teToca ? -1 : 1;
    if (a.ultimaActividad === b.ultimaActividad) return 0;
    if (a.ultimaActividad === null) return 1;
    if (b.ultimaActividad === null) return -1;
    return Date.parse(b.ultimaActividad) - Date.parse(a.ultimaActividad);
  });
  return mostrarTodas ? ordenadas : ordenadas.slice(0, limiteResumen);
}
