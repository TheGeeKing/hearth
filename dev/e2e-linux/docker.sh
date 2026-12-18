#!/bin/sh
# What the `linux` service of dev/e2e/docker-compose.yml runs (`pnpm e2e:real:linux`): the
# packages for Linux, then the same script as everywhere, which builds the app and runs the tests.
set -e
cd /src
# --ignore-scripts: `prepare` sets the git hooks, and the repo mounted here is a worktree git cannot read.
pnpm install --frozen-lockfile --ignore-scripts --store-dir /pnpm-store --config.confirmModulesPurge=false
# Docker's name resolution answers EAI_AGAIN now and then while tests make many requests: use the address.
ip=$(getent ahostsv4 synapse | awk '{ print $1; exit }')
[ -n "$ip" ] && export E2E_HOMESERVER="http://$ip:8008"
exec node scripts/e2e-real.mjs "$@"
