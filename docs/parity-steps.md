# Parity plan: exact steps for waves 2 and 3

Companion to [parity-plan.md](parity-plan.md). The plan says what and why; this file
says how, step by step. Follow the steps in order, one commit per step unless it says
otherwise. If a step contradicts the code you find, stop guessing: take the smallest
change that gives the described behaviour, and say so in the report.

**Done means**, for every step: the behaviour works, the listed tests exist and pass,
the new test for a bug fails without its fix, and `tsc`, unit tests and clippy are
clean before the commit. The full checks (plan, section 4) run at the end of the package.

**Patterns to copy, not reinvent**

| Need | Copy from |
| --- | --- |
| A Rust command file (client, `get_room`, `err`, tests with mocks) | `src-tauri/src/room_menu.rs`, `links.rs`, `people.rs` |
| A window with a form | `src/rooms/InvitePeople.tsx` |
| A menu with permissions and submenus | `src/RoomMenu.tsx` |
| A window opened from anywhere | `src/lib/dialogs.ts` + `src/RoomDialogs.tsx` |
| Choosing people | `src/PeoplePicker.tsx` |
| Loading data in a component | `createMemo(() => promise)` under `<Async failed="Could not …">` |
| Browser tests | `e2e/room-menu.spec.ts` (fixtures `app`, `problems`, `fake.hold`) |

**Order and ownership**

```
Prep (P)   alone, first      data and seams the others compile against
WP6 WP7 WP8 WP9              in parallel, after P is merged
WP10                         alone, last
```

| Files | Owner |
| --- | --- |
| `Chat.tsx`, `RoomList.tsx`, `RoomMenu.tsx`, `lib/spaces.ts`, `rooms/NewRoom.tsx`, `rooms/InviteView.tsx`, `rooms/Leave.tsx`, `rooms.rs`, `room_menu.rs`, `spaces.rs` (new) | WP6 |
| `MembersPanel.tsx`, `UserActions.tsx`, `ProfileCard.tsx`, the "Banned" tab in `room-settings/`, `membership.rs`, `profile.rs` (members part) | WP7 |
| `Timeline.tsx`, `QuickSwitcher.tsx`, `Shortcuts.tsx`, `lib/shortcuts.ts`, `ListFilter.tsx` (all new) | WP8 |
| `notifications.rs`, `knocking.rs`, `JoinRequests.tsx`, `App.tsx`, `settings/Notifications.tsx`, `settings.rs` | WP9 |

---

## P. Preparation (small, alone)

Gives the parallel packages what they share. No visible feature except P5.

1. **`RoomSummary` fields** (`rooms.rs`, `api.ts`, `test/fixtures.ts`, `e2e/fake-tauri.js`,
   `docs/mockups/tauri-mock.js`): `topic: string | null` (`room.topic()`, blank → null)
   and `member_count: number` (`room.joined_members_count()`). `encrypted`
   exists but counts "not known yet" as encrypted, so add `encryption_known: boolean`:
   a lock may only show when both are true. *Test:* Rust, with a mocked room.
2. **Member fields** (`profile.rs`): `RoomMemberView` gains `power_level: i64 | null`
   and `membership: "joined" | "invited"`. A creator whose power is infinite (room
   version 12) is sent as `null`: read that as "above everyone". `list_room_members`
   keeps returning joined members only, because the `@` autocomplete uses it. Add
   `list_room_people(room_id)`, which returns joined and invited. *Test:* Rust, both
   commands on one room with an invited member.
3. **Invitations know spaces:** nothing to add in Rust, `RoomSummary.is_space` is
   already set on invitations. Confirm it with a Rust test.
4. **Mount points in `Chat.tsx`**, so WP8 and WP9 never edit it:
   - `src/lib/navigation.ts`: `configureNavigation({ openRoom, openSpace, openSettings,
     startChat, newRoom, explore })`, `resetNavigation()`, and one exported function per
     action that calls the configured one. Chat configures it and resets it in the
     `queueMicrotask` block.
   - `src/ChatExtras.tsx`: `export default function ChatExtras(props: { rooms; selected:
     string | null; view; muted: Set<string>; order: () => string[] }) { return null; }`,
     mounted once at the end of Chat. `order` is the visible sidebar order (`listed()`).
     WP8 fills it.
   - `RoomList` takes an optional `filter?: (r: RoomSummary) => boolean`, applied inside
     `listSections`; Chat passes `listFilter()` from a new `src/lib/listFilter.ts`, whose
     signal holds `null` for now. Chat renders `<ListFilter />` (new file, returns null)
     above the room list.
