# Entrenamiento local de El Truco

La arena juega chicos a 40 usando el mismo reductor que el servidor. Cada asiento decide a partir de su mano y de los hechos públicos y, cuando se habilitan señas, de los gestos del propio equipo. Los tres formatos activos son, `duel`, `pairs` y `pairs-private-senas`. Todos los participantes en entrenamiento y evaluación son computadoras.

Para continuar desde los modelos verificados del último ciclo, usá la [liga autónoma desde Terminal en macOS](selfplay/README.md#entrenar-desde-terminal-en-la-mac). Incluye preparación, ejecución en segundo plano, reanudación y resultados por modalidad.

## Primera corrida desde un checkout nuevo

Usá Node 24 y npm. Los dos entrenadores de parejas requieren uv y el entorno del proyecto con Python 3.12.14 y PyTorch 2.14.1. Estos comandos fijan las dependencias y crean corridas cortas:

```sh
npm ci
uv sync --frozen --project training/partners/python
npm run arena -- smoke --formats all --seed 42 --output runs/primer-torneo
npm run arena -- replay --manifest runs/primer-torneo/manifest.json --match pairs-private-senas-0-0
npm run arena -- verify --manifest runs/primer-torneo/manifest.json
node --test tests/unit/training-seat.test.ts
node training/eval/legacy.ts

npm run train -- --format duel --config training/configs/duel-local.json --run runs/primer-duelo --iterations 8
npm run train -- --resume runs/primer-duelo/checkpoint --iterations 16
npm run train -- --format pairs --config training/configs/pairs-local.json --run runs/primer-parejas --matches 8 --until 4
npm run train -- --resume runs/primer-parejas/checkpoint
npm run train -- --format pairs-private-senas --config training/configs/pairs-private-senas-local.json --run runs/primer-senas --matches 8 --until 4
npm run train -- --resume runs/primer-senas/checkpoint
```

El checkpoint es privado y contiene el estado de entrenamiento. `actor.json` es la exportación que puede cargar el servicio. Las corridas nuevas y las reanudaciones con señas usan `pairs-private-senas`. Las transcripciones históricas de `pairs-senas` se pueden verificar desde las jugadas guardadas. Cada actor de `pairs-private-senas` lleva la versión `senas-equipo-v1` y requiere una evaluación propia. Los checkpoints de parejas también producen `mc-actor.json` con el comparador de retornos Monte Carlo. Las interrupciones se retoman desde el último checkpoint completo. Cada formato y semilla usa su propio directorio.

## Del torneo al campeonato

El siguiente ejemplo registra un plan de desarrollo, ejecuta los chicos especificados y vuelve a calcular los intervalos a partir de los registros.

```sh
npm run arena -- evaluate --format duel --pairs 16 --output runs/dev-plan
npm run arena -- evaluate --plan runs/dev-plan/plan.json --output runs/dev-games
npm run arena -- evaluate --plan runs/dev-plan/plan.json --output runs/dev-games --verify
```

La liga local reúne tres semillas por formato. El campeonato fija los pesos de candidato, adversarios y compañeros, el número de pares y el plazo del servicio antes de abrir los repartos finales. La decisión de fuerza corresponde a cada formato y al campo de computadoras registrado. Una decisión fallida o inconclusa conserva V1. Los archivos en `runs/` pertenecen al operador local. Los replays del árbitro incluyen manos privadas y las claves de evaluación quedan en sus directorios de plan.

## Copia de los checkpoints activos

Los modelos que sirve la API están en `juego.artefactos` de PostgreSQL y entran en sus copias. Lo que hace falta para seguir entrenándolos queda afuera de Git, en `runs/regularized/`. La copia del 29 de noviembre de 2026 está en `~/truco-respaldos/regularized-2026-11-29/` de la Mac del proyecto, de solo lectura. Por ahora es una carpeta local en la misma Mac: protege contra borrar un worktree, pero no contra perder la computadora.

La copia mantiene la estructura `runs/regularized/…` y ocupa unos 675 MB en 3869 archivos:

- Las corridas de los modelos activos: `duel-c` (Ibirapitá D3.0, iteración 4300), `pie-c` (P3.0, 3800) y `tercetos-a` (T3.0, 2520). También las madres de las dos bifurcaciones, `duel-b` y `pie-a`. De cada una van `checkpoint.pt`, `actor.json`, `config.json`, `state.json`, `ema.json`, `targets.json`, `extra-opponents.json`, `current.bin`, `progress.jsonl` y `snapshots/`.
- `candidates/`: los elegidos (`*-pick.json`), las instantáneas con `.pt` de cada selección y los explotadores que suma la liga.
- `champions/` y `potential-*.json`: rivales fijos y tablas de potencial. El entrenador los busca en `runs/regularized/` del checkout.
- `campeonato-duel-final/counter.json`: el contrajugador oficial, rival fijo de la liga de Duelo C. Sin él, Duelo C no reanuda.
- `campeonato-duel-c/` y los `select-*.json`, `gate-*.json` y `targets-*.json` de la selección.

No se copian los datos de clonación (`bc-*.f32`), el lote de la última iteración (`batch.f32`), los logs ni las corridas descartadas. Se regeneran o no hacen falta para reanudar. `LISTA.txt` enumera los archivos y `SHA256SUMS` sus hashes:

```sh
cd ~/truco-respaldos/regularized-2026-11-29 && shasum -a 256 -c SHA256SUMS
```

Para reanudar desde la copia, copiá `runs/regularized` a la raíz de un checkout con `npm ci` y `uv sync` hechos. `state.json` y `extra-opponents.json` guardan rutas absolutas al checkout donde se entrenó, así que hay que reemplazar ese prefijo por el del checkout nuevo:

```sh
cp -R ~/truco-respaldos/regularized-2026-11-29/runs/regularized runs/ && chmod -R u+w runs/regularized
sed -i '' "s#/RUTA/AL/CHECKOUT/VIEJO/#$PWD/#g" runs/regularized/*/state.json runs/regularized/*/extra-opponents.json
node training/regularized/run.ts --run runs/regularized/tercetos-a --hours 0.05 --workers 2
```

`checkpoint.pt` de cada corrida es su última iteración. En Parejas C es la 4101, no la 3800 activa: de la 3800 quedan solo los pesos, en `snapshots/iter-3800.bin` y `candidates/pie-c-pick.json`, sin el estado del optimizador.

- [Contratos, reglas y fixtures](contracts/README.md)
- [Arena, azar, reanudación y replay](arena/README.md)
- [MCCFR de duelo y referencia exacta](duel/README.md)
- [Entrenadores de parejas y medición CPU/MPS](partners/README.md)
- [Evaluación independiente y perfiles de regresión](eval/README.md)
- [Continuación por tanteador y búsqueda](search/README.md)
- [Liga de tres semillas, límites de tiempo y checkpoints](league/README.md)
- [Campeonato y puerta de promoción](championship/README.md)
- [Resultados de noviembre de 2026, intervalos y decisiones por formato](championship/results/2026-11-local/README.md)
- [Registro, activación y reversión local](../api/README-politicas.md)
- [Registro de coordinación y pruebas por paquete](https://github.com/flabat/truco-uruguayo/issues/118)
