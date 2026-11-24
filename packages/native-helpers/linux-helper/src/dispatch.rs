//! One handler per RPC method. On an X11 session the X11 backend answers
//! the key, paste and clipboard methods. Everything else (and every method
//! on other sessions) gives the schema-valid "not available" answer. The
//! desktop turns every error answer into a telemetry exception, so a method
//! that it can call never answers with an error for valid params.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tokio::sync::{watch, Notify, OnceCell};

use crate::ambiance::Ambiance;
use crate::caps::{self, Backends, SessionEnv};
use crate::data_control::DataControl;
use crate::global_shortcuts::{self, GlobalShortcuts};
use crate::log::{iso8601_now, log, Redacted};
use crate::models::*;
use crate::portal::{self, PortalProbe};
use crate::remote_desktop::{self, Consent, Policy, RemoteDesktop};
use crate::rpc::{optional, required, RpcError};
use crate::writer::Out;
use crate::x11::{ChordSender, PasteRoute, WaylandClipboard, X11Backend};

/// Covers the three X connections and their setup. The desktop's call
/// timeout is 7 s.
const X11_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
/// How long a paste waits for the remote control session. A restored
/// session starts in well under this; a longer wait means that the consent
/// dialog is open, and the desktop then shows the transcript on the
/// clipboard instead.
const SESSION_WAIT: Duration = Duration::from_secs(1);
/// How long prepareInjection waits for the user to answer the dialog. The
/// desktop gives this call a longer timeout than this.
const PREPARE_WAIT: Duration = Duration::from_secs(110);
/// How long getHelperCapabilities waits for the portal probe on a Wayland
/// session. The desktop's timeout for it is 3 s. A probe that ends later
/// sends capabilitiesChanged.
const CAPS_PROBE_WAIT: Duration = Duration::from_millis(2500);
/// How long prepareInjection waits for the portal probe.
const PREPARE_PROBE_WAIT: Duration = Duration::from_secs(30);

pub struct Ctx {
    pub out: Out,
    env: SessionEnv,
    /// The portal probe runs once, in its own task, so that a slow portal
    /// start never cancels it. Set when the probe ends.
    probe: Arc<OnceLock<Probe>>,
    probe_started: AtomicBool,
    probe_done: Arc<watch::Sender<bool>>,
    /// True when a capabilities answer went out before the probe ended.
    /// The probe task sets `probe` under this lock.
    answered_early: Arc<Mutex<bool>>,
    x11: OnceCell<Option<Arc<X11Backend>>>,
    wayland: OnceCell<Wayland>,
    /// Recording sounds and output mute (any session).
    ambiance: Ambiance,
    /// Notified when an X connection closes.
    x11_lost: Arc<Notify>,
}

/// The first capability request runs the probe; later requests reuse it.
struct Probe {
    portal: PortalProbe,
    /// The app id the portal registration ran with, if any.
    app_id: Option<String>,
}

/// The backends of a Wayland session.
#[derive(Default)]
struct Wayland {
    /// The RemoteDesktop portal, for the paste and copy keys.
    injector: Option<Arc<RemoteDesktop>>,
    /// The clipboard of the paste route, and its kind.
    clipboard: Option<(Arc<dyn PasteRoute>, ClipboardBackend)>,
    /// The GlobalShortcuts portal (GNOME 48+, KDE).
    shortcuts: Option<Arc<GlobalShortcuts>>,
}

/// Sends chords through the RemoteDesktop portal from a blocking thread.
struct PortalChords {
    injector: Arc<RemoteDesktop>,
    runtime: tokio::runtime::Handle,
}

impl ChordSender for PortalChords {
    fn send(&self, codes: &[u16]) -> Result<(), String> {
        self.runtime.block_on(async {
            // The portal may have closed the session since the paste began.
            self.injector
                .session(SESSION_WAIT, false)
                .await
                .map_err(|unavailable| unavailable.message())?;
            self.injector.send_chord(codes).await
        })
    }
}

