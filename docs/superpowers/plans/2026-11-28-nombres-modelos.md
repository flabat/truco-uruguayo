# Nombres de los modelos · Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que cada modelo se muestre como «Apodo · código» («Ibirapitá · D3.0») con un identificador de 8 caracteres, asignado solo a partir del tipo de artefacto.

**Architecture:** Una migración guarda generación y revisión en `juego.publicaciones_modelo` y reemplaza el disparador que nombra las publicaciones; los tipos sin generación no se pueden activar. `policyctl` suma el comando `generacion`. El código compartido de `paquetes/cliente` da las letras, el identificador corto y los nombres de los bots escritos a mano, que la API, la app y el sitio usan.

**Tech Stack:** PostgreSQL (plpgsql), Node 24 con TypeScript sin compilar, React Native (Expo) y Astro.

**Spec:** `docs/superpowers/specs/2026-11-28-nombres-modelos-design.md`

## Global Constraints

- Separador del nombre: ` · ` (espacio, punto medio U+00B7, espacio). Código: letra + generación + `.` + revisión, sin espacios (`PS1.1`).
- Letras: `duel` D, `pairs-pie` P, `triples-pie` T, `pairs-private-senas` PS, `pairs` PN, `pairs-senas` PP, `triples` TN.
- Generaciones: 0 «Clásico», 1 «Ceibo» (`truco-residual-selfplay-v1`), 2 «Coronilla» (`truco-residual-duel-odds-interactions-v1`, `truco-residual-duel-card-odds-v1`), 3 «Ibirapitá» (`truco-regularized-v1`).
- Pines de Ceibo: duelo `d2146e8dd1b79dd3ca50c38029b0f35f7377a0c627d4b3078a1475d2f9043ac3`, parejas `6167e85c55fad708de425839d3ff51ca05eb7af5c5f9ae94252bb5513071d2e2`, parejas con señas `d2b2293d4d8c9ee4f067ee74c1d6d5983eb5c8ad3a4ebce57bbdb561f946b78b`.
- `edicionModelo` sigue siendo `{ nombre, publicado }`. `register`, `activate` y `rollback` de `policyctl` no cambian su salida.
- La migración es `api/migrations/032-nombres-modelos.sql`. Si otra rama integra antes una `032`, esta pasa al siguiente número libre.
- Textos, commits y PR en español rioplatense; cada commit termina con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- Reactivar un pin ya publicado (volver a Duelo 2) conserva su nombre y su fecha: `verificar-mesas.mjs` ya reactiva y compara; `verificar-migracion-nombres.mjs` lo repite con un nombre migrado.
- Una base sin los artefactos de Ceibo (las de prueba y la local) migra sin error y Ceibo queda «Ceibo · D1.0»: lo cubre `verificar-migracion-salon.mjs`.
- Las pruebas de la pila que activan artefactos sin `kind` conocido (`verificar-exhibiciones.mjs`, los actores de ensayo de `verificar-stack.sh`) dejarían de poder activar: se adaptan en la Task 2.
- El mapa de letras existe en SQL y en TypeScript: `verificar-mesas.mjs` comprueba que coinciden.
- La migración corre sola en el VPS al desplegar `main`; si falla, la API no arranca. La Task 4 la ensaya contra la base del VPS dentro de una transacción con `ROLLBACK` antes de integrar.

---

### Task 1: Código compartido y sitio

**Files:**
- Create: `paquetes/cliente/src/modelos.ts`
- Modify: `src/lib/modelos.ts`, `src/components/FichaModelo.tsx`, `app/src/mesa/vistas/HojaMas.tsx:99`
- Test: `tests/unit/cliente-modelos.test.ts` (nuevo), `tests/unit/modelos.test.ts`

**Interfaces:**
- Produces (en `paquetes/cliente/src/modelos.ts`):
  - `type ClaveModelo = "duel" | "pairs" | "pairs-senas" | "pairs-private-senas" | "pairs-pie" | "triples-pie" | "triples"`
  - `letraDeClave: Readonly<Record<ClaveModelo, string>>`
  - `codigoModelo(clave: ClaveModelo, generacion: number, revision: number): string`
  - `nombreModelo(apodo: string, codigo: string): string`
  - `identificadorCorto(id: string): string`
  - `edicionFija(politica: string, clave?: ClaveModelo): EdicionModelo | undefined` — sin `clave`, usa la mesa habitual del bot.
  - `esClaveModelo(valor: unknown): valor is ClaveModelo`

