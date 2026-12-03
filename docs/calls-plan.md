# Plan: voice and video calls

Calls are the largest gap in [Matrix feature parity](matrix-parity.md): the
"Calls and integrations" rows are the main thing standing between Hearth and an
Element-class client. This plan says what to build, in which order, and what
has to be decided first. It is a plan, not a promise: phase 0 exists to find out
which parts are harder than they look.

## What "calls" means here

Matrix has two call systems:

| | Legacy 1:1 (`m.call.invite`) | MatrixRTC (`m.call.member`, MSC4143) |
| --- | --- | --- |
| Who | Two people | Two or more, in any room |
| Media | Peer-to-peer WebRTC | Through a LiveKit server (SFU) |
| Client work | Write a full WebRTC stack | Embed **Element Call** and drive it through the widget API |
| Status | Deprecated by Element | What Element Web, Element X and the SDK are moving to |

**Target: MatrixRTC through Element Call.** Writing our own WebRTC stack would
be months of work for a worse result, and the legacy system is going away. The
cost is that a call needs the homeserver (or a server it points to) to run a
LiveKit service. Calls with Element users on the same footing work; calls with
people whose server has no LiveKit do not, and legacy-only clients cannot join.

## How it fits together

```
 Hearth main window (Solid UI)            Rust backend                    Call window
 ┌────────────────────────────┐   ┌──────────────────────────┐   ┌─────────────────────────┐
 │ Call button, join banner,  │   │ matrix-sdk WidgetDriver  │   │ call-host.html          │
 │ participant list, ringing  │◄─►│  - capability allow-list │◄─►│  └─ iframe: Element Call│
 │                            │   │  - OpenID token, to-device│  │     (widget, LiveKit)   │
 └────────────────────────────┘   │  - delayed leave event   │   └─────────────────────────┘
                                  └──────────────────────────┘              │ WebRTC
                                                                            ▼
                                                                   LiveKit server (homeserver's)
```

- The SDK already ships the **widget driver** (feature `experimental-widgets`)
  and `WidgetSettings::new_virtual_element_call_widget`. It speaks the widget
  `postMessage` API for us: reading and sending room events, to-device messages
  for media keys, an OpenID token, a LiveKit token, delayed events (so a crashed
  client still leaves the call).
- The widget must never share an origin with the main window, which holds the
  account and every Tauri command. **First try: a frame inside the room view**,
  with Element Call served from its own origin (a custom scheme), a `sandbox`
  attribute, `frame-src` allowed for that origin only, and Tauri permissions
  scoped so that origin can call only two relay commands (`postMessage` to the
  backend and back). **Fallback: its own window** with a tiny local host page
  and the same two commands, if phase 0 cannot make the in-frame isolation
  reliable.
- The backend decides what the widget may do. The driver asks a
  `CapabilitiesProvider`; ours grants an allow-list (this room only; the
  MatrixRTC event types; to-device for key exchange) and refuses everything
  else.

## Decisions needed before building

1. **Where does Element Call come from?**
   - *Bundle it* (the "embedded" build, served from the app). Nobody but your
     homeserver sees the call setup; costs installer size (a few MB) and means
     we must ship updates when Element Call does.
   - *Use a hosted copy* (for example `call.element.io`). Smallest change, but
     that host learns who calls whom and from which address.
   - *A setting with the bundled copy as default.* Recommended.
2. **Licence: decided, Hearth stays GPL-3.0-only.** Element Call is AGPL-3.0
   (or commercial). Shipping it unmodified as its own web app in its own frame
   keeps each program under its own licence, and GPLv3 section 13 allows
   combining GPL and AGPL anyway. What we owe: ship its licence and copyright
   notice, link to its source in About, and publish any change we make to it.
3. **Scope of the first release.** Voice and video in rooms and DMs with ringing
   for DMs, and screen sharing only if phase 0 shows WebView2 can do it.
   No legacy 1:1 calls, no phone/SIP, no recording.
4. **A place to test.** Calls cannot be unit tested. We need two accounts on a
   homeserver with LiveKit (Synapse plus `lk-jwt-service` and a LiveKit server,
   or a hosted one that has them). Do you have one, or should the plan include
   setting one up?

## Long-term: own the call brick

Element Call is the fast start, not the destination. The aim is to replace it
with our own call UI and MatrixRTC logic on top of LiveKit (`livekit-client`),
native to Hearth. To make that a swap and not a rewrite, everything around the
call stays independent of Element Call: call support detection, the call
button, the "Join call" bar, ringing and notifications, device settings and the
`calls.rs` backend. Only the frame contents change. The custom build gets its
own plan once the embedded version works; its hard parts are media key exchange
for encrypted calls, rejoin and crash cleanup, and device handling.

