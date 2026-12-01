/** La API le da a cada asiento la identidad `asiento-<n>` en la sala de LiveKit. */
export function asientoDeIdentidad(identidad: string): number | null {
  const encontrada = /^asiento-(\d)$/.exec(identidad);
  return encontrada ? Number(encontrada[1]) : null;
}
