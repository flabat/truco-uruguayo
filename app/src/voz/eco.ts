// Dónde los cantos y los efectos se callan durante la voz (diseño, sección 6).
// En algunas plataformas la cancelación de eco solo resta el audio que pasa por WebRTC: si el micrófono
// devuelve el canto, el resto de la mesa lo oye dos veces. Lo decidió el responsable: ahí no suenan.

export type PlataformaDeVoz = "ios" | "android" | "chrome" | "safari" | "firefox" | "otra";

/**
 * La tabla sale de la prueba en dispositivos (#512). Mientras una plataforma no esté medida, se calla:
 * oír el canto dos veces molesta a toda la mesa, y los globos siguen mostrando cada canto.
 */
const restaLosSonidos: Readonly<Record<PlataformaDeVoz, boolean>> = {
  ios: false,
  android: false,
  chrome: false,
  safari: false,
  firefox: false,
  otra: false,
};

export function silenciaSonidosEnVoz(plataforma: PlataformaDeVoz): boolean {
  return !restaLosSonidos[plataforma];
}

/** En iOS todos los navegadores usan WebKit, así que cuentan como Safari. */
export function plataformaDeNavegador(agente: string): PlataformaDeVoz {
  if (/iPhone|iPad|iPod/.test(agente)) return "safari";
  if (/Firefox\//.test(agente)) return "firefox";
  if (/Chrome\/|Chromium\/|Edg\//.test(agente)) return "chrome";
  if (/Safari\//.test(agente) && /Version\//.test(agente)) return "safari";
  return "otra";
}