- [ ] **Step 1: Escribir `tests/unit/cliente-modelos.test.ts`**

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { codigoModelo, edicionFija, identificadorCorto, letraDeClave, nombreModelo } from "../../paquetes/cliente/src/modelos.ts";

test("el código junta la letra de la mesa, la generación y la revisión", () => {
  assert.equal(codigoModelo("duel", 3, 0), "D3.0");
  assert.equal(codigoModelo("pairs-private-senas", 1, 1), "PS1.1");
  assert.equal(nombreModelo("Ibirapitá", "D3.0"), "Ibirapitá · D3.0");
  assert.deepEqual(letraDeClave, { duel: "D", "pairs-pie": "P", "triples-pie": "T", "pairs-private-senas": "PS",
    pairs: "PN", "pairs-senas": "PP", triples: "TN" });
});

test("el identificador corto deja 8 caracteres de un pin", () => {
  assert.equal(identificadorCorto("5ddfce0cc19f1dafca5da1770be32c4cff95542c235fba952018a7e9413ccc96"), "5ddfce0c");
  assert.equal(identificadorCorto("bot-v1"), "bot-v1");
  assert.equal(identificadorCorto("experimental-con-un-nombre-largo"), "experimental…re-largo");
});

test("los bots escritos a mano son la generación Clásico según la mesa", () => {
  assert.deepEqual(edicionFija("incumbent-online-v1", "duel"), { nombre: "Clásico · D0.0", publicado: "2026-11-19" });
  assert.deepEqual(edicionFija("incumbent-online-v1", "pairs-private-senas"), { nombre: "Clásico · PS0.0", publicado: "2026-11-19" });
  assert.deepEqual(edicionFija("pie-clasico-v1", "triples-pie"), { nombre: "Clásico · T0.0", publicado: null });
  assert.deepEqual(edicionFija("pie-clasico-v1", "pairs-pie"), { nombre: "Clásico · P0.0", publicado: null });
  assert.deepEqual(edicionFija("pie-parejas-v2", "pairs-pie"), { nombre: "Clásico · P0.1", publicado: null });
  assert.deepEqual(edicionFija("tercetos-basica-v1", "triples"), { nombre: "Clásico · TN0.0", publicado: "2026-11-19" });
  assert.deepEqual(edicionFija("incumbent-online-v1"), { nombre: "Clásico · D0.0", publicado: "2026-11-19" });
  assert.equal(edicionFija("bot-v1", "duel"), undefined);
  assert.equal(edicionFija("5ddfce0cc19f1dafca5da1770be32c4cff95542c235fba952018a7e9413ccc96", "duel"), undefined);
});
```

- [ ] **Step 2: Correrla y ver que falla**

Run: `node --test tests/unit/cliente-modelos.test.ts`
Expected: FAIL, no encuentra `paquetes/cliente/src/modelos.ts`.

- [ ] **Step 3: Implementar `paquetes/cliente/src/modelos.ts`**

`EdicionModelo` viene de `./cliente.ts`. Los bots: `incumbent-online-v1` (revisión 0, `2026-11-19`, mesa habitual `duel`), `pie-clasico-v1` (0, sin fecha, `triples-pie`), `pie-parejas-v2` (1, sin fecha, `pairs-pie`), `tercetos-basica-v1` (0, `2026-11-19`, `triples`). El apodo de la generación 0 es «Clásico». `identificadorCorto`: un pin de 64 hexadecimales da sus 8 primeros; un id de más de 24 caracteres, 12 primeros + `…` + 8 últimos; el resto queda igual.

- [ ] **Step 4: Correrla y ver que pasa**

Run: `node --test tests/unit/cliente-modelos.test.ts`
Expected: PASS.

- [ ] **Step 5: Actualizar `tests/unit/modelos.test.ts`**

- Casos conocidos: los tres pines de Ceibo dan «Ceibo · D1.0», «Ceibo · PN1.0» y «Ceibo · PS1.0» con `2026-11-20`; `incumbent-online-v1` da «Clásico · D0.0» y `tercetos-basica-v1` «Clásico · TN0.0», los dos con `2026-11-19`; `bot-v1` sigue «Práctica v1» con `2026-11-18`.
- `edicionModelo("incumbent-online-v1", "pairs-private-senas")` da «Clásico · PS0.0».
- Sin catalogar: `edicionModelo(otraHuella, "duel")` da `"Modelo de duelo · d2146e8d"`; `edicionModelo("d2146e8dd1b7")` y `"experimental-v3"` quedan como hoy.

- [ ] **Step 6: Correrla y ver que falla**

Run: `node --test tests/unit/modelos.test.ts`
Expected: FAIL en los nombres de Ceibo y de los bots.

- [ ] **Step 7: Actualizar `src/lib/modelos.ts`, `FichaModelo` y la hoja «Más»**

- `src/lib/modelos.ts`: el mapa fijo queda con los tres pines de Ceibo (nombres nuevos) y `bot-v1`. `edicionModelo(id, formato?)` prueba el mapa, después `edicionFija(id, esClaveModelo(formato) ? formato : undefined)`, y si no, el nombre genérico con `identificadorCorto(id)`.
- `FichaModelo`: el identificador muestra `identificadorCorto(id)`.
- `HojaMas.tsx`: la línea del identificador muestra `identificadorCorto(politica)` (import de `@eltruco/cliente/modelos.ts`).

- [ ] **Step 8: Correr las pruebas y el chequeo rápido**

Run: `node --test tests/unit/cliente-modelos.test.ts tests/unit/modelos.test.ts && npm run check:rapido`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add paquetes/cliente/src/modelos.ts src/lib/modelos.ts src/components/FichaModelo.tsx app/src/mesa/vistas/HojaMas.tsx tests/unit/cliente-modelos.test.ts tests/unit/modelos.test.ts
git commit -m "Mostrar los modelos con apodo, código e identificador corto"
```

