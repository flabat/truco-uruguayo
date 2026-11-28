import type { AudioDeMesa } from "../sonido/reproductor.ts";
import type { EventosDeMesa } from "./eventos.ts";

interface ServicioSonido {
  abrirMesa(): AudioDeMesa;
  precargar(asientos: readonly number[]): Promise<void>;
}

const silencioso: AudioDeMesa = {
  reproducirVoz() {}, reproducirEfecto() {}, programarReparto: () => () => {}, cerrar() {},
};
let servicio: ServicioSonido | null = null;
const salas = new WeakMap<EventosDeMesa, AudioDeMesa>();

export function registrarSonido(s: ServicioSonido | null) {
  servicio = s;
}

export function abrirSonido(eventos: EventosDeMesa) {
  const canal = servicio?.abrirMesa() ?? silencioso;
  salas.set(eventos, canal);
  return canal;
}

export function sonidoDelReparto(eventos: EventosDeMesa, salidas: readonly number[]) {
  return (salas.get(eventos) ?? silencioso).programarReparto(salidas);
}

export async function precargarVoces(asientos: readonly number[]) {
  await servicio?.precargar(asientos).catch(() => {});
}
