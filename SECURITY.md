# Security Policy

## Supported versions

Security fixes go into the next release. Only the
[latest release](https://github.com/TheGeeKing/hearth/releases/latest) is
supported; older versions don't get backported fixes.

The Windows installer and the Linux AppImage update themselves, and updates are
checked against a signing key built into the app. The Android app downloads new
versions itself and hands them to the system's installer, which only accepts an
`.apk` signed with the same key as the installed one. The `.deb` and `.rpm`
packages have to be updated by installing the newer one.

## Reporting a vulnerability

**Please don't open a public issue, pull request or discussion for a security
problem.** Report it privately through GitHub:
[Report a vulnerability](https://github.com/TheGeeKing/hearth/security/advisories/new).

Useful things to include:

- the Hearth version and operating system
- what an attacker needs (a room member, a homeserver admin, another program on
  the same machine, ...) and what they gain
- steps to reproduce, or a proof of concept
- logs or screenshots, with access tokens, recovery keys and private messages
  removed

Test only with accounts, rooms and servers that are yours or that you have
permission to use.

You'll get an answer in the advisory. Once a fix is released, the advisory can be
published, with credit to you if you want it. Please keep the details private
until then.

## Scope

In scope: the code in this repository and the packages published on its releases
page. For example:

- content from a message, profile, room or server that runs code in the app,
  reaches the native commands, or writes or opens files it shouldn't
- leaks of access tokens, encryption keys or decrypted messages
- flaws in how Hearth uses end-to-end encryption, device verification or key
  backup
- the embedded call frame getting more access than a call needs
- problems with the update mechanism or the release workflow

Report problems in other projects to them: for example the
[Matrix Rust SDK](https://github.com/matrix-org/matrix-rust-sdk/security),
[Element Call](https://github.com/element-hq/element-call/security),
[Tauri](https://github.com/tauri-apps/tauri/security), homeserver software, or
the [Matrix protocol](https://matrix.org/security-disclosure-policy/) itself. If
Hearth ships an affected version or uses it unsafely, that is in scope here.

## Known limits

These are how Hearth currently works. A report is welcome if you find they are
worse than described.

- Access tokens and the passphrase of the local store are kept in the system
  credential store (on Android, in files encrypted with an Android Keystore key).
  Software running as your user may be able to read them.
- Unsent message drafts and favourite GIFs are saved encrypted, with a key in the
  system credential store. Signing out deletes them, as far as the system allows: a
  file that can't be deleted stays, encrypted. Versions up to 1.17 saved them as
  plain text. An account's are moved over when it is opened, and stay in plain text
  until then, or for as long as the encrypted file can't be written. The web view's
  own files may keep traces of the old copy after that, until it cleans them up.
- Files you save, and pictures you open in another app, are written decrypted.
- Link previews are fetched by your homeserver. They are off by default in
  encrypted rooms, because turning them on tells the homeserver which links those
  messages contain.
- GIF search talks to GIPHY or KLIPY directly, so the provider sees your IP
  address and what you search for.
- On Android, push notifications go through a public UnifiedPush Matrix gateway
  and your push app. They receive room and event IDs, not message content.