### Task 2: Base de datos y `policyctl`

**Files:**
- Create: `api/migrations/032-nombres-modelos.sql`, `scripts/verificar-migracion-nombres.mjs`
- Modify: `api/policyctl.ts`, `scripts/verificar-mesas.mjs:51-112`, `scripts/verificar-migracion-salon.mjs:35-55`, `scripts/verificar-exhibiciones.mjs:140`, `scripts/verificar-stack.sh:86-111`

**Interfaces:**
- Consumes: `letraDeClave` de la Task 1 (en `verificar-mesas.mjs`).
- Produces: tablas `juego.generaciones_modelo (numero, apodo)` y `juego.tipos_modelo (tipo, generacion)`; columnas `generacion` y `revision` en `juego.publicaciones_modelo`; función SQL `juego.letra_modelo(clave text) RETURNS text`; comando `node policyctl.ts generacion <apodo> <tipo>`.

- [ ] **Step 1: Escribir `scripts/verificar-migracion-nombres.mjs`**

Sigue el patrón de `verificar-migracion-salon.mjs`: base nueva, aplica a mano las migraciones con nombre `< "032"`, inserta datos como los del VPS, corre `migrate(pool)` dos veces y borra la base al final. Datos, además de las tres filas de Ceibo que siembra la `016` sin artefacto:

| Pin | Formato | Edición | Nombre previo | `kind` del artefacto |
| --- | --- | --- | --- | --- |
| `"2".repeat(64)` | duel | 2 | Duelo 2 | `truco-residual-duel-odds-interactions-v1` |
| `"3".repeat(64)` | duel | 3 | Duelo 3 | `truco-regularized-v1` |
| `"4".repeat(64)` | pairs | 2 | Parejas 2 | `truco-residual-selfplay-v1` |
| `"5".repeat(64)` | pairs-private-senas | 2 | Parejas con señas 2 | `truco-residual-selfplay-v1` |
| `"6".repeat(64)` | pairs-pie | 1 | Parejas al pie 1 | `truco-regularized-v1` |
| `"7".repeat(64)` | triples-pie | 1 | Tercetos al pie 1 | `truco-regularized-v1` |
| `"8".repeat(64)` | pairs-senas | 1 | Parejas con señas públicas 1 | `experimental` |

