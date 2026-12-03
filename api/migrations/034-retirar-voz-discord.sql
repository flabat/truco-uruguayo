-- La voz propia reemplazó a los canales de Discord (#558). Los vínculos que queden
-- caducaban en un día; el bot ya no corre para limpiarlos, así que se borran con la tabla.
DROP TRIGGER IF EXISTS actividad_voz_turno ON juego.eventos_chico;
DROP TRIGGER IF EXISTS actividad_voz_asiento ON juego.asientos;
DROP FUNCTION IF EXISTS juego.actividad_voz();
DROP TABLE IF EXISTS juego.voz_pausas;
DROP TABLE IF EXISTS juego.voz_discord;
