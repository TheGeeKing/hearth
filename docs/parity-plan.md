# Parity and polish plan

Status: **approved, in progress**. Written against `a1f5fa0` (v1.14.0).

The goal is to close the gaps with Element that people meet every day, and to fix
what exists but works badly. Each work package (WP) below is a brief for one
sub-agent.

**How this was checked.** By reading Hearth's frontend, backend and the
`matrix-sdk` 0.20 sources, plus the Element screenshots supplied. The app was not
run against a live homeserver, so every WP starts by reproducing its bugs in a
failing test. Items marked *(verify)* rest on an assumption to confirm first.

---

## 1. What is wrong today

### Bugs: it exists, but behaves badly

| # | Problem | Cause | WP |
| --- | --- | --- | --- |
| B1 | DM avatar initials ignore the alias | `RoomAvatar` uses `initials(room.name)`, not `roomName(room)` (`src/RoomList.tsx:47`) | 0A |
| B2 | A person's colour differs between the DM list and the chat | The list hashes the **room** ID, messages hash the **user** ID | 0A |
| B3 | Empty rooms show "ER" | The SDK names them `Empty Room (was X)`; we take initials of that whole string | 0A |
| B4 | Profile card initials ignore the alias, though its title uses it | `ProfileCard.tsx:89` uses `displayName()` | 0A |
| B5 | Names ignore the alias in invites, join requests, "in room" search labels, and the Invite / Leave titles | Each reads the raw name | 0A |
| B6 | Clicking a pinned message does nothing if it isn't loaded | `PinnedPanel` gets `jumpToEvent` (loaded only), not `goToMessage` (`Timeline.tsx`) | 4 |
| B7 | Same silent failure for "jump to replied message" and links in state events | `onJumpToEvent` is the same function | 4 |
| B8 | Matrix links to rooms and messages open the web browser | `FormattedBody` / `MessageProse` only handle `@user` links | 4 |
| B9 | Share link is malformed for room IDs without a server part (room version 12) | `serverOf()` slices at a `:` that isn't there (`lib/share.ts`) | 4 |
| B10 | A failed message says "Not sent" with no way to retry | No resend command; the SDK has `SendHandle::unwedge` | 4 |
| B11 | "Create a room" inside a space doesn't put it in that space | `create_room` knows nothing about spaces | 6 |
| B12 | Sub-spaces are invisible; their rooms are flattened into the parent | `topSpaces` drops nested spaces, and the list skips every `is_space` | 6 |
| B13 | Accepting a space invite leaves you in the space's empty message timeline; the text says "join this room" | `InviteView` treats spaces as rooms | 6 |
| B14 | People can be banned but never unbanned | No `unban` command, though `matrix-parity.md` marks it done | 7 |
| B15 | "Reactions" notification switch has no effect on desktop pop-ups; stickers and polls are silent too | `notifications::describe` only handles `RoomMessage` | 9 |
| B16 | Clicking a notification doesn't open the conversation | No click handler is registered | 9 |
| B17 | Settings say "Windows Credential Manager" on Linux | Hard-coded text (`Settings.tsx:199`, `:461`) | 5 |
| B18 | The message box shows even where you may not write | `RoomPermissions` has no `can_send` | 4 |
| B19 | Menu actions fail silently (`console.warn`) | No place to report an error | 0B |

### Missing or thin compared with Element

| Area | Hearth today | Missing |
| --- | --- | --- |
| **Invite people** | Type a full Matrix ID, one at a time | Search, recent DMs, suggestions, several at once, "already a member" |
| **Start a chat** | Type a full Matrix ID | Same picker |
| **Room menu** | Favourite, low priority, notify, mute | Mark unread, invite, copy link, settings, add to space, leave |
| **Space menu** | Settings, mute | Home, invite, explore rooms, mark read, copy link, add room / space, leave |
| **DM menu** | Same as a room | View profile, edit alias, verify, ignore, convert to room |
| **Invite / request rows** | No menu, or the wrong one | Accept, decline, decline and ignore; cancel request |
| **Message menu** | Copy, pin, forward, share, source, report, delete | Reply, react, edit, thread, copy selection, save image, retry |
| **Member row** | No menu | Same menu as a name in chat |
| **Room settings** | One long scrolling dialog | Tabs, notifications tab, directory publishing, "space members can join", "ask to join", turn on encryption, room ID |
| **Members panel** | Flat A–Z list | Search, roles, invited, banned + unban, invite button |
| **Spaces** | Browse joined rooms only | Create, home page, join rooms you're not in, suggested, add / remove rooms, leave with choice of rooms |
| **My account** | Read-only, initials only | Change display name and picture, change password *(password accounts)* |
| **Appearance** | Follows the system | Light / dark choice, text size |
| **Privacy** | Typing switch | Ignored people list, private read receipts |
| **Finding a room** | Scroll | Quick switcher (`Ctrl+K`), list filter, shortcuts |
| **Room header** | Name | Topic, encryption state, member count, hide actions you can't use |

