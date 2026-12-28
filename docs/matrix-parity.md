# What Hearth does, and what it does not

This is read from the code, not from a test run: every row names the file
that does it. "Yes" means the feature is there and reachable from the
interface; "Partial" says what is missing; "No" means there is no code for it.
It has not been run against every homeserver, so check a row on a real
server before relying on it.

Hearth is built on `matrix-sdk` and `matrix-sdk-ui` 0.20 (sliding sync, the SDK
timeline, the widget driver). The commands the interface calls are registered
in `src-tauri/src/lib.rs`; their wrappers are in `src/lib/api.ts`.

## Messages

| Feature | Status | Notes and where |
| --- | --- | --- |
| Text, notices, emotes | Yes | Markdown on send (`markdown` feature of the SDK in `Cargo.toml`). `rooms.rs` `send_message`. |
| Images, video, audio, files | Yes | Pick, drag onto the room (`Timeline.tsx`, `onDragDropEvent`) or paste an image (`Composer.tsx`). `media.rs`. Captions are shown; text written with files is sent as a message before them. A picture opens in a viewer with arrows to the ones before and after (`ImageViewer.tsx`), and from there in the photo app or the browser. |
| Voice messages | No | Audio is shown as an audio file; nothing records or marks a voice message. |
| Stickers, custom emoji, packs | Yes | `stickers.rs`, `pack_store.rs`, `PackStore.tsx`. Beyond the spec: a pack store and pack spaces. |
| GIFs | Yes | `gifs.rs`: searched with your own GIPHY or KLIPY key, sent as a link or an upload (`settings/Gifs.tsx`); browsed by category (`GifPicker.tsx`). Favourites are kept on the device, per account (`lib/favouriteGifs.ts`). |
| Edit, delete | Yes | `rooms.rs` `edit_message`, `delete_message`. The edit history is not browsable. |
| Replies, threads | Yes | Thread panel (`Thread.tsx`). There is no list of all threads of a room. |
| Reactions | Yes | `toggle_reaction`; "More reactions" in the message menu. |
| Mentions | Yes | People and `@room` (`lib/mentions.ts`, `m.mentions` in `rooms.rs`). |
| Forward, pin, report | Yes | `forward_message`, `set_pinned` with a pinned-messages panel (`PinnedPanel.tsx`), `report_message`. |
| Jump to a message that is not loaded | Yes | `focused.rs` opens a timeline around the event (`FocusedTimeline.tsx`). Used by pins, replies and message links. |
| Matrix links | Yes | `matrix.to` and `matrix:` links to people, rooms and messages open inside Hearth (`lib/matrixLink.ts`, `lib/roomLinks.ts`). Other links open in the browser. |
| Retry a message that failed | Yes | `retry.rs` `retry_send`, "Not sent" and Retry in `Message.tsx`. |
| Drafts | Yes | Kept per account and room (`lib/drafts.ts`). |
| Link previews | Yes | `previews.rs`, switchable in Privacy, separately for encrypted rooms (`settings/Privacy.tsx`). |
| Formatted incoming messages | Yes | The HTML is cleaned in the backend and drawn from text, with mention pills and highlighted code (`timeline_view.rs`). Inline images and sender colours or fonts are dropped on purpose. |
| Polls | Partial | Create (up to 20 answers), vote, end: `polls.rs`, `PollDialog.tsx`. A poll cannot be edited. |
| Location | Partial | Static and live shares (15 minutes to 8 hours, sent every 30 seconds while Hearth runs): `locations.rs`, `live_location.rs`, `LocationDialog.tsx`. No map inside Hearth, places open in the browser. |
| Spoilers, maths | Yes | `spoilers.rs` (`\|\|text\|\|`), `maths.rs` (`$$x$$`); incoming ones are hidden or drawn in `Message.tsx`. |
| Search | Partial | Local encrypted index, covers encrypted rooms and the last 90 days read in the background (`search_index.rs`). It does not search by phrase, sender or date. Turned on in Settings, Messages. |
| Messages that cannot be decrypted | Yes | Says why when the SDK knows, and "Try again" asks the backup for the keys (`rooms.rs` `retry_decryption`). |
| View source | Yes | `event_source`, `ViewSource.tsx`. |
| Keyboard | Yes | One tab stop for the messages with Up and Down (`lib/messageNav.ts`); Ctrl+K, Ctrl+F, Alt+arrows and more in `lib/shortcuts.ts`. |