Las publicaciones se insertan directo, sin pasar por `activaciones`. Comprobaciones después de migrar:
- Nombres: Ceibo · D1.0, Coronilla · D2.0, Ibirapitá · D3.0, Ceibo · PN1.0, Ceibo · PN1.1, Ceibo · PS1.0, Ceibo · PS1.1, Ibirapitá · P3.0, Ibirapitá · T3.0; la de `"8"` conserva su nombre y queda con `generacion` nula.
- Las fechas no cambian.
- Activar en `duel` un artefacto nuevo de `truco-regularized-v1` publica «Ibirapitá · D3.1».
- Activar en `duel` un artefacto de `kind` desconocido rechaza con `/no tiene generación/` y no deja activación ni publicación nuevas.
- Reactivar `"2".repeat(64)` deja «Coronilla · D2.0» y su fecha.

Sumarla a `verificar-stack.sh` justo después de `verificar-migracion-salon.mjs`.

- [ ] **Step 2: Adaptar las pruebas existentes de la pila**

- `verificar-migracion-salon.mjs`: el artefacto de `soloEnEnsayo` lleva `{"kind":"truco-residual-selfplay-v1"}` y su publicación se llama «Ceibo · PN1.1»; la de Ceibo, `{ nombre: "Ceibo · PN1.0", fecha: "2026-11-20" }`.
- `verificar-exhibiciones.mjs`: el artefacto de prueba lleva `{"kind":"truco-regularized-v1"}`.
- `verificar-mesas.mjs`, en `verificarPublicaciones`:
  - Antes de la primera activación, `policyctl activate duel <primero>` falla con `/no tiene generación/`.
  - `policyctl generacion Prueba v1-anchored-score-bands-v1` lo habilita; el número sale de `SELECT numero FROM juego.generaciones_modelo WHERE apodo='Prueba'`.
  - Los nombres esperados pasan de «Duelo 2» y «Duelo 3» a `Prueba · D${n}.0` y `Prueba · D${n}.1`.
  - Para cada clave de `letraDeClave`, `SELECT juego.letra_modelo($1)` devuelve la misma letra.
- `verificar-stack.sh`, en los dos bucles que registran actores de ensayo: guardar el artefacto en una variable, leer su `kind` y, si `sql "SELECT 1 FROM juego.tipos_modelo WHERE tipo='…'"` no devuelve nada, correr `policyctl.ts generacion Prueba "$tipo"` antes de `register` y `activate`.

- [ ] **Step 3: Escribir `api/migrations/032-nombres-modelos.sql`**

```sql
-- Nombres de los modelos por generación (issue #487).
LOCK TABLE juego.activaciones IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE juego.generaciones_modelo (
  numero integer PRIMARY KEY CHECK (numero >= 0),
  apodo text NOT NULL UNIQUE CHECK (apodo <> '')
);
CREATE TABLE juego.tipos_modelo (
  tipo text PRIMARY KEY,
  generacion integer NOT NULL REFERENCES juego.generaciones_modelo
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
    LEFT JOIN juego.tipos_modelo t ON t.tipo = a.contenido->>'kind'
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
  SELECT a.contenido->>'kind' INTO tipo_artefacto FROM juego.artefactos a WHERE a.pin = NEW.pin;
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
```

- [ ] **Step 4: Sumar `generacion` a `api/policyctl.ts`**

`node policyctl.ts generacion <apodo> <tipo>`, en una transacción: busca el apodo; si no existe, crea `max(numero) + 1` con ese apodo; inserta `(tipo, generacion)` con `ON CONFLICT (tipo) DO NOTHING` y relee: si el tipo quedó en otra generación, falla con un mensaje que nombra el apodo de esa generación. Imprime `<apodo> = generación <n>`. La validación del formato pasa a hacerse solo para `register`, `activate` y `rollback`.

- [ ] **Step 5: Correr la pila completa**

Run: `npm run check:stack` (tarda; en segundo plano)
Expected: PASS, con la línea nueva de `verificar-migracion-nombres.mjs` y la de `verificar-mesas.mjs`.

- [ ] **Step 6: Commit**

