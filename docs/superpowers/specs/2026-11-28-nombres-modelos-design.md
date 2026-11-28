# Nombres de los modelos (issue #487)

## Intención

Hoy un mismo modelo tiene tres nombres. Uno es el de la corrida de entrenamiento («Duelo C, iteración 4300»), que solo aparece en los informes. Otro es el que le pone PostgreSQL al activarlo por primera vez («Duelo 3»), con un contador por clave de activación: las claves al pie arrancaron de nuevo en 1 y las primeras ediciones se llamaron a mano «Ceibo». El tercero es el pin, un SHA-256 de 64 caracteres que la hoja «Más» de la app muestra entero. Los bots escritos a mano tienen otros nombres más («Clásico v1», «Parejas con señas al pie 2») y en la app aparecen con su identificador crudo (`incumbent-online-v1`).

Queremos un nombre que entienda quien juega y que sirva igual al dueño del proyecto para seguir activaciones e informes.

## Objetivos

- Quien juega ve el apodo de la generación y un código corto, por ejemplo «Ibirapitá · D3.0», con un identificador de 8 caracteres debajo.
- La generación es el método de entrenamiento, común a todas las mesas. Sale sola del `kind` del artefacto.
- El segundo número cuenta los reentrenamientos del mismo método en la misma mesa.
- Un modelo de un método nuevo no se puede activar sin apodo.
- Los modelos ya publicados en el VPS pasan a los nombres nuevos.
- Los bots escritos a mano también se muestran con apodo y código.

## Lo que no se busca

- Cambiar los pines ni cómo se registran, activan o revierten los modelos.
- Cambiar la forma de `edicionModelo` en la API (`{ nombre, publicado }`).
- Renombrar las corridas de entrenamiento ni reescribir el informe del #461; alcanza con una nota con los nombres nuevos.
- Darle código al bot de práctica local del sitio (`bot-v1`, «Práctica v1»): no juega en mesas.

## Lo que no puede pasar

- Que dos modelos publicados de la misma clave compartan código.
- Que una reactivación (por ejemplo, volver a Duelo 2) cambie el nombre o la fecha de una publicación existente.
- Que la migración rompa una base sin los artefactos de Ceibo, como la de las pruebas.
- Que una activación quede con un nombre a medias si falla la asignación.

## Enfoques considerados

- **A. Mesa y versión** («Duelo 3.0»). Automático y sin palabras nuevas, pero sin personalidad para quien juega.
- **B. Apodo de generación y código** («Ibirapitá · D3.0»). Elegido por el dueño del proyecto. Sigue la línea de Ceibo y separa el método de la mesa. A cambio, cada método nuevo necesita un apodo.

Para guardar la generación se consideraron:

- **Calcularla en la API al leer.** Evita la migración, pero el nombre de una publicación podría cambiar si cambia el mapa de tipos.
- **Guardarla en la publicación al activar (elegido).** El disparador que ya nombra las publicaciones fija la generación y el código una vez, igual que hoy fija el número de edición y la fecha.

## Diseño

### Códigos

| Clave de activación o mesa | Letra |
| --- | --- |
| `duel` | D |
| `pairs-pie` (parejas al pie) | P |
| `triples-pie` (tercetos al pie) | T |
| `pairs-private-senas` (señas privadas) | PS |
| `pairs` (sin señas) | PN |
| `pairs-senas` (señas públicas) | PP |
| tercetos sin pie (solo bots escritos a mano) | TN |

Código: letra, generación, punto, revisión (`D3.0`). Nombre: apodo, ` · `, código.

| Generación | Apodo | Tipos (`kind`) |
| --- | --- | --- |
| 0 | Clásico | bots escritos a mano (sin artefacto) |
| 1 | Ceibo | `truco-residual-selfplay-v1` |
| 2 | Coronilla | `truco-residual-duel-odds-interactions-v1` |
| 3 | Ibirapitá | `truco-regularized-v1` |

### Datos (migración `032`)

- `juego.generaciones_modelo (numero, apodo)` y `juego.tipos_modelo (tipo, generacion)`, con las filas de arriba.
- `juego.publicaciones_modelo` suma `generacion` y `revision`, las dos nulas o las dos presentes, únicas por `(formato, generacion, revision)`. `edicion` queda como contador interno.
- La migración reasigna las publicaciones con formato: generación por el `kind` de su artefacto (las tres de Ceibo por su pin aunque falte el artefacto), revisión por orden de edición dentro de `(formato, generacion)` desde 0, y el nombre nuevo. Las que no tienen tipo conocido quedan como están. En el VPS:

| Hoy | Nuevo |
| --- | --- |
| Ceibo Duelo | Ceibo · D1.0 |
| Duelo 2 | Coronilla · D2.0 |
| Duelo 3 | Ibirapitá · D3.0 |
| Ceibo Parejas | Ceibo · PN1.0 |
| Parejas 2 | Ceibo · PN1.1 |
| Ceibo Parejas con señas | Ceibo · PS1.0 |
| Parejas con señas 2 | Ceibo · PS1.1 |
| Parejas al pie 1 | Ibirapitá · P3.0 |
| Tercetos al pie 1 | Ibirapitá · T3.0 |

- El disparador `registrar_publicacion_modelo` sigue sin tocar una publicación existente. Para una nueva busca el `kind` del artefacto activado y su generación; si el tipo no tiene generación, falla con un mensaje que indica el comando de `policyctl`, y la activación no se hace. La revisión es la siguiente de `(formato, generacion)`.

### `policyctl`

- `policyctl.ts generacion <apodo> <tipo>`: si el apodo existe, le suma el tipo; si no, crea la generación siguiente con ese apodo. Falla si el tipo ya pertenece a otra generación.
- `register`, `activate` y `rollback` no cambian su salida.

### Código compartido (`paquetes/cliente`)

- `identificadorCorto(id)`: los primeros 8 caracteres de un pin de 64; los demás identificadores, como hoy.
- La letra de cada clave y `edicionFija(politica, clave)`: nombre y fecha de los bots escritos a mano según la mesa. `incumbent-online-v1` es «Clásico · D0.0» en duelo, «Clásico · PS0.0» y «Clásico · PN0.0» en parejas; `pie-clasico-v1`, «Clásico · P0.0» y «Clásico · T0.0»; `pie-parejas-v2`, «Clásico · P0.1»; `tercetos-basica-v1`, «Clásico · TN0.0».

### API, app y sitio

- `api/mesas.ts` y `api/salon.ts` devuelven el nombre de la publicación o, si la política es un bot escrito a mano, el de `edicionFija`. Un pin sin publicación sigue sin `edicionModelo`.
- La hoja «Más» muestra el nombre y, debajo, `identificadorCorto(politica)`.
- `src/lib/modelos.ts` y `FichaModelo` usan los nombres nuevos y el identificador corto.

### Pruebas y documentación

- Unitarias del código compartido y de `src/lib/modelos.ts`.
- `verificar-mesas.mjs`: activar un tipo sin generación falla; `policyctl generacion` lo habilita y las publicaciones siguientes se llaman «<apodo> · D<n>.0» y «.1».
- `verificar-migracion-salon.mjs` y `verificar-salon.mjs` con los nombres nuevos.
- `api/README-politicas.md` explica el esquema y el comando nuevo; el informe del #461 suma una nota con los nombres nuevos.

## A criterio de quien construye

- Dónde vive el mapa de letras en SQL (función o `CASE`) y cómo se comprueba que coincide con el de TypeScript.
- El texto exacto del error del disparador y de `policyctl generacion`.
- Cómo se muestra un identificador largo que no es un pin.