### Not in this plan

Video rooms, widgets, voice messages, message export, image gallery navigation,
custom themes, account deactivation, and a French interface. Each is worth its own
decision. Voice messages are the best next one.

---

## 2. Decisions taken (say so if you disagree)

1. **Empty rooms** keep the departed person: their alias or name, initials, colour
   and picture, dimmed, with a small "left" hint. Never "ER".
2. **One identity rule everywhere**: colour comes from the *person* for a DM, the
   *room* otherwise. Initials always come from the name on screen.
3. **Discord look, Element coverage.** Menus gain Element's actions, with icons and
   short groups. They are not a visual copy.
4. **Two muting ideas become one submenu**, "Notifications": the account-wide level
   (every message / mentions / nothing), then "Mute for…" on this device. Neither
   feature is removed.
5. **"Move to"** from the Element screenshot becomes **"Add to space"**, with ticks
   for the spaces the room is already in.
6. **The people search asks your homeserver's directory**, after a pause and from 2
   characters. Local matches show first. Private aliases are matched locally only and
   never sent.

---

## 3. Order and parallel work

```
Wave 0   WP0 Foundations                                   1 agent, alone
Wave 1   WP1 People  WP2 Menus  WP3 Room settings
         WP4 Messages  WP5 Account and app settings        5 agents
Wave 2   WP6 Spaces  WP7 Members
         WP8 Finding and header  WP9 Notifications         4 agents
Wave 3   WP10 Sweep, docs and full check                   1 agent
```

WP0 must land first: the others reuse its avatar, menu and dialog plumbing.

**File ownership.** Within a wave, only the owner edits these files:

| File | Owner, wave 1 | Owner, wave 2 |
| --- | --- | --- |
| `src/Chat.tsx`, `src/RoomList.tsx` | WP2 | WP6 |
| `src/RoomMenu.tsx` | WP2 | WP6 |
| `src/Timeline.tsx` | WP4 | WP8 |
| `src/Message.tsx`, `src/Composer.tsx` | WP4 | nobody |
| `src/Settings.tsx` | WP5 | nobody |
| `src/RoomSettingsDialog.tsx` and its sections | WP3 | WP7 (ban list tab only) |
| `src/MembersPanel.tsx`, `src/UserActions.tsx` | nobody | WP7 |
| `src-tauri/src/rooms.rs` | WP4 | WP6 |
| `src-tauri/src/membership.rs` | WP1 | WP7 |

In wave 2, WP8 hands WP6 the two lines that mount its quick switcher in `Chat.tsx`;
the orchestrator adds them when merging.

Shared, append-only files: `src/lib/api.ts`, `src-tauri/src/lib.rs` (command list),
`src/icons.tsx`, `e2e/fake-tauri.js`. Add a labelled section; never reorder. New
styles go in `src/styles/<area>.css`, not in `App.css`.

---

## 4. Rules for every sub-agent

Paste this section into each brief.

- Work in your own git worktree, from the commit the orchestrator gives you. Do not
  push, open a PR, or touch other worktrees. Never use a bare `git stash`.
- **Commits:** atomic, Conventional Commits, English, ending with the attribution
  line the orchestrator supplies.
- **Solid 2, not 1.** Follow the neighbours: `createEffect(compute, apply)`,
  `onSettled`, `createMemo` with a promise under `<Async>`, `class={[…, {…}]}`,
  `flush()`. Don't write signals during disposal. Any Solid diagnostic in the
  console fails e2e.
- **Reuse:** `Modal` / `Dialog`, `useAction`, `Async`, `Toggle` from `src/ui.tsx`;
  `userName`, `roomName` from `src/lib/people.ts`.