## Phases

Estimates are focused working days and are the least certain part of this plan.

### Phase 0: spike (2 to 3 days)

Prove the risky parts with throwaway code before designing the product.

- Enable `experimental-widgets`, bundle an Element Call embedded build, show it
  in a frame in the room view from its own origin, run the widget driver for
  one room. Check that the frame cannot call any other Tauri command; if it
  can, switch to the separate-window fallback.
- Place a 1:1 audio call against Element Web on another account.
- Find out, on Windows with WebView2: do camera and microphone prompts work and
  persist; can the user pick devices; does `getDisplayMedia` (screen share)
  work; does the iframe keep running when the window is hidden or in the tray.
- Check how Element Call finds its LiveKit server and what Hearth must expose
  for that (`/.well-known/matrix/client` advertises `rtc_foci`; the driver also
  supports transport discovery).

**Exit criteria:** a call connects and carries audio both ways, and we have a
written list of what failed. If WebView2 cannot do camera or microphone, the
plan stops here and we reassess.

### Phase 1: join and leave a call (about 1 week)

- Backend: `start_call(room_id)` builds the widget settings and starts the
  driver; `end_call`; capability allow-list; all of it in a new `calls.rs`.
- The call frame (or fallback window) and its capability scope. No access to
  any command but the two relays. Theme and language passed through.
- Room header: a call button, shown only when the homeserver advertises a
  MatrixRTC transport, otherwise a disabled button that says why.
- Leaving always works: closing the window, ending from the room, and the
  delayed leave event cover a crash.
- Settings: Element Call source (bundled or a URL), microphone and camera
  default off or on when joining.

### Phase 2: see calls (3 to 4 days)

- A bar in a room with a running call: who is in it and a **Join** button, from
  `has_active_room_call` and `active_room_call_participants`.
- A call icon on rooms in the list while a call is running.
- Timeline: `m.call.member` and `m.rtc.notification` events become sentences
  ("Alex started a call") instead of "changed a room setting".

### Phase 3: ringing (about 1 week)

- Sending `m.rtc.notification` when starting a call in a DM, and listening for
  it, with the decline events the SDK already exposes.
- Incoming call dialog and a desktop notification (the notification plugin is
  already in), a ring sound, and "ignore for this call".
- Respect the account's notification rules and Do Not Disturb-style muting
  already in the room menu.

### Phase 4: staying in the app (about 1 week)

- Keep the call going when the user switches rooms, minimises, or closes to
  the tray; a small "in a call" indicator in the main window to get back.
- Audio and video device choice, remembered.
- Screen share, if phase 0 allows.
- Close-to-tray and auto-update must not kill a call without asking.

### Phase 5: hardening (3 to 4 days)

- Turn off Element Call's analytics and error reporting (no PostHog, Sentry or
  rageshake endpoints configured).
- Lock the call window's content security policy to the Element Call origin
  and the homeserver and LiveKit hosts it needs.
- Tests for what can be tested: the capability allow-list (each allowed and
  refused request), the `.well-known` parsing, the notification event shapes.
- A written manual test matrix: 1:1, group, join late, leave, crash recovery,
  no LiveKit, denied microphone, encrypted room.

**Total: about 4 to 5 weeks** of focused work, with phase 0 deciding whether the
rest is realistic.

## Risks

| Risk | Effect | Mitigation |
| --- | --- | --- |
| Homeserver has no LiveKit | No calls for that account | Detect and say so; do not show a broken button |
| WebView2 limits (permissions, screen share) | Some features missing | Phase 0 finds out first |
| Widget driver is `experimental` | API may change between SDK versions | Pin the SDK version, keep our use behind `calls.rs` |
| Element Call updates | Bundled copy goes stale | Version it, update with the app, show the version in About |
| Widget gets too much access | A malicious or compromised call page reads or sends events | Own origin, no IPC beyond two commands, strict allow-list, bundled by default |
| Background timers throttled when the window is hidden | Audio drops | Test in phase 0 and 4; keep the call window visible or exempt |

## What it changes in the parity doc

Voice and video calls go from ❌ to ✅ (1:1 and group via MatrixRTC). The same
widget driver is the base for generic widgets later ("Widgets and
integrations"), but that needs its own consent screen and is not part of this
plan. Whole-client estimate: about 79% now, roughly 90% after phase 4.