impl Ctx {
    pub fn new(out: Out, env: SessionEnv) -> Self {
        Self {
            out,
            env,
            probe: Arc::new(OnceLock::new()),
            probe_started: AtomicBool::new(false),
            probe_done: Arc::new(watch::channel(false).0),
            answered_early: Arc::new(Mutex::new(false)),
            x11: OnceCell::new(),
            wayland: OnceCell::new(),
            ambiance: Ambiance::new(),
            x11_lost: Arc::new(Notify::new()),
        }
    }

    /// The X11 backend on an X11 session, connected at the first call. On
    /// other sessions P1 has no backend: connecting there could start
    /// Xwayland, and its routes are not the ones those sessions use.
    pub async fn x11(&self) -> Option<Arc<X11Backend>> {
        self.x11
            .get_or_init(|| async {
                if caps::session_type(&self.env) != SessionType::X11 {
                    return None;
                }
                let display = self.env.display.clone();
                let (events, lost) = (self.out.downgrade(), self.x11_lost.clone());
                let connect = tokio::task::spawn_blocking(move || {
                    X11Backend::connect(display.as_deref(), events, lost)
                });
                match tokio::time::timeout(X11_CONNECT_TIMEOUT, connect).await {
                    Ok(Ok(Ok(backend))) => Some(Arc::new(backend)),
                    Ok(Ok(Err(error))) => {
                        log!("X11", "cannot use the X server: {error}");
                        None
                    }
                    Ok(Err(error)) => {
                        log!("X11", "the X11 setup stopped: {error}");
                        None
                    }
                    Err(_) => {
                        log!("X11", "no X connection within {X11_CONNECT_TIMEOUT:?}");
                        None
                    }
                }
            })
            .await
            .clone()
    }

    /// Completes when the X11 backend has lost its X connection.
    pub async fn x11_lost(&self) {
        self.x11_lost.notified().await;
    }

    /// Undoes what the backends changed (key grabs).
    pub async fn shutdown(&self) {
        self.ambiance.shutdown().await;
        if let Some(Some(backend)) = self.x11.get() {
            backend.shutdown();
        }
        if let Some(wayland) = self.wayland.get() {
            if let Some(shortcuts) = &wayland.shortcuts {
                shortcuts.shutdown().await;
            }
            if let Some(injector) = &wayland.injector {
                injector.shutdown().await;
            }
        }
    }

    /// Starts the portal probe once. Registration needs the app id, so the
    /// first call should carry it.
    fn start_probe(&self, app_id: Option<&str>) {
        if self.probe_started.swap(true, Ordering::AcqRel) {
            return;
        }
        let app_id = app_id.map(str::to_owned);
        let session = format!(
            "session={:?} desktop={}",
            caps::session_type(&self.env),
            self.env.xdg_current_desktop.as_deref().unwrap_or("unset")
        );
        let (cell, done) = (self.probe.clone(), self.probe_done.clone());
        let (early, events) = (self.answered_early.clone(), self.out.downgrade());
        tokio::spawn(async move {
            let portal = portal::probe(app_id.as_deref()).await;
            log!("Caps", "{session} portal={}", portal.summary());
            let early = {
                let early = lock(&early);
                let _ = cell.set(Probe { portal, app_id });
                *early
            };
            done.send_replace(true);
            if early {
                log!(
                    "Caps",
                    "the portal answered after the capabilities: capabilitiesChanged"
                );
                events.send(&CapabilitiesChangedEvent {
                    timestamp: Some(iso8601_now()),
                    capabilities_changed_event_schema_type:
                        CapabilitiesChangedEventType::CapabilitiesChanged,
                });
            }
        });
    }