## Events in the timeline

Membership, profile changes, name, topic, picture, addresses, join rules,
history visibility, guest access, encryption, creation, upgrades, server rules,
third-party invites, pins and space links each have their own sentence
(`timeline_view.rs`, `other_state_text`). Permission changes are told only for
the rank of a person; other power-level changes read as a generic "changed a
room setting", as do call and widget state events.

## Rooms and spaces

| Feature | Status | Notes and where |
| --- | --- | --- |
| Room list | Yes | Sliding sync; unread and mention counts; filter chips and search (`ListFilter.tsx`, `lib/listFilter.ts`); sort by latest activity, unread first, A to Z or your own order (`Chat.tsx`, `RoomList.tsx`); the order of spaces and hiding rooms that belong to a space (`settings/Rooms.tsx`); favourites and low priority as account tags (`rooms.rs` `set_room_tag`). |
| Quick switcher | Yes | Ctrl+K (`QuickSwitcher.tsx`). |
| Direct messages | Yes | `membership.rs` `start_dm`; a room can be marked as a direct message or back (`room_menu.rs`, `set_room_direct`). |
| Create a room | Yes | Name, topic, who can join, ask to join, encryption, and the space it goes in (`rooms/NewRoom.tsx`, `membership.rs` `create_room`). |
| Join, explore, ask to join | Yes | By address or ID, the public directory of any server, knocking with a message, requests you sent and can cancel (`rooms/Explore.tsx`, `knocking.rs`). |
| Invites | Yes | Accept, decline, decline and ignore, send to several people from a picker (`rooms/InviteView.tsx`, `PeoplePicker.tsx`, `people.rs`). Invitations by email or phone number are not supported: only Matrix IDs and directory results. |
| Room menu | Yes | Right-click: notifications, favourite, low priority, invite, add to a space, mark as read or unread, copy link, settings, leave (`RoomMenu.tsx`); also opened by a right-click on the room header. |
| Room settings | Yes | Tabs General, Security and privacy, Roles and permissions, Banned, Notifications, Advanced (`room-settings/`). Name, topic, picture; addresses (add, remove, choose the main one, `room_aliases.rs`); who can join, including spaces whose members may join and asking to join; who can read the history; turning on encryption; listing in the public directory; ranks and the rank each action needs (`room_permissions.rs`); banned people; room ID and upgrade to a newer version (`room_upgrade.rs`). Not covered: custom power levels for single event types, widgets, bridges. |
| Spaces | Yes | Rail, nested sub-spaces in the list (foldable), space home with rooms you are not in, join or ask to join from it, suggested rooms shown (`SpaceHome.tsx`, `spaces.rs`). Create a space, add existing rooms, create a room in a space, remove, invite, settings, leave together with some of its rooms (`rooms/NewSpace.tsx`, `rooms/AddRooms.tsx`, `rooms/Leave.tsx`). Whether a room is marked "suggested" cannot be changed. |
| Members | Yes | Panel grouped by rank with invited and banned people, search, and the same menu as a name in a message (`MembersPanel.tsx`, `UserActions.tsx`). |
| Moderation | Yes | Change rank, remove, ban, unban, cancel an invitation, remove recent messages, ignore (`membership.rs`: `kick_user`, `ban_user`, `unban_user`, `cancel_invitation`, `remove_recent_messages`, `set_user_ignored`). |
| Room upgrade | Yes | `room_upgrade.rs`. People are not invited to the new room automatically. |
| Mark as read or unread | Yes | `rooms.rs` `mark_read`, `set_room_unread`, `mark_unread_from`. |
| Tombstone | Yes | A bar above an upgraded room leads to the new one (`RoomUpgrade.tsx`). |

## Presence and receipts

| Feature | Status | Notes and where |
| --- | --- | --- |
| Read receipts | Yes | Shown as "Seen by" avatars; private receipts can be chosen (`receipts.rs`, `settings.rs` `set_private_receipts`). |
| Typing | Yes | Sent and shown, the sending can be turned off (`rooms.rs` `typing_notice`). |
| Presence of others | Partial | A dot on direct-message pictures and a line in the profile card, asked from the server once a minute for people on screen (`presence.rs`, `lib/presence.ts`). Your own status cannot be set. |

