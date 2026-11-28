-- La 013 dejó que PostgreSQL eligiera el nombre de sus CHECK. Sólo se reemplaza
-- el de publicación; el del cupo también comprueba version_senas y sigue vigente.
DO $$
DECLARE
  anterior name;
BEGIN
  SELECT c.conname INTO STRICT anterior
  FROM pg_constraint c
  WHERE c.conrelid = 'juego.mesas'::regclass AND c.contype = 'c'
    AND ARRAY(
      SELECT a.attname::text FROM pg_attribute a
      WHERE a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
      ORDER BY a.attname
    ) = ARRAY['cupo_exhibicion', 'modo', 'publica', 'solo_computadoras'];
  EXECUTE format('ALTER TABLE juego.mesas DROP CONSTRAINT %I', anterior);
END;
$$;

ALTER TABLE juego.mesas ADD CONSTRAINT mesas_publicacion_check
  CHECK (NOT publica OR NOT solo_computadoras OR cupo_exhibicion IS NOT NULL);
