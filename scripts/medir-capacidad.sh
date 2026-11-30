#!/usr/bin/env bash
# Mide cuántas mesas simultáneas aguanta el stack de producción (#526). Levanta compose.production.yaml en un
# proyecto descartable del contexto Docker elegido, carga mesas con scripts/carga-mesas.mjs y registra memoria y
# CPU por servicio, la latencia de las jugadas y de la inferencia, el respaldo y los errores.
#
#   DOCKER_CONTEXT=colima-capacidad bash scripts/medir-capacidad.sh [mesas] [minutos] [humanos|computadoras]
#
# Usá una VM con los recursos del VPS (dos CPU y 4 GiB) y nada más corriendo en ella. Nunca apuntes esto al VPS.
# Variables opcionales:
#   CARGA_ESPECTADORES  espectadores del salón por mesa (1).
#   CARGA_PENSAR        milisegundos que piensa el jugador simulado antes de cada acción (1500-4000).
#   CARGA_MODELOS       artefactos para registrar y activar, como en el VPS: "duel=ruta.json pairs-pie=ruta.json".
#   CARGA_SALIDA        carpeta de resultados (una nueva en $TMPDIR).
#   CARGA_MANTENER=1    deja el stack levantado al terminar.
set -euo pipefail
cd "$(dirname "$0")/.."
mesas=${1:-200} minutos=${2:-10} modo=${3:-humanos}
espectadores=${CARGA_ESPECTADORES:-1}
pensar=${CARGA_PENSAR:-1500-4000}
[[ $mesas =~ ^[1-9][0-9]*$ && $minutos =~ ^[1-9][0-9]*$ && $modo =~ ^(humanos|computadoras)$ ]] || {
  echo "Uso: bash scripts/medir-capacidad.sh [mesas] [minutos] [humanos|computadoras]" >&2; exit 2; }
salida=${CARGA_SALIDA:-$(mktemp -d "${TMPDIR:-/tmp}/truco-capacidad-XXXX")}
mkdir -p "$salida"
proyecto="truco-capacidad"

contexto=$(docker context show)
recursos=$(docker info --format '{{.NCPU}} CPU, {{.MemTotal}} B, {{.Architecture}}')
echo "Contexto Docker: $contexto ($recursos). Resultados en $salida."
if [[ $contexto == colima-truco || $contexto == default ]] && [[ -z ${CARGA_CONTEXTO_COMPARTIDO:-} ]]; then
  echo "El contexto $contexto es el de todos los días. Elegí una VM dedicada con DOCKER_CONTEXT" \
    "o confirmá con CARGA_CONTEXTO_COMPARTIDO=1." >&2
  exit 2
fi

export SITE_HOST=mesa.internal HTTP_BIND=127.0.0.1: HTTPS_BIND=127.0.0.1:
export RESTIC_REPOSITORY=rest:http://almacen.invalid:8000/mesa
# Todos los clientes de carga salen de una sola IP y cada jugador simulado crea varias mesas: con los topes por
# cliente de producción, 200 conexiones en vivo por IP cortarían la medición. Se desactivan con 0 sólo en este stack.
for variable in LIMITE_INGRESO_IP LIMITE_MESAS_JUGADOR LIMITE_MESAS_IP LIMITE_REPORTES_JUGADOR LIMITE_REPORTES_IP \
  LIMITE_VIVO_JUGADOR LIMITE_VIVO_IP; do
  export "$variable=0"
done
unset DISCORD_GUILD_ID DISCORD_CATEGORY_ID DISCORD_BOT_TOKEN DISCORD_BOT_TOKEN_FILE
for variable in POSTGRES_PASSWORD GAME_DB_PASSWORD ID_DB_PASSWORD KC_ADMIN_PASSWORD RESTIC_PASSWORD KEYCLOAK_API_CLIENT_SECRET; do
  printf -v "$variable" '%s' "$(openssl rand -hex 24)"
  export "${variable?}"
