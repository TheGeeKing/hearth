# Matrix feature parity

How much of the Matrix client-server surface Hearth covers today. This is a
hand audit of the code (`src-tauri/src/*.rs`, `src/*.tsx`) against the spec and
against what a full client such as Element offers. It is an estimate, not a
test result, so re-check a row before relying on it.

Hearth is built on `matrix-sdk` / `matrix-sdk-ui` 0.20 (sliding sync, OAuth
login, the SDK timeline), so the protocol plumbing is mostly there. The gaps are
mainly in what the UI exposes and in how timeline events are rendered.

**Legend:** ✅ done · 🟡 partial · ❌ not started

## Summary

| Measure | Estimate |
| --- | --- |
| Everyday chat (read, write, react, reply, media, E2EE, DMs, invites) | **~79%** |
| Room and space administration | **~40%** |
| Rendering of timeline events (incoming) | **~80%** |
| Whole client, against an Element-class feature set | **~79%** |

The "Room setting changed (m.room.…)" lines used to come from a single generic
string in [`content_view`](../src-tauri/src/timeline_view.rs). Most state events
now have their own sentence (`other_state_text`). Remaining generic wording
covers call, widget and unknown state.

## Messages and timeline

| Feature | Status | Notes |
| --- | --- | --- |
| Text, notice, emote (`m.text`, `m.notice`, `m.emote`) | ✅ | Markdown on send. |
| Images, video, audio, files | ✅ | Captions and thumbnails supported. Voice messages are not distinguished from audio. |
| Stickers, custom emoji, sticker packs | ✅ | Beyond the spec: pack store and pack spaces. |
| GIFs | ✅ | Sent as links through a GIF provider, not a spec feature. |
| Edits | ✅ | |
| Redactions (delete) | ✅ | Shown as "Message deleted". |
| Replies | ✅ | |
| Threads | ✅ | Side panel with its own timeline. |
| Reactions | ✅ | |
| Mentions (user pings) | ✅ | Linked in the formatted body. Room pings (`@room`) not verified. |
| Forward | ✅ | |
| Pinned messages | ✅ | Panel in the room header, pin events link to the message. |
| Report content | ✅ | |
| Link previews | ✅ | |
| Formatted (HTML) bodies, incoming | ✅ | Sanitized in the backend (spec tag set, no images or styles), with mention pills and highlighted code. Inline images are not shown. |
| Polls | ✅ | Create (question, up to 20 answers, single or multiple choice, results hidden until the end or not), vote, end your own poll. Uses the `org.matrix.msc3381.poll.*` events the SDK timeline understands. Editing a poll is not supported. |
| Location sharing | ✅ | Static locations (`m.location`) show as a card with the coordinates, "Open in OpenStreetMap" and copy; send your current position (if Windows allows it), typed coordinates or a pasted map link. Live location (beacons): share for 15 minutes, 1 hour or 8 hours from the same dialog; Hearth sends your position every 30 seconds while it runs, a bar above the room shows the share with Stop (and Resume after a restart), and other people's live shares show their latest position and when they end. No embedded map (tiles would tell a map server where the place is), so shares open in the browser. Positions are only sent while Hearth is open. |
| Spoilers | ✅ | Incoming `data-mx-spoiler` text is hidden until clicked (with its reason shown). Type `||hidden||` to send one; the plain body says `[spoiler]`. |
| Maths | ✅ | Incoming `data-mx-maths` (inline and block) is drawn with KaTeX as MathML, loaded on first use; a formula that doesn't parse shows its source. Type `$$x^2$$` to send one (alone on its line it is a block). Links, macros that loop and huge formulas are refused. |
| Custom HTML styling | ❌ | Colours and fonts from senders are dropped on purpose. |
| Message search | ✅ | Local index, encrypted on disk (key in the Credential Manager). Typo tolerant, prefix and accent insensitive, ranked by matched words, typos, proximity and recency. Covers this room or all rooms, including encrypted ones. Covers new messages, what the timeline loads, and the last 90 days read in the background. Phrases and filters (sender, date) are not supported yet. |
| Unable to decrypt | ✅ | Each message says why when the SDK knows (sent before you joined, before this session was set up, from an unverified session). "Try again" fetches the keys from the server backup and decrypts again; the SDK asks your other sessions for keys by itself. No manual "request keys from device X". |
| View source | ✅ | Right-click a message: the raw event as delivered (decrypted for encrypted rooms), pretty-printed, with the latest edit when there is one, and a copy button. Only for messages the server has confirmed. |

