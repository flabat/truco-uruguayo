const publicaRepartida = `m.publica AND m.cancelada IS NULL AND m.ultimo_hecho_publico IS NOT NULL`;
const enSobremesa = `m.fin_publico >= statement_timestamp() - interval '30 minutes'`;

// El enlace sigue disponible durante una pausa y conserva la última posición de una exhibición retirada.
export const disponibleParaMirar = `${publicaRepartida} AND (m.fin_publico IS NULL OR ${enSobremesa})`;
