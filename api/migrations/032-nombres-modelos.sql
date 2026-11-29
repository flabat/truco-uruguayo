-- Nombres de los modelos por generación (issue #487).
LOCK TABLE juego.activaciones IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE juego.generaciones_modelo (
  numero integer PRIMARY KEY CHECK (numero >= 0),
  apodo text NOT NULL UNIQUE CHECK (apodo <> '')
);
-- La generación 0 son los bots escritos a mano (paquetes/cliente/src/modelos.ts): ningún tipo de artefacto la usa.
CREATE TABLE juego.tipos_modelo (
  tipo text PRIMARY KEY,
  generacion integer NOT NULL CHECK (generacion > 0) REFERENCES juego.generaciones_modelo
);
INSERT INTO juego.generaciones_modelo VALUES (0, 'Clásico'), (1, 'Ceibo'), (2, 'Coronilla'), (3, 'Ibirapitá');
INSERT INTO juego.tipos_modelo VALUES
  ('truco-residual-selfplay-v1', 1),
  ('truco-residual-duel-card-odds-v1', 2),
  ('truco-residual-duel-odds-interactions-v1', 2),
  ('truco-regularized-v1', 3);

CREATE FUNCTION juego.letra_modelo(clave text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE clave WHEN 'duel' THEN 'D' WHEN 'pairs-pie' THEN 'P' WHEN 'triples-pie' THEN 'T'
    WHEN 'pairs-private-senas' THEN 'PS' WHEN 'pairs' THEN 'PN' WHEN 'pairs-senas' THEN 'PP' WHEN 'triples' THEN 'TN' END
$$;

ALTER TABLE juego.publicaciones_modelo
  ADD COLUMN generacion integer REFERENCES juego.generaciones_modelo,
  ADD COLUMN revision integer CHECK (revision >= 0),
  ADD CHECK ((generacion IS NULL) = (revision IS NULL)),
  ADD UNIQUE (formato, generacion, revision);

-- Ceibo se reconoce por su pin aunque falte el artefacto (bases de prueba y local).
WITH tipadas AS (
  SELECT p.pin, p.formato, p.edicion,
         CASE WHEN p.pin IN ('d2146e8dd1b79dd3ca50c38029b0f35f7377a0c627d4b3078a1475d2f9043ac3',
                             '6167e85c55fad708de425839d3ff51ca05eb7af5c5f9ae94252bb5513071d2e2',
                             'd2b2293d4d8c9ee4f067ee74c1d6d5983eb5c8ad3a4ebce57bbdb561f946b78b')
              THEN 1 ELSE t.generacion END AS generacion
    FROM juego.publicaciones_modelo p
    LEFT JOIN juego.artefactos a ON a.pin = p.pin
    LEFT JOIN juego.tipos_modelo t ON t.tipo = coalesce(a.contenido->>'kind', a.contenido->>'schema')
   WHERE p.formato IS NOT NULL
), numeradas AS (
  SELECT pin, generacion, row_number() OVER (PARTITION BY formato, generacion ORDER BY edicion) - 1 AS revision
    FROM tipadas WHERE generacion IS NOT NULL
)
UPDATE juego.publicaciones_modelo p
   SET generacion = n.generacion, revision = n.revision,
       nombre = g.apodo || ' · ' || juego.letra_modelo(p.formato) || n.generacion || '.' || n.revision
  FROM numeradas n JOIN juego.generaciones_modelo g ON g.numero = n.generacion
 WHERE p.pin = n.pin;

CREATE OR REPLACE FUNCTION juego.registrar_publicacion_modelo() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tipo_artefacto text;
  numero_generacion integer;
  apodo_generacion text;
  proxima_edicion integer;
  proxima_revision integer;
BEGIN
  IF EXISTS (SELECT FROM juego.publicaciones_modelo WHERE pin = NEW.pin) THEN
    RETURN NULL;
  END IF;
  -- El tipo es el kind del artefacto; los de duelo anteriores no tienen kind y se reconocen por su esquema.
  SELECT coalesce(a.contenido->>'kind', a.contenido->>'schema') INTO tipo_artefacto FROM juego.artefactos a WHERE a.pin = NEW.pin;
  SELECT g.numero, g.apodo INTO numero_generacion, apodo_generacion
    FROM juego.tipos_modelo t JOIN juego.generaciones_modelo g ON g.numero = t.generacion
   WHERE t.tipo = tipo_artefacto;
  IF numero_generacion IS NULL THEN
    RAISE EXCEPTION 'El tipo «%» no tiene generación. Registralo con: node policyctl.ts generacion <apodo> %',
      coalesce(tipo_artefacto, 'sin tipo'), coalesce(tipo_artefacto, '<tipo>');
  END IF;
  -- La fila única de activaciones por formato está bloqueada hasta el commit.
  SELECT coalesce(max(edicion), 0) + 1 INTO proxima_edicion
    FROM juego.publicaciones_modelo WHERE formato = NEW.formato;
  SELECT coalesce(max(revision) + 1, 0) INTO proxima_revision
    FROM juego.publicaciones_modelo WHERE formato = NEW.formato AND generacion = numero_generacion;
  INSERT INTO juego.publicaciones_modelo (pin, formato, edicion, nombre, publicada_el, generacion, revision)
    VALUES (NEW.pin, NEW.formato, proxima_edicion,
            apodo_generacion || ' · ' || juego.letra_modelo(NEW.formato) || numero_generacion || '.' || proxima_revision,
            (clock_timestamp() AT TIME ZONE 'America/Montevideo')::date, numero_generacion, proxima_revision)
    ON CONFLICT (pin) DO NOTHING;
  RETURN NULL;
END;
$$;
