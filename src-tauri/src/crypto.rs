//! End-to-end encryption: recovery key and device verification.
//!
//! Events sent to the frontend:
//! - `encryption-status`: [`EncryptionStatus`], whenever it changes
//! - `verification`: [`VerificationView`], for the verification in progress

use futures_util::{StreamExt, pin_mut};
use matrix_sdk::{
    Client,
    encryption::{
        VerificationState,
        recovery::RecoveryState,
        verification::{
            SasState, SasVerification, Verification, VerificationRequest, VerificationRequestState,
        },
    },
    event_handler::EventHandlerHandle,
    ruma::{
        OwnedEventId, OwnedUserId, UserId,
        events::{
            key::verification::request::ToDeviceKeyVerificationRequestEvent,
            room::message::{MessageType, OriginalSyncRoomMessageEvent},
        },
    },
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, async_runtime::JoinHandle};
use tokio::sync::Mutex;

use crate::auth::AppState;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

struct ActiveVerification {
    request: VerificationRequest,
    sas: Option<SasVerification>,
    task: JoinHandle<()>,
}

#[derive(Default)]
struct Inner {
    status_task: Option<JoinHandle<()>>,
    request_handlers: Option<(Client, [EventHandlerHandle; 2])>,
    active: Option<ActiveVerification>,
}

#[derive(Default)]
pub struct CryptoState {
    inner: Mutex<Inner>,
}

impl CryptoState {
    /// Stop watching and forget any verification (used on sign-out).
    pub async fn shutdown(&self) {
        let mut inner = self.inner.lock().await;
        if let Some(task) = inner.status_task.take() {
            task.abort();
        }
        if let Some((client, handles)) = inner.request_handlers.take() {
            for handle in handles {
                client.remove_event_handler(handle);
            }
        }
        if let Some(active) = inner.active.take() {
            active.task.abort();
        }
    }
}

// ---------------------------------------------------------------------------
// Encryption status
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone)]
pub struct EncryptionStatus {
    /// Whether this device is verified (cross-signed); null while unknown.
    verified: Option<bool>,
    /// Secret storage / key backup: unknown | enabled | disabled | incomplete
    recovery: &'static str,
}

fn status(client: &Client) -> EncryptionStatus {
    let encryption = client.encryption();
    let verified = match encryption.verification_state().get() {
        VerificationState::Verified => Some(true),
        VerificationState::Unverified => Some(false),
        VerificationState::Unknown => None,
    };
    let recovery = match encryption.recovery().state() {
        RecoveryState::Enabled => "enabled",
        RecoveryState::Disabled => "disabled",
        RecoveryState::Incomplete => "incomplete",
        _ => "unknown",
    };
    EncryptionStatus { verified, recovery }
}

async fn status_task(app: AppHandle, client: Client) {
    let mut verification = client.encryption().verification_state();
    let recovery = client.encryption().recovery().state_stream();
    pin_mut!(recovery);

    let _ = app.emit("encryption-status", status(&client));
    loop {
        tokio::select! {
            v = verification.next() => if v.is_none() { break },
            r = recovery.next() => if r.is_none() { break },
        }
        let _ = app.emit("encryption-status", status(&client));
    }
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone)]
struct EmojiView {
    symbol: &'static str,
    description: &'static str,
}

/// What the verification dialog shows.
#[derive(Serialize, Clone)]
pub struct VerificationView {
    flow_id: String,
    other_user: String,
    /// Whether this verifies one of our own devices, not another person.
    is_self: bool,
    /// The other device's name or ID, when known.
    other_device: Option<String>,
    we_started: bool,
    /// requested | ready | starting | emojis | confirmed | done | cancelled
    stage: &'static str,
    emojis: Vec<EmojiView>,
    /// Fallback when the other side can't show emoji.
    decimals: Option<(u16, u16, u16)>,
    /// Why it was cancelled.
    reason: Option<String>,
}

