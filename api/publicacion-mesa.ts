const publicaRepartida = `m.publica AND m.cancelada IS NULL AND m.ultimo_hecho_publico IS NOT NULL
  AND m.modo IN ('1v1','2v2')`;
const enSobremesa = `m.fin_publico >= statement_timestamp() - interval '30 minutes'`;

// El enlace sigue disponible durante una pausa y conserva la última posición de una exhibición retirada.
export const disponibleParaMirar = `${publicaRepartida} AND (m.fin_publico IS NULL OR ${enSobremesa})`;

// Discord admite una partida activa del directorio o el chico recién cerrado.
export const disponibleParaVoz = `${publicaRepartida} AND NOT m.exhibicion_retirada
  AND (EXISTS (SELECT 1 FROM juego.mesas_en_juego v WHERE v.id=m.id) OR ${enSobremesa})`;