    /// The portal probe, waiting at most `wait` for it to end.
    async fn probe(&self, app_id: Option<&str>, wait: Duration) -> Option<&Probe> {
        self.start_probe(app_id);
        if self.probe.get().is_none() {
            let mut done = self.probe_done.subscribe();
            let _ = tokio::time::timeout(wait, done.wait_for(|done| *done)).await;
        }
        let probe = self.probe.get()?;
        // The desktop sends getHelperCapabilities with its app id first; a
        // later id cannot register any more.
        if app_id.is_some() && probe.app_id.is_none() {
            log!(
                "Caps",
                "app id arrived after the probe ran; portal registration skipped"
            );
        }
        Some(probe)
    }

    /// The Wayland backends on a Wayland session, set up once the portal
    /// probe has ended. None on other sessions, or while the probe runs
    /// after `wait`.
    async fn wayland(&self, wait: Duration) -> Option<&Wayland> {
        if caps::session_type(&self.env) != SessionType::Wayland {
            return None;
        }
        let probe = self.probe(None, wait).await?;
        let portal = &probe.portal;
        let wayland = self
            .wayland
            .get_or_init(|| async {
                let injector = match (portal.connection(), portal.versions()) {
                    (Some(connection), Some(versions)) if versions.remote_desktop >= 1 => {
                        // KDE shows a notification each time a restored
                        // session starts, so it keeps one.
                        let policy = if caps::desktop_is(&self.env, "KDE") {
                            Policy::Keep
                        } else {
                            Policy::CloseWhenIdle
                        };
                        Some(RemoteDesktop::new(
                            connection.clone(),
                            policy,
                            remote_desktop::default_token_file(),
                        ))
                    }
                    _ => None,
                };
                let clipboard = if caps::desktop_is(&self.env, "GNOME") {
                    self.xwayland_clipboard().await
                } else if caps::desktop_is(&self.env, "KDE") {
                    self.data_control_clipboard().await
                } else {
                    None
                };
                let shortcuts = self.global_shortcuts(probe).await;
                Wayland {
                    injector,
                    clipboard,
                    shortcuts,
                }
            })
            .await;
        Some(wayland)
    }

    /// The GlobalShortcuts client, on GNOME and KDE when the portal has the
    /// interface and the app id is registered (the portal refuses sessions
    /// without one).
    async fn global_shortcuts(&self, probe: &Probe) -> Option<Arc<GlobalShortcuts>> {
        let desktop = if caps::desktop_is(&self.env, "GNOME") {
            global_shortcuts::Desktop::Gnome
        } else if caps::desktop_is(&self.env, "KDE") {
            global_shortcuts::Desktop::Kde
        } else {
            return None;
        };
        let connection = probe.portal.connection()?;
        let version = probe.portal.versions()?.global_shortcuts;
        let app_id = probe.app_id.clone()?;
        if version == 0 {
            return None;
        }
        match GlobalShortcuts::start(
            connection.clone(),
            app_id,
            desktop,
            version,
            self.out.downgrade(),
        )
        .await
        {
            Ok(shortcuts) => Some(shortcuts),
            Err(error) => {
                log!("Shortcuts", "no GlobalShortcuts client: {error}");
                None
            }
        }
    }

    /// Xwayland's CLIPBOARD, which GNOME bridges both ways.
    async fn xwayland_clipboard(&self) -> Option<(Arc<dyn PasteRoute>, ClipboardBackend)> {
        let display = self.env.display.clone()?;
        let lost = self.x11_lost.clone();
        let connect =
            tokio::task::spawn_blocking(move || WaylandClipboard::xwayland(Some(&display), lost));
        match tokio::time::timeout(X11_CONNECT_TIMEOUT, connect).await {
            Ok(Ok(Ok(clipboard))) => Some((Arc::new(clipboard), ClipboardBackend::X11)),
            Ok(Ok(Err(error))) => {
                log!("X11", "no Xwayland clipboard: {error}");
                None
            }
            Ok(Err(error)) => {
                log!("X11", "the Xwayland clipboard setup stopped: {error}");
                None
            }
            Err(_) => {
                log!(
                    "X11",
                    "no Xwayland connection within {X11_CONNECT_TIMEOUT:?}"
                );
                None
            }
        }
    }