5. **Leftovers, one commit each:**
   - `RoomNames` comment in `room_names.rs` names `EMPTY_ROOM` in `people.ts`; the
     constant there is `NAMELESS`.
   - `people-picker.css` font sizes in px → rem (px / 15).
   - `ContextMenu`: `openContextMenuAt` takes `opts.above?: boolean`: `y` is then the
     bottom edge of the menu. Replace `openMenuAbove` in `Chat.tsx` with it.
   - `set_user_ignored` in `membership.rs` must edit the list fetched from the server,
     like `stop_ignoring` in `account.rs`: share that code and its lock. *Test:* a person
     ignored on another device is still there afterwards.
   - Messages still unsent when the app closed never go out: after sign-in and after each
     account switch, once the sync runs, call
     `client.send_queue().respawn_tasks_for_rooms_with_unsent_requests()`, where the client
     is started (also in `background.rs`). *Test:* Rust, with the SDK's mock server.
   - `FormattedBody` in `Message.tsx`: read `userName` in the compute part of the effect,
     not in the apply part (Solid warns `STRICT_READ_UNTRACKED`). *Test:* e2e with a
     formatted message holding a mention, which fails today.

---

## WP6. Spaces

### 6.1 Backend: `src-tauri/src/spaces.rs`

Use one `SpaceRoomList` per opened space home, kept in a Tauri state
`SpaceHomes(Mutex<HashMap<OwnedRoomId, Arc<SpaceRoomList>>>)` and cleared wherever
`ChatState` is cleared on sign-out and account switch (find it, use the same place).

1. `space_home(space_id, more: bool) -> SpaceHomeView`. `more: false` drops the stored
   list, makes a new one and loads the first page; `more: true` loads the next page.
   - `SpaceHomeView { rooms: [SpaceChildView], end_reached: bool }`
   - `SpaceChildView { room_id, name, topic, avatar (JSON MediaSource), members,
     is_space, children_count, suggested, state: "joined"|"invited"|"knocked"|null,
     access: "open"|"ask"|"closed" }`
   - `access` from `join_rule`: public → open; knock and knock_restricted → ask, but
     open when we are in an allowed space; restricted → open when we are in one of its
     allowed spaces, else closed; invite and unknown → closed.
   - Take data only from `rooms()` after `paginate()`. An error goes back as text.
2. `join_space_child(space_id, room_id)`: joins with the `via` servers of that child in
   the stored list. Same for `knock_space_child(space_id, room_id, reason)`.
3. `create_space(name, topic, public, avatar_mxc: Option<String>)`: like `create_room`
   with `creation_content` of type `m.space`, `power_level_content_override` with
   `events_default: 100`, never encrypted.
4. `create_room` gains `space_id: Option<String>` and `access: "space"|"invite"|"public"`,
   `address: Option<String>`, `ask_to_join: bool`:
   - "space" sets a restricted join rule allowing that space (knock_restricted when
     `ask_to_join`); "invite" with `ask_to_join` is knock.
   - After creating, add it with `put_in_space` (make it `pub(crate)`).
   - Creating worked but adding failed: return `{ room_id, warning }`, never an error, or
     the user would create it twice.
   - "public" without encryption by default, as today.
5. `leave_space_preview(space_id) -> [{ room_id, name, avatar, is_space, is_dm,
   last_owner }]` from `SpaceService::leave_space(...).rooms()`, without the space itself,
   plus `space_last_owner`.
6. `leave_space(space_id, room_ids) -> [{ room_id, error }]`. Don't use the SDK's bulk
   `leave`, which stops at the first failure: leave the chosen rooms one by one, then the
   space. If a room failed, still leave the space, and report the failures.

*Rust tests:* each join rule → `access`; a paged hierarchy; an unrelated room ID is
refused by `join_space_child`; created room has the restricted rule and its `m.space.child`
request; the partial-failure results of 4 and 6.

