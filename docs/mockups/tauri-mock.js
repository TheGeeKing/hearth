// Fake Tauri backend with sample data, so the real Hearth UI can be rendered
// without a Matrix account. Used only to produce the README screenshots.
(() => {
  const params = new URLSearchParams(location.search);
  const scene = params.get("scene") || "chat";
  const light = scene === "dm" || params.get("theme") === "light";
  // Set the theme the way the app stores it, so a shot never follows the OS.
  localStorage.setItem("prefs", JSON.stringify({ theme: light ? "light" : "dark" }));

  const d0 = new Date(); d0.setHours(10, 55, 0, 0);
  const NOW = d0.getTime();
  const MIN = 60_000;
  const callbacks = new Map();
  const listeners = new Map(); // event -> [{id, handler}]
  let nextId = 1;

  const emit = (event, payload) =>
    (listeners.get(event) || []).forEach((l) => window[`_${l.handler}`]?.({ event, id: l.id, payload }));

  const me = { account_id: "a1", user_id: "@alex:matrix.org", device_id: "HEARTH", homeserver: "https://matrix.org" };
  const room = (o) => ({
    room_id: "", name: "", is_empty: false, is_dm: false, dm_user: null, former_user: null, is_invite: false, is_knocked: false, is_space: false, is_video_room: false, encrypted: true, encryption_known: true, topic: null, member_count: 2,
    unread_messages: 0, unread_notifications: 0, unread_mentions: 0, marked_unread: false, favourite: false, low_priority: false, aliases: [],
    last_activity: NOW, avatar: null, children: [], ...o,
  });
  const rooms = [
    room({ room_id: "!garden:matrix.org", name: "Garden Club", is_space: true, avatar: "sp-garden",
      children: ["!general:matrix.org", "!photos:matrix.org", "!recipes:matrix.org", "!meetups:matrix.org", "!welcome:matrix.org"], last_activity: NOW - 2 * MIN }),
    room({ room_id: "!rust:matrix.org", name: "Rust Study Group", is_space: true, avatar: "sp-rust", children: ["!borrow:matrix.org"], last_activity: NOW - 90 * MIN }),
    room({ room_id: "!music:matrix.org", name: "Open Mic", is_space: true, avatar: "sp-music", children: [], last_activity: NOW - 400 * MIN }),
    room({ room_id: "!welcome:matrix.org", name: "welcome", encrypted: false, last_activity: NOW - 3000 * MIN }),
    room({ room_id: "!general:matrix.org", name: "general", member_count: 5, last_activity: NOW - 2 * MIN }),
    room({ room_id: "!photos:matrix.org", name: "photos", unread_messages: 3, unread_notifications: 3, last_activity: NOW - 20 * MIN }),
    room({ room_id: "!recipes:matrix.org", name: "recipes", last_activity: NOW - 300 * MIN }),
    room({ room_id: "!meetups:matrix.org", name: "meetups", unread_messages: 1, unread_notifications: 1, unread_mentions: 1, last_activity: NOW - 45 * MIN }),
    room({ room_id: "!borrow:matrix.org", name: "borrow-checker", last_activity: NOW - 90 * MIN }),
    room({ room_id: "!dm-maya:matrix.org", name: "Maya", is_dm: true, dm_user: "@maya:matrix.org", avatar: "av-maya", last_activity: NOW - 5 * MIN }),
    room({ room_id: "!dm-jules:matrix.org", name: "Jules", is_dm: true, dm_user: "@jules:matrix.org", avatar: "av-jules", unread_messages: 2, unread_notifications: 2, last_activity: NOW - 12 * MIN }),
    room({ room_id: "!dm-priya:matrix.org", name: "Priya", is_dm: true, dm_user: "@priya:matrix.org", avatar: "av-priya", last_activity: NOW - 1200 * MIN }),
  ];

  const people = {
    "@alex:matrix.org": ["Alex", "av-alex"], "@maya:matrix.org": ["Maya", "av-maya"],
    "@jules:matrix.org": ["Jules", "av-jules"], "@sam:matrix.org": ["Sam", "av-sam"], "@priya:matrix.org": ["Priya", "av-priya"],
  };
  let seq = 0;
  const msg = (who, mins, body, extra = {}) => ({
    type: "event", id: `$e${++seq}`, item_ref: `$e${seq}`, event_id: `$e${seq}`,
    sender: who, sender_name: people[who][0], sender_avatar: people[who][1], is_own: who === me.user_id,
    timestamp: NOW - mins * MIN, content: { kind: "text", body, media: null }, edited: false, send_state: "sent",
    reactions: [], in_reply_to: null, thread: null, can_edit: who === me.user_id, can_reply: true, mentions: [], mentions_me: false, read_by: [], ...extra,
  });
  const media = (key, mime, w, h, kind = "image") => ({ kind, body: "", media: { src: key, thumb: key, mime, filename: key, size: 120000, width: w, height: h } });
  const react = (key, count, mine = false, senders = []) => ({ key, count, mine, senders });
  const day = (mins) => ({ type: "dateDivider", id: `d${++seq}`, timestamp: NOW - mins * MIN });

  const timelines = {
    "!general:matrix.org": [
      day(60),
      msg("@jules:matrix.org", 49, "Send a photo! I want to see the whole bed.", {
        in_reply_to: { event_id: "$x", sender: "@maya:matrix.org", sender_name: "Maya", body: "The tomato seedlings finally went in this weekend 🍅" } }),
      msg("@maya:matrix.org", 47, "", { content: media("photo-garden", "image/jpeg", 320, 200), reactions: [react("😍", 3, true), react("🌱", 4), react("👏", 1)] }),
      msg("@sam:matrix.org", 30, "Looks amazing. The swap is on Saturday, bring spare cuttings and jars for the herbs.", { edited: true, reactions: [react("🎉", 6, false)] }),
      msg("@alex:matrix.org", 14, "I'll bring the mint, and a thermos of tea.", { reactions: [react("🍵", 2)] }),
      msg("@maya:matrix.org", 2, "", { content: media("st-sun", "image/svg+xml", 128, 128, "sticker") }),
    ],
    "!dm-maya:matrix.org": [
      day(4400),
      msg("@alex:matrix.org", 4380, "Hey Maya, are you on Hearth yet?"),
      msg("@maya:matrix.org", 4370, "Just installed it. The sticker packs are adorable 🐸", { reactions: [react("🐸", 2, true)] }),
      msg("@alex:matrix.org", 4365, "Told you. Let's move our chats here, it's encrypted by default."),
      day(1500),
      msg("@maya:matrix.org", 1450, "Did you verify the new laptop yet?"),
      msg("@alex:matrix.org", 1445, "Doing it now, scanning the emoji code."),
      day(60),
      msg("@maya:matrix.org", 8, "Perfect, everything we send is end-to-end encrypted now 🔐", { reactions: [react("👍", 1, true)] }),
      msg("@alex:matrix.org", 5, "Love it. Recovery key saved somewhere safe too."),
    ],
  };

  const gif = (i, title) => ({ id: `g${i}`, title, preview: { url: `/docs/mockups/media/gif-${i}.svg`, width: 200, height: 140, size: 1 }, full: { url: `/docs/mockups/media/gif-${i}.svg`, width: 200, height: 140, size: 1 } });
  // One starred GIF, so the picker shows its Favourites card.
  localStorage.setItem(`hearth.favourite-gifs.${me.user_id}`, JSON.stringify([{ kind: "provider", provider: "giphy", gif: gif("dance", "dance") }]));
  const stickers = ["sun", "tomato", "tea", "bee", "leaf", "snail", "frog", "rain"].map((n) => ({ shortcode: n, body: n, src: `st-${n}`, mime: "image/svg+xml", width: 128, height: 128 }));

  const handlers = {
    restore_session: () => me,
    list_accounts: () => [{ account_id: "a1", user_id: me.user_id, active: true }],
    start_encryption: () => ({ verified: true, recovery: "enabled" }),
    start_sync: () => { setTimeout(() => emit("room-list", [{ op: "reset", values: rooms }]), 50); },
    open_room: ({ roomId }) => {
      setTimeout(() => emit("timeline", { room_id: roomId, diffs: [{ op: "reset", values: [...(timelines[roomId] || []), ] }] }), 50);
    },
    get_settings: () => ({ gif_provider: "giphy", gif_send_mode: "upload", gif_rating: "g", has_giphy_key: true, has_klipy_key: false, notifications: true, notification_text: "always", close_to_tray: false }),
    get_muted_rooms: () => ({}), get_muted_users: () => [], get_user_notes: () => ({}),
    get_user_profile: ({ userId }) => ({ user_id: userId, display_name: (people[userId] || [userId])[0], avatar: (people[userId] || [])[1] || null }),
    room_permissions: () => ({ can_redact_others: true, can_pin: true, can_send: true, can_react: true, can_invite: true }),
    room_upgrade_info: () => ({ version: "11", default_version: "11", available: [], can_upgrade: false, successor: null, predecessor: null }),
    user_presence: () => ({}),
    // The whole history is already there.
    paginate_back: () => true,
    room_menu_info: () => ({ can_invite: true, can_edit_space: false, can_be_dm: false, spaces: [], verified: false, ignored: false }),
    mark_read: () => null, set_tray_unread: () => null, start_search_index: () => null, take_open_request: () => null,
    live_share_status: () => null, knock_requests: () => ({ requests: [], can_answer: false }),
    space_home: () => null,
    pinned_events: () => [],
    member_names: ({ userIds }) => Object.fromEntries(userIds.filter((u) => people[u]).map((u) => [u, people[u][0]])),
    list_room_members: () => ({ members: Object.entries(people).map(([user_id, [display_name, avatar]]) => ({ user_id, display_name, avatar, power_level: 0, membership: "joined" })), can_mention_room: true }),
    list_room_people: () => Object.entries(people).map(([user_id, [display_name, avatar]]) => ({ user_id, display_name, avatar, power_level: 0, membership: "joined" })),
    sticker_packs: () => [{ id: "garden", name: "Garden friends", avatar: "st-sun", stickers }],
    search_gifs: () => ({ provider: "giphy", gifs: [1, 2, 3, 4, 5, 6].map((i) => gif(i, "celebrate")), next: null }),
    gif_categories: () => ["celebrate", "party", "yes", "cheers", "dance", "magic"].map((name, i) => ({ name, query: name, preview_url: `/docs/mockups/media/gif-${i + 1}.svg` })),
    link_preview: () => null,
  };


  // Drive the UI into the requested scene once it has rendered.
  const wait = (fn, ms = 6000) => new Promise((res) => {
    const t0 = Date.now();
    const tick = () => { const v = fn(); if (v) res(v); else if (Date.now() - t0 > ms) res(null); else setTimeout(tick, 50); };
    tick();
  });
  const byText = (sel, text) => [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().startsWith(text));
  const click = (el) => el && el.click();
  const run = async () => {
    const open = scene === "dm"
      ? async () => click(await wait(() => byText(".room-item", "Maya")))
      : async () => {
          click(await wait(() => document.querySelector('.rail-button[title="Garden Club"]')));
          click(await wait(() => byText(".room-item", "general")));
        };
    await open();
    await wait(() => document.querySelector(".message, .msg"), 4000);
    if (scene === "gifs" || scene === "stickers" || scene === "emoji") {
      click(await wait(() => document.querySelector('[title="Emoji, GIFs and stickers"]')));
      const name = scene === "gifs" ? "GIFs" : scene === "stickers" ? "Stickers" : "Emoji";
      click(await wait(() => byText('[role="tab"]', name)));
    }
    await new Promise((r) => setTimeout(r, 600));
    document.title = "ready";
  };
  window.addEventListener("load", () => setTimeout(run, 300));

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    convertFileSrc: (src) => `/docs/mockups/media/${src}.svg`,
    transformCallback(cb, once) {
      const id = nextId++;
      window[`_${id}`] = (...a) => { if (once) delete window[`_${id}`]; return cb(...a); };
      return id;
    },
    async invoke(cmd, args) {
      if (cmd === "plugin:event|listen") {
        const id = nextId++;
        if (!listeners.has(args.event)) listeners.set(args.event, []);
        listeners.get(args.event).push({ id, handler: args.handler });
        return id;
      }
      if (cmd.startsWith("plugin:")) return null;
      const h = handlers[cmd];
      if (!h) { console.warn("[mock] unhandled", cmd); return null; }
      return h(args || {});
    },
  };
})();
