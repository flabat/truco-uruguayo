import assert from "node:assert/strict";
import { aplicarOnline, iniciarOnline, type AccionOnline, type EstadoOnline } from "@eltruco/motor/mesa-online.ts";

export const repartida = iniciarOnline({
  versionReparto: "online-1", dador: 0, mano: 1, muestra: "oros-01",
  manos: [
    ["espadas-07", "bastos-06", "copas-03"], ["oros-07", "copas-06", "bastos-01"],
    ["bastos-07", "espadas-04", "copas-12"], ["espadas-03", "copas-01", "bastos-04"],
  ],
});

export function tras(estado: EstadoOnline, accion: AccionOnline) {
  const paso = aplicarOnline(estado, accion);
  assert.ok(paso.ok);
  return paso.estado;
}
