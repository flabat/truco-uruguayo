import type { ResumenMesa } from "@eltruco/cliente/salon.ts";

/** Un directorio recibido puede vencer mientras la siguiente consulta todavía está en vuelo. */
export function directorioVigente<T extends Pick<ResumenMesa, "ultimaActividad" | "origen">>(mesas: T[], ahora: number) {
  let proximoVencimiento = Infinity;
  const vigentes = mesas.filter(mesa => {
    const ventana = mesa.origen === "exhibicion" ? 60_000 : 5 * 60_000;
    const vence = Date.parse(mesa.ultimaActividad) + ventana;
    if (!(vence >= ahora)) return false;
    proximoVencimiento = Math.min(proximoVencimiento, vence + 1);
    return true;
  });
  return { vigentes, proximoVencimiento };
}
