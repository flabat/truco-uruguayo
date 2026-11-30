#!/usr/bin/env bash
# Prueba la voz propia contra el LiveKit real del Compose local (perfil voz): LiveKit acepta los tokens de la API,
# sus webhooks firmados marcan la presencia y dejar la mesa saca de la sala a ese asiento.
# Dos participantes de livekit-cli comparten la red del servicio voz, así que 127.0.0.1 llega al servidor.
set -euo pipefail
cd "$(dirname "$0")/.."
project="truco-voz-propia-$(date +%s)-$$"
# La reconciliación periódica de la API se aleja una hora: la presencia tiene que llegar por los webhooks.
override=$(mktemp -t truco-voz-propia.XXXXXX)
printf 'services:\n  api:\n    environment:\n      VOZ_REVISION_MS: "3600000"\n' > "$override"
compose=(docker compose --project-name "$project" -f compose.yaml -f "$override" --profile voz)
cli=livekit/livekit-cli:v2.19.4
export VOZ_PROPIA_HABILITADA=1
finalizar() {
  local estado=$?
  docker rm -f "$project-asiento-0" "$project-asiento-1" >/dev/null 2>&1 || true
  if [[ $estado == 0 ]]; then
    "${compose[@]}" down --volumes --rmi local >/dev/null 2>&1 || echo "No se pudo bajar $project." >&2
    rm -f "$override"
  else
    echo "Se conservó el proyecto descartable $project para revisarlo (override en $override)." >&2
  fi
  exit "$estado"
}
trap finalizar EXIT
"${compose[@]}" up --detach --wait --build db voz api
voz=$("${compose[@]}" ps -q voz)
datos=$("${compose[@]}" exec -T api node --input-type=module - preparar < scripts/verificar-voz-propia.mjs | tail -n 1)
sala=$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).sala)' "$datos")
# Cada participante entra con los metadatos del token que la API le dio a ese asiento: la firma de su ocupante.
unirse() {
  local nombre=$1 asiento=$2 metadatos=$3
  docker run --detach --name "$nombre" --network "container:$voz" "$cli" room join \
    --url ws://127.0.0.1:7880 --api-key voz-local --api-secret secreto-de-desarrollo-de-la-voz-local \
    --identity "asiento-$asiento" --metadata "$metadatos" "$sala" >/dev/null
}
dato() { node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).jugadores[process.argv[2]][process.argv[3]]))' "$datos" "$1" "$2"; }
for i in 0 1; do
  unirse "$project-asiento-$i" "$(dato "$i" asiento)" "$(dato "$i" metadatos)"
done
"${compose[@]}" exec -T api node --input-type=module - comprobar "$datos" < scripts/verificar-voz-propia.mjs
# Quien dejó la mesa vuelve con sus metadatos viejos, como haría un token copiado o renovado.
docker rm -f "$project-asiento-1" >/dev/null
unirse "$project-asiento-1" "$(dato 1 asiento)" "$(dato 1 metadatos)"
"${compose[@]}" exec -T api node --input-type=module - reingreso "$datos" < scripts/verificar-voz-propia.mjs