## State events in the timeline

These are the events behind the "Room setting changed" lines. Each one needs a
sentence of its own (the SDK already provides the previous and new content).

| Event | Status | What is shown today |
| --- | --- | --- |
| `m.room.member` (join, leave, invite, kick, ban, knock) | ✅ | "X joined the room" and similar. |
| `m.room.member` profile change | ✅ | Says whether the name or the picture changed, with the old and new name. |
| `m.room.power_levels` | 🟡 | Only per-user rank changes. Permission changes show as "changed a room setting". |
| `m.room.pinned_events` | ✅ | |
| `m.room.name` | ✅ | A sentence. |
| `m.room.topic` | ✅ | A sentence. |
| `m.room.avatar` | ✅ | A sentence. |
| `m.room.canonical_alias` | ✅ | A sentence. |
| `m.room.join_rules` | ✅ | A sentence. |
| `m.room.history_visibility` | ✅ | A sentence. |
| `m.room.guest_access` | ✅ | A sentence. |
| `m.room.encryption` | ✅ | "turned on end-to-end encryption". |
| `m.room.create` | ✅ | A sentence. |
| `m.room.tombstone` (room upgrade) | ✅ | A sentence, and a bar above the room links to the new one. |
| `m.room.server_acl` | ✅ | A sentence. |
| `m.room.third_party_invite` | ✅ | A sentence. |
| `m.space.child` / `m.space.parent` | ✅ | A sentence. |
| Call and widget state (`m.call.member`, `im.vector.modular.widgets`) | 🟡 | "changed a room setting". The raw event type is no longer shown. |

Cheapest fix: map the SDK's `AnyOtherStateEventContentChange` variants to
sentences in `timeline_view.rs`, the same way `pin_change_text` and
`rank_change_text` already do. Hide events that carry no meaning for a reader
(for example `m.room.create`, widget and call-member state) instead of printing
their type.

## Rooms, spaces and membership

| Feature | Status | Notes |
| --- | --- | --- |
| Room list with unread and highlight counts | ✅ | Sliding sync room list. |
| Spaces (rail) | 🟡 | Browsing yes. Creating, editing and managing a space no. |
| Direct messages (start, list) | ✅ | |
| Create room | 🟡 | Basic creation. Options are limited. |
| Join by alias or ID, public room directory | ✅ | |
| Invites (view, accept, decline, send) | ✅ | |
| Leave room | ✅ | |
| Kick, ban, unban | ✅ | |
| Per-user rank (power level) | ✅ | Presets only (Muted, Default, Moderator, Admin). |
| Edit room name, topic, avatar | ✅ | Room settings dialog from the room header, limited by the user's power levels. |
| Edit room settings (join rules, history visibility, alias, permissions) | 🟡 | Join rule (invite-only or public), history visibility and addresses are editable. Addresses: list, add and remove those on your homeserver, and choose the main one. Permissions: the rank needed to send, invite, kick, ban, delete messages and change the name, picture, topic and other settings. Not covered: publishing to the room directory, per-event-type and per-user custom levels, and space-restricted joining. |
| Room upgrade | ✅ | Room settings shows the room version and upgrades it to a version the server offers, then opens the new room. A replaced room shows a bar with a link to its successor. Members are not invited automatically, and there is no "upgrade to new version" prompt for rooms the server has marked unsafe. |
| Knocking (request to join) | ✅ | Rooms in the directory that need approval show "Ask to join" with an optional message. Requests you sent are listed under "Requests sent" and can be cancelled. Admins see a bar above the room to let people in, decline or ban. Knocking by typed address only works through the directory (the address box still tries a plain join). |
| Room member list | ✅ | |
| Mark unread, mark read | ✅ | |
| Ignore user | ✅ | |
| Room tags (favourites, low priority) | ✅ | Right-click a room: add to favourites or move to low priority. Favourites are listed first and low priority last, in every view. Stored as the account's `m.favourite` / `m.lowpriority` tags, so Element shows the same. Custom tags and ordering within a tag are not supported. |

