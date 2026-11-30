/**
 * Fin de la sobremesa de voz: 30 minutos después del cierre del chico, medidos desde la fecha del cierre.
 * Fragmento SQL con la mesa en $1; vale NULL mientras el chico no cerró. Lo usan la voz por Discord y la propia.
 */
export const finDeSobremesa = `(SELECT (evento->>'fecha')::timestamptz + interval '30 minutes'
  FROM juego.eventos_chico WHERE mesa=$1 AND evento->>'tipo'='cierre')`;
