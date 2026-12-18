#!/usr/bin/env bash
# Runs the e2e Synapse without Docker, for the Windows CI runner (it cannot run
# Linux containers): meant to be run inside WSL, from the repository root.
# Same homeserver.yaml as the Docker setup, only the paths and the listener change.
# Stays in the foreground: the caller backgrounds it.
set -euo pipefail

VERSION=1.167.1
PORT="${E2E_SYNAPSE_PORT:-18008}"
ROOT="$HOME/synapse-e2e"
mkdir -p "$ROOT/data"

if [ ! -x "$ROOT/venv/bin/python" ]; then
  python3 -m venv "$ROOT/venv"
fi
if ! "$ROOT/venv/bin/python" -c "import synapse" 2>/dev/null; then
  "$ROOT/venv/bin/pip" install --quiet "matrix-synapse==$VERSION"
fi

sed -e "s#/data#$ROOT/data#g" \
    -e "s#port: 8008#port: $PORT#" \
    -e 's#bind_addresses: \["0.0.0.0"\]#bind_addresses: ["127.0.0.1"]#' \
    dev/e2e/homeserver.yaml > "$ROOT/homeserver.yaml"

cd "$ROOT"
./venv/bin/python -m synapse.app.homeserver -c homeserver.yaml --generate-keys
exec ./venv/bin/python -m synapse.app.homeserver -c homeserver.yaml
