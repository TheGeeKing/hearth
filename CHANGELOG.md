# Changelog

## [1.7.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.6.0...hearth-v1.7.0) (2026-12-03)


### Features

* **composer:** send staged images with the normal text box ([5af3ea2](https://github.com/TheGeeKing/hearth/commit/5af3ea22c2d9929eefa034ffd1b38a1d1c440d45))
* **timeline:** mark a message and all below it as unread ([29ab63b](https://github.com/TheGeeKing/hearth/commit/29ab63bf7dae77c1488a987cfe83b505d09952ce))
* **timeline:** show "Original message unavailable" when a reply target fails to load ([2b88a44](https://github.com/TheGeeKing/hearth/commit/2b88a442d3530ec0de6573b7d2fc8124dc50a088))
* **tray:** highlight the app icon when unread and badge pings ([7af34e3](https://github.com/TheGeeKing/hearth/commit/7af34e3c0c54188582c0f4479ccdbe61092a6231))


### Bug Fixes

* **rooms:** drop room-level "Mark as unread" from the room menu ([53f8d50](https://github.com/TheGeeKing/hearth/commit/53f8d509a05a98e1b49b14a00d5ddcea331d2647))
* **timeline:** fetch unloaded reply targets so previews stop sticking on loading ([16842e8](https://github.com/TheGeeKing/hearth/commit/16842e8321850e71716d724876b736ba4a2673da))

## [1.6.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.5.0...hearth-v1.6.0) (2026-12-03)


### Features

* **accounts:** keep other accounts syncing in the background ([1b93c0f](https://github.com/TheGeeKing/hearth/commit/1b93c0f96dbc80b9ce4d19457e090f483b8663f6))
* **accounts:** scope muted rooms and people to each account ([1e5a25e](https://github.com/TheGeeKing/hearth/commit/1e5a25e503cb040ca3d01300d8afcf1513a7bab3))
* **accounts:** show unread counts of other accounts ([3591227](https://github.com/TheGeeKing/hearth/commit/35912278a77c3b3632ae7895e760be6892bd0e5c))
* **accounts:** switch, add and sign out of accounts from the user panel ([f5db438](https://github.com/TheGeeKing/hearth/commit/f5db43820a471b7c57f5d5bf289605da9c959291))
* **timeline:** highlight code blocks in all highlight.js languages ([51c9ed2](https://github.com/TheGeeKing/hearth/commit/51c9ed299bfd4cde3053e541bbbdba21190ad883))
* **timeline:** render fenced code blocks with syntax highlighting ([d0461ef](https://github.com/TheGeeKing/hearth/commit/d0461efa516f41aee4d265bda417cc9efec36a69))


### Bug Fixes

* **accounts:** reset per-account frontend state when switching ([a604aff](https://github.com/TheGeeKing/hearth/commit/a604affa2359e2a5ecd2a4cc4b941f4448a0cbb8))
* **session:** explain how to unblock the store migration ([5e21587](https://github.com/TheGeeKing/hearth/commit/5e2158725295cbd676ef4be5537c201dfb5a5656))


### Performance Improvements

* **timeline:** load highlight.js on first code block ([bb2a8e4](https://github.com/TheGeeKing/hearth/commit/bb2a8e40578dfba28105c642c41e53d4fbd43463))

## [1.5.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.4.0...hearth-v1.5.0) (2026-12-02)


### Features

* **messages:** forward a message to another room ([991e7b4](https://github.com/TheGeeKing/hearth/commit/991e7b44353af9c5f8c2f1db57ae8082bf010c9f))
* **messages:** pin and unpin messages ([c36332d](https://github.com/TheGeeKing/hearth/commit/c36332dfe42c60ce9f9b5b11e6c44577d7158f8d))
* **messages:** report a message from the right-click menu ([91778ca](https://github.com/TheGeeKing/hearth/commit/91778cab607efcf7e32108e4c799643e9a35f8ef))
* **messages:** right-click menu with delete on other people's messages ([16b55d5](https://github.com/TheGeeKing/hearth/commit/16b55d5b2b79fa0ea11898c6418b799469db08a1))
* **messages:** share a message link from the right-click menu ([49b9162](https://github.com/TheGeeKing/hearth/commit/49b916201eee1283a3bcfe94e68c350a2128e0bd))
* **rail:** show unread DMs as avatars under the DM icon ([bbb1dc4](https://github.com/TheGeeKing/hearth/commit/bbb1dc478ff17130dc499cc0520f8a51468c28e5))
* **rooms:** mark a room as read or unread from its right-click menu ([0acfde6](https://github.com/TheGeeKing/hearth/commit/0acfde6f70372b3929762571165d9cc3dea928b5))
* **sidebar:** custom room order, set by dragging rooms ([73a5db3](https://github.com/TheGeeKing/hearth/commit/73a5db32215d654239990944cfdc71c5963df6ba))
* **sidebar:** sort rooms by latest activity, unread first or A-Z ([0d537a9](https://github.com/TheGeeKing/hearth/commit/0d537a92b5cbeb4479f28a58a65b8cfafd30c214))
* **spaces:** drag spaces to reorder them, or sort by latest message ([9c28593](https://github.com/TheGeeKing/hearth/commit/9c28593b5b913ad734c03335f95fc29ee8da7e7e))
* **timeline:** describe rank changes instead of "Room setting changed" ([29f8703](https://github.com/TheGeeKing/hearth/commit/29f8703fdd9bd83fc8b4d1674b23371e0da5675a))
* **users:** mute a person in a room with power level -1 ([6b517f1](https://github.com/TheGeeKing/hearth/commit/6b517f13088d71a9d3fb0bb3a6ed4d656b304fa6))
* **users:** mute a person so their messages raise no notification ([4e0c169](https://github.com/TheGeeKing/hearth/commit/4e0c16910bff056906815fef857762339c3027bc))
* **users:** profile card and right-click menu with rank and moderation ([4b7a82f](https://github.com/TheGeeKing/hearth/commit/4b7a82f8434442b0528f87a099a04d121e75991c))


### Bug Fixes

* **menus:** keep context menus inside the window near its edges ([3cc699f](https://github.com/TheGeeKing/hearth/commit/3cc699f25d2d64b4d0cdce6830b21178db33ff09))
* **spaces:** let spaces with an avatar image be dragged ([7dd673b](https://github.com/TheGeeKing/hearth/commit/7dd673bd9b1231337ff688c21658f1ca0ec1d5e9))

## [1.4.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.3.0...hearth-v1.4.0) (2026-12-02)


### Features

* **nav:** open the latest DM or room when switching views ([0fdbfb3](https://github.com/TheGeeKing/hearth/commit/0fdbfb39eabfa9f1249a2308ec22b35d8dc31289))
* **notifications:** show private aliases in toasts ([54f5b1d](https://github.com/TheGeeKing/hearth/commit/54f5b1dbccdeecca00bd01da5eb4df0a9bfbf11d))
* **threads:** create and read threads in a side panel ([55edbb2](https://github.com/TheGeeKing/hearth/commit/55edbb234cef8256d623696a8ff59b9c690af7ce))
* **threads:** delete messages from the thread panel ([bcb147f](https://github.com/TheGeeKing/hearth/commit/bcb147fb8ae9d3e0ed9d804c4a20c115723d82db))
* **threads:** edit, react and attach files in the thread panel ([ae8cc73](https://github.com/TheGeeKing/hearth/commit/ae8cc739f7672c2d57d3d04dc850e5aec5bf847b))
* **threads:** expose thread summaries and a thread timeline ([a7bf763](https://github.com/TheGeeKing/hearth/commit/a7bf7632b99607665de3d7ebaf007727563b17db))
* **timeline:** click a reply quote to scroll to the original message ([0b48689](https://github.com/TheGeeKing/hearth/commit/0b48689d1373edccb3e01fa8bf0d18943ab2b4a5))


### Bug Fixes

* **emoji:** rank shortcodes first in :completion and show names ([b92fc0d](https://github.com/TheGeeKing/hearth/commit/b92fc0d1e0e890855a9a50a09e2aa6f61d2cc60e))
* **threads:** only show a thread once it has a reply ([68925ee](https://github.com/TheGeeKing/hearth/commit/68925ee673f8f8c6439ccf62786cc5070acc2873))
* **timeline:** flash the message instead of its row when jumping to a reply ([672bbfb](https://github.com/TheGeeKing/hearth/commit/672bbfbf08a2b4d1ea4460df847a55fa826a82f8))
* **timeline:** hide the focus ring and hover fill on the reply jump overlay ([9323451](https://github.com/TheGeeKing/hearth/commit/932345102df197d6bdfebf6b7803512cf36ff679))
* **timeline:** render a bounded window of rows with manual scroll anchoring ([35ac425](https://github.com/TheGeeKing/hearth/commit/35ac425d6c68ff0dc2a24b6bae017b760d0fbcc6))

## [1.3.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.2.0...hearth-v1.3.0) (2026-12-02)


### Features

* **notifications:** mute rooms and spaces for a while or for good ([fee13a0](https://github.com/TheGeeKing/hearth/commit/fee13a0291e406aa1f4fbe2d2fa115eb512ad322))
* **rooms:** right-click a room or space to mute it ([b86d8ff](https://github.com/TheGeeKing/hearth/commit/b86d8ffed29ebc7d7e29a1499ca0bfde430cdd50))


### Bug Fixes

* **timeline:** ignore row heights measured in a hidden or resized window ([545ec8c](https://github.com/TheGeeKing/hearth/commit/545ec8c4bc9b6bf3613cdc986b8450facb0e4069))
* **timeline:** never move the first-unread anchor backwards ([9dbb315](https://github.com/TheGeeKing/hearth/commit/9dbb3156f56779a356c6faf5190dafa9a158be75))
* **timeline:** show the new-messages line for messages missed while away ([eb8d0b3](https://github.com/TheGeeKing/hearth/commit/eb8d0b30b95ebbb5c138e4a45d2847973ed66f4b))


### Performance Improvements

* **mute:** look up muted rooms through a memoized set ([b1f31d2](https://github.com/TheGeeKing/hearth/commit/b1f31d2ed7694060be6da8f21d3215e369b40837))

## [1.2.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.1.0...hearth-v1.2.0) (2026-12-02)


### Features

* add system tray and desktop notifications ([c639154](https://github.com/TheGeeKing/hearth/commit/c639154b8ab8b193a13d2e8c930466262d08d306))


### Bug Fixes

* **csp:** allow same-origin fetches in release builds ([d42f3df](https://github.com/TheGeeKing/hearth/commit/d42f3df324ede68ef9ad283a03f08846bdb4abca))
* **emoji:** show a load error and retry instead of loading forever ([3af36aa](https://github.com/TheGeeKing/hearth/commit/3af36aa9a0687d38b897a40d5f0be317201044fc))
* **release:** match the local crate in Cargo.lock so release-please bumps it ([5a8dc69](https://github.com/TheGeeKing/hearth/commit/5a8dc69e326678b02da036f6dae706317d19dd8d))
* **rooms:** wait for a new room to reach the client before opening it ([1688a44](https://github.com/TheGeeKing/hearth/commit/1688a44e690fe172334a0a15e1893700857ce9c4))
* **timeline:** keep remounted rows at their last height ([fc5f63f](https://github.com/TheGeeKing/hearth/commit/fc5f63fd086d03789ea1d0c3a4d9a8ee9c4173fc))

## [1.1.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.0.0...hearth-v1.1.0) (2026-12-02)


### Features

* **media:** choose when animated images play ([f586d05](https://github.com/TheGeeKing/hearth/commit/f586d052eed4037161953822a4f31df0c37663ce))
* **previews:** fetch link previews through the homeserver ([beaac35](https://github.com/TheGeeKing/hearth/commit/beaac35c1174c7a7e277f74987342e2626998f9a))
* **previews:** skip link previews in encrypted rooms unless enabled ([627a4b6](https://github.com/TheGeeKing/hearth/commit/627a4b6cd7db59036d65584324339ae8a34276dd))
* **profile:** encrypt private aliases and notes at rest ([821ac98](https://github.com/TheGeeKing/hearth/commit/821ac9899292e47f5b4dee9929459dbc1afe90df))
* **settings:** add a toggle for link previews ([b76fb5f](https://github.com/TheGeeKing/hearth/commit/b76fb5fc6f2390668850309339671954d17b04de))
* **timeline:** fit-to-window image viewer and lighter timeline list ([bb065b5](https://github.com/TheGeeKing/hearth/commit/bb065b58eb4a4406a0156d77b563dde7e2e6158f))
* **timeline:** make links clickable and show dismissible previews ([fc488be](https://github.com/TheGeeKing/hearth/commit/fc488be6f181f51469fe56028e52e4ee4802e9ea))


### Bug Fixes

* **auth:** refuse homeservers that don't use https ([183aaee](https://github.com/TheGeeKing/hearth/commit/183aaeefed3ed65f25859ec776ae4d6a42b4908f))
* **auth:** register the OAuth client as Hearth ([b753351](https://github.com/TheGeeKing/hearth/commit/b753351333e9ff4572a9b65524da526669bdb199))
* **gifs:** stop redirects that leave the GIF providers' hosts ([14dc3e7](https://github.com/TheGeeKing/hearth/commit/14dc3e79c0c42c2b8665e28ad8141a41ac0729ec))
* **media:** make saved files safer to open on Windows ([0b0b93e](https://github.com/TheGeeKing/hearth/commit/0b0b93e9b5bdc65ed73965bb627d419605056201))
* **media:** only serve image, video and audio content types ([dc3d99b](https://github.com/TheGeeKing/hearth/commit/dc3d99b5eb7b1aa64a81eeeaa089501dd61496ae))
* **rooms:** show the other person's avatar in DMs ([0290cc3](https://github.com/TheGeeKing/hearth/commit/0290cc3d70c120fd306e9a634f32dd041d711b10))
* **security:** set a Content Security Policy for the webview ([b51d880](https://github.com/TheGeeKing/hearth/commit/b51d880788e64e0ed88883c8601a48c035dc1bfc))
* **settings:** reserve space so the close button no longer overlaps content ([ba670b4](https://github.com/TheGeeKing/hearth/commit/ba670b4439fdd2c42d476a40879d7af7a21e2e93))
* **settings:** stop sign-out nav item from rendering red text on red ([3282b3d](https://github.com/TheGeeKing/hearth/commit/3282b3d26f82a6d0d1079ef30700d6deae656bcc))
* **timeline:** keep the scroll position stable near the bottom ([19c070a](https://github.com/TheGeeKing/hearth/commit/19c070a39e773a430e2079eadb158e8d79051a23))
* **verification:** stop emoji picker styles from overlapping SAS labels ([c8d822f](https://github.com/TheGeeKing/hearth/commit/c8d822f9778fc1a9fc43529e03fffbeacc34bd43))


### Performance Improvements

* **media:** shrink big images, serve video in ranges, add open_media ([da03636](https://github.com/TheGeeKing/hearth/commit/da03636beb6347d8f6d2f6ab6e5ed52a70087a0d))
* **timeline:** unload media far from the viewport ([8236b2c](https://github.com/TheGeeKing/hearth/commit/8236b2cfd4ae0d9795a1392e5d7e57a0f497a8e4))
* **timeline:** unload message rows far from the viewport ([643c66a](https://github.com/TheGeeKing/hearth/commit/643c66afe790a664acbbb2d5ec5ad6203d44f992))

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
