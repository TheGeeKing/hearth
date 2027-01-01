//! What the frontend sees of a timeline item.

use matrix_sdk::deserialized_responses::{VerificationLevel, VerificationState};
use matrix_sdk::ruma::{
    Int, UserId,
    events::{
        StateEventContentChange,
        poll::start::PollKind,
        room::{
            MediaSource,
            guest_access::GuestAccess,
            history_visibility::HistoryVisibility,
            join_rules::JoinRule,
            message::{FormattedBody, MessageFormat, MessageType},
        },
    },
};
use matrix_sdk_base::crypto::types::events::UtdCause;
use matrix_sdk_ui::timeline::{
    AnyOtherStateEventContentChange, EventSendState, EventTimelineItem, MemberProfileChange,
    MembershipChange, MsgLikeKind, RoomMembershipChange, TimelineDetails, TimelineEventItemId,
    TimelineItem, TimelineItemContent, VirtualTimelineItem,
};
use serde::Serialize;

/// Why a message can't be read, in words, with what to try where there is
/// something to try.
fn utd_text(cause: Option<UtdCause>) -> &'static str {
    match cause {
        Some(UtdCause::SentBeforeWeJoined) => {
            "Unable to decrypt: this was sent before you joined the room."
        }
        Some(UtdCause::HistoricalMessageAndBackupIsDisabled) => {
            "Unable to decrypt: this is from before this session was set up. Turn on key backup to read old messages."
        }
        Some(UtdCause::UnsignedDevice | UtdCause::UnknownDevice) => {
            "Unable to decrypt: it was sent from a session that isn't verified, so it didn't share the key."
        }
        Some(UtdCause::VerificationViolation) => {
            "Unable to decrypt: the sender's identity changed, so the key was not shared."
        }
        _ => "Unable to decrypt this message. Its key hasn't arrived yet.",
    }
}

/// A downloadable file or image. Sources are JSON-encoded `MediaSource`s:
/// the frontend passes them back as-is to the `media://` protocol.
#[derive(Serialize)]
pub struct MediaView {
    src: String,
    /// Smaller preview, when the sender provided one.
    thumb: Option<String>,
    mime: Option<String>,
    filename: String,
    size: Option<u64>,
    width: Option<u64>,
    height: Option<u64>,
}

#[derive(Serialize)]
pub struct ContentView {
    /// text | notice | emote | image | video | audio | file | sticker |
    /// redacted | utd | state | other
    kind: &'static str,
    body: String,
    media: Option<MediaView>,
    /// A phrase of `body` that links to a message (state events only).
    link: Option<MessageLink>,
    /// The person a state event is about, named at the start of `body`.
    subject: Option<UserLink>,
    /// The sender's formatted (HTML) body, already sanitized. Text, notice
    /// and emote messages only, and only when they carry one.
    html: Option<String>,
    /// Set for polls (`kind` is "poll"; `body` is the question).
    poll: Option<PollView>,
    /// Set for locations (`kind` is "location"; `body` describes the place).
    location: Option<crate::locations::GeoPoint>,
    /// Set for live locations (`kind` is "live_location"): `location` is the latest position.
    live: Option<crate::live_location::LiveView>,
}

/// `text`, found in the body, jumps to the message `event_id`.
#[derive(Serialize)]
pub struct MessageLink {
    text: String,
    event_id: String,
}

/// `text`, at the start of the body, names the user `user_id`.
#[derive(Serialize)]
pub struct UserLink {
    text: String,
    user_id: String,
}

impl ContentView {
    fn new(kind: &'static str, body: impl Into<String>) -> Self {
        Self {
            kind,
            body: body.into(),
            media: None,
            link: None,
            subject: None,
            html: None,
            poll: None,
            location: None,
            live: None,
        }
    }
}

/// A user link (`https://matrix.to/#/@user:server`) in a message's formatted
/// body. `text` is what the link says; the frontend finds it in the plain body.
#[derive(Serialize)]
pub struct MentionView {
    user_id: String,
    text: String,
}