- **Backend:** one `#[tauri::command]` per action returning `Result<T, String>`,
  registered in `lib.rs`, wrapped in `lib/api.ts`, answered in `fake-tauri.js`.
  Check permissions with `power_levels()` in Rust and send `can_*` flags. The UI
  hides what isn't allowed, and the server's refusal is still shown.
- **Privacy:** aliases and notes never leave the machine, in requests, links,
  message bodies or logs.
- **Copy:** plain, short English, matching the existing tone.
- **Accessibility:** everything works by keyboard, with labels and focus returned.
- **Bugs first as tests.** Write the failing test, then fix it.
- **Before reporting**, run and quote the results of:

  ```powershell
  pnpm exec tsc --noEmit; pnpm test; pnpm e2e; pnpm build
  ```

  and, if any Rust changed (run `pnpm fetch:call` once first), in `src-tauri`:

  ```powershell
  cargo fmt --check; cargo clippy --locked --all-targets -- -D warnings; cargo test --locked
  ```

- Report: what changed, what you could not verify, and anything you saw outside your
  scope. Don't fix out-of-scope things.

---

## 5. Work packages

Size: S small, M medium, L large.

### WP0. Foundations (L, alone)

**0A. One identity for people and rooms** (B1–B5)

- New `src/Avatar.tsx`: `UserAvatar { userId, name?, src?, size }` and `RoomAvatar
  { room, size }`. Both use one `identityOf()` in `lib/people.ts` returning
  `{ name, colorKey, initials, src }`. `colorKey = room.dm_user ?? room.room_id`.
- Replace the hand-written avatar markup in `Chat`, `RoomList`, `Rooms`,
  `RoomSettingsDialog`, `Message` (sender and read-by), `MembersPanel`, `Composer`,
  `ProfileCard` and `Settings`. Afterwards `avatarColor(` may appear only in
  `Avatar.tsx`, `ProfileCard` (banner), `PackStore` and the public directory list.
- `initials()`: handle emoji and combined characters by grapheme
  (`Intl.Segmenter`), and ignore brackets and punctuation.
- Rust: put the room naming in one helper, used by `RoomSummary::from_room`,
  `notifications::room_name` and search. Match `RoomDisplayName::EmptyWas(x)`: send
  `name: x` and `is_empty: true`. For plain `Empty`, send "Empty room" and
  `is_empty: true`.
- `dm_user` stays set after the person leaves because it comes from `m.direct`. For a
  room not in `m.direct` whose only former member is known, also send
  `former_user` for the colour and alias *(verify: `room.heroes()`)*.
- Use `roomName` / `userName` in `InviteView`, `KnockedView`, `JoinRequests`,
  `SearchPanel`, and the Invite and Leave titles.

*Tests:* the same person gives the same colour and initials in the list, rail,
message, member list and profile card, with and without an alias. Setting an alias
updates all of them live. `EmptyWas("Maya")` gives "MA", never "ER". Rust test for
the naming helper.

**0B. One menu component** (B19)

`RoomMenu` and `ContextMenu` are two copies of the same code, and one has no icons.

- Extend `MenuItem` with `checked`, `disabled`, `hint` (shortcut text) and
  `items` / `load` (submenu, possibly async). Submenus fly out, flip at the screen
  edge and open on hover, click or `→`.
- Keyboard: arrows, Home / End, type-ahead, Enter, `←` / Escape; focus returns to
  where it was. Also open with the Menu key and `Shift+F10`.
- `onClick` may return a promise; a failure shows a short dismissible message through
  a new `src/lib/toast.ts`. Success messages ("Link copied") use it too.
- Rebuild `RoomMenu.tsx` as a function that returns `MenuItem[]`, with today's
  entries, and delete its duplicate markup.

**0C. Dialogs for any room**

Invite, leave and settings only work on the *selected* room (`roomAction` in `Chat`).
A menu needs them for any room.

- New `src/lib/dialogs.ts`: `openDialog({ kind: "invite" | "leave" | "settings",
  roomId })`, with one host mounted in `Chat`.
- Split `src/Rooms.tsx` into `src/rooms/{InviteView,StartChat,Explore,NewRoom,
  InvitePeople,Leave}.tsx`, with no change in behaviour.

*Done when:* B1–B5 and B19 are fixed, all existing tests pass, and `RoomMenu` has no
menu markup of its own.

### WP1. Finding and inviting people (M)

**Now:** a bare `@name:server.org` box in `InviteUserDialog` and `StartChatDialog`.