done
dc=(docker compose --project-name "$proyecto" --env-file /dev/null -f compose.production.yaml)
sql() { "${dc[@]}" exec -T db psql -X -q -v ON_ERROR_STOP=1 -U postgres -d truco -At "$@"; }

pids=()
limpiar() {
  local estado=$?
  for pid in ${pids[@]+"${pids[@]}"}; do kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; done
  if [[ -z ${CARGA_MANTENER:-} ]]; then
    "${dc[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  else
    echo "Stack $proyecto levantado: ${dc[*]} down -v para borrarlo."
  fi
  exit "$estado"
}
trap limpiar EXIT

# Un proyecto limpio: la base empieza vacía, como el VPS sin jugadores. Las copias quedan fuera: el servicio
# backup reserva 512 MiB y no corre durante la medición.
"${dc[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
"${dc[@]}" build web api identidad
"${dc[@]}" up -d --wait db web api
# Keycloak arranca sin --optimized y reconstruye Quarkus en cada contenedor nuevo: con dos CPU tarda más de cinco
# minutos, más que el plazo de su healthcheck. Esperamos a que pase a sano.
"${dc[@]}" up -d identidad
for _ in $(seq 1 180); do
  [[ $(docker inspect -f '{{.State.Health.Status}}' "$("${dc[@]}" ps -q identidad)") == healthy ]] && break
  sleep 5
done
[[ $(docker inspect -f '{{.State.Health.Status}}' "$("${dc[@]}" ps -q identidad)") == healthy ]] || {
  echo "Keycloak no quedó sano en 15 minutos." >&2; exit 1; }
for _ in $(seq 1 60); do
  "${dc[@]}" exec -T web test -s /data/caddy/pki/authorities/local/root.crt && break
  sleep 1
done
"${dc[@]}" exec -T web cat /data/caddy/pki/authorities/local/root.crt > "$salida/ca.crt"
puerto=$("${dc[@]}" port web 443 | sed 's/.*://')
base="https://127.0.0.1:$puerto"

