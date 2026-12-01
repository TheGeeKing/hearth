# Changelog

## 1.0.0 (2026-12-01)


### Features

* **auth:** scaffold Tauri + SolidJS client with Matrix sign-in ([6020cd7](https://github.com/TheGeeKing/hearth/commit/6020cd77eae14b5e61fc69e97fcdac6c58fc5cde))
* **avatars:** show profile pictures in message and account avatars ([ff7ec66](https://github.com/TheGeeKing/hearth/commit/ff7ec667600910e587054b4a6e1d5790f58248fe))
* **composer:** emoji, GIF and sticker pickers, captioned attachments ([7987dc3](https://github.com/TheGeeKing/hearth/commit/7987dc32b4e2ca403bf0ab5f0abb53ed38b7e608))
* **composer:** tag people with @ and complete :emoji: shortcodes ([b98b7ba](https://github.com/TheGeeKing/hearth/commit/b98b7ba2a2b1209fd4ce8c2187789bad250f757c))
* **crypto:** device verification and recovery key support ([02871cf](https://github.com/TheGeeKing/hearth/commit/02871cfa677489aa7709a41f0407099d0e3a5628))
* **profile:** profile cards with private aliases and notes ([96243ce](https://github.com/TheGeeKing/hearth/commit/96243ce290bee6ff7f2380eb9421b4d496c943e2))
* **rooms:** expose space children and room avatars ([60d65a0](https://github.com/TheGeeKing/hearth/commit/60d65a0fe61127dc755501d26889e00ce03235c5))
* **rooms:** invites, joining, DMs and room creation ([f0dbf13](https://github.com/TheGeeKing/hearth/commit/f0dbf1396d484f2a7566d7851f3a644360ffca49))
* **rooms:** sync, room list and room timelines ([fe3faa2](https://github.com/TheGeeKing/hearth/commit/fe3faa2a9c1d347ff56d36579330948846a54e2c))
* **settings:** add a settings dialog and store ([ef6cd8c](https://github.com/TheGeeKing/hearth/commit/ef6cd8c18af129451bef46eae5669d1b34b3794b))
* **settings:** full-screen settings menu and option to hide space rooms ([f1fdeea](https://github.com/TheGeeKing/hearth/commit/f1fdeeaf7adf4c5a9bfb53963e55c3bda11f22f8))
* **timeline:** add unread divider, jump-to-unread bar and jump-to-present ([2ca0478](https://github.com/TheGeeKing/hearth/commit/2ca0478a6ec3286038b790be9565704ab0cff22f))
* **timeline:** replies, edits, reactions and media ([83aaf04](https://github.com/TheGeeKing/hearth/commit/83aaf04be76a43f6dc5d5a2a6c16276d6b247e19))
* **ui:** Discord-style layout, space rail, bundled emoji font ([43d42d1](https://github.com/TheGeeKing/hearth/commit/43d42d11668553d058114396e72a54367a7499a0))
* **updater:** check for signed updates and offer to install them ([cef8147](https://github.com/TheGeeKing/hearth/commit/cef8147225e556f3a086fedc0bd90bc77e4cc8ea))


### Bug Fixes

* **auth:** skip server discovery when restoring a session ([db9feaf](https://github.com/TheGeeKing/hearth/commit/db9feafe40d658e4d2e737ef72d86f23bcfead07))
* **timeline:** put the clippy allow on the enum, not inside event_view ([5485200](https://github.com/TheGeeKing/hearth/commit/5485200a2067ff998b5b674953f7027287c929e8))
* **ui:** hide the webview context menu outside text fields ([a902822](https://github.com/TheGeeKing/hearth/commit/a9028228e98dee1986581096357491b351613538))
* **updater:** end the installing message with a full stop ([6365f7d](https://github.com/TheGeeKing/hearth/commit/6365f7d7fbe528fc07cbd3c5299b726c317f71f1))


### Performance Improvements

* **memory:** lower SQLite and webview memory use ([c4177fb](https://github.com/TheGeeKing/hearth/commit/c4177fb2ea782142add5c5dd28b729d44bc9837f))