### 6.2 Sub-spaces in the sidebar (B12)

1. `lib/spaces.ts`: `spaceTree(rooms, spaceId): SpaceNode` with
   `SpaceNode = { space: RoomSummary, rooms: RoomSummary[], children: SpaceNode[] }`.
   Carry the path of ancestors: a space already on the path is dropped (loop). A sub-space
   under two parents shows under both. A room is listed once per node.
2. `lib/spaces.ts`: `topLevelSpaces(rooms)`: joined spaces that no other joined space
   lists; if everything is in a loop, the one with the smallest ID stays, so nothing
   disappears. Use it for the rail in `Chat.tsx` in place of `topSpaces`.
3. `RoomList`, in a space view: the space's own rooms first (sections as today), then each
   child as a collapsible group: a header button with a chevron, avatar and name, and
   `aria-expanded`. Nesting is indented, at most 3 steps visually.
4. Collapsed state: `prefs().collapsedSpaces: string[]`. Collapsed, the header shows the
   mention count, or a dot for unread, over everything inside, muted rooms left out.
   The selected room stays visible inside a collapsed group.
5. Right-click on the header opens `openRoomMenu` for that space; a click on its name opens
   its home, a click on the chevron folds it.
6. `listSections` must return rooms in exactly the order drawn: leaving a room and WP8's
   shortcuts rely on it.

*Unit tests:* nested, loop of two, loop with itself, shared sub-space, room in two spaces,
order equals what is drawn.

### 6.3 Space home: `src/SpaceHome.tsx`

1. Shown in the main area when a space view is open and no room is selected, instead of
   "Pick a conversation". `selectedId` must never be a space: choosing one sets the view.
2. Header: avatar 72, name, topic (links allowed), member count, then Invite (if allowed),
   Settings, and Add ▸ (if allowed to change the space).
3. A search box filtering what is loaded, by name and topic; "Load more" while
   `end_reached` is false. State when nothing matches, when empty, and on error with
   "Try again".
4. Rows: avatar, name, topic on one line, members, a "Suggested" badge, and one button:
   Open (joined) · View invitation (invited) · Requested, disabled (knocked) · Join
   (`open`) · Ask to join (`ask`, with the optional reason as in `Explore.tsx`) · nothing
   but "Invite only" (`closed`). Sub-spaces open their own home.
5. Right-click on a joined row: `openRoomMenu`. People who may change the space also get
   "Remove from this space" on every row, asking first; it says the room itself stays.
6. After a join, the row becomes Open without reloading the page, keeping the scroll.
7. Reload when `children` of that space changes in the room list.

### 6.4 Creating

1. `rooms/NewRoom.tsx`: new props `space?: RoomSummary`, `rooms`. Fields: name, topic,
   a "Where" select (no space, or a space we may change; starts on the current one), who
   can join as radio buttons with one line of explanation each (Members of <space> / Only
   invited people / Anyone), "People can ask to join", an address when public, encryption.
2. `rooms/NewSpace.tsx`: picture, name, topic, public or private; then a second step
   "Add rooms": joined rooms with a search and tick boxes, Skip allowed. Finish by opening
   its home. Rooms that could not be added are listed with the reason and a retry.
3. `rooms/AddRooms.tsx`: the second step, as its own window for an existing space. Rooms
   already inside are left out; DMs are left out.
4. Rail: the + button opens a small menu: New room · New space.
5. `lib/dialogs.ts`: add kinds `new-room`, `new-space`, `add-rooms` (with the space) and
   draw them in `RoomDialogs`, keeping the rule "no dialog without its room" only for the
   kinds that have one.

### 6.5 Leaving, invitations, menu

1. `rooms/Leave.tsx`, for a space: radio "Don't leave its rooms" (default) / "Leave all
   its rooms" / "Choose", the last with a ticked list. Rows where `last_owner` is true say
   "You're the only admin" and are not ticked by "Leave all". The button says how many
   rooms go. Failures stay listed in the window, which then says the space was left.
2. `rooms/InviteView.tsx` (B13): "invited you to join this space / this room", the same for
   requests. Accepting a space opens its home; also from the menu (`invitationMenu`).