    /// The data-control clipboard (KDE reads Wayland selections only
    /// through it; its Xwayland bridge passes them to X clients only while
    /// an X window is active).
    async fn data_control_clipboard(&self) -> Option<(Arc<dyn PasteRoute>, ClipboardBackend)> {
        let display = self.env.display.clone()?;
        let lost = self.x11_lost.clone();
        let connect = tokio::task::spawn_blocking(move || {
            let selection = DataControl::connect(lost)?;
            WaylandClipboard::with_selection(Some(&display), selection)
        });
        match tokio::time::timeout(X11_CONNECT_TIMEOUT, connect).await {
            Ok(Ok(Ok(clipboard))) => Some((Arc::new(clipboard), ClipboardBackend::WlDataControl)),
            Ok(Ok(Err(error))) => {
                log!("Clipboard", "no data-control clipboard: {error}");
                None
            }
            Ok(Err(error)) => {
                log!("Clipboard", "the data-control setup stopped: {error}");
                None
            }
            Err(_) => {
                log!(
                    "Clipboard",
                    "no data-control clipboard within {X11_CONNECT_TIMEOUT:?}"
                );
                None
            }
        }
    }

    /// What the backends of this session can do now. The probe runs once;
    /// the consent state is read at each call.
    async fn backends(&self) -> Backends {
        if let Some(backend) = self.x11().await {
            let features = backend.features();
            return Backends {
                xi2: true,
                chord: None,
                ambiance: self.ambiance.available(),
                injection: features
                    .injection
                    .then_some((InjectionBackend::Xtest, InjectionConsent::None)),
                clipboard: features.clipboard.then_some(ClipboardBackend::X11),
            };
        }
        let Some(wayland) = self.wayland(Duration::ZERO).await else {
            return Backends {
                ambiance: self.ambiance.available(),
                ..Backends::default()
            };
        };
        Backends {
            xi2: false,
            ambiance: self.ambiance.available(),
            chord: wayland
                .shortcuts
                .as_ref()
                .map(|shortcuts| (shortcuts.hold_support(), shortcuts.chord())),
            injection: wayland.injector.as_ref().map(|injector| {
                let consent = match injector.consent() {
                    Consent::Granted => InjectionConsent::Granted,
                    Consent::Required => InjectionConsent::Required,
                    Consent::Denied => InjectionConsent::Denied,
                };
                (InjectionBackend::PortalRemoteDesktop, consent)
            }),
            clipboard: wayland
                .clipboard
                .as_ref()
                .map(|(_, backend)| backend.clone()),
        }
    }

    async fn capabilities(&self, app_id: Option<&str>) -> Capabilities {
        // Only the Wayland backends need the portal.
        let wait = if caps::session_type(&self.env) == SessionType::Wayland {
            CAPS_PROBE_WAIT
        } else {
            Duration::ZERO
        };
        if self.probe(app_id, wait).await.is_none() && wait > Duration::ZERO {
            let mut early = lock(&self.answered_early);
            if self.probe.get().is_none() {
                *early = true;
            }
        }
        caps::select(&self.env, self.backends().await)
    }

