//! What the frontend sees of a timeline item.

use matrix_sdk::ruma::{
    UserId,
    events::room::{MediaSource, message::MessageType},
};
use matrix_sdk_ui::timeline::{
    EventSendState, EventTimelineItem, MembershipChange, MsgLikeKind, RoomMembershipChange,
    TimelineDetails, TimelineEventItemId, TimelineItem, TimelineItemContent, VirtualTimelineItem,
};
use serde::Serialize;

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
}

impl ContentView {
    fn new(kind: &'static str, body: impl Into<String>) -> Self {
        Self {
            kind,
            body: body.into(),
            media: None,
        }
    }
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
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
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
        reactions: Vec<ReactionView>,
        in_reply_to: Option<ReplyView>,
        can_edit: bool,
        can_reply: bool,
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
            .map(|url| source_json(&MediaSource::Plain(url))),
        _ => None,
    }
}

fn event_view(id: String, ev: &EventTimelineItem, own_user_id: &UserId) -> TimelineItemView {
    let send_state = ev.send_state().map(|state| match state {
        EventSendState::NotSentYet { .. } => "sending",
        EventSendState::SendingFailed { .. } => "failed",
        EventSendState::Sent { .. } => "sent",
    });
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
            };
            if let TimelineDetails::Ready(embedded) = &reply.event {
                view.sender = Some(embedded.sender.to_string());
                view.sender_name = profile_name(&embedded.sender_profile);
#[allow(clippy::large_enum_variant)]
                view.body = Some(content_view(&embedded.content).0.body);
            }
            view
        }),
        _ => None,
    };

    let (content, edited) = content_view(ev.content());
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
        reactions,
        in_reply_to,
        can_edit: ev.is_editable(),
        can_reply: ev.can_be_replied_to(),
    }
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

fn message_view(msgtype: &MessageType, body: &str) -> ContentView {
    let u = |v: Option<matrix_sdk::ruma::UInt>| v.map(u64::from);
    match msgtype {
        MessageType::Text(_) => ContentView::new("text", body),
        MessageType::Notice(_) => ContentView::new("notice", body),
        MessageType::Emote(_) => ContentView::new("emote", body),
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
            }
        }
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
                }
            }
            MsgLikeKind::Redacted => ContentView::new("redacted", "Message deleted"),
            MsgLikeKind::UnableToDecrypt(_) => {
                ContentView::new("utd", "Unable to decrypt this message")
            }
            MsgLikeKind::Poll(_) => ContentView::new("other", "Poll (not supported yet)"),
            _ => ContentView::new("other", "Unsupported message"),
        },
        TimelineItemContent::MembershipChange(change) => {
            ContentView::new("state", membership_text(change))
        }
        TimelineItemContent::ProfileChange(change) => ContentView::new(
            "state",
            format!("{} changed their profile", change.user_id()),
        ),
        TimelineItemContent::OtherState(state) => ContentView::new(
            "state",
            format!("Room setting changed ({})", state.content().event_type()),
        ),
        _ => ContentView::new("other", "Unsupported event"),
    };
    (view, false)
}

fn membership_text(change: &RoomMembershipChange) -> String {
    let who = change
        .display_name()
        .unwrap_or_else(|| change.user_id().to_string());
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
