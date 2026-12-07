#!/usr/bin/env bash
# Lance tous les microservices en local (sans Docker). Prérequis : Node 18+ et `npm install` dans chaque service.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOGS="${LOGS:-/tmp/shc-logs}"; mkdir -p "$LOGS"; : > "$LOGS/pids"
start() { # start <nom> <dossier> <commande...> [ENV=...]
  local name=$1 dir=$2; shift 2
  (cd "$ROOT/services/$dir" && nohup env "$@" < /dev/null > "$LOGS/$name.log" 2>&1 & echo $! >> "$LOGS/pids")
}
start soap     soap-service    node src/index.js
start rest     rest-service    node src/index.js
start graphql  graphql-service node src/index.js
start grpc     grpc-service    node src/index.js
sleep 1.5
start orchestrator orchestrator node src/index.js
start sensors  grpc-service    node src/sensor-simulator.js
start gateway  gateway         WEB_DIR="$ROOT/web" node src/index.js
echo "Services démarrés. Logs : $LOGS — Client web : http://localhost:8080"
echo "Arrêt : scripts/stop-local.sh"