- Rust, `src-tauri/src/people.rs`:
  - `search_people(query)`: `client.search_users(query, 20)`; returns ID, name,
    avatar and `limited`.
  - `invite_candidates(room_id)`: member IDs with their state (joined, invited,
    banned), so they can be greyed out.
  - `invite_users(room_id, user_ids)`: one result per person; one failure doesn't
    stop the rest.
- `src/PeoplePicker.tsx`: one search box with removable chips. Sections:
  1. **Recent** — the people in your latest DMs, shown before typing anything.
  2. **Suggestions** — people who share rooms with you, limited and loaded lazily.
  3. **From the directory** — while typing, debounced 300 ms, newest answer wins.
  4. **Exact ID** — any valid `@a:b` or matrix.to link, even if not in the directory.
- Match alias, display name and user ID. Show alias, real name and ID on each row.
- People already in, invited or banned are disabled, with the reason written.
- Keyboard: arrows, Enter adds, Backspace removes the last chip, `Ctrl+Enter` sends.
  Pasting several IDs makes several chips.
- **Invite**: works for rooms and spaces; a "Copy invite link" button; the results
  show who couldn't be invited and why, and keep them for a retry.
- **Start a chat**: choosing one person opens the existing DM if there is one. If two
  or more are chosen, offer a private encrypted group room.
- If the directory is off or fails, say so in one line; local results still work.

*Tests:* recent DMs show before typing; aliases match but are never in a
`search_people` call; a slow old answer doesn't replace a newer one; a partial
failure; members are disabled; spaces work.

### WP2. Right-click menus for rooms, spaces and DMs (M)

Build on 0B and 0C. Order is fixed; a section with nothing in it disappears.

**Room**

| Group | Entries |
| --- | --- |
| State | Mark as read *or* Mark as unread |
| Sort | Favourite ✓ · Low priority ✓ |
| People | Invite people *(if allowed)* · Copy room link |
| Organise | Add to space ▸ *(spaces you may edit, ticked if inside)* |
| Alerts | Notifications ▸ *(level, then Mute for…)* |
| Manage | Room settings |
| Danger | Leave room |

**DM:** Mark as read / unread · Favourite · Low priority | View profile · Edit alias ·
Verify | Notifications ▸ | Turn into a room | Ignore · Leave conversation.

**Space:** Mark all as read | Invite people · Copy space link | Add ▸ *(new room,
new space, existing rooms)* | Mute ▸ | Space settings | Leave space.
WP6 adds "Space home" and wires the Add entries; until then don't show them.

**Invitation:** Accept · Decline · Decline and ignore sender. **Request sent:**
Cancel request. **Empty space in the list:** New chat / New room · Explore · Sort ▸.

- Rust: `room_link(room_id)` (`matrix_to_permalink`), `set_room_direct`
  (`set_is_direct`), `room_spaces(room_id)`, `set_space_child(space, room, bool)`
  using `SpaceService::add_child_to_space` / `remove_child_from_space`, and one
  `room_menu_info(room_id)` for the permissions.
- Marking unread already exists: `setRoomUnread(id, true)`.
- Labels are generic ("Mute", not "Mute Général"). The menu heading carries the name.
- Leaving warns when you are the last admin. After leaving, the view moves to a
  sensible neighbour.

*Tests:* the exact entries for each kind of row and permission; every action's backend
call; right-clicking a room never changes which one is open; a failure shows a message.

### WP3. Room settings (L)

**Now:** one long dialog mixing "Save" fields with fields that apply at once.

- Full-screen layout reusing `.settings-screen`: name at the top, tabs on the left.
  - **General:** picture, name, topic, addresses, directory publishing, leave.
  - **Security & privacy:** encryption (turn on, with a "can't be undone" question),
    who can join, who can read the history.
  - **Roles & permissions:** current table, plus the people with a rank and a way to
    change it.
  - **Notifications:** this room's level and mute.
  - **Advanced:** room ID (copy), version, upgrade.
- **Who can join** gets every real choice, removing "Set up elsewhere": invited only,
  *members of chosen spaces* (`Restricted`), *ask to join* (`Knock`), anyone. Offer
  only what the room version supports. Preserve rules we can't represent.
- **Publish in the directory:** `get_room_visibility` / `update_room_visibility`.
- One save model: text fields get a sticky "Unsaved changes: Reset / Save" bar;
  choices apply at once and say so. Closing with unsaved text asks first.