## Presence and ephemeral data

| Feature | Status | Notes |
| --- | --- | --- |
| Read receipts and read marker | ✅ | Own receipts sent. "Seen by" line under the last message each person has read. |
| Typing indicators | ✅ | Sent while you write (can be turned off in settings) and shown above the composer. |
| Presence (online, away) | 🟡 | Others only: a green or amber dot on direct-message avatars, and "Online", "Away" or "Last active …" (with their status message) in the profile card. Looked up from the server once a minute for the people on screen, since sliding sync carries no presence; servers with presence off show nothing. Your own status is not set or changeable. |

## Encryption and account

| Feature | Status | Notes |
| --- | --- | --- |
| End-to-end encryption (Olm, Megolm) | ✅ | Provided by the SDK. |
| Device verification (SAS emoji) | ✅ | Your own sessions, and other people: from their profile or the right-click menu on their name, or when they ask in a chat. |
| Cross-signing and secret storage | ✅ | Recovery key flow. |
| Key backup | ✅ | Settings > Key backup: shows recovery and backup state, sets up or unlocks recovery, starts a missing backup, makes a new recovery key, turns recovery off. Restoring old keys on demand and a per-room backup view are not there. |
| Device list and remote sign-out | ✅ | Settings > Sessions: rename, verify another session, sign out one or all others (asks for the password when the server wants it). OAuth accounts get a link to their provider's account page instead. |
| Password login | ✅ | |
| OAuth / OIDC login | ✅ | |
| Multiple accounts | ✅ | |
| Profile (name, avatar) editing | ✅ | |
| Push rules / notification settings | 🟡 | Settings > Notifications edits the account's rules on the server: all on/off, default for one-to-one and group rooms, mentions, @room, invites, reactions, room upgrades, bot messages, keywords. Desktop notifications follow them. Right-click a room to set it to every message, mentions and keywords, or nothing, or back to the default. Custom rules and sounds are not editable; the timed per-room mute is local. |
| Account data sync (settings across devices) | 🟡 | Used for packs and notes. |
| Deactivate account, change password | ❌ | |

## Calls and integrations

| Feature | Status | Notes |
| --- | --- | --- |
| Voice and video calls (1:1, MatrixRTC, Element Call) | ❌ | |
| Widgets and integrations | ❌ | |
| Bridged-room niceties | ❌ | Nothing specific. |

## Suggested order of work

Ordered by how visible the gap is against how little it costs.

1. ~~**State event sentences.**~~ Done except power-level permission changes and the tombstone link. Name, topic, avatar, encryption, join rules,
   history visibility, tombstone, alias, plus profile changes with real detail.
   Hide the noise. Small, local to `timeline_view.rs`, and removes the
   "Room setting changed" lines. Raises timeline rendering from ~35% to ~70%.
2. ~~**Incoming HTML bodies.**~~ Done.
3. ~~**Typing indicators and other people's read receipts.**~~ Done (receipts show names, not avatars yet).
4. ~~**Room settings screen.**~~ Done for name, topic, picture, join rule and history. Addresses, permissions and room upgrade done.
5. ~~**Message search.**~~ Done (see the table). Next: phrase queries and sender/date filters.
6. ~~**Polls**~~ and ~~**location**~~ (static) done. Live location done. An opt-in map preview is left.
7. ~~**Device list**~~ done. Key backup screen done too. Notification settings done.
8. **Calls.** Largest item by far.

Doing 1 to 3 would move the whole-client estimate to roughly 50%.