    /// The Wayland paste route: the portal sends the keys, Xwayland holds
    /// the clipboard. None when the session has no such route.
    async fn wayland_routes(&self) -> Option<(Arc<RemoteDesktop>, Arc<dyn PasteRoute>)> {
        let wayland = self.wayland(SESSION_WAIT).await?;
        Some((
            wayland.injector.clone()?,
            wayland.clipboard.as_ref()?.0.clone(),
        ))
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The method enum generated from the request schema, or None for a name
/// that the protocol does not have.
pub fn method(name: &str) -> Option<Method> {
    serde_json::from_value(Value::String(name.to_owned())).ok()
}

pub async fn handle(
    ctx: &Ctx,
    method: Method,
    name: &str,
    params: Option<Value>,
) -> Result<Value, RpcError> {
    match method {
        Method::GetAccessibilityTreeDetails => {
            let _: GetAccessibilityTreeDetailsParams = optional(name, params)?;
            to_value(GetAccessibilityTreeDetailsResult { tree: None })
        }
        Method::GetAccessibilityContext => {
            let _: GetAccessibilityContextParams = optional(name, params)?;
            to_value(GetAccessibilityContextResult { context: None })
        }
        Method::GetAccessibilityStatus => {
            let _: GetAccessibilityStatusParams = optional(name, params)?;
            to_value(GetAccessibilityStatusResult {
                has_permission: false,
                is_enabled: false,
            })
        }
        Method::RequestAccessibilityPermission => {
            let _: RequestAccessibilityPermissionParams = optional(name, params)?;
            to_value(RequestAccessibilityPermissionResult { granted: false })
        }
        Method::PasteText => {
            // The transcript must not reach an error message either.
            let params: PasteTextParams =
                required(name, params).map_err(RpcError::without_content)?;
            let preserve = params.preserve_clipboard.unwrap_or(true);
            if let Some(backend) = ctx.x11().await {
                let result = blocking(move || backend.paste(&params.transcript, preserve)).await?;
                return to_value(result);
            }
            if let Some((injector, clipboard)) = ctx.wayland_routes().await {
                if let Err(unavailable) = injector.session(SESSION_WAIT, false).await {
                    log!(
                        "Paste",
                        "{}; transcript {}",
                        unavailable.message(),
                        Redacted(&params.transcript)
                    );
                    // clipboardSet false: the desktop puts the transcript
                    // on the clipboard and tells the user.
                    return to_value(PasteTextResult {
                        success: false,
                        clipboard_set: Some(false),
                        message: Some(unavailable.message()),
                        reason: None,
                        target_elevated: None,
                    });
                }
                let sender = PortalChords {
                    injector,
                    runtime: tokio::runtime::Handle::current(),
                };
                let result =
                    blocking(move || clipboard.paste(&sender, &params.transcript, preserve))
                        .await?;
                return to_value(result);
            }
            log!(
                "Paste",
                "no paste backend; transcript {}",
                Redacted(&params.transcript)
            );
            // clipboardSet false: the desktop puts the transcript on the
            // clipboard itself.
            to_value(PasteTextResult {
                success: false,
                clipboard_set: Some(false),
                message: Some("This helper build cannot paste".to_owned()),
                reason: None,
                target_elevated: None,
            })
        }
        Method::StartRecording => {
            let params: StartRecordingParams = required(name, params)?;
            let success = ctx
                .ambiance
                .start(
                    params.mute_system_audio,
                    params.mute_sounds.unwrap_or(false),
                )
                .await;
            to_value(StartRecordingResult {
                success,
                message: Some(if success {
                    "Recording started".to_owned()
                } else {
                    "Failed to mute system audio".to_owned()
                }),
            })
        }
        Method::StopRecording => {
            let params: StopRecordingParams = required(name, params)?;
            let success = ctx
                .ambiance
                .stop(params.was_muted, params.mute_sounds.unwrap_or(false))
                .await;
            to_value(StopRecordingResult {
                success,
                message: Some(if success {
                    "Recording stopped".to_owned()
                } else {
                    "Failed to restore system audio".to_owned()
                }),
            })
        }
        Method::SetShortcuts => {
            let params: SetShortcutsParams = required(name, params)?;
            if let Some(backend) = ctx.x11().await {
                let (chords, ids) = chords_with_ids(params);
                blocking(move || backend.set_shortcuts(chords, ids)).await?;
                return to_value(SetShortcutsResult { success: true });
            }
            let shortcuts = ctx
                .wayland(SESSION_WAIT)
                .await
                .and_then(|wayland| wayland.shortcuts.clone());
            if let Some(shortcuts) = shortcuts {
                // The compositor binds them; shortcutsBound tells the result.
                shortcuts.set_shortcuts(params.shortcuts.unwrap_or_default());
                return to_value(SetShortcutsResult { success: true });
            }
            log!(
                "Keys",
                "no key input backend; {} shortcuts not bound",
                params.shortcuts.as_ref().map_or(0, Vec::len)
            );
            to_value(SetShortcutsResult { success: true })
        }
        Method::SetDraftEnterCapture => {
            let params: SetDraftEnterCaptureParams = required(name, params)?;
            if let Some(backend) = ctx.x11().await {
                blocking(move || backend.set_draft_enter_capture(params.enabled)).await?;
            }
            to_value(SetDraftEnterCaptureResult { success: true })
        }
        Method::SetAllowInjectedKeys => {
            let params: SetAllowInjectedKeysParams = required(name, params)?;
            if let Some(backend) = ctx.x11().await {
                backend.set_allow_injected_keys(params.enabled);
            }
            to_value(SetAllowInjectedKeysResult { success: true })
        }
        Method::RecheckPressedKeys => {
            let params: RecheckPressedKeysParams = required(name, params)?;
            // Without key input nothing is tracked, so nothing is stale.
            let stale_key_codes = match ctx.x11().await {
                Some(backend) => {
                    blocking(move || backend.stale_keys(&params.pressed_key_codes)).await?
                }
                None => Vec::new(),
            };
            to_value(RecheckPressedKeysResult { stale_key_codes })
        }
        Method::GetSelectedTextViaCopy => {
            let _: GetSelectedTextViaCopyParams = optional(name, params)?;
            if let Some(backend) = ctx.x11().await {
                return to_value(blocking(move || backend.copy_selection()).await?);
            }
            if let Some((injector, clipboard)) = ctx.wayland_routes().await {
                if let Err(unavailable) = injector.session(SESSION_WAIT, false).await {
                    return to_value(GetSelectedTextViaCopyResult {
                        selected_text: None,
                        clipboard_changed: false,
                        message: Some(unavailable.message()),
                    });
                }
                let sender = PortalChords {
                    injector,
                    runtime: tokio::runtime::Handle::current(),
                };
                return to_value(blocking(move || clipboard.copy_selection(&sender)).await?);
            }
            to_value(GetSelectedTextViaCopyResult {
                selected_text: None,
                clipboard_changed: false,
                message: Some("This helper build cannot copy the selection".to_owned()),
            })
        }
        Method::StartEditWatch => {
            let _: StartEditWatchParams = optional(name, params)?;
            to_value(StartEditWatchResult {
                watch_id: None,
                start_status: StartStatus::NoElement,
            })
        }
        Method::ReadEditWatch => {
            let _: ReadEditWatchParams = required(name, params)?;
            to_value(ReadEditWatchResult {
                read_status: ReadStatus::UnknownWatch,
                text: None,
                selection: None,
                read_ms: 0.0,
            })
        }
        Method::StopEditWatch => {
            let _: StopEditWatchParams = required(name, params)?;
            to_value(StopEditWatchResult { stopped: false })
        }
        Method::GetHelperCapabilities => {
            let params: GetHelperCapabilitiesParams = optional(name, params)?;
            to_value(ctx.capabilities(params.app_id.as_deref()).await)
        }
        Method::SetHelperOptions => {
            let params: SetHelperOptionsParams = optional(name, params)?;
            if params.evdev_key_input == Some(true) {
                log!(
                    "Keys",
                    "evdev key input asked for; this build has no evdev reader"
                );
            }
            to_value(SetHelperOptionsResult {
                success: true,
                capabilities: ctx.capabilities(None).await,
            })
        }
        Method::PrepareInjection => {
            let _: PrepareInjectionParams = optional(name, params)?;
            // XTest on an X11 session needs no consent.
            if ctx
                .x11()
                .await
                .is_some_and(|backend| backend.features().injection)
            {
                return to_value(PrepareInjectionResult {
                    ready: true,
                    message: None,
                });
            }
            let injector = ctx
                .wayland(PREPARE_PROBE_WAIT)
                .await
                .and_then(|wayland| wayland.injector.clone());
            if let Some(injector) = injector {
                // Shows the portal dialog when there is no saved consent,
                // also after an earlier refusal.
                let result = injector.session(PREPARE_WAIT, true).await;
                return to_value(PrepareInjectionResult {
                    ready: result.is_ok(),
                    message: result.err().map(|unavailable| unavailable.message()),
                });
            }
            to_value(PrepareInjectionResult {
                ready: false,
                message: Some("This helper build has no injection backend".to_owned()),
            })
        }
    }
}

/// Runs backend work (X round trips, waits) off the async workers.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, RpcError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| RpcError::internal("the X11 backend task stopped"))
}

/// Every chord of both groups (the consume gate treats them alike), with a
/// name for each in logs: the id of the shortcut with the same keys, or its
/// index. Never the key codes.
fn chords_with_ids(params: SetShortcutsParams) -> (Vec<Vec<i64>>, Vec<String>) {
    let shortcuts = params.shortcuts.unwrap_or_default();
    let chords: Vec<Vec<i64>> = params
        .subset_chords
        .into_iter()
        .chain(params.exact_chords)
        .collect();
    let ids = chords
        .iter()
        .enumerate()
        .map(|(index, chord)| {
            let mut keys = chord.clone();
            keys.sort_unstable();
            shortcuts
                .iter()
                .find(|shortcut| {
                    let mut codes = shortcut.key_codes.clone();
                    codes.sort_unstable();
                    codes == keys
                })
                .map_or_else(|| format!("chord {index}"), |shortcut| shortcut.id.clone())
        })
        .collect();
    (chords, ids)
}

fn to_value<T: Serialize>(result: T) -> Result<Value, RpcError> {
    serde_json::to_value(result).map_err(|error| RpcError::internal(&error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::INVALID_PARAMS;
    use crate::writer;
    use serde_json::json;

    async fn call(name: &str, params: Option<Value>) -> Result<Value, RpcError> {
        let (out, _lines) = writer::channel();
        let ctx = Ctx::new(out, SessionEnv::default());
        handle(&ctx, method(name).unwrap(), name, params).await
    }

    #[tokio::test]
    async fn no_x_connection_outside_x11_sessions() {
        // Xwayland's DISPLAY in a Wayland session must not reach the X11
        // backend: connecting could start Xwayland.
        let (out, _lines) = writer::channel();
        let env = SessionEnv {
            xdg_session_type: Some("wayland".to_owned()),
            wayland_display: Some("wayland-0".to_owned()),
            display: Some(":0".to_owned()),
            xdg_current_desktop: None,
        };
        assert!(Ctx::new(out, env).x11().await.is_none());
    }

    #[tokio::test]
    async fn params_errors_follow_the_contract() {
        for params in [None, Some(Value::Null)] {
            assert_eq!(
                call("setShortcuts", params).await,
                Err(RpcError {
                    code: INVALID_PARAMS,
                    message: "Missing params for setShortcuts".to_owned(),
                    data: None,
                })
            );
        }

        let bad = json!({ "subsetChords": "not chords", "exactChords": [] });
        let error = call("setShortcuts", Some(bad.clone())).await.unwrap_err();
        assert_eq!(error.code, INVALID_PARAMS);
        assert!(error
            .message
            .starts_with("Invalid params for setShortcuts: "));
        assert_eq!(error.data, Some(bad));

        // A decode error can quote a param value; for pasteText that could be
        // the transcript.
        let canary = "transcript canary";
        let paste = json!({ "transcript": canary, "preserveClipboard": canary });
        assert_eq!(
            call("pasteText", Some(paste)).await,
            Err(RpcError {
                code: INVALID_PARAMS,
                message: "Invalid params for pasteText".to_owned(),
                data: None,
            })
        );

        // Methods whose params are all optional accept absent params.
        assert_eq!(
            call("startEditWatch", None).await,
            Ok(json!({ "watchId": null, "startStatus": "no_element" }))
        );
    }
}