3. `RoomMenu.spaceMenu`: first group "Space home"; after the Invite group, "Add" with New
   room · New space · Existing rooms, only when `info.can_edit_space` (new field of
   `room_menu_info`: may send `m.space.child`).

### 6.6 A room we are removed from

While it is open, it shows "Opening room…" for ever (`test.fixme` in
`e2e/navigation.spec.ts`). Show "You are no longer in this room", with the name it had, and
a button back to the list. Enable the test.

*Browser tests:* join from the home; create in a space sends the space and access; fold a
sub-space, reload, still folded; leave with each of the three choices; accept a space
invitation lands on its home; the space menu's exact entries with and without rights.

---

## WP7. Members and moderation

### 7.1 Backend (`membership.rs`)

1. `list_banned(room_id) -> [{ user_id, display_name, avatar, reason, banned_by }]`, from
   `room.members(RoomMemberships::BAN)`; the reason and sender come from the member event.
2. `unban_user(room_id, user_id)`; `cancel_invitation(room_id, user_id)` is `kick_user`
   refused unless the person is currently invited, so it can never remove a member.
3. `UserPermissions` gains `can_unban` (needs both the ban and the kick level) and
   `can_remove_messages`.
4. `remove_recent_messages(room_id, user_id, limit)`: messages of that person already
   loaded in the open timeline, newest first, at most `limit` (cap 100), redacted one by
   one; returns `{ removed, failed }`. Nothing is loaded for it, and the window says
   "among the messages loaded here".

*Rust tests:* each permission flag; `cancel_invitation` refuses a joined member.

5. `set_user_rank` still uses the SDK helper, which starts from a copy that can be out of
   date, so a second quick change can undo the first. Move it onto `change_levels` in
   `room_permissions.rs` (make it `pub(crate)`), allowing rank -1 as today. *Test:* two
   changes in a row with no sync between keep both, and it fails with the SDK helper.

### 7.2 The panel (`MembersPanel.tsx`)

1. Data from `list_room_people`. Reload when the room's `member_count` changes and after an
   action here, keeping the old list on screen meanwhile.
2. Pure function in `lib/memberGroups.ts`: `memberGroups(people, query)` → Admins (≥ 100 or
   null), Moderators (≥ 50), Members, Invited; sorted by shown name; matching with
   `matchesPerson` from `lib/findPeople.ts`. Empty groups are left out.
3. Only visible rows are drawn: rows have one fixed height; flatten headings and people
   into one list, render the window plus 10 each side, with spacers above and below.
   `watchPresence` gets only the drawn people. Use a `ResizeObserver` for the height and
   follow the text-size setting by measuring a real row, not with a constant.
4. Keyboard: the list is one tab stop with ↑ ↓ Home End, scrolling the target in before
   focusing it; Enter opens the profile; the menu key opens the menu.
5. Header: count, search box, Invite button (`can_invite`), and a "Banned" switch when
   there are banned people and we may unban.
6. Right-click: `openUserMenu`. Admins and moderators carry a small badge.

### 7.3 Banned people

`src/BannedPeople.tsx`, used in the panel and as a new tab in room settings (one line in
the tab list): avatar, name, ID, reason, "Banned by …", Unban with a confirmation.

### 7.4 The person's menu (`UserActions.tsx`)

1. Order: View profile · Send message · Mention | Edit alias · Copy user ID · Share
   profile · Verify | Role ▸ | Stop them writing here · Silence their notifications |
   Remove recent messages · Remove from room · Ban (or Unban, or Cancel invitation) ·
   Ignore.
2. Renames: "Mute in room" → "Stop them writing here" / "Let them write again"; "Mute
   notifications" → "Silence their notifications" / "Stop silencing". Keep the labels
   "Verify", "Ignore" and "Stop ignoring": `RoomMenu.tsx` picks entries by them.
3. "Role ▸": the ranks in `assignable_ranks`, the current one ticked. Giving 100 asks
   first: "You won't be able to take this back." Lowering yourself asks too.
4. "View profile" is left out on the profile card itself. "Edit alias" reuses
   `openMenuDialog({ kind: "alias" })`.

