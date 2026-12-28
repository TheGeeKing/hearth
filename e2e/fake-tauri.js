// A stateful stand-in for the Rust side, injected before the app loads.
// Tests reach it through window.__fake: set answers, push events, read calls.
// A command nobody answers rejects loudly, so a missing answer is a test failure,
// not a component stuck on a promise. It also refuses what the real one would: a command
// that does not exist, an unknown or missing argument, `null` where no Option allows it.
// The names come from the Rust source (window.__CONTRACT, set by fixtures.ts). To test what happens while one is under way,
// hold(cmd) keeps its calls waiting until the test lets them go, in any order.
(() => {
  const NOW = Date.now();
  const MIN = 60_000;
  const me = { account_id: "a1", user_id: "@alex:matrix.org", device_id: "HEARTH", homeserver: "https://matrix.org", session_ended: false };
  const people = {
    "@alex:matrix.org": "Alex", "@maya:matrix.org": "Maya", "@jules:matrix.org": "Jules",
    "@sam:matrix.org": "Sam", "@priya:matrix.org": "Priya",
  };
  const room = (o) => ({
    room_id: "", name: "", is_empty: false, is_dm: false, dm_user: null, former_user: null, is_invite: false, is_knocked: false, is_space: false, is_video_room: false,
    encrypted: false, encryption_known: true, topic: null, member_count: 2, unread_messages: 0, unread_notifications: 0, unread_mentions: 0, marked_unread: false,
    favourite: false, low_priority: false, last_activity: NOW, avatar: null, children: [], aliases: [], ...o,
  });
  const rooms = [
    room({ room_id: "!garden:x", name: "Garden Club", is_space: true, children: ["!general:x", "!photos:x"] }),
    room({ room_id: "!general:x", name: "general", last_activity: NOW - 2 * MIN }),
    room({ room_id: "!photos:x", name: "photos", unread_messages: 3, unread_notifications: 3, last_activity: NOW - 20 * MIN }),
    room({ room_id: "!lonely:x", name: "lonely", last_activity: NOW - 900 * MIN }),
    room({ room_id: "!dm-maya:x", name: "Maya", is_dm: true, dm_user: "@maya:matrix.org", last_activity: NOW - 5 * MIN }),
    room({ room_id: "!invited:x", name: "Book club", is_invite: true, last_activity: NOW - 60 * MIN }),
  ];
  let seq = 0;
  const msg = (who, mins, body, extra = {}) => ({
    type: "event", id: `$e${++seq}`, item_ref: `$e${seq}`, event_id: `$e${seq}`,
    sender: who, sender_name: people[who], sender_avatar: null, is_own: who === me.user_id,
    timestamp: NOW - mins * MIN, content: { kind: "text", body, media: null }, edited: false, send_state: "sent",
    reactions: [], in_reply_to: null, thread: null, can_edit: who === me.user_id, can_reply: true,
    mentions: [], mentions_me: false, read_by: [], ...extra,
  });
  const timelines = {
    "!general:x": [
      msg("@jules:matrix.org", 49, "Send a photo of the bed!"),
      msg("@sam:matrix.org", 30, "The swap is on Saturday.", { edited: true }),
      msg("@alex:matrix.org", 14, "I'll bring the mint.", { reactions: [{ key: "🍵", count: 2, mine: false, senders: [] }] }),
    ],
    "!photos:x": [msg("@maya:matrix.org", 20, "Look at these tomatoes")],
    "!dm-maya:x": [msg("@maya:matrix.org", 8, "Everything is encrypted now")],
    "!lonely:x": [],
  };
  /** Thread root -> its messages, root first. A thread not listed here is only its root. */
  const threads = {};
  /** Thread root -> how many of its newest messages the backend has before it loads the rest. */
  const threadPages = {};
  /** Event -> the pages of old messages around it: the one it is in, then before and after. */
  const contexts = {};
  let focused = null;
  const emitFocused = (diffs) => emit("focused-timeline", { view: focused.view, diffs });
  /** Room -> pages of older messages still on the server, the newest page first. */
  const history = {};
  /** What the backend is sending updates for: like the real one, one room and one thread at most. */
  const open = { room: null, thread: null };
  /** Like the real one: changes each time a thread is opened or closed, so that an opening
   * overtaken meanwhile gives up. */
  let threadTurn = 0;
  const closeThread = () => { open.thread = null; return ++threadTurn; };
  /** Thread openings under way: commands for a thread wait for them, as in the real one. */
  const openings = new Set();
  const requirements = { send_messages: 0, invite: 0, kick: 50, ban: 50, delete_messages: 50, room_name: 50, room_avatar: 50, room_topic: 50, other_settings: 100, space_rooms: 50 };
  const pushSettings = {
    enabled: true, mentions: true, room_mentions: true, invites: true, reactions: false, room_upgrades: true, bot_notices: false,
    one_to_one: "all", group: "mentions", keywords: ["hearth"],
  };
  const stickers = ["sun", "tomato"].map((n) => ({ shortcode: n, body: n, src: `st-${n}`, mime: "image/svg+xml", width: 128, height: 128 }));
  const state = {
    settings: { gif_provider: "giphy", gif_send_mode: "upload", gif_rating: "g", has_giphy_key: true, has_klipy_key: false, notifications: true, notification_text: "always", close_to_tray: false, private_receipts: false },
    pins: {},
    avatar: null,
    roomAvatar: null,
    mutedUsers: [],
    ignored: ["@spam:bad.org", "@troll:bad.org"],
    notes: {},
    access: {
      join: {
        rule: "invite", other_name: null, spaces: [], other_conditions: 0, seen: "invite",
        options: ["invite", "knock", "restricted", "knock_restricted", "public"],
      },
      history: "shared", encryption: "off", can_edit_join_rule: true, can_edit_history: true, can_encrypt: true,
    },
    listed: false,
    ranked: [
      { user_id: "@alex:matrix.org", display_name: "Alex", avatar: null, rank: 100, assignable_ranks: [], is_gone: false },
      { user_id: "@maya:matrix.org", display_name: "Maya", avatar: null, rank: 50, assignable_ranks: [0, 50, 100], is_gone: false },
    ],
    aliases: { main: "#general:matrix.org", local: ["#general:matrix.org"], other: [], server: "matrix.org", can_set_main: true },
  };

  // --- The people of a room, for the members panel and the moderation menu ---
  const crowd = [
    { user_id: "@alex:matrix.org", display_name: "Alex", power_level: 100, membership: "joined" },
    { user_id: "@maya:matrix.org", display_name: "Maya", power_level: 50, membership: "joined" },
    { user_id: "@jules:matrix.org", display_name: "Jules", power_level: 0, membership: "joined" },
    { user_id: "@sam:matrix.org", display_name: "Sam", power_level: 0, membership: "joined" },
    { user_id: "@priya:matrix.org", display_name: "Priya", power_level: 0, membership: "joined" },
  ];
  state.crowd = crowd;
  state.banned = [];
  const ownRank = 100;
  const crowdView = (p) => ({ user_id: p.user_id, display_name: p.display_name, avatar: null, power_level: p.power_level, membership: p.membership });
  /** What we may do about someone: everything about those below us. */
  state.standing = (userId) => {
    const person = crowd.find((p) => p.user_id === userId);
    const banned = state.banned.some((b) => b.user_id === userId);
    const rank = person ? person.power_level : 0;
    const other = userId !== me.user_id;
    const below = other && rank < ownRank;
    return {
      rank, can_kick: below, can_ban: below, can_unban: below, can_remove_messages: other,
      assignable_ranks: below ? [-1, 0, 50, 100] : [], ignored: state.ignored.includes(userId),
      membership: banned ? "banned" : person ? person.membership : null,
    };
  };
  const leaveCrowd = (userId) => { const at = crowd.findIndex((p) => p.user_id === userId); if (at >= 0) crowd.splice(at, 1); };
  // --- End of the people of a room ---

  /** Space -> the pages of rooms its home shows, and how many the home has loaded. */
  const spaceHomes = {};
  const calls = [];
  const listeners = new Map();
  const callbacks = new Map();
  let nextId = 1;
  const emit = (event, payload) =>
    (listeners.get(event) || []).forEach((l) => callbacks.get(l.handler)?.({ event, id: l.id, payload }));

  const emitTimeline = (diffs) => emit("timeline", { room_id: open.room, diffs });
  const emitThread = (diffs) => emit("thread-timeline", { room_id: open.thread.roomId, thread_id: open.thread.threadId, diffs });

  const handlers = {
    restore_session: () => me,
    load_private_data: ({ accountId, kind }) => localStorage.getItem(`fake.${accountId}.${kind}`),
    save_private_data: ({ accountId, kind, value }) => localStorage.setItem(`fake.${accountId}.${kind}`, value),
    list_accounts: () => [{ account_id: "a1", user_id: me.user_id, active: true }],
    start_encryption: () => ({ verified: true, recovery: "enabled" }),
    start_sync: () => { setTimeout(() => emit("room-list", [{ op: "reset", values: rooms }]), 20); },
    start_search_index: () => undefined,
    set_tray_unread: () => undefined,
    open_room: ({ roomId }) => {
      open.room = roomId;
      closeThread();
      setTimeout(() => open.room === roomId && emitTimeline([{ op: "reset", values: timelines[roomId] || [] }]), 20);
    },
    // `turn` is taken when the call starts (see invoke), before any hold: the real one
    // closes the open thread first, then waits for the server.
    open_thread: ({ roomId, threadId, turn }) => {
      if (open.room !== roomId) throw "This room is not open";
      if (turn !== threadTurn) return;
      const opened = (open.thread = { roomId, threadId });
      const root = (timelines[roomId] || []).filter((m) => m.event_id === threadId);
      const all = threads[threadId] || root;
      // Like the real one: what is stored first, then older replies back to the root, page by page.
      const page = threadPages[threadId] || all.length;
      const pages = [];
      for (let end = all.length - page; end > 0; end -= page) pages.push(all.slice(Math.max(0, end - page), end));
      const later = (ms, diffs) => setTimeout(() => open.thread === opened && emitThread(diffs), ms);
      later(20, [{ op: "reset", values: all.slice(all.length - page) }]);
      pages.forEach((older, i) => later(40 + 20 * i, [...older].reverse().map((value) => ({ op: "pushFront", value }))));
    },
    close_thread: () => { closeThread(); },
    open_focused: ({ eventId, view }) => {
      if (!contexts[eventId]) throw "M_NOT_FOUND";
      const { around, before = [], after = [] } = contexts[eventId];
      focused = { view, before: [...before], after: [...after] };
      const readOnly = around.map((m) => ({ ...m, item_ref: null, can_edit: false }));
      setTimeout(() => focused?.view === view && emitFocused([{ op: "reset", values: readOnly }]), 20);
    },
    paginate_focused: ({ view, forwards }) => {
      if (focused?.view !== view) throw "These messages are not open";
      const pages = forwards ? focused.after : focused.before;
      const page = pages.shift();
      if (page) emitFocused((forwards ? page : [...page].reverse()).map((value) => ({ op: forwards ? "pushBack" : "pushFront", value })));
      return pages.length === 0;
    },
    close_focused: ({ view }) => { if (focused?.view === view) focused = null; },
    paginate_back: ({ roomId }) => {
      if (open.room !== roomId) throw "This room is not open";
      const page = (history[roomId] || []).shift();
      if (page) {
        timelines[roomId] = [...page, ...timelines[roomId]];
        if (open.room === roomId) emitTimeline([...page].reverse().map((value) => ({ op: "pushFront", value })));
      }
      return !history[roomId]?.length;
    },
    mark_read: () => undefined, set_room_unread: () => undefined, mark_unread_from: () => undefined,
    typing_notice: () => undefined,
    send_message: () => undefined, edit_message: () => undefined, delete_message: () => undefined,
    toggle_reaction: () => undefined, send_sticker: () => undefined, send_gif: () => undefined, send_saved_gif: () => undefined,
    room_link: ({ roomId }) => `https://matrix.to/#/${roomId}?via=matrix.org`,
    message_link: ({ roomId, eventId }) => `https://matrix.to/#/${roomId}/${eventId}?via=matrix.org`,
    get_settings: () => state.settings,
    push_status: () => ({ supported: true, distributors: ["org.unifiedpush.distributor.ntfy"], distributor: null, ready: false, error: null }),
    update_desktop_settings: ({ notifications, closeToTray, notificationText }) => (state.settings = { ...state.settings, notifications, close_to_tray: closeToTray, notification_text: notificationText }),
    update_settings: ({ gifProvider, gifSendMode, gifRating }) => (state.settings = { ...state.settings, gif_provider: gifProvider, gif_send_mode: gifSendMode, gif_rating: gifRating }),
    // --- Own account and privacy ---
    own_account: () => ({ can_change_name: true, can_change_avatar: true, can_change_password: true, provider_managed: false, management_url: null }),
    set_own_name: ({ name }) => { people[me.user_id] = name.trim() || null; return people[me.user_id]; },
    set_own_avatar: () => (state.avatar = '{"url":"mxc://x/me"}'),
    remove_own_avatar: () => { state.avatar = null; },
    change_password: () => undefined,
    ignored_users: () => state.ignored,
    stop_ignoring: ({ userId }) => (state.ignored = state.ignored.filter((u) => u !== userId)),
    set_private_receipts: (args) => (state.settings = { ...state.settings, private_receipts: args.private }),
    // --- end of own account and privacy ---
    // --- Clicks on notifications ---
    take_open_request: () => null,
    room_reachable: ({ roomId }) => rooms.some((r) => r.room_id === roomId),
    // --- end of clicks on notifications ---
    get_muted_rooms: () => ({}), get_muted_users: () => state.mutedUsers, get_user_notes: () => state.notes,
    set_user_note: ({ userId, alias, note }) => (state.notes = { ...state.notes, [userId]: { alias, note } }),
    set_room_mute: ({ roomId, until }) => (until == null ? {} : { [roomId]: until }),
    get_user_profile: ({ userId }) => ({ user_id: userId, display_name: people[userId] ?? null, avatar: userId === me.user_id ? state.avatar : null }),
    user_presence: () => ({}),
    member_names: ({ userIds }) => Object.fromEntries(userIds.filter((u) => people[u]).map((u) => [u, people[u]])),
    list_room_members: () => ({ members: crowd.filter((p) => p.membership === "joined").map(crowdView), can_mention_room: true }),
    list_room_people: () => crowd.map(crowdView),
    list_banned: () => state.banned,
    unban_user: ({ userId }) => { state.banned = state.banned.filter((b) => b.user_id !== userId); },
    cancel_invitation: ({ userId }) => { leaveCrowd(userId); },
    remove_recent_messages: () => ({ removed: 2, failed: 0 }),
    set_user_rank: ({ userId, rank }) => { const p = crowd.find((c) => c.user_id === userId); if (p) p.power_level = rank; },
    kick_user: ({ userId }) => { leaveCrowd(userId); },
    ban_user: ({ userId, reason }) => {
      const p = crowd.find((c) => c.user_id === userId);
      leaveCrowd(userId);
      state.banned = [...state.banned, { user_id: userId, display_name: p ? p.display_name : null, avatar: null, reason: reason || null, banned_by: me.user_id }];
    },
    room_permissions: () => ({ can_redact_others: true, can_pin: true, can_send: true, can_react: true, can_invite: true }),
    user_permissions: ({ userId }) => state.standing(userId),
    pinned_events: ({ roomId }) => state.pins[roomId] || [],
    pinned_messages: ({ roomId }) => (state.pins[roomId] || []).map((id) => ({ event_id: id, sender: "@sam:matrix.org", sender_name: "Sam", timestamp: NOW - 30 * MIN, body: "The swap is on Saturday." })),
    set_pinned: ({ roomId, eventId, pinned }) => {
      const kept = (state.pins[roomId] || []).filter((id) => id !== eventId);
      return (state.pins[roomId] = pinned ? [...kept, eventId] : kept);
    },
    sticker_packs: () => [{ id: "garden", name: "Garden friends", avatar: null, stickers }],
    search_gifs: () => ({ provider: "giphy", gifs: [], next: null }), gif_categories: () => [],
    search_messages: () => [],
    search_status: () => ({ enabled: false, indexed: 0 }),
    link_preview: () => null,
    knock_requests: () => ({ requests: [], can_answer: false }),
    live_share_status: () => null,
    room_upgrade_info: () => ({ version: "10", default_version: "11", available: [{ version: "11", stable: true }], can_upgrade: true, successor: null, predecessor: null }),
    room_settings: () => ({ name: "general", topic: "Everything garden", avatar: state.roomAvatar, can_edit_name: true, can_edit_topic: true, can_edit_avatar: true }),
    update_room_settings: ({ change }) => ({ saved: Object.keys(change), failed: [] }),
    // --- Room settings: who can join and read, the public list, ranks ---
    room_access: () => state.access,
    set_room_join_rule: ({ rule, spaces, seen }) => {
      if (seen !== state.access.join.seen) throw "Who can join changed in the meantime. Check it, then choose again.";
      const join = { ...state.access.join, rule, spaces: rule.includes("restricted") ? spaces : [], other_name: null, seen: `${rule} ${spaces}` };
      state.access = { ...state.access, join };
      return join;
    },
    set_room_history: ({ history }) => { state.access = { ...state.access, history }; },
    encrypt_room: () => { state.access = { ...state.access, encryption: "on" }; },
    room_listing: () => ({ listed: state.listed, can_edit: true }),
    set_room_listing: ({ listed }) => { state.listed = listed; },
    ranked_members: () => state.ranked,
    set_member_rank: ({ userId, rank }) => (state.ranked = state.ranked
      .map((p) => (p.user_id === userId ? { ...p, rank } : p)).filter((p) => p.rank !== 0)),
    room_aliases: () => state.aliases,
    room_requirements: () => ({ ...requirements, can_edit: true, my_level: 100 }),
    update_room_permissions: () => ({ ...requirements, can_edit: true, my_level: 100 }),
    set_room_tag: () => undefined,
    room_push_mode: () => ({ custom: null, effective: "all" }),
    push_settings: () => pushSettings,
    // --- Room menu ---
    room_menu_info: ({ roomId }) => ({
      can_invite: true, can_edit_space: rooms.some((r) => r.room_id === roomId && r.is_space), can_be_dm: false, verified: false, ignored: false,
      spaces: rooms.filter((r) => r.is_space && !r.is_invite && r.room_id !== roomId)
        .map((s) => ({ room_id: s.room_id, contains: s.children.includes(roomId) })),
    }),
    // --- Spaces ---
    space_home: ({ spaceId, more }) => {
      const home = (spaceHomes[spaceId] ||= { pages: [[]], loaded: 0 });
      if (!more) home.loaded = 0;
      else if (home.loaded === 0) throw "This list was replaced. Open the space again.";
      home.loaded += 1;
      const upTo = Math.min(home.loaded, home.pages.length);
      home.loaded = upTo;
      return { rooms: home.pages.slice(0, upTo).flat(), end_reached: upTo >= home.pages.length };
    },
    join_space_child: ({ roomId }) => roomId,
    knock_space_child: ({ roomId }) => roomId,
    remove_space_child: () => undefined,
    create_space: () => ({ room_id: "!newspace:x", warning: null }),
    leave_space_preview: () => ({ rooms: [], space_last_owner: false }),
    leave_space: () => [],
    set_room_direct: () => undefined, set_space_child: () => undefined, set_user_ignored: () => undefined,
    leave_info: () => ({ last_admin: false }), leave_room: () => undefined, cancel_knock: () => undefined,
    // --- Invitations ---
    invite_details: () => ({ inviter_id: "@maya:matrix.org", inviter_name: "Maya", is_dm: false }),
    accept_invite: () => undefined, decline_invite: () => undefined,
    // --- People picker ---
    search_people: ({ query }) => ({
      people: Object.entries({ ...people, "@robin:example.org": "Robin" })
        .filter(([id, name]) => `${id} ${name}`.toLowerCase().includes(query.toLowerCase()))
        .map(([user_id, display_name]) => ({ user_id, display_name, avatar: null })),
      limited: false,
    }),
    known_people: () => ({
      people: ["@maya:matrix.org", "@jules:matrix.org", "@sam:matrix.org", "@priya:matrix.org"].map((user_id) => ({ user_id, display_name: people[user_id], avatar: null })),
      ignored: [],
    }),
    invite_candidates: () => [me.user_id, "@sam:matrix.org"].map((user_id) => ({ user_id, membership: "joined" })),
    invite_users: ({ userIds }) => userIds.map((user_id) => ({ user_id, error: null })),
    start_dm: () => "!dm-maya:x",
    create_room: () => ({ room_id: "!lonely:x", warning: null }),
    start_call: () => ({ url: "about:blank", origin: "null" }),
    stop_call: () => null,
    // --- End of the people picker ---
    key_backup_status: () => ({ recovery: "enabled", backup_active: true, backup_on_server: true, busy: false }),
    search_public_rooms: () => ({ rooms: [], next_batch: null }),
    search_pack_directory: () => ({ space: "", name: "Room directory", error: null, needs_join: false, packs: [] }),
    list_devices: () => ({
      oauth: false, management_url: null,
      devices: [
        { device_id: "HEARTH", name: "Hearth on Windows", last_seen_ip: "10.0.0.2", last_seen: NOW, current: true, verified: true },
        { device_id: "OLD", name: "Old phone", last_seen_ip: "10.0.0.9", last_seen: NOW - 900 * MIN, current: false, verified: false },
      ],
    }),
    get_pack_spaces: () => ["#packs:matrix.org"],
    browse_pack_store: () => [],
    event_source: () => ({ original: '{"type":"m.room.message"}', edit: null }),
    // --- Message actions: they only answer; a test reads what was sent with callsTo ---
    forward_message: () => undefined,
    report_message: () => undefined,
    retry_send: () => undefined,
    retry_decryption: () => 0,
    send_files: () => undefined,
    send_file_bytes: () => undefined,
    save_media: ({ filename }) => `C:/Users/alex/Downloads/${filename}`,
    open_media: () => undefined,
    // --- Joining, asking to join, answering those who ask ---
    join_room: ({ target }) => target,
    knock_room: ({ target }) => target,
    answer_knock: () => undefined,
    room_preview: ({ target }) => ({
      room_id: target, name: "Open house", topic: null, avatar: null, members: 12, is_space: false, join_rule: "public", membership: null,
    }),
    switch_account: ({ accountId }) => ({ ...me, account_id: accountId }),
    // --- Room picture and addresses ---
    set_room_avatar: () => (state.roomAvatar = '{"url":"mxc://x/room"}'),
    remove_room_avatar: () => { state.roomAvatar = null; },
    add_room_alias: ({ name }) => {
      const alias = `#${name}:${state.aliases.server}`;
      return (state.aliases = { ...state.aliases, local: [...state.aliases.local, alias] });
    },
    set_main_alias: ({ alias }) => (state.aliases = { ...state.aliases, main: alias }),
    remove_room_alias: ({ alias }) => (state.aliases = {
      ...state.aliases, main: state.aliases.main === alias ? null : state.aliases.main,
      local: state.aliases.local.filter((a) => a !== alias), other: state.aliases.other.filter((a) => a !== alias),
    }),
    // --- Muting people, the GIF key ---
    set_user_muted: ({ userId, muted }) => (state.mutedUsers = muted
      ? [...state.mutedUsers.filter((u) => u !== userId), userId] : state.mutedUsers.filter((u) => u !== userId)),
    set_gif_key: ({ provider, key }) => (state.settings = { ...state.settings, [`has_${provider}_key`]: !!key?.trim() }),
  };

  const contract = window.__CONTRACT;
  if (!contract) throw new Error("window.__CONTRACT is missing: the fake needs the Rust commands from fixtures.ts");
  /** What is wrong with a call, as the real command would see it. */
  const wrong = (cmd, args) => {
    const command = contract[cmd];
    if (!command) return [`${cmd} is not a command of the Rust side`];
    if (command.raw) {
      // Android sends the bytes as base64 (`fileBody` in api.ts).
      const base64 = typeof args?.base64 === "string";
      return base64 || args instanceof Uint8Array || args instanceof ArrayBuffer ? [] : [`${cmd} takes raw bytes as its body`];
    }
    const given = args || {};
    const problems = [];
    // An argument that is undefined is dropped by JSON, so the Rust side never sees it.
    for (const key of Object.keys(given)) {
      if (given[key] !== undefined && !command.params.some((p) => p.name === key)) problems.push(`${cmd} has no argument "${key}"`);
    }
    for (const p of command.params) {
      if (!p.optional && (given[p.name] === undefined || given[p.name] === null)) {
        problems.push(`${cmd} needs "${p.name}"${given[p.name] === null ? ", not null" : ""}`);
      }
    }
    return problems;
  };
  /** A name a test gives to answer, fail, hold or restore: a command, or a plugin call such as listen. */
  const named = (cmd) => {
    if (cmd.startsWith("plugin:")) return;
    if (!contract[cmd]) throw new Error(`${cmd} is not a command of the Rust side`);
  };
  Object.keys(handlers).forEach(named);

  const defaults = { ...handlers };
  /** Command -> its calls that wait for the test, oldest first. */
  const held = new Map();
  const turn = (cmd) => (held.has(cmd) ? new Promise((go) => held.get(cmd).push(go)) : undefined);

  window.__fake = {
    calls,
    rooms,
    open,
    emit,
    answer(cmd, value) { named(cmd); handlers[cmd] = typeof value === "function" ? value : () => value; },
    fail(cmd, reason) { named(cmd); handlers[cmd] = () => { throw reason; }; },
    /** Undo answer() and fail(). */
    restore(cmd) { named(cmd); handlers[cmd] = defaults[cmd]; },
    /** From now on, calls to `cmd` wait. */
    hold(cmd) { named(cmd); if (!held.has(cmd)) held.set(cmd, []); },
    heldCount: (cmd) => (held.get(cmd) || []).length,
    /** Let the waiting call at `index` go: it answers as `cmd` does now. Later calls still wait. */
    release(cmd, index) {
      const [call] = (held.get(cmd) || []).splice(index, 1);
      if (!call) throw new Error(`no call to ${cmd} is waiting at ${index}`);
      call();
    },
    /** Let every waiting call go, and stop holding. */
    unhold(cmd) {
      const waiting = held.get(cmd) || [];
      held.delete(cmd);
      waiting.forEach((call) => call());
    },
    /** What a space's home lists, page by page. */
    setSpaceHome(spaceId, pages) { spaceHomes[spaceId] = { pages, loaded: 0 }; },
    setTimeline(roomId, items) { timelines[roomId] = items; },
    /** `page`: the thread then opens with only its newest `page` messages, and loads the rest after. */
    setThread(threadId, items, page) { threads[threadId] = items; threadPages[threadId] = page; },
    setContext(eventId, context) { contexts[eventId] = context; },
    setHistory(roomId, pages) { history[roomId] = pages; },
    /** A message reaches the room: kept for the next time it opens, shown now if it is open. */
    arrive(roomId, item) {
      timelines[roomId] = [...(timelines[roomId] || []), item];
      if (open.room === roomId) emitTimeline([{ op: "pushBack", value: item }]);
    },
    /** The same for a reply in a thread. */
    arriveInThread(threadId, item) {
      // A thread with no stored replies yet starts from its root.
      const root = Object.values(timelines).flat().filter((m) => m.event_id === threadId);
      threads[threadId] = [...(threads[threadId] || root), item];
      if (open.thread?.threadId === threadId) emitThread([{ op: "pushBack", value: item }]);
    },
    callsTo: (cmd) => calls.filter((c) => c.cmd === cmd).map((c) => c.args),
    /** The headers of the calls that sent a raw body, decoded. Absent ones are {}. */
    callHeaders: (cmd) => calls.filter((c) => c.cmd === cmd).map((c) => Object.fromEntries(
      Object.entries(c.headers || {}).map(([k, v]) => [k, decodeURIComponent(v)]),
    )),
    listenerCount: (event) => (listeners.get(event) || []).length,
    unanswered: [],
  };

  const answer = (cmd, args) => {
    const h = handlers[cmd];
    if (!h) { window.__fake.unanswered.push(cmd); throw `unanswered backend command: ${cmd}`; }
    return h(args);
  };
  /** A command for a thread needs that thread open, or being opened (it then waits). */
  const threadOpen = async ({ roomId, threadId }) => {
    const isOpen = () => open.thread?.roomId === roomId && open.thread?.threadId === threadId;
    if (!isOpen()) await Promise.all(openings);
    if (!isOpen()) throw "This thread is not open";
  };

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(event, id) {
      const list = listeners.get(event);
      if (list) listeners.set(event, list.filter((l) => l.id !== id));
    },
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    convertFileSrc: (src) => `data:image/gif;base64,R0lGODlhAQABAAAAACw=#${encodeURIComponent(src)}`,
    transformCallback(cb, once) {
      const id = nextId++;
      callbacks.set(id, (...a) => { if (once) callbacks.delete(id); return cb(...a); });
      return id;
    },
    async invoke(cmd, args, options) {
      if (cmd === "plugin:event|listen") {
        await turn(cmd);
        const id = nextId++;
        if (!listeners.has(args.event)) listeners.set(args.event, []);
        listeners.get(args.event).push({ id, handler: args.handler });
        return id;
      }
      if (cmd === "plugin:event|unlisten") {
        window.__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener(args.event, args.eventId);
        return null;
      }
      if (cmd === "plugin:app|version") return "1.11.0";
      if (cmd === "plugin:opener|open_url") calls.push({ cmd, args });
      if (cmd.startsWith("plugin:")) return null;
      const problems = wrong(cmd, args);
      // The bytes of a raw body are not worth keeping: their size and headers say enough.
      const raw = args instanceof Uint8Array || args instanceof ArrayBuffer;
      calls.push({ cmd, args: raw ? { bytes: args.byteLength } : args || {}, headers: options?.headers });
      if (problems.length) {
        const text = `backend contract broken: ${problems.join("; ")}`;
        console.error(text);
        throw text;
      }
      if (cmd === "open_thread") {
        let done;
        const opening = new Promise((go) => (done = go));
        openings.add(opening);
        try {
          const turnTaken = closeThread();
          await turn(cmd);
          return await answer(cmd, { ...args, turn: turnTaken });
        } finally {
          openings.delete(opening);
          done();
        }
      }
      await turn(cmd);
      if (args?.threadId) await threadOpen(args);
      return answer(cmd, args || {});
    },
  };
})();