```bash
git add api/migrations/032-nombres-modelos.sql api/policyctl.ts scripts/verificar-migracion-nombres.mjs scripts/verificar-mesas.mjs scripts/verificar-migracion-salon.mjs scripts/verificar-exhibiciones.mjs scripts/verificar-stack.sh
git commit -m "Nombrar las publicaciones de modelos por generación y exigir apodo a los métodos nuevos"
```

### Task 3: Nombres de los bots escritos a mano en la API

**Files:**
- Modify: `api/mesas.ts` (junto a `formatoMesa`, y `leerMesa`), `api/salon.ts:143`, `scripts/verificar-salon.mjs:104-108`

**Interfaces:**
- Consumes: `edicionFija`, `ClaveModelo` de la Task 1.
- Produces (en `api/mesas.ts`):
  - `claveMesa(modo: Modo, versionSenas: string | null): ClaveModelo` — al pie: `pairs-pie` o `triples-pie`; si no, `formatoMesa(modo, versionSenas)`.
  - `edicionDeMesa(politica: string, modo: Modo, versionSenas: string | null, nombre: string | null, fecha: string | null): EdicionModelo | undefined` — la publicación si hay nombre; si no, `edicionFija(politica, claveMesa(modo, versionSenas))`.

- [ ] **Step 1: Cambiar la expectativa de `verificar-salon.mjs`**

En la mesa de parejas con señas que juega `incumbent-online-v1` (línea ~107), en lugar de `!("edicionModelo" in vista.datos)`:

```js
assert.deepEqual(vista.datos.edicionModelo, { nombre: "Clásico · PS0.0", publicado: "2026-11-19" });
```

La exhibición con un pin sin publicación (`sinEdicion`) sigue sin `edicionModelo`.

- [ ] **Step 2: Implementar `claveMesa` y `edicionDeMesa` y usarlas en `leerMesa` y en el detalle del salón**

- [ ] **Step 3: Correr la pila completa y el chequeo rápido**

Run: `npm run check:rapido && npm run check:stack`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add api/mesas.ts api/salon.ts scripts/verificar-salon.mjs
git commit -m "Nombrar en la API las mesas que juegan bots escritos a mano"
```

### Task 4: Documentación, ensayo en el VPS y PR

**Files:**
- Modify: `api/README-politicas.md:27-31`, `docs/investigacion/computadoras-regularizadas/README.md` (sección «Para llevarlo a la app»)

- [ ] **Step 1: Documentar**

- `api/README-politicas.md`: reemplazar el párrafo del nombre por edición con el esquema (apodo, letra, generación, revisión), la tabla de generaciones, el comando `generacion` y qué pasa al activar un tipo sin generación. Los bots escritos a mano son la generación «Clásico».
- Informe del #461: una nota bajo la tabla de activaciones con los nombres nuevos (Ibirapitá · D3.0, Ibirapitá · P3.0, Ibirapitá · T3.0, Coronilla · D2.0) y el enlace a #487.

- [ ] **Step 2: Ensayar la migración contra la base del VPS sin cambiarla**

Run, desde el worktree:

```bash
{ echo "BEGIN;"; cat api/migrations/032-nombres-modelos.sql; echo "SELECT formato, nombre, generacion, revision FROM juego.publicaciones_modelo ORDER BY formato, edicion; ROLLBACK;"; } \
  | ssh truco-vps "sudo docker exec -i truco-produccion-db-1 psql -X -v ON_ERROR_STOP=1 -U truco -d truco"
```

Expected: la tabla de nombres del diseño y `ROLLBACK` al final.

- [ ] **Step 3: Chequeo rápido, commit, push y PR**

Run: `npm run check:rapido`
Expected: PASS.

```bash
git add api/README-politicas.md docs/investigacion/computadoras-regularizadas/README.md
git commit -m "Documentar los nombres de los modelos por generación"
git push -u origin codex/issue-487
```

Abrir el PR («Closes #487») con el resumen, la tabla de nombres, la salida del ensayo en el VPS y las comprobaciones. Correr `python3 infra/ci/verificar_pr.py <PR>` desde el checkout de `main` cuando pase **Verificar el sitio** y registrar la corrida, la cabeza, la base y el commit probado. Integrar solo con la aprobación del dueño del proyecto; después, comprobar en el VPS que `juego.publicaciones_modelo` tiene los nombres nuevos.