*Tests:* groups and order; search by alias; 5,000 members keep fewer than 80 rows in the
page, also after scrolling to the end; unban; exact menu for a member, a moderator and an
admin; cancel an invitation; asking before giving admin.

---

## WP8. Finding your way

### 8.1 Quick switcher (`src/QuickSwitcher.tsx`, mounted by `ChatExtras`)

1. `lib/switcher.ts`, pure: `findPlaces(rooms, query, recent: string[]) → Place[]`,
   `Place = { room: RoomSummary, score }`. Compare folded text (export `fold` from
   `lib/findPeople.ts`) with `roomName`, the real name, and for DMs the localpart. Order:
   exact > starts with > a word starts with > contains > one typo (edit distance 1, query
   of 4+ letters). Ties: most recent first. No query: the last opened rooms, then by
   activity. Never offer left or empty-query invitations above joined rooms.
2. Recently opened rooms: `lib/recentRooms.ts`, kept in memory per account, the current
   one left out.
3. Looks: a `Modal`-like window near the top, one box, at most 8 results with avatar,
   name, the space or ID in small text, and unread badge. Then, when there is a query:
   "Search messages for “…”", "Find people named “…”", "Explore public rooms for “…”".
   If a target can't take the text yet, open it without it and say so in the report.
4. Combobox semantics as in `PeoplePicker`. ↑ ↓ Enter Escape; `Ctrl+K` closes it again.
   A space opens its home.

### 8.2 Shortcuts (`lib/shortcuts.ts`, `src/Shortcuts.tsx`)

1. One table `SHORTCUTS: { keys, label, run }[]` drives both the single `keydown` listener
   and the help window, so they can't disagree.
2. `Ctrl+K` switcher · `Ctrl+,` settings · `Ctrl+/` help · `Alt+↑/↓` previous / next in
   `props.order()` · `Alt+Shift+↑/↓` the same among unread, unmuted rooms, wrapping ·
   `Ctrl+Shift+N` start a chat.
3. Rules: ignore events with `defaultPrevented`, `isComposing` or `repeat`; on AltGr
   (`getModifierState("AltGraph")`) do nothing, or French and German keyboards lose
   characters; with a window open (`openLayers() > 0`) only `Ctrl+K` and `Ctrl+/` act, and
   only to close their own window. Compare `e.key`, not `e.code`.
4. Escape marks the open room as read only when nothing is open (`openLayers() === 0`), no
   menu took it, no old messages cover the room, and the focus is not in a box with text or in a reply or edit.

### 8.3 List filter (`src/ListFilter.tsx`, `lib/listFilter.ts`)

1. A row of chips above the list: All · Unread · Favourites · People (Rooms view only:
   no "People"), and a search button that opens a text box. Escape clears it.
2. The chip is remembered in `prefs().listFilter`, the text is not. The open room always
   stays listed, or reading it would make it vanish from "Unread".
3. Nothing matches: "No unread conversations" and a "Show all" button.

### 8.4 Header and start of a room (`Timeline.tsx`)

1. `src/RoomHeader.tsx` takes the header out of `Timeline.tsx`, first as its own commit
   with no change in behaviour.
2. Beside the name: lock when `encrypted && encryption_known` (with a title); topic on one line, cut with an
   ellipsis, opening a small window with the whole text and links; the member count opens
   the members panel. DMs show presence instead of the count.
3. Invite shows only with permission; the gear shows in DMs too.
4. `src/RoomStart.tsx`, drawn above the first message once the start is reached: avatar,
   name, "This is the start of …", topic, and Invite people · Add a topic when allowed.
   For a DM, "This is the start of your conversation with …".

*Tests:* ranking table; alias match; typo; AltGr+K types a character; each shortcut inside
the message box; help lists every shortcut; filter keeps the open room; header by
permission; a 2,000-character topic keeps the header one line high.

---

## WP9. Notifications

### 9.1 Click opens the conversation (B16)

1. `notifications.rs`: build every pop-up with `.id(n)` (a counter), and
   `.extra("account", account_id)`, `.extra("room", room_id)`, `.extra("event", event_id)`.
   The plugin gives `extra` back in `ActionPerformed::notification()`.