- Spaces use the same screen, with space wording and no encryption or history.
- DMs get it too (today the gear is hidden), with General reduced to what applies.

*Tests:* a restricted room shows its spaces and survives an unrelated save; the knock
option; read-only view without permission; unsaved guard; Rust round-trip for each
join rule.

### WP4. Messages (L)

- **Jumps** (B6, B7): pins, replies, state links and search share `goToMessage`, with
  a visible "Loading…" and a clear failure. For old messages use
  `TimelineFocus::Event` instead of paging up to 60 times, with "Jump to present" to
  return to the live timeline. If that proves risky, ship the paging fix first as its
  own commit and report the rest.
- **Matrix links** (B8): `lib/matrixLink.ts` parses `matrix.to` and `matrix:` links
  to people, rooms, aliases and messages. Joined: go there. Not joined: open a preview
  with Join. Room links show as a pill with the room's name.
- **Share** (B9): build links in Rust with `matrix_to_event_permalink`.
- **Retry** (B10): `retry_send(room_id, item_ref, thread_id)` through
  `local_echo_send_handle().unwedge()`. Show "Not sent · Retry · Delete".
- **Can't write here** (B18): add `can_send`, `can_react` and `can_invite`. Replace
  the message box with "You can't send messages in this room".
- **Message menu**, in this order: a row of quick reactions | Reply · Reply in thread ·
  Edit | Copy text (or selection) · Copy link · Copy message link | Pin · Forward ·
  Mark as unread | Save / Open *(media)* | View source · Report | Delete. Selected text
  currently falls back to the webview's menu; use ours, with "Copy selection".
- The same menu opens from a "⋯" button on the hover bar.

*Tests:* a pin that isn't loaded is reached; each link form; a link to an unknown room;
retry success and failure; no message box without permission; menu contents by kind.

### WP5. Account and app settings (M)

- **My account:** edit display name and picture, with preview and remove
  (`set_display_name`, `upload_avatar`, `set_avatar_url(None)`). The panel at the
  bottom left shows the display name and updates at once. Provider-managed accounts
  get a link to their account page.
- **Change password** only for password accounts *(verify: `change_password` with
  user-interactive auth, as in `devices.rs`)*.
- **Appearance** (new page): System / Light / Dark, text size, compact mode. Move the
  light palette from `@media (prefers-color-scheme)` (`App.css:40` and `:1504`) to
  `:root[data-theme]`, and make `CallFrame` follow it. No flash at startup.
- **Privacy** (new page): typing notices, private read receipts
  (`ReceiptType::ReadPrivate`), link previews, and the **ignored people** list with
  "Stop ignoring".
- Regroup: today "Rooms & spaces" also holds previews, receipts, typing and search.
  Split into Appearance, Privacy, Rooms & spaces, Messages & search.
- A search box over settings. Correct credential-store wording on Linux (B17).

*Boundary:* the two receipt lines in `rooms.rs` belong to WP4 this wave; agree them
through the orchestrator.

*Tests:* saving and failing a name change; theme persists and beats the system;
stop ignoring; existing preferences keep their values.

### WP6. Spaces (L)

- Rust, `src-tauri/src/spaces.rs`, on `matrix_sdk_ui::spaces::SpaceService`, one per
  account and dropped on sign-out: `space_hierarchy(space_id)` (paged),
  `create_space`, `add_space_child`, `remove_space_child`, `leave_space_preview`,
  `leave_space`. Reuse WP2's commands where they exist.
- **Space home:** picture, name, topic, member count, Invite, Settings; then every
  room, including those you haven't joined, with topic, members, Suggested badge and
  Join / Ask to join / Open. Search box. Admins can add and remove rooms.
- **Sub-spaces** (B12): collapsible groups in the sidebar, remembering their state,
  with unread counts when closed. Right-click works on them. Protect against loops.
- **Create a space:** name, picture, topic, public or private, optional first rooms.
- **Create a room in a space** (B11): starts in the current space, with access "space
  members", "invited only" or "public"; plus address and "ask to join".
- **Leave a space:** choose to leave no rooms, all, or some; warn where you are the
  last admin (`LeaveSpaceRoom::is_last_owner`).
- **Invitations** (B13): space wording; after accepting, open its home. A space never
  opens as a chat.
- Add "Space home" and "Add ▸" to WP2's space menu.