impl VerificationView {
    fn new(request: &VerificationRequest, stage: &'static str) -> Self {
        Self {
            flow_id: request.flow_id().to_owned(),
            other_user: request.other_user_id().to_string(),
            is_self: request.is_self_verification(),
            other_device: None,
            we_started: request.we_started(),
            stage,
            emojis: Vec::new(),
            decimals: None,
            reason: None,
        }
    }
}

fn emit_view(app: &AppHandle, view: VerificationView) {
    let _ = app.emit("verification", view);
}

/// Start following a verification request, replacing any previous one. The
/// exception is a request from another person while a verification is going
/// on: anyone sharing a room could otherwise interrupt it, so it is ignored.
pub(crate) async fn track(app: AppHandle, request: VerificationRequest) {
    let crypto = app.state::<CryptoState>();
    let mut inner = crypto.inner.lock().await;
    let from_someone_else = !request.we_started() && !request.is_self_verification();
    // The task following a verification returns once it is over.
    if from_someone_else
        && inner.active.as_ref().is_some_and(|active| {
            active.request.flow_id() != request.flow_id() && !active.task.inner().is_finished()
        })
    {
        return;
    }
    if let Some(previous) = inner.active.take() {
        previous.task.abort();
        if previous.request.flow_id() != request.flow_id() && !previous.request.is_done() {
            let _ = previous.request.cancel().await;
        }
    }
    let task = tauri::async_runtime::spawn(follow_request(app.clone(), request.clone()));
    inner.active = Some(ActiveVerification {
        request,
        sas: None,
        task,
    });
}

/// Who sent the verification request in this room message, if it is one
/// addressed to us.
fn in_room_request(
    event: OriginalSyncRoomMessageEvent,
    client: &Client,
) -> Option<(OwnedUserId, OwnedEventId)> {
    let MessageType::VerificationRequest(content) = &event.content.msgtype else {
        return None;
    };
    (Some(&*content.to) == client.user_id()).then_some((event.sender, event.event_id))
}

/// Follow an incoming request, unless it is already over or another of our
/// devices answered it. The SDK has none for requests that are too old, such as
/// those in the history we sync.
async fn track_incoming(app: AppHandle, client: &Client, sender: &UserId, flow_id: &str) {
    let request = client
        .encryption()
        .get_verification_request(sender, flow_id)
        .await;
    if let Some(request) = request
        && !request.is_done()
        && !request.is_cancelled()
        && !request.is_passive()
    {
        track(app, request).await;
    }
}

/// Drive a request until it turns into an emoji (SAS) verification or ends.
async fn follow_request(app: AppHandle, request: VerificationRequest) {
    let changes = request.changes();
    pin_mut!(changes);
    let mut state = request.state();
    loop {
        macro_rules! device_name {
            ($data:expr) => {
                $data
                    .display_name()
                    .map(str::to_owned)
                    .unwrap_or_else(|| $data.device_id().to_string())
            };
        }
        match state {
            VerificationRequestState::Created { .. } => {
                emit_view(&app, VerificationView::new(&request, "requested"));
            }
            VerificationRequestState::Requested {
                other_device_data, ..
            } => {
                let mut view = VerificationView::new(&request, "requested");
                view.other_device = Some(device_name!(other_device_data));
                emit_view(&app, view);
            }
            VerificationRequestState::Ready {
                other_device_data, ..
            } => {
                let mut view = VerificationView::new(&request, "ready");
                view.other_device = Some(device_name!(other_device_data));
                emit_view(&app, view);
                // We asked, so we drive it forward. When the other side asked,
                // they usually pick the method (the UI also offers a button).
                if request.we_started()
                    && let Err(e) = request.start_sas().await
                {
                    tracing::warn!("could not start emoji verification: {e}");
                }
            }
            VerificationRequestState::Transitioned { verification, .. } => {
                if let Verification::SasV1(sas) = verification {
                    follow_sas(app, request, sas).await;
                } else {
                    let mut view = VerificationView::new(&request, "cancelled");
                    view.reason = Some("Only emoji verification is supported".into());
                    emit_view(&app, view);
                    let _ = request.cancel().await;
                }
                return;
            }
            VerificationRequestState::Done => {
                emit_view(&app, VerificationView::new(&request, "done"));
                return;
            }
            VerificationRequestState::Cancelled(info) => {
                let mut view = VerificationView::new(&request, "cancelled");
                view.reason = Some(info.reason().to_owned());
                emit_view(&app, view);
                return;
            }
        }
        match changes.next().await {
            Some(next) => state = next,
            None => return,
        }
    }
}