fn decode_entities(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Some(v) = s
                .get(i + 1..i + 3)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(v);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// User links in an HTML body, in order.
fn user_links(html: &str) -> Vec<MentionView> {
    const PREFIX: &str = "https://matrix.to/#/";
    let mut found = Vec::new();
    let mut rest = html;
    while let Some(at) = rest.find("<a ") {
        rest = &rest[at..];
        let Some(tag_end) = rest.find('>') else { break };
        let tag = &rest[..tag_end];
        let after = &rest[tag_end + 1..];
        let Some(close) = after.find("</a>") else {
            break;
        };
        if let Some(h) = tag.find("href=\"")
            && let Some(href) = tag[h + 6..].split('"').next()
            && let Some(target) = href.strip_prefix(PREFIX)
        {
            let user_id = percent_decode(target.split('?').next().unwrap_or(target));
            if user_id.starts_with('@') {
                // Strip nested tags from the link text.
                let mut text = String::new();
                let mut in_tag = false;
                for c in after[..close].chars() {
                    match c {
                        '<' => in_tag = true,
                        '>' => in_tag = false,
                        _ if !in_tag => text.push(c),
                        _ => {}
                    }
                }
                found.push(MentionView {
                    user_id,
                    text: decode_entities(&text),
                });
            }
        }
        rest = &after[close + 4..];
    }
    found
}

/// Mention pills of a message, and whether it mentions `own`.
fn mentions_of(content: &TimelineItemContent, own: &UserId) -> (Vec<MentionView>, bool) {
    let TimelineItemContent::MsgLike(msg_like) = content else {
        return (Vec::new(), false);
    };
    let MsgLikeKind::Message(msg) = &msg_like.kind else {
        return (Vec::new(), false);
    };
    let links = match msg.msgtype() {
        MessageType::Text(t) => t.formatted.as_ref().map(|f| user_links(&f.body)),
        MessageType::Emote(t) => t.formatted.as_ref().map(|f| user_links(&f.body)),
        _ => None,
    }
    .unwrap_or_default();
    let me = msg
        .mentions()
        .is_some_and(|m| m.room || m.user_ids.iter().any(|u| u == own))
        || links.iter().any(|l| l.user_id == own.as_str());
    (links, me)
}

#[derive(Serialize)]
pub struct ReactionView {
    key: String,
    count: usize,
    senders: Vec<String>,
    /// We reacted with this key.
    mine: bool,
}

#[derive(Serialize)]
pub struct ReplyView {
    event_id: String,
    /// Null until the replied-to event is loaded.
    sender: Option<String>,
    sender_name: Option<String>,
    body: Option<String>,
    /// The replied-to event could not be loaded (deleted, or unreachable).
    unavailable: bool,
}

/// The thread a message starts: how many replies it has and the latest one.
#[derive(Serialize)]
pub struct ThreadView {
    reply_count: u32,
    latest_sender: Option<String>,
    latest_sender_name: Option<String>,
    latest_body: Option<String>,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
#[allow(clippy::large_enum_variant)]
pub enum TimelineItemView {
    Event {
        id: String,
        /// Event ID, or transaction ID for a local echo not yet sent: what the
        /// edit/delete/react commands take.
        item_ref: Option<String>,
        event_id: Option<String>,
        sender: String,
        sender_name: Option<String>,
        /// JSON-encoded `MediaSource` of the sender's avatar, for `media://`.
        sender_avatar: Option<String>,
        is_own: bool,
        timestamp: u64,
        content: ContentView,
        edited: bool,
        /// "sending" | "failed" | "sent" for local echoes, null for remote events.
        send_state: Option<&'static str>,
        /// Why it could not be sent, when `send_state` is "failed".
        send_error: Option<String>,
        reactions: Vec<ReactionView>,
        in_reply_to: Option<ReplyView>,
        /// Set when this message is the root of a thread.
        thread: Option<ThreadView>,
        can_edit: bool,
        can_reply: bool,
        mentions: Vec<MentionView>,
        /// The message pings us (by user ID or `@room`).
        mentions_me: bool,
        /// Other people whose read receipt sits on this message: it is the
        /// last one they have read.
        read_by: Vec<String>,
        /// Why this message's authenticity is in doubt (red shield), if it is.
        shield: Option<ShieldView>,
    },
    DateDivider {
        id: String,
        timestamp: u64,
    },
    ReadMarker {
        id: String,
    },
    TimelineStart {
        id: String,
    },
}

impl TimelineItemView {
    /// The same item with nothing to change it: for a view whose messages the
    /// live timeline, which the commands act on, may not have.
    pub fn read_only(mut self) -> Self {
        if let Self::Event {
            item_ref, can_edit, ..
        } = &mut self
        {
            *item_ref = None;
            *can_edit = false;
        }
        self
    }

    /// The message as a search index entry, if it is one worth indexing.
    pub fn searchable(&self, room_id: &str) -> Option<crate::search::Doc> {
        let Self::Event {
            event_id: Some(event_id),
            sender,
            timestamp,
            content,
            ..
        } = self
        else {
            return None;
        };
        if !matches!(
            content.kind,
            "text" | "notice" | "emote" | "image" | "video" | "audio" | "file"
        ) || content.body.trim().is_empty()
        {
            return None;
        }
        Some(crate::search::Doc {
            event_id: event_id.clone(),
            room_id: room_id.to_owned(),
            sender: sender.clone(),
            ts: *timestamp,
            body: content.body.clone(),
        })
    }

    /// The ID of a message that has been deleted.
    pub fn redacted_event_id(&self) -> Option<&str> {
        match self {
            Self::Event {
                event_id: Some(id),
                content,
                ..
            } if content.kind == "redacted" => Some(id),
            _ => None,
        }
    }
}

pub fn timeline_item_view(item: &TimelineItem, own_user_id: &UserId) -> TimelineItemView {
    let id = item.unique_id().0.clone();
    if let Some(ev) = item.as_event() {
        return event_view(id, ev, own_user_id);
    }
    match item.as_virtual() {
        Some(VirtualTimelineItem::DateDivider(ts)) => TimelineItemView::DateDivider {
            id,
            timestamp: u64::from(ts.0),
        },
        Some(VirtualTimelineItem::ReadMarker) => TimelineItemView::ReadMarker { id },
        _ => TimelineItemView::TimelineStart { id },
    }
}

fn profile_name(profile: &TimelineDetails<matrix_sdk_ui::timeline::Profile>) -> Option<String> {
    match profile {
        TimelineDetails::Ready(profile) => profile.display_name.clone(),
        _ => None,
    }
}

fn profile_avatar(profile: &TimelineDetails<matrix_sdk_ui::timeline::Profile>) -> Option<String> {
    match profile {
        TimelineDetails::Ready(profile) => profile
            .avatar_url
            .clone()
            .and_then(|url| crate::media::plain_source(&url)),
        _ => None,
    }
}

/// The id of this reply event when the SDK has not loaded the message it
/// replies to. Nothing loads it on its own: `Timeline::fetch_details_for_event`
/// must be called with the replying event's id, or the preview stays
/// "Loading reply…".
pub fn reply_needing_details(item: &TimelineItem) -> Option<matrix_sdk::ruma::OwnedEventId> {
    let ev = item.as_event()?;
    let TimelineItemContent::MsgLike(msg_like) = ev.content() else {
        return None;
    };
    let reply = msg_like.in_reply_to.as_ref()?;
    if matches!(reply.event, TimelineDetails::Unavailable) {
        // The fetch is keyed by the replying event, not its parent.
        return ev.event_id().map(ToOwned::to_owned);
    }
    None
}

fn event_view(id: String, ev: &EventTimelineItem, own_user_id: &UserId) -> TimelineItemView {
    let send_state = ev.send_state().map(|state| match state {
        EventSendState::NotSentYet { .. } => "sending",
        EventSendState::SendingFailed { .. } => "failed",
        EventSendState::Sent { .. } => "sent",
    });
    let send_error = match ev.send_state() {
        Some(EventSendState::SendingFailed { error, .. }) => Some(error.to_string()),
        _ => None,
    };
    let item_ref = match ev.identifier() {
        TimelineEventItemId::EventId(event_id) => Some(event_id.to_string()),
        TimelineEventItemId::TransactionId(txn_id) => Some(txn_id.to_string()),
    };

    let reactions = ev
        .reactions()
        .iter()
        .map(|(key, by_sender)| ReactionView {
            key: key.clone(),
            count: by_sender.len(),
            senders: by_sender.keys().map(|s| s.to_string()).collect(),
            mine: by_sender.contains_key(own_user_id),
        })
        .collect();

    let in_reply_to = match ev.content() {
        TimelineItemContent::MsgLike(msg_like) => msg_like.in_reply_to.as_ref().map(|reply| {
            let mut view = ReplyView {
                event_id: reply.event_id.to_string(),
                sender: None,
                sender_name: None,
                body: None,
                unavailable: false,
            };
            match &reply.event {
                TimelineDetails::Ready(embedded) => {
                    view.sender = Some(embedded.sender.to_string());
                    view.sender_name = profile_name(&embedded.sender_profile);
                    view.body = Some(content_view(&embedded.content).0.body);
                }
                TimelineDetails::Error(_) => view.unavailable = true,
                _ => {}
            }
            view
        }),
        _ => None,
    };

    let thread = match ev.content() {
        // A thread exists once it has a reply: opening an empty one to write the
        // first reply (or closing it unused) must leave no trace on the root.
        TimelineItemContent::MsgLike(msg_like) => msg_like
            .thread_summary
            .as_ref()
            .filter(|summary| summary.num_replies > 0)
            .map(|summary| {
                let mut view = ThreadView {
                    reply_count: summary.num_replies,
                    latest_sender: None,
                    latest_sender_name: None,
                    latest_body: None,
                };
                if let TimelineDetails::Ready(latest) = &summary.latest_event {
                    view.latest_sender = Some(latest.sender.to_string());
                    view.latest_sender_name = profile_name(&latest.sender_profile);
                    view.latest_body = Some(content_view(&latest.content).0.body);
                }
                view
            }),
        _ => None,
    };

    let (mut content, edited) = content_view(ev.content());
    match ev.content() {
        TimelineItemContent::OtherState(state) => {
            let actor = actor_name(ev);
            // The sentence starts with whoever made the change: make it a link.
            let by = Some(UserLink {
                text: actor.clone(),
                user_id: ev.sender().to_string(),
            });
            if let Some(text) = rank_change_text(state.content(), &actor) {
                content = ContentView::new("state", text);
            } else if let Some((text, link)) = pin_change_text(state.content(), &actor) {
                content = ContentView::new("state", text);
                content.link = link;
            } else {
                content = ContentView::new("state", other_state_text(state.content(), &actor));
            }
            content.subject = by;
        }
        TimelineItemContent::ProfileChange(change) => {
            let actor = actor_name(ev);
            content = ContentView::new("state", profile_change_text(change, &actor));
            content.subject = Some(UserLink {
                text: actor,
                user_id: ev.sender().to_string(),
            });
        }
        TimelineItemContent::MembershipChange(change) => {
            content.subject = Some(UserLink {
                text: membership_who(change),
                user_id: change.user_id().to_string(),
            });
        }
        _ => {}
    }
    if let TimelineItemContent::MsgLike(msg_like) = ev.content()
        && let MsgLikeKind::Poll(poll) = &msg_like.kind
    {
        content.poll = Some(poll_view(poll, own_user_id));
    }
    let (mentions, mentions_me) = mentions_of(ev.content(), own_user_id);
    TimelineItemView::Event {
        id,
        item_ref,
        event_id: ev.event_id().map(|e| e.to_string()),
        sender: ev.sender().to_string(),
        sender_name: profile_name(ev.sender_profile()),
        sender_avatar: profile_avatar(ev.sender_profile()),
        is_own: ev.is_own(),
        timestamp: u64::from(ev.timestamp().0),
        content,
        edited,
        send_state,
        send_error,
        reactions,
        in_reply_to,
        thread,
        can_edit: ev.is_editable(),
        can_reply: ev.can_be_replied_to(),
        mentions,
        mentions_me: mentions_me && !ev.is_own(),
        read_by: ev
            .read_receipts()
            .keys()
            .filter(|user| user.as_str() != own_user_id.as_str())
            .map(ToString::to_string)
            .collect(),
        shield: shield_of(ev),
    }
}

#[derive(Serialize)]
pub struct ShieldView {
    /// "warning" for a changed identity, "unverified" otherwise.
    level: &'static str,
    text: &'static str,
}

/// The warning to show next to an encrypted message whose sender we can't vouch
/// for. Verified senders and merely not-yet-verified identities get none.
fn shield_of(ev: &EventTimelineItem) -> Option<ShieldView> {
    let VerificationState::Unverified(level) = &ev.encryption_info()?.verification_state else {
        return None;
    };
    let (level, text) = match level {
        VerificationLevel::UnverifiedIdentity => return None,
        VerificationLevel::VerificationViolation => (
            "warning",
            "The sender's verified identity has changed since you verified them.",
        ),
        VerificationLevel::UnsignedDevice => (
            "unverified",
            "Encrypted by a device not verified by its owner.",
        ),
        VerificationLevel::None(_) => ("unverified", "Encrypted by an unknown or deleted device."),
        VerificationLevel::MismatchedSender => (
            "warning",
            "The sender doesn't match the owner of the device that encrypted this message.",
        ),
    };
    Some(ShieldView { level, text })
}

#[derive(Serialize)]
pub struct PollAnswerView {
    id: String,
    text: String,
    /// Votes for this answer; 0 while results are hidden.
    votes: usize,
    /// We chose this answer.
    mine: bool,
}

#[derive(Serialize)]
pub struct PollView {
    question: String,
    /// Results can be seen before the poll ends.
    disclosed: bool,
    /// Results are hidden from us until the poll ends.
    hidden: bool,
    max_selections: u64,
    ended: bool,
    answers: Vec<PollAnswerView>,
    /// People who voted; 0 while results are hidden.
    voters: usize,
}

fn poll_view(poll: &matrix_sdk_ui::timeline::PollState, me: &UserId) -> PollView {
    let results = poll.results();
    let ended = results.end_time.is_some();
    let disclosed = results.kind == PollKind::Disclosed;
    let hidden = !disclosed && !ended;
    let mut voters: Vec<&matrix_sdk::ruma::OwnedUserId> =
        results.votes.values().flatten().collect();
    voters.sort();
    voters.dedup();
    PollView {
        question: results.question.clone(),
        disclosed,
        hidden,
        max_selections: results.max_selections,
        ended,
        voters: if hidden { 0 } else { voters.len() },
        answers: results
            .answers
            .iter()
            .map(|a| {
                let who = results.votes.get(&a.id);
                PollAnswerView {
                    id: a.id.clone(),
                    text: a.text.clone(),
                    votes: if hidden { 0 } else { who.map_or(0, Vec::len) },
                    mine: who.is_some_and(|w| w.iter().any(|u| u == me)),
                }
            })
            .collect(),
    }
}

/// Who did it: their display name, else their user ID without the server.
fn actor_name(ev: &EventTimelineItem) -> String {
    profile_name(ev.sender_profile()).unwrap_or_else(|| ev.sender().localpart().to_owned())
}

/// "A pinned a message", linking to the message when exactly one was added.
/// `None` for any other state event.
fn pin_change_text(
    content: &AnyOtherStateEventContentChange,
    actor: &str,
) -> Option<(String, Option<MessageLink>)> {
    let AnyOtherStateEventContentChange::RoomPinnedEvents(StateEventContentChange::Original {
        content,
        prev_content,
    }) = content
    else {
        return None;
    };
    let before: &[matrix_sdk::ruma::OwnedEventId] = prev_content
        .as_ref()
        .map_or(&[], |p| p.pinned.as_deref().unwrap_or(&[]));
    let added: Vec<_> = content
        .pinned
        .iter()
        .filter(|id| !before.contains(id))
        .collect();
    let removed = before
        .iter()
        .filter(|id| !content.pinned.contains(id))
        .count();
    Some(match (added.as_slice(), removed) {
        ([id], _) => (
            format!("{actor} pinned a message to this room."),
            Some(MessageLink {
                text: "a message".to_owned(),
                event_id: id.to_string(),
            }),
        ),
        ([], 0) => (format!("{actor} changed the pinned messages."), None),
        ([], 1) => (format!("{actor} unpinned a message."), None),
        ([], n) => (format!("{actor} unpinned {n} messages."), None),
        (many, _) => (format!("{actor} pinned {} messages.", many.len()), None),
    })
}

/// "A changed their display name from B to C", and likewise for the picture.
fn profile_change_text(change: &MemberProfileChange, actor: &str) -> String {
    let mut parts = Vec::new();
    if let Some(name) = change.displayname_change() {
        parts.push(match (name.old.as_deref(), name.new.as_deref()) {
            (Some(old), Some(new)) => format!("{old} changed their display name to {new}"),
            (None, Some(new)) => format!("{actor} set their display name to {new}"),
            (_, None) => format!("{actor} removed their display name"),
        });
    }
    if let Some(avatar) = change.avatar_url_change() {
        parts.push(if avatar.new.is_some() {
            format!("{actor} changed their profile picture")
        } else {
            format!("{actor} removed their profile picture")
        });
    }
    if parts.is_empty() {
        format!("{actor} changed their profile")
    } else {
        parts.join("\n")
    }
}

/// One sentence for a room state event that has no dedicated rendering.
/// Never exposes the raw event type.
fn other_state_text(content: &AnyOtherStateEventContentChange, actor: &str) -> String {
    use AnyOtherStateEventContentChange as C;
    use StateEventContentChange::Original;
    match content {
        C::RoomName(Original { content, .. }) if content.name.is_empty() => {
            format!("{actor} removed the room name.")
        }
        C::RoomName(Original { content, .. }) => {
            format!("{actor} changed the room name to {}.", content.name)
        }
        C::RoomTopic(Original { content, .. }) if content.topic.trim().is_empty() => {
            format!("{actor} removed the room topic.")
        }
        C::RoomTopic(Original { content, .. }) => {
            format!(
                "{actor} changed the room topic to: {}",
                content.topic.trim()
            )
        }
        C::RoomAvatar(Original { content, .. }) if content.url.is_none() => {
            format!("{actor} removed the room picture.")
        }
        C::RoomAvatar(_) => format!("{actor} changed the room picture."),
        C::RoomCanonicalAlias(Original { content, .. }) => match &content.alias {
            Some(alias) => format!("{actor} set the main address of this room to {alias}."),
            None => format!("{actor} removed the main address of this room."),
        },
        C::RoomCreate(_) => format!("{actor} created this room."),
        C::RoomEncryption(_) => format!("{actor} turned on end-to-end encryption."),
        C::RoomGuestAccess(Original { content, .. }) => match content.guest_access {
            GuestAccess::CanJoin => format!("{actor} allowed guests to join the room."),
            _ => format!("{actor} stopped guests from joining the room."),
        },
        C::RoomHistoryVisibility(Original { content, .. }) => match content.history_visibility {
            HistoryVisibility::Shared => {
                format!("{actor} made the room history visible to all members.")
            }
            HistoryVisibility::Joined => {
                format!("{actor} made new members see history only from when they joined.")
            }
            HistoryVisibility::Invited => {
                format!("{actor} made new members see history only from when they were invited.")
            }
            HistoryVisibility::WorldReadable => {
                format!("{actor} made the room history visible to anyone.")
            }
            _ => format!("{actor} changed who can read the room history."),
        },
        C::RoomJoinRules(Original { content, .. }) => match &content.join_rule {
            JoinRule::Public => format!("{actor} made the room public."),
            JoinRule::Invite => format!("{actor} made the room invite-only."),
            JoinRule::Knock => format!("{actor} made the room ask-to-join."),
            JoinRule::Restricted(_) => {
                format!("{actor} let members of a space join the room.")
            }
            JoinRule::KnockRestricted(_) => {
                format!("{actor} let members of a space join, and others ask to join.")
            }
            _ => format!("{actor} changed who can join the room."),
        },
        C::RoomServerAcl(_) => format!("{actor} changed which servers can take part."),
        C::RoomThirdPartyInvite(_) => format!("{actor} sent an invitation by email."),
        C::RoomTombstone(_) => format!("{actor} upgraded this room. It continues in a new room."),
        C::SpaceChild(_) => format!("{actor} changed the rooms of this space."),
        C::SpaceParent(_) => format!("{actor} changed the space this room belongs to."),
        C::PolicyRuleRoom(_) | C::PolicyRuleServer(_) | C::PolicyRuleUser(_) => {
            format!("{actor} updated a moderation list.")
        }
        _ => format!("{actor} changed a room setting."),
    }
}

/// Name of a power level, the way the profile card offers them.
fn rank_name(level: Int) -> String {
    match i64::from(level) {
        -1 => "Muted".to_owned(),
        0 => "Default".to_owned(),
        50 => "Moderator".to_owned(),
        100 => "Admin".to_owned(),
        n => format!("Custom ({n})"),
    }
}

/// "A changed the rank of B from Default to Muted", one sentence per person
/// whose power level differs from the previous state. `None` for any other
/// state event, and for a power levels change that moved no one.
fn rank_change_text(content: &AnyOtherStateEventContentChange, actor: &str) -> Option<String> {
    let AnyOtherStateEventContentChange::RoomPowerLevels(StateEventContentChange::Original {
        content,
        prev_content,
    }) = content
    else {
        return None;
    };
    let (prev_users, prev_default) = match prev_content {
        Some(prev) => (prev.users.clone(), prev.users_default),
        None => Default::default(),
    };
    let mut people: Vec<_> = content.users.keys().chain(prev_users.keys()).collect();
    people.sort();
    people.dedup();
    let changes: Vec<String> = people
        .into_iter()
        .filter_map(|user| {
            let before = prev_users.get(user).copied().unwrap_or(prev_default);
            let after = content
                .users
                .get(user)
                .copied()
                .unwrap_or(content.users_default);
            (before != after).then(|| {
                format!(
                    "{actor} changed the rank of {} from {} to {}",
                    user.localpart(),
                    rank_name(before),
                    rank_name(after)
                )
            })
        })
        .collect();
    (!changes.is_empty()).then(|| {
        changes.join(
            "
",
        )
    })
}

fn source_json(source: &MediaSource) -> String {
    serde_json::to_string(source).unwrap_or_default()
}

fn media_view(
    source: &MediaSource,
    thumb: Option<&MediaSource>,
    mime: Option<&str>,
    filename: &str,
    size: Option<u64>,
    dims: Option<(u64, u64)>,
) -> MediaView {
    MediaView {
        src: source_json(source),
        thumb: thumb.map(source_json),
        mime: mime.map(str::to_owned),
        filename: filename.to_owned(),
        size,
        width: dims.map(|d| d.0),
        height: dims.map(|d| d.1),
    }
}

/// Some clients (Element) put a mention in the plain body as a Markdown link,
/// `[@user:server](https://matrix.to/#/@user:server)`. Keep just its text.
fn unlink_user_mentions(body: &str, names: &[MentionView]) -> String {
    const MARK: &str = "](https://matrix.to/#/@";
    let mut out = String::with_capacity(body.len());
    let mut rest = body;
    while let Some(close) = rest.find(MARK) {
        let head = &rest[..close];
        let url_start = close + 2;
        let Some(open) = head.rfind('[') else { break };
        let Some(url_len) = rest[url_start..].find(')') else {
            break;
        };
        let text = &head[open + 1..];
        if text.contains(['\n', ']']) {
            out.push_str(&rest[..close + 2]);
            rest = &rest[close + 2..];
            continue;
        }
        out.push_str(&head[..open]);
        // The name the formatted body shows for this user, so it becomes a pill.
        let target = &rest[close + MARK.len() - 1..url_start + url_len];
        let user_id = percent_decode(target.split('?').next().unwrap_or(target));
        match names.iter().find(|m| m.user_id == user_id) {
            Some(m) => out.push_str(&m.text),
            None => out.push_str(text),
        }
        rest = &rest[url_start + url_len + 1..];
    }
    out.push_str(rest);
    out
}

fn with_html(kind: &'static str, body: &str, formatted: Option<&FormattedBody>) -> ContentView {
    let names = formatted
        .filter(|f| f.format == MessageFormat::Html)
        .map(|f| user_links(&f.body))
        .unwrap_or_default();
    let body = unlink_user_mentions(body, &names);
    let mut view = ContentView::new(kind, body);
    view.html = formatted
        .filter(|f| f.format == MessageFormat::Html)
        .map(|f| sanitize_html(&f.body))
        .filter(|html| !html.trim().is_empty());
    view
}

/// The formatted body reduced to what the Matrix spec lets clients show:
/// text styling, lists, quotes, code, tables and links. No images, scripts,
/// styles or event handlers, and nothing but a code language in `class`.
/// Replies' fallback quote (`mx-reply`) is dropped, since replies are shown
/// by the timeline itself.
fn sanitize_html(html: &str) -> String {
    use std::collections::HashSet;
    let tags: HashSet<&str> = [
        "del",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "blockquote",
        "p",
        "a",
        "ul",
        "ol",
        "sup",
        "sub",
        "li",
        "b",
        "i",
        "u",
        "strong",
        "em",
        "s",
        "code",
        "hr",
        "br",
        "div",
        "table",
        "thead",
        "tbody",
        "tr",
        "th",
        "td",
        "caption",
        "pre",
        "span",
        "details",
        "summary",
    ]
    .into();
    ammonia::Builder::empty()
        .tags(tags)
        .clean_content_tags(["mx-reply", "script", "style"].into())
        .add_tag_attributes("a", &["href"])
        .add_tag_attributes("ol", &["start"])
        .add_tag_attributes("code", &["class"])
        .add_tag_attributes("span", &["data-mx-spoiler", "data-mx-maths"])
        .add_tag_attributes("div", &["data-mx-maths"])
        .attribute_filter(|element, attribute, value| match (element, attribute) {
            ("code", "class") => is_code_language(value).then(|| value.into()),
            // The reason is shown next to the hidden text: keep it short.
            // LaTeX source: capped, so a message can't make us draw a huge formula.
            ("span" | "div", "data-mx-maths") => {
                (value.chars().count() <= 2000).then(|| value.into())
            }
            ("span", "data-mx-spoiler") => Some(value.chars().take(120).collect::<String>().into()),
            _ => Some(value.into()),
        })
        .url_schemes(["http", "https", "mailto", "matrix"].into())
        .link_rel(Some("noopener noreferrer"))
        .clean(html)
        .to_string()
}

/// `language-rust`, and nothing else a sender could smuggle into `class`.
fn is_code_language(class: &str) -> bool {
    class.strip_prefix("language-").is_some_and(|lang| {
        !lang.is_empty()
            && lang.len() <= 32
            && lang
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "+#.-_".contains(c))
    })
}

fn message_view(msgtype: &MessageType, body: &str) -> ContentView {
    let u = |v: Option<matrix_sdk::ruma::UInt>| v.map(u64::from);
    match msgtype {
        MessageType::Text(t) => with_html("text", body, t.formatted.as_ref()),
        MessageType::Notice(t) => with_html("notice", body, t.formatted.as_ref()),
        MessageType::Emote(t) => with_html("emote", body, t.formatted.as_ref()),
        MessageType::Location(_) => {
            let mut view = ContentView::new("location", body);
            view.location = crate::locations::location_of(msgtype);
            view
        }
        MessageType::Image(c) => {
            let info = c.info.as_deref();
            ContentView {
                kind: "image",
                body: c.caption().unwrap_or_default().to_owned(),
                media: Some(media_view(
                    &c.source,
                    info.and_then(|i| i.thumbnail_source.as_ref()),
                    info.and_then(|i| i.mimetype.as_deref()),
                    c.filename(),
                    info.and_then(|i| u(i.size)),
                    info.and_then(|i| Some((u(i.width)?, u(i.height)?))),
                )),
                link: None,
                subject: None,
                html: None,
                poll: None,
                location: None,
                live: None,
            }
        }
        MessageType::Video(c) => {
            let info = c.info.as_deref();
            ContentView {
                kind: "video",
                body: c.caption().unwrap_or_default().to_owned(),
                media: Some(media_view(
                    &c.source,
                    info.and_then(|i| i.thumbnail_source.as_ref()),
                    info.and_then(|i| i.mimetype.as_deref()),
                    c.filename(),
                    info.and_then(|i| u(i.size)),
                    info.and_then(|i| Some((u(i.width)?, u(i.height)?))),
                )),
                link: None,
                subject: None,
                html: None,
                poll: None,
                location: None,
                live: None,
            }
        }
        MessageType::Audio(c) => {
            let info = c.info.as_deref();
            ContentView {
                kind: "audio",
                body: c.caption().unwrap_or_default().to_owned(),
                media: Some(media_view(
                    &c.source,
                    None,
                    info.and_then(|i| i.mimetype.as_deref()),
                    c.filename(),
                    info.and_then(|i| u(i.size)),
                    None,
                )),
                link: None,
                subject: None,
                html: None,
                poll: None,
                location: None,
                live: None,
            }
        }
        MessageType::File(c) => {
            let info = c.info.as_deref();
            ContentView {
                kind: "file",
                body: c.caption().unwrap_or_default().to_owned(),
                media: Some(media_view(
                    &c.source,
                    None,
                    info.and_then(|i| i.mimetype.as_deref()),
                    c.filename(),
                    info.and_then(|i| u(i.size)),
                    None,
                )),
                link: None,
                subject: None,
                html: None,
                poll: None,
                location: None,
                live: None,
            }
        }
        // The body is a fallback for apps that can't verify in a chat.
        MessageType::VerificationRequest(_) => ContentView::new("other", "Verification request"),
        _ => ContentView::new("other", body),
    }
}

pub fn content_view(content: &TimelineItemContent) -> (ContentView, bool) {
    let view = match content {
        TimelineItemContent::MsgLike(msg_like) => match &msg_like.kind {
            MsgLikeKind::Message(msg) => {
                return (message_view(msg.msgtype(), msg.body()), msg.is_edited());
            }
            MsgLikeKind::Sticker(sticker) => {
                let c = sticker.content();
                let source: MediaSource = c.source.clone().into();
                ContentView {
                    kind: "sticker",
                    body: c.body.clone(),
                    media: Some(media_view(
                        &source,
                        None,
                        c.info.mimetype.as_deref(),
                        &c.body,
                        c.info.size.map(u64::from),
                        c.info
                            .width
                            .zip(c.info.height)
                            .map(|(w, h)| (w.into(), h.into())),
                    )),
                    link: None,
                    subject: None,
                    html: None,
                    poll: None,
                    location: None,
                    live: None,
                }
            }
            MsgLikeKind::Redacted => ContentView::new("redacted", "Message deleted"),
            MsgLikeKind::UnableToDecrypt(utd) => ContentView::new("utd", utd_text(utd.utd_cause())),
            MsgLikeKind::LiveLocation(state) => {
                let title = state
                    .description()
                    .map(|d| format!("Live location: {d}"))
                    .unwrap_or_else(|| "Live location".to_owned());
                let mut view = ContentView::new("live_location", title);
                view.location = state
                    .latest_location()
                    .and_then(|l| crate::locations::parse_geo_uri(l.geo_uri()));
                let start = u64::from(state.ts().0);
                view.live = Some(crate::live_location::LiveView {
                    live: state.is_live(),
                    ends_at: start.saturating_add(
                        u64::try_from(state.timeout().as_millis()).unwrap_or(u64::MAX),
                    ),
                    updated_at: state.latest_location().map(|l| u64::from(l.ts().0)),
                });
                view
            }
            MsgLikeKind::Poll(poll) => ContentView::new("poll", poll.results().question),
            _ => ContentView::new("other", "Unsupported message"),
        },
        TimelineItemContent::MembershipChange(change) => {
            ContentView::new("state", membership_text(change))
        }
        TimelineItemContent::ProfileChange(change) => ContentView::new(
            "state",
            format!("{} changed their profile", change.user_id()),
        ),
        TimelineItemContent::OtherState(_) => {
            ContentView::new("state", "A room setting was changed.")
        }
        _ => ContentView::new("other", "Unsupported event"),
    };
    (view, false)
}

fn membership_who(change: &RoomMembershipChange) -> String {
    change
        .display_name()
        .unwrap_or_else(|| change.user_id().to_string())
}

fn membership_text(change: &RoomMembershipChange) -> String {
    let who = membership_who(change);
    let what = match change.change() {
        Some(MembershipChange::Joined | MembershipChange::InvitationAccepted) => "joined the room",
        Some(MembershipChange::Left) => "left the room",
        Some(MembershipChange::Invited) => "was invited",
        Some(MembershipChange::Kicked) => "was removed",
        Some(MembershipChange::Banned) => "was banned",
        Some(MembershipChange::KickedAndBanned) => "was removed and banned",
        Some(MembershipChange::Unbanned) => "was unbanned",
        Some(MembershipChange::InvitationRejected) => "declined the invitation",
        Some(MembershipChange::InvitationRevoked) => "is no longer invited",
        Some(MembershipChange::Knocked) => "asked to join",
        _ => "changed membership",
    };
    format!("{who} {what}")
}

#[cfg(test)]
mod tests {
    #[test]
    fn undecryptable_messages_say_why() {
        assert!(utd_text(Some(UtdCause::SentBeforeWeJoined)).contains("before you joined"));
        assert!(utd_text(Some(UtdCause::HistoricalMessageAndBackupIsDisabled)).contains("backup"));
        assert!(utd_text(None).contains("key"));
    }

    use super::*;
    use matrix_sdk::ruma::events::room::{
        join_rules::RoomJoinRulesEventContent, name::RoomNameEventContent,
        topic::RoomTopicEventContent,
    };

    fn orig<
        C: matrix_sdk::ruma::events::StaticStateEventContent + matrix_sdk::ruma::events::RedactContent,
    >(
        content: C,
    ) -> StateEventContentChange<C> {
        StateEventContentChange::Original {
            content,
            prev_content: None,
        }
    }

    #[test]
    fn keeps_formatting_and_drops_scripts() {
        let html = sanitize_html(
            "<mx-reply><blockquote>old</blockquote></mx-reply><p><strong>hi</strong>              <img src=\"mxc://x/y\"><script>alert(1)</script>             <a href=\"javascript:alert(1)\" onclick=\"x()\">bad</a>              <a href=\"https://example.org\">ok</a></p>",
        );
        assert!(html.contains("<strong>hi</strong>"));
        assert!(html.contains("href=\"https://example.org\""));
        for gone in ["old", "<img", "script", "alert", "javascript", "onclick"] {
            assert!(!html.contains(gone), "{gone} survived: {html}");
        }
    }

    #[test]
    fn code_class_is_limited_to_a_language() {
        let ok = sanitize_html("<pre><code class=\"language-rust\">x</code></pre>");
        assert!(ok.contains("class=\"language-rust\""));
        let bad = sanitize_html("<code class=\"language-a b hidden\">x</code>");
        assert!(!bad.contains("class"), "{bad}");
    }

    #[test]
    fn maths_keep_their_source_up_to_a_limit() {
        let ok = sanitize_html("<span data-mx-maths=\"x^2\"><code>x^2</code></span>");
        assert!(ok.contains("data-mx-maths=\"x^2\""), "{ok}");
        let block = sanitize_html("<div data-mx-maths=\"y\"><pre><code>y</code></pre></div>");
        assert!(block.contains("data-mx-maths"), "{block}");
        let huge = format!("<span data-mx-maths=\"{}\">x</span>", "a".repeat(3000));
        assert!(!sanitize_html(&huge).contains("data-mx-maths"));
    }

    #[test]
    fn spoilers_keep_their_marker_and_a_short_reason() {
        let html = sanitize_html("<span data-mx-spoiler>secret</span>");
        assert!(html.contains("data-mx-spoiler"), "{html}");
        let long = format!("<span data-mx-spoiler=\"{}\">x</span>", "r".repeat(500));
        assert!(sanitize_html(&long).len() < 250);
        let style = sanitize_html("<span style=\"color:red\" data-mx-spoiler>x</span>");
        assert!(!style.contains("style"), "{style}");
    }

    #[test]
    fn names_the_new_room_name() {
        let c = AnyOtherStateEventContentChange::RoomName(orig(RoomNameEventContent::new(
            "Lounge".to_owned(),
        )));
        assert_eq!(
            other_state_text(&c, "Ana"),
            "Ana changed the room name to Lounge."
        );
    }

    #[test]
    fn empty_topic_is_a_removal() {
        let c = AnyOtherStateEventContentChange::RoomTopic(orig(RoomTopicEventContent::new(
            String::new(),
        )));
        assert_eq!(other_state_text(&c, "Ana"), "Ana removed the room topic.");
    }

    #[test]
    fn join_rules_read_as_sentences() {
        let c = AnyOtherStateEventContentChange::RoomJoinRules(orig(
            RoomJoinRulesEventContent::new(JoinRule::Invite),
        ));
        assert_eq!(
            other_state_text(&c, "Ana"),
            "Ana made the room invite-only."
        );
    }

    #[test]
    fn never_shows_the_raw_event_type() {
        let c = AnyOtherStateEventContentChange::_Custom {
            event_type: "m.room.mystery".to_owned(),
        };
        assert!(!other_state_text(&c, "Ana").contains("m.room"));
    }
}

#[cfg(test)]
mod mention_link_tests {
    use super::unlink_user_mentions;

    #[test]
    fn keeps_only_the_text_of_user_links() {
        assert_eq!(
            unlink_user_mentions(
                "hi [@a:matrix.org](https://matrix.to/#/@a:matrix.org) and [Bob](https://matrix.to/#/@b:x.org)!",
                &[]
            ),
            "hi @a:matrix.org and Bob!"
        );
        let names = [super::MentionView {
            user_id: "@a:matrix.org".into(),
            text: "aaaa".into(),
        }];
        assert_eq!(
            unlink_user_mentions(
                "[@a:matrix.org](https://matrix.to/#/@a:matrix.org) hi",
                &names
            ),
            "aaaa hi"
        );
        assert_eq!(
            unlink_user_mentions("[room](https://matrix.to/#/#r:x.org)", &[]),
            "[room](https://matrix.to/#/#r:x.org)"
        );
        assert_eq!(unlink_user_mentions("plain ] text", &[]), "plain ] text");
    }
}

#[cfg(test)]
mod read_only_tests {
    use super::*;

    fn event(item_ref: Option<&str>) -> TimelineItemView {
        TimelineItemView::Event {
            id: "$e:hs.org".into(),
            item_ref: item_ref.map(str::to_owned),
            event_id: Some("$e:hs.org".into()),
            sender: "@maya:hs.org".into(),
            sender_name: None,
            sender_avatar: None,
            is_own: true,
            timestamp: 1,
            content: ContentView {
                kind: "text",
                body: "hello".into(),
                media: None,
                link: None,
                subject: None,
                html: None,
                poll: None,
                location: None,
                live: None,
            },
            edited: false,
            send_state: None,
            send_error: None,
            reactions: Vec::new(),
            in_reply_to: None,
            thread: None,
            can_edit: true,
            can_reply: true,
            mentions: Vec::new(),
            mentions_me: false,
            read_by: Vec::new(),
            shield: None,
        }
    }

    /// The old messages view has nothing for the commands to act on, but still
    /// says which event it shows (for jumps, replies and links).
    #[test]
    fn a_read_only_message_cannot_be_acted_on_but_keeps_its_event() {
        let json = serde_json::to_value(event(Some("$e:hs.org")).read_only()).unwrap();
        assert_eq!(json["item_ref"], serde_json::Value::Null);
        assert_eq!(json["can_edit"], false);
        assert_eq!(json["event_id"], "$e:hs.org");
        assert_eq!(json["content"]["body"], "hello");
        assert_eq!(json["can_reply"], true);
    }

    /// The SDK places date dividers with jiff, which silently uses UTC when it
    /// has no time zone database (see jiff in Cargo.toml).
    #[test]
    fn date_dividers_can_follow_the_local_time_zone() {
        let paris = jiff::tz::db()
            .get("Europe/Paris")
            .expect("jiff has a time zone database");
        // 2026-12-31 23:15 UTC is already the new year in Paris.
        let sent: jiff::Timestamp = "2026-12-31T23:15:00Z".parse().unwrap();
        assert_eq!(
            paris.to_datetime(sent).date(),
            jiff::civil::date(2027, 1, 1)
        );
        jiff::tz::TimeZone::try_system().expect("the system's time zone is found");
    }

    #[test]
    fn other_items_are_left_as_they_are() {
        let divider = TimelineItemView::DateDivider {
            id: "d".into(),
            timestamp: 5,
        };
        let json = serde_json::to_value(divider.read_only()).unwrap();
        assert_eq!(json["type"], "dateDivider");
        assert_eq!(json["timestamp"], 5);
    }
}
