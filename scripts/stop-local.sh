#!/usr/bin/env bash
LOGS="${LOGS:-/tmp/shc-logs}"
[ -f "$LOGS/pids" ] && while read -r p; do kill "$p" 2>/dev/null; done < "$LOGS/pids"; : > "$LOGS/pids"; echo "Services arrêtés."