async fn follow_sas(app: AppHandle, request: VerificationRequest, sas: SasVerification) {
    {
        let crypto = app.state::<CryptoState>();
        let mut inner = crypto.inner.lock().await;
        if let Some(active) = inner.active.as_mut()
            && active.request.flow_id() == request.flow_id()
        {
            active.sas = Some(sas.clone());
        }
    }
    if !sas.we_started()
        && let Err(e) = sas.accept().await
    {
        tracing::warn!("could not accept emoji verification: {e}");
    }

    let changes = sas.changes();
    pin_mut!(changes);
    let mut state = sas.state();
    loop {
        let view = match &state {
            SasState::KeysExchanged { .. } => {
                let mut view = VerificationView::new(&request, "emojis");
                view.emojis = sas
                    .emoji()
                    .map(|emojis| {
                        emojis
                            .iter()
                            .map(|e| EmojiView {
                                symbol: e.symbol,
                                description: e.description,
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                view.decimals = sas.decimals();
                view
            }
            SasState::Confirmed => VerificationView::new(&request, "confirmed"),
            SasState::Done { .. } => {
                emit_view(&app, VerificationView::new(&request, "done"));
                return;
            }
            SasState::Cancelled(info) => {
                let mut view = VerificationView::new(&request, "cancelled");
                view.reason = Some(info.reason().to_owned());
                emit_view(&app, view);
                return;
            }
            _ => VerificationView::new(&request, "starting"),
        };
        emit_view(&app, view);
        match changes.next().await {
            Some(next) => state = next,
            None => return,
        }
    }
}

async fn current_client(auth: &AppState) -> CmdResult<Client> {
    auth.client
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Not signed in".to_owned())
}

async fn active_request(crypto: &CryptoState) -> CmdResult<VerificationRequest> {
    crypto
        .inner
        .lock()
        .await
        .active
        .as_ref()
        .map(|a| a.request.clone())
        .ok_or_else(|| "No verification in progress".to_owned())
}

async fn active_sas(crypto: &CryptoState) -> CmdResult<SasVerification> {
    crypto
        .inner
        .lock()
        .await
        .active
        .as_ref()
        .and_then(|a| a.sas.clone())
        .ok_or_else(|| "No emoji verification in progress".to_owned())
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/// Watch encryption status and incoming verification requests.
#[tauri::command]
pub async fn start_encryption(
    app: AppHandle,
    auth: State<'_, AppState>,
    crypto: State<'_, CryptoState>,
) -> CmdResult<EncryptionStatus> {
    let client = current_client(&auth).await?;
    let mut inner = crypto.inner.lock().await;

    if let Some(task) = inner.status_task.take() {
        task.abort();
    }
    inner.status_task = Some(tauri::async_runtime::spawn(status_task(
        app.clone(),
        client.clone(),
    )));

    if let Some((old_client, handles)) = inner.request_handlers.take() {
        for handle in handles {
            old_client.remove_event_handler(handle);
        }
    }
    // Our own other devices ask over to-device messages.
    let handler_app = app.clone();
    let to_device = client.add_event_handler(
        move |event: ToDeviceKeyVerificationRequestEvent, client: Client| {
            let app = handler_app.clone();
            async move {
                let flow_id = event.content.transaction_id.as_str();
                track_incoming(app, &client, &event.sender, flow_id).await;
            }
        },
    );
    // Other people ask with a message in a room we share.
    let handler_app = app.clone();
    let in_room =
        client.add_event_handler(move |event: OriginalSyncRoomMessageEvent, client: Client| {
            let app = handler_app.clone();
            async move {
                if let Some((sender, event_id)) = in_room_request(event, &client) {
                    track_incoming(app, &client, &sender, event_id.as_str()).await;
                }
            }
        });
    inner.request_handlers = Some((client.clone(), [to_device, in_room]));

    Ok(status(&client))
}

/// Ask one of our other signed-in devices to verify this one.
#[tauri::command]
pub async fn verify_this_device(app: AppHandle, auth: State<'_, AppState>) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let user_id = client.user_id().ok_or("Not signed in")?.to_owned();
    let identity = client
        .encryption()
        .get_user_identity(&user_id)
        .await
        .map_err(err)?
        .ok_or("Your account has no cross-signing identity yet")?;
    let request = identity.request_verification().await.map_err(err)?;
    track(app, request).await;
    Ok(())
}

/// Ask another person to verify with us, by a message in our direct chat with
/// them (created if there is none).
#[tauri::command]
pub async fn verify_user(
    app: AppHandle,
    auth: State<'_, AppState>,
    user_id: String,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    // Only a verified session can sign someone else's identity.
    if status(&client).verified != Some(true) {
        return Err("Verify this session before verifying other people".into());
    }
    let user_id = UserId::parse(&user_id).map_err(err)?;
    let encryption = client.encryption();
    let identity = match encryption.get_user_identity(&user_id).await.map_err(err)? {
        Some(identity) => identity,
        // Not known yet when we share no encrypted room with them.
        None => encryption
            .request_user_identity(&user_id)
            .await
            .map_err(err)?
            .ok_or("They haven't set up encryption verification, so they can't be verified")?,
    };
    let request = identity.request_verification().await.map_err(err)?;
    track(app, request).await;
    Ok(())
}

/// Accept a verification request sent by another device.
#[tauri::command]
pub async fn accept_verification(crypto: State<'_, CryptoState>) -> CmdResult<()> {
    active_request(&crypto).await?.accept().await.map_err(err)
}

/// Switch a ready request to emoji comparison.
#[tauri::command]
pub async fn start_emoji_verification(crypto: State<'_, CryptoState>) -> CmdResult<()> {
    active_request(&crypto)
        .await?
        .start_sas()
        .await
        .map_err(err)?;
    Ok(())
}

/// The emoji match on both screens.
#[tauri::command]
pub async fn confirm_verification(crypto: State<'_, CryptoState>) -> CmdResult<()> {
    active_sas(&crypto).await?.confirm().await.map_err(err)
}

/// The emoji don't match: abort, this may be an attack.
#[tauri::command]
pub async fn reject_verification(crypto: State<'_, CryptoState>) -> CmdResult<()> {
    active_sas(&crypto).await?.mismatch().await.map_err(err)
}

#[tauri::command]
pub async fn cancel_verification(crypto: State<'_, CryptoState>) -> CmdResult<()> {
    let active = crypto.inner.lock().await.active.take();
    if let Some(active) = active {
        active.task.abort();
        let result = match active.sas {
            Some(sas) => sas.cancel().await,
            None => active.request.cancel().await,
        };
        result.map_err(err)?;
    }
    Ok(())
}

/// Unlock secret storage with the recovery key (or passphrase): imports the
/// cross-signing keys and the key-backup key, so this device becomes verified
/// and can decrypt old messages from the backup.
#[tauri::command]
pub async fn recover_with_key(
    auth: State<'_, AppState>,
    key: String,
) -> CmdResult<EncryptionStatus> {
    let client = current_client(&auth).await?;
    client
        .encryption()
        .recovery()
        .recover(key.trim())
        .await
        .map_err(|e| format!("Could not unlock with this key: {e}"))?;

    // Make sure this device is signed with the imported self-signing key.
    if let Ok(Some(device)) = client.encryption().get_own_device().await
        && !device.is_verified()
    {
        device.verify().await.map_err(err)?;
    }
    Ok(status(&client))
}

/// Create secret storage + key backup for an account that has none.
/// Returns the new recovery key, which the user must save.
#[tauri::command]
pub async fn setup_recovery(auth: State<'_, AppState>) -> CmdResult<String> {
    let client = current_client(&auth).await?;
    if status(&client).verified != Some(true) {
        return Err("Verify this device before setting up recovery".into());
    }
    client.encryption().recovery().enable().await.map_err(err)
}
