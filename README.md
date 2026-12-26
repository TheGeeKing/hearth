# Hearth

*A warm place to gather on Matrix.*

Hearth is a fast, private desktop chat app for the open Matrix network, with a familiar Discord-style layout of servers, rooms and DMs, plus end-to-end encryption, GIFs, stickers and custom emoji.

<p align="center">
  <img src="docs/images/chat.png" alt="Hearth: a room with replies, reactions, images and stickers" width="900">
</p>

## Background

Hearth is built on [Matrix](https://matrix.org), so you can use any server and
take part in rooms across servers, while the interface is the community-chat
layout people already know. The backend is a native Rust app built with
[Tauri](https://tauri.app) and the [Matrix Rust SDK](https://github.com/matrix-org/matrix-rust-sdk),
and the interface is written in [SolidJS](https://www.solidjs.com). That keeps it
light on memory.

## Features

- Discord-style layout: a rail of spaces, a room and DM sidebar, and your account strip
- Replies, edits, reactions, images, video and file attachments
- Emoji, GIFs and stickers, with sticker and emoji packs you can add
- End-to-end encryption with device verification and recovery keys
- Invites, joining and exploring public rooms, direct messages
- Spaces with sub-spaces, room settings and moderation (ranks, bans, who can join)
- Threads, polls, shared locations, pinned messages and search of your own messages
- Voice and video calls through Element Call
- Notifications that follow your Matrix rules, for one or several accounts
- Profile pictures, private aliases and notes

What is there and what is missing compared with Element is in [docs/matrix-parity.md](docs/matrix-parity.md).

## Screenshots

<table>
  <tr>
    <td align="center"><img src="docs/images/gifs.png" alt="The GIF picker open over a room" width="440"><br><sub>Emoji, GIFs and stickers</sub></td>
    <td align="center"><img src="docs/images/dm-light.png" alt="A direct message in the light theme" width="440"><br><sub>Direct messages, light theme</sub></td>
  </tr>
</table>

These are the real interface running on sample data (no account or server
involved). To regenerate them, run `npx vite --config docs/mockups/vite.config.ts`
and then `sh docs/mockups/shoot.sh` (needs Microsoft Edge).

## Install

Releases include the Windows installer and, for Linux, `.deb`, `.rpm` and `.AppImage`
packages (built on Ubuntu, so very old distros may not run them). The Windows
installer and the AppImage update themselves; install the `.deb` or `.rpm` again to upgrade.

The Android app ships as an APK per architecture (`arm64` for most phones, `x86_64` for
emulators). It offers new versions itself: it downloads the APK and opens Android's installer,
which asks you to allow Hearth to install apps the first time. Installing a newer APK over the
old one by hand works too. Either way only works between APKs
signed with the same key, so a release published without the release keystore configured
(debug-key fallback) cannot be installed over the previous one. Each release's notes have a
download table by OS and architecture.

## Development

Requires [Node.js](https://nodejs.org), [pnpm](https://pnpm.io) and the
[Tauri prerequisites](https://tauri.app/start/prerequisites/).

```sh
pnpm install
pnpm app:dev
```

`pnpm app:dev` and `pnpm app:build` download the pinned [Element Call](https://github.com/element-hq/element-call)
build into `src-tauri/element-call` first (it is bundled with the app and used for
calls). Plain `cargo` commands in `src-tauri` need it too: run `pnpm fetch:call`
once before `cargo clippy` or `cargo test`.

On Linux, install the [Tauri Linux prerequisites](https://tauri.app/start/prerequisites/#linux)
plus `libdbus-1-dev` (the system keyring uses the Secret Service over D-Bus).
`pnpm app:build` then produces `.deb`, `.rpm` and `.AppImage` packages (on Windows
it produces the NSIS installer) in `src-tauri/target/release/bundle`.

### Run CI locally

The Linux leg of the `rust` job (clippy and tests) can run in Docker with
[act](https://github.com/nektos/act). Docker must be running; the first run
pulls a large image and builds everything, later runs reuse the container.

```sh
act -j rust --matrix os:ubuntu-latest --reuse
```

The image and architecture are set in `.actrc`. The Windows leg cannot run
under act.
