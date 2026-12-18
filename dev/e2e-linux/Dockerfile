# Where the real-app tests run on Linux (`pnpm e2e:real:linux`): Ubuntu 24.04, as the CI job,
# with what builds Hearth (Tauri's libraries, Rust, Node) and what drives it (WebKitWebDriver,
# an X server, a session bus). Nothing here is the app or its sources: they are mounted.
FROM node:22-bookworm-slim AS node
FROM rust:1-bookworm AS rust

FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
# The libraries are the ones of ci.yml's Rust jobs; the rest is for the tests.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libwebkit2gtk-4.1-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libdbus-1-dev \
    pkg-config build-essential git ca-certificates curl \
    webkit2gtk-driver xvfb dbus dbus-x11 procps fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack \
    && corepack enable && corepack prepare pnpm@11.10.0 --activate

COPY --from=rust /usr/local/rustup /usr/local/rustup
COPY --from=rust /usr/local/cargo /usr/local/cargo
ENV RUSTUP_HOME=/usr/local/rustup CARGO_HOME=/usr/local/cargo PATH=/usr/local/cargo/bin:$PATH

WORKDIR /src