for modelo in ${CARGA_MODELOS:-}; do
  formato=${modelo%%=*} archivo=${modelo#*=}
  pin=$("${dc[@]}" exec -T api node policyctl.ts register "$formato" < "$archivo" | tail -1)
  "${dc[@]}" exec -T api node policyctl.ts activate "$formato" "$pin" >/dev/null
  echo "Activé $formato: ${pin:0:12}."
done
sql -c "SELECT formato || ' ' || left(pin, 12) FROM juego.activaciones ORDER BY formato" > "$salida/activaciones.txt"

# Jugadores y sesiones de carga, con el mismo formato que deja el ingreso (sólo se guarda el hash del token).
cuentas=$((mesas * (1 + espectadores) + 1))
node -e '
  const { createHash, randomBytes } = require("node:crypto");
  const n = Number(process.argv[1]);
  const tokens = Array.from({ length: n }, () => randomBytes(32).toString("base64url"));
  require("node:fs").writeFileSync(process.argv[2], JSON.stringify(tokens));
  const filas = tokens.map((t, i) => `(${i + 1},\x27${createHash("sha256").update(t).digest("hex")}\x27)`).join(",");
  console.log(`WITH j AS (INSERT INTO juego.jugadores (emisor, sujeto, nombre)
    SELECT \x27urn:truco:carga\x27, \x27carga-\x27 || i, \x27Carga \x27 || i FROM generate_series(1, ${n}) i RETURNING id, sujeto)
    INSERT INTO juego.sesiones (clave, jugador) SELECT s.clave, j.id FROM j
    JOIN (VALUES ${filas}) s(i, clave) ON j.sujeto = \x27carga-\x27 || s.i;`);
' "$cuentas" "$salida/sesiones.json" | sql > /dev/null
creador=$(sql -c "SELECT id FROM juego.jugadores WHERE emisor='urn:truco:carga' AND sujeto='carga-1'")

# Modo computadoras: ensayos entre computadoras por la misma ruta que crearEnsayo (api/ensayos.ts). Un ensayo no
# puede ser público (mesas_publicacion_check), así que nadie lo mira: el modo mide el trabajador de turnos de
# computadora sin pausas. Al terminar un chico se repone otra mesa, así siempre hay $mesas en juego.
activas() { sql -c "SELECT count(*) FROM juego.mesas WHERE solo_computadoras AND cupo_exhibicion IS NULL AND NOT ensayo_terminado"; }
reponer() {
  local faltan=$((mesas - $(activas)))
  ((faltan > 0)) || return 0
  "${dc[@]}" exec -T api node --input-type=module -e '
    import pg from "pg";
    import { crearEnsayo } from "./ensayos.ts";
    const pool = new pg.Pool();
    const [faltan, creador] = process.argv.slice(1);
    for (let i = 0; i < Number(faltan); i++) {
      await crearEnsayo(pool, i % 2 ? "pairs-private-senas" : "duel", creador);
    }
    await pool.end();' "$faltan" "$creador"
}
if [[ $modo == computadoras ]]; then
  reponer
  espectadores=0
  (while sleep 15; do reponer || true; done) & pids+=($!)
fi

# Memoria y CPU de cada contenedor cada 5 s, y la memoria disponible de la VM entera.
(while :; do
  docker stats --no-stream --format "$(date +%s)\t{{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}" $("${dc[@]}" ps -q) || true
  sleep 5
done) > "$salida/stats.tsv" & pids+=($!)
docker run --rm --name "$proyecto-memoria" alpine:3.20 sh -c \
  'while :; do echo "$(date +%s) $(grep -E "MemTotal|MemAvailable" /proc/meminfo | tr -s " " | tr "\n" " ")"; sleep 5; done' \
  > "$salida/vm.txt" & pids+=($!)

inicio=$(date +%s)
node scripts/carga-mesas.mjs --base "$base" --ca "$salida/ca.crt" --sesiones "$salida/sesiones.json" --modo "$modo" \
  --mesas "$mesas" --duracion $((minutos * 60)) --espectadores "$espectadores" --pensar "$pensar" \
  --salida "$salida/cliente.json" > /dev/null
docker rm -f "$proyecto-memoria" >/dev/null 2>&1 || true

# Inferencias de las mesas de carga: latencia medida por el servidor (juego.inferencias) y respaldo por motivo.
sql -F $'\t' -c "SELECT m.modo, count(*), round(percentile_cont(0.5) WITHIN GROUP (ORDER BY i.latencia_ms)::numeric, 1),
    round(percentile_cont(0.95) WITHIN GROUP (ORDER BY i.latencia_ms)::numeric, 1),
    round(percentile_cont(0.99) WITHIN GROUP (ORDER BY i.latencia_ms)::numeric, 1), round(max(i.latencia_ms)::numeric, 1),
    count(*) FILTER (WHERE i.fallback IS NOT NULL), coalesce(string_agg(DISTINCT i.fallback, ','), '')
  FROM juego.inferencias i JOIN juego.mesas m ON m.id=i.mesa JOIN juego.jugadores j ON j.id=m.creador
  WHERE j.emisor='urn:truco:carga' GROUP BY m.modo ORDER BY m.modo" > "$salida/inferencias.tsv"
sql -c "SELECT count(*) FROM juego.mesas m JOIN juego.jugadores j ON j.id=m.creador WHERE j.emisor='urn:truco:carga'" > "$salida/mesas.txt"
"${dc[@]}" logs --no-color --since "$inicio" api > "$salida/api.log" 2>&1 || true
"${dc[@]}" ps --format '{{.Service}} {{.Status}}' > "$salida/estado.txt"
docker inspect --format '{{.Name}} reinicios={{.RestartCount}} oom={{.State.OOMKilled}}' $("${dc[@]}" ps -aq) > "$salida/reinicios.txt"

node scripts/resumir-capacidad.mjs "$salida" "$recursos" | tee "$salida/resumen.md"
