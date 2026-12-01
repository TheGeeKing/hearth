# Hearth

*A warm place to gather on Matrix.*

Hearth is a fast, private desktop chat app for the open Matrix network, with a familiar Discord-style layout of servers, rooms and DMs, plus end-to-end encryption, GIFs, stickers and custom emoji.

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
- Profile pictures, private aliases and notes

## Development

Requires [Node.js](https://nodejs.org), [pnpm](https://pnpm.io) and the
[Tauri prerequisites](https://tauri.app/start/prerequisites/).

```sh
pnpm install
pnpm tauri dev
```
