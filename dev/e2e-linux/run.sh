#!/bin/sh
# Runs the real-app tests on Linux (what `pnpm e2e:real` does after building, here and in CI).
#   sh dev/e2e-linux/run.sh [playwright arguments]
# The app needs an X server (a virtual one: nobody looks at it) and a session bus (its
# single-instance lock lives there). The window is never given the focus.
set -e
exec xvfb-run -a --server-args="-screen 0 1280x800x24" \
  dbus-run-session -- pnpm exec playwright test -c playwright.real.config.ts "$@"
