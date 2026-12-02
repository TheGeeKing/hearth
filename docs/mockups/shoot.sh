#!/bin/sh
# Re-renders the README screenshots. Start the mock server first:
#   npx vite --config docs/mockups/vite.config.ts
cd "$(dirname "$0")/../.." || exit 1
EDGE="${EDGE:-/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe}"
shot() { # scene output [extra flags]
  out="$2"; scene="$1"; shift 2
  "$EDGE" --headless=new --disable-gpu --hide-scrollbars --window-size=1280,900 --lang=en-US \
    --virtual-time-budget=9000 "$@" --screenshot="$(cygpath -w "$PWD/docs/images/$out")" \
    "http://localhost:1430/docs/mockups/mock.html?scene=$scene" >/dev/null 2>&1
}
shot chat chat.png
shot gifs gifs.png
shot dm dm-light.png
ls -la docs/images