*Tests:* nested, looping and shared sub-spaces; a room in two spaces; joining from the
home; a new room has its `m.space.child`; leaving with each choice.

### WP7. Members and moderation (M)

- Panel: search box; groups Admins / Moderators / Members, then Invited; role badges;
  an Invite button. Only draw the visible rows, and ask presence only for those: today
  every member of a large room is rendered and watched.
- Right-click a member for the same menu as in chat (`openUserMenu`).
- Rust: `list_room_members` gains `power_level` and `membership`; new
  `list_banned(room_id)`, `unban_user`, and cancel an invitation.
- Banned people with their reason, and Unban, in the panel and in room settings (B14).
- Person menu: View profile, Edit alias, Copy user ID, role change with a confirmation
  when giving admin, and "Remove their recent messages" if allowed.
- "Mute in room" and "Mute notifications" look alike: rename to "Stop them writing
  here" and "Silence their notifications".

*Tests:* groups and order; search by alias; unban; no moderation entries without
permission; a 5,000-member room keeps the number of rows bounded.

### WP8. Finding your way (M)

- **Quick switcher** (`Ctrl+K`): recent first; matches rooms, DMs, aliases and spaces,
  forgiving accents and typos; offers "Search messages for…", "Find people…" and
  "Explore public rooms…". Same key closes it.
- **List filter:** All · Unread · Favourites · People, and a text filter.
- **Shortcuts:** `Alt+↑/↓` next room, `Alt+Shift+↑/↓` next unread, `Ctrl+,` settings,
  `Ctrl+/` the list of shortcuts, Escape marks as read. Never while typing, except
  combinations with `Ctrl` or `Alt`.
- **Header:** topic on one line (click for the full text, with links), lock for
  encryption, member count. Hide Invite without permission. Show settings and invite
  in DMs. Add `topic` and `member_count` to `RoomSummary` (through WP6).
- **Start of a room:** picture, topic, and buttons to invite or add a topic.

*Tests:* switcher ranking, keyboard and alias; each shortcut, including inside the
message box; long topics; header by permission.

### WP9. Notifications (M)

- **Click opens the conversation** (B16) at the message, switching account first if
  needed, and shows the window from the tray. The plugin (2.8.1) has `on_action`.
  Limit: on Windows a click counts only while the pop-up is on screen, not from the
  Action Center. Say so in the docs.
- **More kinds** (B15): reactions, stickers, polls, knocks and incoming calls *(verify
  the push actions for each)*. Never for your own events.
- Setting to hide message text in pop-ups, with an "encrypted rooms only" choice.
- Invitations use the alias and say "space" for spaces.
- Join requests arrive by event instead of asking every 30 seconds *(verify)*.

*Tests:* Rust tests for the text of each kind, muted people, and hidden text; a
frontend test that an open request selects the right account, room and message.

### WP10. Sweep (M)

- Merge everything and run the full checks.
- Walk each surface with mouse, then keyboard only, in light and dark, at 900 px wide
  and at 150% zoom, using the fake backend. Keep screenshots for the PR.
- Compare once more with the Element screenshots and list what still differs.
- Rewrite `docs/matrix-parity.md` from the code. It is wrong today about profile
  editing and unban (marked done) and calls (marked missing). Drop the percentages.
- Update the README feature list and delete this file.
- Hand over a short manual checklist for a real homeserver: invites, restricted join,
  knocking, spaces, notification clicks, two accounts.

---

## 6. Orchestration

1. Create one integration branch. Give each agent its WP, section 4, the ownership
   table and the base commit.
2. After each agent: read the diff, run the checks yourself, then merge. An agent's
   report is not proof.
3. Review each WP twice before merging: does it do what is written here, and does it
   fit the code around it.
4. Start the next wave only when the merged branch is green.
5. **Stop points:** show the result after wave 0 and after wave 1. Later waves can
   change.
6. One PR per wave, so each can be reviewed and released on its own.

## 7. Risks

| Risk | Answer |
| --- | --- |
| WP0 touches most screens | It lands alone, with no new features beyond the fixes |
| Focused timelines (WP4) are the hardest change | The simple paging fix ships first, separately |
| `SpaceService` is newer SDK code | WP6 proves hierarchy and leaving with SDK mocks before building UI |
| Homeservers without a directory, presence or knocking | Every WP defines what shows when the server refuses |
| Agents colliding | Ownership table, append-only shared files, waves |
