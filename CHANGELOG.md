# Changelog

## [1.20.2](https://github.com/TheGeeKing/hearth/compare/hearth-v1.20.1...hearth-v1.20.2) (2027-01-02)


### Bug Fixes

* **timeline:** stop embeds, pictures and GIFs making the view jump while scrolling back ([#76](https://github.com/TheGeeKing/hearth/issues/76)) ([0d6dc74](https://github.com/TheGeeKing/hearth/commit/0d6dc74861062bd1377028d1373e336fb5117159))

## [1.20.1](https://github.com/TheGeeKing/hearth/compare/hearth-v1.20.0...hearth-v1.20.1) (2027-01-01)


### Bug Fixes

* **auth:** reliably delete an account's local data at sign-out ([#59](https://github.com/TheGeeKing/hearth/issues/59)) ([0d11da3](https://github.com/TheGeeKing/hearth/commit/0d11da34cda16a7ffd340f0cf8616e1c484077df))
* **deps:** bump base64 to 0.23 and jni to 0.22.5 ([#60](https://github.com/TheGeeKing/hearth/issues/60)) ([7500493](https://github.com/TheGeeKing/hearth/commit/750049320a98f64bd2abe1e75faba967321e94c2))
* **deps:** update ammonia and zbus for RUSTSEC-2026-0756 and 0752 ([#71](https://github.com/TheGeeKing/hearth/issues/71)) ([b5ce41d](https://github.com/TheGeeKing/hearth/commit/b5ce41d61c766152f07ef645b5152d0ec55b5663))
* **deps:** update zbus and zvariant for RUSTSEC-2026-0740 and 0741 ([#68](https://github.com/TheGeeKing/hearth/issues/68)) ([56d065e](https://github.com/TheGeeKing/hearth/commit/56d065e90c2a945ea961b9b420ded85a65e51c18))
* **invites:** wait for an invitation that is still being saved ([#67](https://github.com/TheGeeKing/hearth/issues/67)) ([25d308d](https://github.com/TheGeeKing/hearth/commit/25d308dae8005e1b0c39eba5435bcb90d23cbdb2))
* **spaces:** get the state of a joined room that sync left out ([#62](https://github.com/TheGeeKing/hearth/issues/62)) ([03cbe17](https://github.com/TheGeeKing/hearth/commit/03cbe17a7b163437ca2e2e57830ce3ce7a426773))
* **timeline:** pause between failed loads of older messages ([#58](https://github.com/TheGeeKing/hearth/issues/58)) ([b948aca](https://github.com/TheGeeKing/hearth/commit/b948aca076e852a72d18134daa9e9c48025b3a20))
* **timeline:** split days at local midnight, not UTC midnight ([#69](https://github.com/TheGeeKing/hearth/issues/69)) ([d42e883](https://github.com/TheGeeKing/hearth/commit/d42e8839ab8898f637542eec184c17d778af15cd))

## [1.20.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.19.0...hearth-v1.20.0) (2026-12-28)


### Features

* **viewer:** image arrows, choice of photo app or browser, and text sent before files ([#50](https://github.com/TheGeeKing/hearth/issues/50)) ([ebf51b0](https://github.com/TheGeeKing/hearth/commit/ebf51b016bc6060b4ca7e747fe41a86ec2ef2acd))


### Bug Fixes

* **android:** send picked files and pictures ([#51](https://github.com/TheGeeKing/hearth/issues/51)) ([c558ce4](https://github.com/TheGeeKing/hearth/commit/c558ce44809e8d0c79a222e6297e061f0ba8d8dd))
* **deps:** update zbus for RUSTSEC-2026-0724 ([#52](https://github.com/TheGeeKing/hearth/issues/52)) ([304bda0](https://github.com/TheGeeKing/hearth/commit/304bda0114428047d19f03696d6124472039f018))

## [1.19.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.18.0...hearth-v1.19.0) (2026-12-26)


### Features

* **android:** update the app from GitHub releases ([#48](https://github.com/TheGeeKing/hearth/issues/48)) ([05ee3ae](https://github.com/TheGeeKing/hearth/commit/05ee3aebcb51c083c5b0f21fff17c00d7b27dd05))

## [1.18.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.17.0...hearth-v1.18.0) (2026-12-26)


### Features

* **session:** sign in again without losing data, and encrypt drafts ([#45](https://github.com/TheGeeKing/hearth/issues/45)) ([74d670f](https://github.com/TheGeeKing/hearth/commit/74d670fb9775932858e6fdc499bab18ec8e8b765))


### Bug Fixes

* **timeline:** stop the view jumping while scrolling back ([#46](https://github.com/TheGeeKing/hearth/issues/46)) ([34bb3b2](https://github.com/TheGeeKing/hearth/commit/34bb3b2c6d0c5571121cce878783c931d5a5e03c))

## [1.17.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.16.0...hearth-v1.17.0) (2026-12-23)


### Features

* **gifs:** play linked GIFs, and add categories and favourites to the picker ([#41](https://github.com/TheGeeKing/hearth/issues/41)) ([bbda26a](https://github.com/TheGeeKing/hearth/commit/bbda26a5edcf2cf36e3d6ae0da998d2686f3e535))


### Bug Fixes

* **docs:** bring the screenshot mock up to date with the app ([99cfc84](https://github.com/TheGeeKing/hearth/commit/99cfc8497db19ba1e73a7940b71dc43a6a7a3b17))
* **ui:** stop the update banner adding a page scrollbar ([6999cd5](https://github.com/TheGeeKing/hearth/commit/6999cd5d6284bd4a82774982933b4d3674fafcc1))

## [1.16.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.15.1...hearth-v1.16.0) (2026-12-21)


### Features

* **links:** open a typed room address in the app ([91c3a36](https://github.com/TheGeeKing/hearth/commit/91c3a361f1533eccf954516df640c12d1eea0732))


### Bug Fixes

* **ci:** install the android-37.0 SDK platform in the release build ([#38](https://github.com/TheGeeKing/hearth/issues/38)) ([c34b4e5](https://github.com/TheGeeKing/hearth/commit/c34b4e58355b2b1de974d3b7520f69ff22fcda61))
* **deps:** update matrix-sdk to 0.20.1 for its security advisories ([3619b17](https://github.com/TheGeeKing/hearth/commit/3619b17eb833bac21ce343be3d38072622aadeef))
* **links:** do not link the server of a Matrix ID ([d44e1de](https://github.com/TheGeeKing/hearth/commit/d44e1de4c8e2e12bc4e1a1d5f1c5e55f5664b338))
* **mentions:** show a name when a mention only carries the user ID ([0f0e8c4](https://github.com/TheGeeKing/hearth/commit/0f0e8c4412a6aca9e3a29d3e2c643e2f7df05604))
* **test:** stop the attribute patterns backtracking exponentially ([7e20955](https://github.com/TheGeeKing/hearth/commit/7e2095512047822b3ca247fe56bb3e5b5c57a083))

## [1.15.1](https://github.com/TheGeeKing/hearth/compare/hearth-v1.15.0...hearth-v1.15.1) (2026-12-19)


### Bug Fixes

* **ci:** take the APK version from a component-prefixed release tag ([#36](https://github.com/TheGeeKing/hearth/issues/36)) ([a17e254](https://github.com/TheGeeKing/hearth/commit/a17e2549a63de07cac2793ca2501262ca3a47e32))

## [1.15.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.14.0...hearth-v1.15.0) (2026-12-19)


### Features

* **android:** add the Android app ([#22](https://github.com/TheGeeKing/hearth/issues/22)) ([4fe5645](https://github.com/TheGeeKing/hearth/commit/4fe56454d7dd30a493f4529db8816c8bcf29482a))
* close the gaps with Element in spaces, rooms, messages and settings ([#30](https://github.com/TheGeeKing/hearth/issues/30)) ([e417f3b](https://github.com/TheGeeKing/hearth/commit/e417f3b73bd198981f93875d8c5fb4939aad0d01))

## [1.14.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.13.0...hearth-v1.14.0) (2026-12-16)


### Features

* **crypto:** start verifying another person ([#24](https://github.com/TheGeeKing/hearth/issues/24)) ([a3fe2ab](https://github.com/TheGeeKing/hearth/commit/a3fe2ab1b15d3b751458a6647a49b0a5e928999b))


### Bug Fixes

* **composer:** keep people with the same name apart in a returned message ([ce08a3a](https://github.com/TheGeeKing/hearth/commit/ce08a3aa8d1a021a40d90542986f533b039c6b63))
* **composer:** keep tagging those picked while a file uploads ([e1e5b76](https://github.com/TheGeeKing/hearth/commit/e1e5b76a24924c940d1d4ae5c54fc498cc149901))
* **composer:** keep text added while files upload ([a24f456](https://github.com/TheGeeKing/hearth/commit/a24f45608e643724779652c080078bc53aa0b9d8))
* **composer:** keep the reply or edit of a message that fails to send ([5f74251](https://github.com/TheGeeKing/hearth/commit/5f742517d223455473f2732c4e849a841fa244e9))
* **composer:** stop the reactivity warnings when mentioning someone ([5f857ab](https://github.com/TheGeeKing/hearth/commit/5f857abfa0f3a56027801820468c1542a29500c6))
* **crypto:** answer verification requests sent in a chat ([#21](https://github.com/TheGeeKing/hearth/issues/21)) ([60c81f7](https://github.com/TheGeeKing/hearth/commit/60c81f788bb259b24f5e1bff54a8c0a79a9ef5c0))
* **dialogs:** give the focus back when a dialog closes ([168f48f](https://github.com/TheGeeKing/hearth/commit/168f48ffe7da5687310d013ef72c8b27d2ff9775))
* **dialogs:** show them above the profile card and the settings ([0652e0f](https://github.com/TheGeeKing/hearth/commit/0652e0f139cb8085b3a277e3c7a623a909828880))
* **dialogs:** take the keyboard, and close only the top one with Escape ([926ceb7](https://github.com/TheGeeKing/hearth/commit/926ceb7e517fb7036b252e1ea2b00c94d85b602f))
* **pickers:** leave Escape to a window opened over the picker ([f8873d1](https://github.com/TheGeeKing/hearth/commit/f8873d1bf069a3bb61973e86c5fd5c64d4522c22))
* **pickers:** put the cursor in the emoji search ([6a37536](https://github.com/TheGeeKing/hearth/commit/6a37536acc452a3c7a9926e9ccab04fcfb232ae9))
* **rooms:** don't reopen a room that was left when picking its space ([7888377](https://github.com/TheGeeKing/hearth/commit/7888377480db8e5dec0119e60862aafee36fa5c8))
* **search:** go back to the search box on Ctrl+F ([baf5244](https://github.com/TheGeeKing/hearth/commit/baf52447d3bbaa97bc5d9b7d49e0b21fb6818408))
* **search:** leave the focus in a window opened over the search ([fff75ca](https://github.com/TheGeeKing/hearth/commit/fff75ca4a563b46a1601fe2796a4caaef76a7e56))
* **threads:** don't open a room or thread that was already left ([7463b83](https://github.com/TheGeeKing/hearth/commit/7463b8374bf4fbc413f3bda03ca3b54443e3a99c))
* **threads:** keep an open thread alive when old history is freed ([87b50ca](https://github.com/TheGeeKing/hearth/commit/87b50ca46b1ad1ed402dd64ff97d0cd00935ca88))
* **threads:** leave Mark as unread out of the menu in a thread ([d735657](https://github.com/TheGeeKing/hearth/commit/d73565755ac0c4db05274154fa577a3c22fb513a))
* **threads:** let a thread's error be dismissed ([58a6107](https://github.com/TheGeeKing/hearth/commit/58a6107aaa5084b1f4680f6c66881cbc9cdc7552))
* **threads:** show every reply when reopening a thread ([0878bce](https://github.com/TheGeeKing/hearth/commit/0878bce515197e2e5fccc4d9c0ff5268a06f9295))
* **timeline:** don't count messages that were on screen as new ([930dc10](https://github.com/TheGeeKing/hearth/commit/930dc106d73052a924c6f0b47c4c3694f0ce9429))
* **timeline:** free the old history once a thread is closed ([f31320a](https://github.com/TheGeeKing/hearth/commit/f31320ae7f3b081c8307c5bd405fb9f6ee876d35))
* **timeline:** land on messages that are not rendered ([1320580](https://github.com/TheGeeKing/hearth/commit/1320580445aa5a28cad7564b20bdcb331ab0c9bd))

## [1.13.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.12.0...hearth-v1.13.0) (2026-12-10)


### Features

* **timeline:** copy a message or a link from the right-click menu ([085f6f1](https://github.com/TheGeeKing/hearth/commit/085f6f1402f96a39caaad1115c24a9790412530e))


### Bug Fixes

* **calls:** keep the call frame away from Tauri commands on Windows ([be25560](https://github.com/TheGeeKing/hearth/commit/be25560f95f1f738864bb1b4a823a9597cfd3c44))
* **composer:** delete an account's drafts when it signs out ([1c94afd](https://github.com/TheGeeKing/hearth/commit/1c94afd88dfa0dd3b19633e1334e3f7a4c8cbf15))
* **media:** delete opened attachments at startup and sign-out ([a84ab6d](https://github.com/TheGeeKing/hearth/commit/a84ab6d4bda019325ba0c5d30bf36b54cefa64ac))
* **media:** only open real pictures with the default app ([672aac0](https://github.com/TheGeeKing/hearth/commit/672aac09951527aec8bb2b92093d0b270b6afe15))
* **media:** only send files the user dropped ([aef68d9](https://github.com/TheGeeKing/hearth/commit/aef68d9e2e4f85868589a471c6378e43c90fd516))
* **settings:** space out toggle cards on every page ([3a03b35](https://github.com/TheGeeKing/hearth/commit/3a03b350c87ae3486393f7ae3c10a44b6478041a))
* **timeline:** show where links in formatted messages go ([229ed9d](https://github.com/TheGeeKing/hearth/commit/229ed9dc0510695c0e7a0ecb761b500b6f29da2e))

## [1.12.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.11.0...hearth-v1.12.0) (2026-12-09)


### Features

* **composer:** keep unsent messages per room and thread ([700e7ff](https://github.com/TheGeeKing/hearth/commit/700e7ff44af18f94f6287b4fbee2a1604e6dbe09))


### Bug Fixes

* **chat:** read the own user id and context-menu handlers reactively ([a57dea0](https://github.com/TheGeeKing/hearth/commit/a57dea050cb50b556417a7d6ad5731cdbdbb8500))
* **chat:** reset account state after disposal, not inside it ([1287eff](https://github.com/TheGeeKing/hearth/commit/1287eff06a3912ae61978780e339bf22f7be8a7f))
* **deps:** bump serde_json to 1.0.157 and pin-project-lite to 0.2.19 ([bcccb0f](https://github.com/TheGeeKing/hearth/commit/bcccb0f4af2ad8630abbbba70b2dcfa6adada281))
* non-keyed suggestion lists, reactive profile target, honest switches ([36b78bc](https://github.com/TheGeeKing/hearth/commit/36b78bce70d75e30c5509f0658611189dd19b526))
* **permissions:** show the picked rank while the change is on its way ([b5ec889](https://github.com/TheGeeKing/hearth/commit/b5ec88996084fcca4abb2f7a7c2f37e0664867b9))
* **pickers:** derive the GIF provider in a memo, close the panel from its toggle ([e8cd360](https://github.com/TheGeeKing/hearth/commit/e8cd3601addf0c01aea04c2d44631436e0f97e64))
* read the new value, not the old one, after a write ([17974d8](https://github.com/TheGeeKing/hearth/commit/17974d8bc2324eff3940cebd3138f72bc7f03cba))
* **rooms:** keep room identity when the room list is re-sent ([c09397c](https://github.com/TheGeeKing/hearth/commit/c09397caf88215112e6288bdbc0367e60a396e06))
* **rooms:** serialize room opening so quick switches don't leave the room closed ([860741e](https://github.com/TheGeeKing/hearth/commit/860741e5411a4c733060bfd11dc032a54ed3bc9a))
* **sync:** restart the sync service after it fails and wait out outages ([4a6ad11](https://github.com/TheGeeKing/hearth/commit/4a6ad11948af0dfcb6e2d262244d02cd4be66110))
* **timeline:** link the person who made a room change on every state line ([8ca2e97](https://github.com/TheGeeKing/hearth/commit/8ca2e971faa0a9e5f00d0c2a07f5d38f403f9c0d))
* write spellcheck as the string "false" ([1db2f9e](https://github.com/TheGeeKing/hearth/commit/1db2f9ef730fc4edce16fe6999bce59eec2b38d2))

## [1.11.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.10.0...hearth-v1.11.0) (2026-12-06)


### Features

* **members:** add a member list panel to the room header ([193882a](https://github.com/TheGeeKing/hearth/commit/193882aa44c4d07b378b7bbd4bb72660a0207fe5))
* **timeline:** open the profile of the user named in membership events ([a20007c](https://github.com/TheGeeKing/hearth/commit/a20007c6155d458b1f88f4c7ae61879d0ccca0d2))


### Bug Fixes

* **emoji:** dedupe quick reactions that differ only by variation selector ([ade8e79](https://github.com/TheGeeKing/hearth/commit/ade8e79623422222941824849fb54ac18d443477))
* **settings:** name moderator and admin ranks for members who can't edit ([36779f3](https://github.com/TheGeeKing/hearth/commit/36779f396db364edc553dd56d5480cf5806c80fc))
* **settings:** show added and removed keywords right away ([13e55c5](https://github.com/TheGeeKing/hearth/commit/13e55c58e787a9de011a45586351a7ba85c96155))
* **settings:** space out the notification rule rows ([4aabc7d](https://github.com/TheGeeKing/hearth/commit/4aabc7d05bf563c0134ee9cc6c289d2168cc7270))
* **settings:** stop the GIF send mode options from collapsing ([21704c6](https://github.com/TheGeeKing/hearth/commit/21704c64dbe00150f4118ab56364583350cf221e))
* **thread:** keep the thread chip icon and count from shrinking ([f9dafde](https://github.com/TheGeeKing/hearth/commit/f9dafdefc0d9b0008cba3082fa71c885ad1a962a))

## [1.10.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.9.0...hearth-v1.10.0) (2026-12-04)


### Features

* **calls:** enable WebRTC and media permissions in WebKitGTK ([2d21308](https://github.com/TheGeeKing/hearth/commit/2d21308771746aa77f4ff8a2096524feac18c672))
* **calls:** explain when this system can't make calls ([eebea13](https://github.com/TheGeeKing/hearth/commit/eebea137f4a9de79e2920430ecbaa0509430187d))
* **updater:** only self-update AppImage builds on Linux ([267efe9](https://github.com/TheGeeKing/hearth/commit/267efe932eabd19bc5f0960d4fe2d54b9560384a))


### Bug Fixes

* **calls:** bundle the Element Call build with the app ([77cb871](https://github.com/TheGeeKing/hearth/commit/77cb871d6fdc0f4f6a89de552d02b0e943d07be8))
* **linux:** disable the WebKitGTK DMA-BUF renderer on NVIDIA ([83810c5](https://github.com/TheGeeKing/hearth/commit/83810c5c8ad82e2e132a86b0c8019825852ac700))
* **session:** use the Secret Service credential store on Linux ([8730ac0](https://github.com/TheGeeKing/hearth/commit/8730ac0e594158d0488f2eba3870a14a66140be0))
* **settings:** don't close to the tray by default on Linux ([3d4d668](https://github.com/TheGeeKing/hearth/commit/3d4d6683502ee713efaafc4e0468a0a0f05aa674))
* **tray:** keep the Windows-only badge glyphs out of other builds ([f3c64e2](https://github.com/TheGeeKing/hearth/commit/f3c64e2187ed693c2413641a49c0accdae3394a9))

## [1.9.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.8.0...hearth-v1.9.0) (2026-12-04)


### Features

* **links:** use the full IANA TLD list with a separate exclusion list ([399fea4](https://github.com/TheGeeKing/hearth/commit/399fea463c4afd2fd27bc59c80325a2812ff7323))
* **spaces:** add space settings and a mute submenu to the right-click menu ([f7bfe5a](https://github.com/TheGeeKing/hearth/commit/f7bfe5a8965b71e69226b54e60645d728e47dd50))
* **timeline:** link bare URLs, www. links and domains with a known TLD ([0ca906a](https://github.com/TheGeeKing/hearth/commit/0ca906ac1744445b0db391c2f5ecf35be64912e1))
* **timeline:** show who has read a message as a stack of avatars ([6ac8df3](https://github.com/TheGeeKing/hearth/commit/6ac8df345536b7a552dca94ac05befad01bb3e0b))


### Bug Fixes

* **timeline:** keep the seen-by avatars out of the message flow ([a3ded23](https://github.com/TheGeeKing/hearth/commit/a3ded2308a1e578491679ebb53c60622e0f981e6))
* **unread:** move the fully-read marker when marking a room as read ([ac52a12](https://github.com/TheGeeKing/hearth/commit/ac52a12d119146daaf5d03f04cbf837d221b226b))

## [1.8.0](https://github.com/TheGeeKing/hearth/compare/hearth-v1.7.0...hearth-v1.8.0) (2026-12-03)


### Features

* **backup:** add a key backup page to settings ([0ad818c](https://github.com/TheGeeKing/hearth/commit/0ad818c5170d8198c21e51732e5ed80d43089135))
* **backup:** add key backup status, new recovery key and turn-off commands ([7575698](https://github.com/TheGeeKing/hearth/commit/757569886efedc9f0bc53ac03e814f9029ca65f0))
* **calls:** host Element Call through the SDK widget driver ([4faf566](https://github.com/TheGeeKing/hearth/commit/4faf5665484cb833306a068a62075d82b0f15b6c))
* **calls:** show a call in a frame from the room header ([38dca56](https://github.com/TheGeeKing/hearth/commit/38dca5671c90348e00cdaed8e99813aef16668ac))
* **chat:** send and show typing notices ([740153d](https://github.com/TheGeeKing/hearth/commit/740153d9a662c0113a784cf6df9657d54519254f))
* **devices:** add a Sessions page to settings ([fb4c714](https://github.com/TheGeeKing/hearth/commit/fb4c7143f4c2d5bb3024ea1702cadade99f990ac))
* **devices:** list, rename, sign out and verify account sessions ([2f8fbf9](https://github.com/TheGeeKing/hearth/commit/2f8fbf9fcb236370b42d2163c3462d1cbe49ac87))
* **encryption:** add a Try again button to undecryptable messages ([1e30917](https://github.com/TheGeeKing/hearth/commit/1e309174287b2bb59c5e4004a08951d434b1ac53))
* **encryption:** explain undecryptable messages and add a retry command ([93c9d4e](https://github.com/TheGeeKing/hearth/commit/93c9d4e6d697231b48e508531fd1d30150093c27))
* **encryption:** flag messages from unverified devices or changed identities ([d0ea577](https://github.com/TheGeeKing/hearth/commit/d0ea5776bb6d54ac3a4b6494935599a50b9156bb))
* **knocking:** ask to join from the directory and review requests ([e2bcdd1](https://github.com/TheGeeKing/hearth/commit/e2bcdd19a2cbe4b3445d2f381200a0b4bfa4d13a))
* **knocking:** ask to join rooms and answer join requests ([9b68aee](https://github.com/TheGeeKing/hearth/commit/9b68aee68fc48a43c1a316b83629c8ad2bd957c7))
* **location:** add a location card and a share-location dialog ([63c30fc](https://github.com/TheGeeKing/hearth/commit/63c30fc065ff3c93ae5de662054fc571c926d9d8))
* **location:** share your live location and see other people's ([5a13252](https://github.com/TheGeeKing/hearth/commit/5a132526119caa46a004cf2fb66c2d710187fcbe))
* **location:** show and send location messages ([7261179](https://github.com/TheGeeKing/hearth/commit/7261179f8aa4ee0fafe340e089bf96e52c7d687a))
* **location:** start, update and stop live location shares ([db421ae](https://github.com/TheGeeKing/hearth/commit/db421ae43cf441d806d62edbca75c140911caa1c))
* **messages:** draw maths in messages with KaTeX ([c546462](https://github.com/TheGeeKing/hearth/commit/c546462a79aa843be6211a8600ddc80f8b9e5978))
* **messages:** hide spoilers until clicked ([541bee4](https://github.com/TheGeeKing/hearth/commit/541bee46f1152eb05e2a03cd76da8ed822062cc7))
* **messages:** keep incoming maths and send double-dollar formulas ([f9600ec](https://github.com/TheGeeKing/hearth/commit/f9600ecb32038a18645111a9f52c71ff139a15ba))
* **messages:** keep incoming spoilers and send ||spoilers|| ([e22fd29](https://github.com/TheGeeKing/hearth/commit/e22fd29dfa0ce55f0f148e82109a5fbde109f16b))
* **notifications:** add account notification rules to settings ([1fef283](https://github.com/TheGeeKing/hearth/commit/1fef28367747c4dc07148605be0cf881f52f3573))
* **notifications:** choose what notifies you per room from the room menu ([1d7cdc3](https://github.com/TheGeeKing/hearth/commit/1d7cdc38cc104119cc30c7bedfaa40d8ccfd2b24))
* **notifications:** read and edit the account's push rules ([c0da401](https://github.com/TheGeeKing/hearth/commit/c0da401811223881d8131819dbb1e5dce23a3189))
* **notifications:** read and set the notification mode of one room ([a0a8fe4](https://github.com/TheGeeKing/hearth/commit/a0a8fe4fefef2bad3c68ec16b0c56f6f58ca5cee))
* **pins:** add a pinned messages panel to the room header ([21b165a](https://github.com/TheGeeKing/hearth/commit/21b165a4336a366f03c3659637ee41cb33a90759))
* **polls:** add a poll card and a create-poll dialog ([af6caed](https://github.com/TheGeeKing/hearth/commit/af6caeda33ed4cf104d5fb47fdf64e15cad12603))
* **polls:** create, vote in and end polls, and show them in the timeline ([8f07864](https://github.com/TheGeeKing/hearth/commit/8f078646c6638e50ced57e9fd0bd0bac4162156c))
* **presence:** add a command that looks up whether people are online ([03ac3b8](https://github.com/TheGeeKing/hearth/commit/03ac3b82d68d2e85a84d7483d4ba406248089003))
* **presence:** show who is online on direct messages and profile cards ([83b5b35](https://github.com/TheGeeKing/hearth/commit/83b5b35487eaa413b0ecd0f5474ce9635e702a3c))
* **rooms:** add a room settings dialog ([d34b9ac](https://github.com/TheGeeKing/hearth/commit/d34b9acf0f83a3019aa6cc7be26a1e35845927ee))
* **rooms:** add room upgrade info and an upgrade command ([69c62d8](https://github.com/TheGeeKing/hearth/commit/69c62d8b12b054ee55c534010465aee6cc1467ff))
* **rooms:** edit room permissions from the settings dialog ([7002cf0](https://github.com/TheGeeKing/hearth/commit/7002cf00ff009875312a0f7e59cebd8c7c04baee))
* **rooms:** expose favourite and low-priority tags and a command to set them ([6a962be](https://github.com/TheGeeKing/hearth/commit/6a962bed973ea9ee355a646ce41076e62928992b))
* **rooms:** list favourite and low-priority rooms in their own sections ([6004f8d](https://github.com/TheGeeKing/hearth/commit/6004f8d162683edace8b9064ed77ae48ed8978fc))
* **rooms:** list, add, remove and choose the main room address ([7199eb7](https://github.com/TheGeeKing/hearth/commit/7199eb77500949f5e23d3f52ddbd319a88288011))
* **rooms:** manage room addresses from the settings dialog ([44e4ba2](https://github.com/TheGeeKing/hearth/commit/44e4ba2689e2ea683870ede9cdaeb69fbb4be621))
* **rooms:** read and change the rank each room action requires ([78d6217](https://github.com/TheGeeKing/hearth/commit/78d62175b9d9c0c07683e2f0004725005fa2b645))
* **rooms:** upgrade a room from its settings and link to the new one ([be93ed2](https://github.com/TheGeeKing/hearth/commit/be93ed23c410ed9967b3f05fd8bdf143f14e0652))
* **search:** add a message search panel ([4ee807f](https://github.com/TheGeeKing/hearth/commit/4ee807f9f537969d941897df86a4281baf80d93c))
* **search:** index messages with an encrypted, typo-tolerant engine ([a8bf9f7](https://github.com/TheGeeKing/hearth/commit/a8bf9f735b299bdd4fc07f19c79667b1231a2e2a))
* **timeline:** add a command returning a message's raw event ([d78409d](https://github.com/TheGeeKing/hearth/commit/d78409dd2412af2d9db712ab9356e4e164a18a6f))
* **timeline:** add View source to the message menu ([89dc379](https://github.com/TheGeeKing/hearth/commit/89dc3791b576db658f15f071d673cdb5289213c5))
* **timeline:** describe room state changes in plain sentences ([b39bea1](https://github.com/TheGeeKing/hearth/commit/b39bea13780c968c2e1257fb8319b720ab0e24a4))
* **timeline:** link pin events to the pinned message ([ff5bb23](https://github.com/TheGeeKing/hearth/commit/ff5bb237bc4a6a335856e959190c547d6a2c875b))
* **timeline:** render formatted message bodies ([41b9afa](https://github.com/TheGeeKing/hearth/commit/41b9afab67c4c977cc14e6acbaa99519b2885034))
* **timeline:** show who has read each message ([ea640c2](https://github.com/TheGeeKing/hearth/commit/ea640c2755660720fcddb72c03fdbf8a3f690bc9))


### Bug Fixes

* **background:** stop recounting unread rooms from disk on every sync ([11ed7e5](https://github.com/TheGeeKing/hearth/commit/11ed7e558c11e7c077854f9872f7dd55e93bddba))
* **timeline:** don't bring back the New divider after sending a message ([9981ecd](https://github.com/TheGeeKing/hearth/commit/9981ecd1451605f1b65741a1b783c36b16218038))
* **timeline:** show Element pings as the person's name ([cf30b14](https://github.com/TheGeeKing/hearth/commit/cf30b14d44199eb290e7408fde0961cfff70db06))
* **tray:** keep a single app instance and focus it on relaunch ([9288365](https://github.com/TheGeeKing/hearth/commit/928836532d14a691c0f8de12ead8325da1f5301e))
* **tray:** keep the taskbar button flashing amber until focused ([68fa7d7](https://github.com/TheGeeKing/hearth/commit/68fa7d7e810881ee5913067498b73b1a6ed7cc38))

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
