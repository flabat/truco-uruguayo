// Lo que la mesa muestra de la voz propia, sin React, para probarlo en Node (diseño, sección 5).
import type { MesaVisible } from "../mesa/modelo.ts";
import type { EstadoVoz, Fase } from "./estado.ts";

export interface AsientoDeVoz { asiento: number; nombre: string; enVoz: boolean }

export interface VistaVozPropia {
  /** El botón principal, o null cuando la mesa ya no ofrece la voz y solo queda un aviso. */
  boton: "Hablar con la mesa" | "Salir de la voz" | null;
  nota: string;
  /** Quiénes están en la voz mientras yo no entré. */
  presentes: string;
  /** Con la voz conectada, los demás asientos en la voz, cada uno con «Silenciar para mí». */
  lista: { asiento: number; nombre: string; silenciadoParaMi: boolean }[];
  aviso: string;
}

export const notaDeAlcance = "Te escuchan solo quienes están sentados en esta mesa. No se graba.";
const enLaVoz = (fase: Fase) => fase === "conectando" || fase === "conectada" || fase === "reconectando";

function enumerar(nombres: string[]) {
  return nombres.length < 2 ? nombres.join("") : nombres.slice(0, -1).join(", ") + " y " + nombres[nombres.length - 1];
}

export function vistaDeVozPropia({ disponible, estado, asientos, miAsiento }: {
  disponible: boolean; estado: EstadoVoz; asientos: readonly AsientoDeVoz[]; miAsiento: number | null;
}): VistaVozPropia | null {
  const dentro = enLaVoz(estado.fase);
  if (!disponible && !dentro) {
    return estado.aviso ? { boton: null, nota: "", presentes: "", lista: [], aviso: estado.aviso } : null;
  }
  const otros = asientos.filter(a => a.enVoz && a.asiento !== miAsiento);
  const aviso = estado.aviso || (estado.fase === "conectando" ? "Conectando la voz…" : "");
  if (!dentro) {
    const nombres = enumerar(otros.map(a => a.nombre));
    return { boton: "Hablar con la mesa", nota: notaDeAlcance, presentes: nombres ? `En la voz: ${nombres}.` : "", lista: [], aviso };
  }
  return {
    boton: "Salir de la voz",
    nota: notaDeAlcance,
    presentes: "",
    lista: estado.fase === "conectando" ? []
      : otros.map(a => ({ asiento: a.asiento, nombre: a.nombre, silenciadoParaMi: estado.silenciadosParaMi.includes(a.asiento) })),
    aviso,
  };
}

/** El punto de la pestaña Voz: otro asiento está en la voz y yo no. */
export function avisoDePestanaVoz(asientos: readonly AsientoDeVoz[], miAsiento: number | null, fase: Fase): boolean {
  return fase === "apagada" && asientos.some(a => a.enVoz && a.asiento !== miAsiento);
}

/** Estando en la voz, los rótulos muestran quién habla y quién silenció su micrófono. */
export function conVozPropia(mesa: MesaVisible, estado: EstadoVoz): MesaVisible {
  if (estado.fase !== "conectada" && estado.fase !== "reconectando") return mesa;
  return {
    ...mesa,
    asientos: mesa.asientos.map(a => ({
      ...a,
      hablando: estado.hablando.includes(a.asiento),
      silenciadoEnVoz: estado.seSilenciaron.includes(a.asiento),
    })),
  };
}