## Encryption and account

| Feature | Status | Notes and where |
| --- | --- | --- |
| End-to-end encryption | Yes | The SDK; `crypto.rs`. |
| Verification | Yes | Emoji verification of your own sessions and of other people (`crypto.rs`, `devices.rs`). |
| Recovery and key backup | Yes | Settings, Key backup: set up, unlock, new recovery key, turn off (`key_backup.rs`). Restoring keys on demand and a view per room are not there. |
| Sessions | Yes | List, rename, verify, sign out (`devices.rs`, `SessionsSettings.tsx`). Accounts that use OAuth get a link to their provider's page. |
| Login | Yes | Password and OAuth (`auth.rs`). |
| Several accounts | Yes | `auth.rs` `list_accounts`, `switch_account`. Notifications from the other account open that account (`notifications.rs`, `lib/openRequest.ts`). |
| Profile | Yes | Name and picture (`account.rs` `set_own_name`, `set_own_avatar`). Private aliases and notes for other people (`profile.rs`). |
| Change password | Yes | `account.rs` `change_password`, `settings/ChangePassword.tsx`. |
| Deactivate the account | No | |
| Ignored people | Yes | Listed and removable in Privacy (`account.rs`). |

## Notifications and the desktop

| Feature | Status | Notes and where |
| --- | --- | --- |
| Push rules | Partial | Switches for one-to-one chats, group rooms, mentions, `@room`, invitations, reactions, room upgrades, bots and keywords; a mode per room (`push_settings.rs`, `settings/Notifications.tsx`, `RoomMenu.tsx`). Custom rules and sounds are not editable. A timed mute is kept on this device only (`settings.rs`). |
| Desktop notifications | Yes | Follow the rules; text can be hidden; opening one opens the conversation, also of another account (`notifications.rs`, `on_click`). Incoming calls show a notification. |
| Tray, unread count | Yes | `tray.rs`; closing to the tray is a setting. |
| Updates | Partial | The Windows installer and the AppImage update themselves; `.deb` and `.rpm` do not (`updates.rs`). |
| Themes and text | Partial | Light, dark or the system's; four text sizes; compact mode; sample messages show each choice, and the "seen by" style (`settings/Appearance.tsx`, `settings/ChatPreview.tsx`). No custom themes. |
| Language | No | English only. |

## Calls and integrations

| Feature | Status | Notes and where |
| --- | --- | --- |
| Voice and video calls | Partial | Element Call (MatrixRTC) shipped with the app and shown in a frame, started or joined from the room header (`calls.rs`, `CallFrame.tsx`). It needs WebRTC in the system's web view; some Linux builds lack it and say so. Not checked against a real server by this review. |
| Widgets and integrations | No | The widget driver is used only for the call. |
| Video rooms | Partial | Created from the + of the rail and of spaces as Element makes them (`org.matrix.msc3417.call`, everyone may join the call), shown with a camera, joined from a bar in the room (`spaces.rs` `make_video_room`, `RoomList.tsx`, `Timeline.tsx`). The call does not open on its own. Element's older Jitsi video rooms (`io.element.video`) show as plain rooms. |

## Where Hearth still differs from Element

Seen by walking the screens and by reading the code above.

- **Missing altogether:** voice messages, an image gallery, a list of a room's
  threads, search by phrase, sender or date, widgets, custom
  themes, other languages, setting your own presence, deactivating the account,
  inviting by email.
- **Thinner than Element:** the edit history of a message cannot be seen; polls
  cannot be edited; live locations have no map; power levels cannot be set for
  single event types; key backup cannot be restored on demand; push rules
  cannot be written freely; a space's "suggested" mark cannot be changed from
  Hearth; accessibility has been checked with the keyboard only in the places
  this review listed (messages, the room list, windows, the member list), not
  with a screen reader.
- **Different on purpose:** sender colours and fonts are not shown, GIFs need
  your own provider key, and messages of other people are never drawn as HTML.
- **Small things seen in the last pass and left alone:** a member count over
  9999 has no thousands separator, "Direct Messages" is cut at the largest text
  size, and a few secondary texts in the dark theme (muted text on raised
  surfaces, inactive room names, a disabled button) are a little under the 4.5
  to 1 contrast of the guidelines.