2. Register `app.notification().on_action` once, in `setup`. The handler must return
   quickly: check `action_id() == "tap"`, read the three values, then spawn the rest:
   store `OpenRequest { account_id, room_id, event_id }` in a Tauri state, call
   `tray::show_main_window`, emit `open-request` without content.
3. Command `take_open_request() -> Option<OpenRequest>` hands it over once. The frontend
   calls it on start and on each event, so a click during start-up or while signing in is
   not lost. Requests older than 2 minutes are dropped.
4. `App.tsx`: when the account differs and is still signed in here, run the same switch as
   the account menu, and wait for it; then pass the target on. An unknown account is
   ignored. Two clicks: the last one wins.
5. Opening: wait until the room is in the list (10 s at most, then a toast "Could not open
   the conversation"), use `requestJump` and the navigation module. Invitations open the
   invitation. A muted or left room must not crash it.

### 9.2 More kinds (B15)

Extend `describe`. First check with the SDK which events reach the handler with
`should_notify()`; leave out, and report, any that never do.

| Event | Text (title as today) |
| --- | --- |
| Encrypted, not decryptable | "Sent an encrypted message" |
| `m.sticker` | "Sent a sticker" |
| Poll start (stable and unstable) | "Started a poll: <question>" |
| `m.reaction` to our own message | "Reacted with <emoji>" |
| Call invite / RTC ring | "Is calling you" in a DM, "Started a call" elsewhere |
| Knock (`m.room.member`, knock) | "Asks to join", only if we may answer |
| Reply or mention | as today |

Split the text into a pure function `event_text(&AnySyncTimelineEvent, …) -> Option<String>`
so each row has a unit test. Never for our own events, muted people or ignored people.
An edit (`m.replace`) doesn't notify again.

### 9.3 Hiding the text

`Settings.notification_text: "always" | "not_encrypted" | "never"`, default `always`, with a
`serde` default so old files still load. Hidden means the body is "New message"; the title
still says who. Select in `settings/Notifications.tsx`: "Show message text: Always / Not for
encrypted rooms / Never". Add it to `settings/pages.ts`.

### 9.4 Invitations and requests

1. "… invited you to the space X" / "… wants to chat with you" for a DM; alias used.
2. `knocking.rs`: an event handler for `m.room.member` emits `knocks-changed` with the room
   ID; `JoinRequests.tsx` reloads on it. Remove the 30-second timer; keep one reload when
   the window becomes visible again.

*Tests:* Rust: the table above, hidden text in the three settings, muted and own events, an
old settings file. Frontend: request for another account, for an unknown account, before the
room list has arrived, two in a row.

*Can't be tested here:* real clicks on Windows and Linux. Say so, and write the manual
steps in the report.

---

## WP10. Sweep

1. Run every check. Then walk each screen with the fake backend, in dark and light, at
   900 × 700, at 1280 × 800 and with the largest text: screenshot each, look at it, and
   fix what is cut off, overlapping, unreadable or inconsistent. Screens: each view, each
   menu, each window, every settings page and room settings tab, members, search, pins,
   threads, space home, switcher, shortcuts.
2. The same with the keyboard only: everything reachable, focus visible, focus returned.
   Known gap: the bar of a message ("⋯", reactions) can't be reached for follow-up messages
   of a group. Make each message focusable with one tab stop for the list (↑ ↓ to move, the
   menu key opens its menu).
3. Search for leftovers: avatar markup by hand (`Explore.tsx`, `PackStore.tsx`,
   `ProfileCard.tsx` still use `avatarColor`), unused exports, commands and styles, failures
   that only reach `console.warn` after a click.
   Also: `read` in `room_aliases.rs` says "no address" when the server refuses to answer (say
   that it could not be read); the address section says people can join with it even when the
   room is for invited people only; font sizes in px in `avatar.css`; `UserPermissions`
   literals with only the old fields in `RoomMenu.tsx`; names exported by `lib/navigation.ts`
   and other new modules that nothing uses.
4. Compare with the Element lists in the plan, section 1, and write what still differs.
5. Rewrite `docs/matrix-parity.md` from the code, with the file that proves each line. No
   percentages. Update the feature list in the README.
6. Delete `docs/parity-plan.md` and `docs/parity-steps.md` in their own last commit.
7. Report a manual checklist for a real homeserver.
