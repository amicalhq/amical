//! Session detection, and the capabilities that the connected backends give.

use crate::models::{
    GetHelperCapabilitiesResult, HoldSupport, InjectionConsent, KeyInputMode, SessionType,
};

/// The environment variables that the probe reads, captured at startup.
#[derive(Debug, Default)]
pub struct SessionEnv {
    pub xdg_session_type: Option<String>,
    pub wayland_display: Option<String>,
    pub display: Option<String>,
    pub xdg_current_desktop: Option<String>,
}

impl SessionEnv {
    pub fn from_process() -> Self {
        let var = |name: &str| {
            std::env::var_os(name)
                .map(|value| value.to_string_lossy().into_owned())
                .filter(|value| !value.is_empty())
        };
        Self {
            xdg_session_type: var("XDG_SESSION_TYPE"),
            wayland_display: var("WAYLAND_DISPLAY"),
            display: var("DISPLAY"),
            xdg_current_desktop: var("XDG_CURRENT_DESKTOP"),
        }
    }
}

pub fn session_type(env: &SessionEnv) -> SessionType {
    // XDG_SESSION_TYPE decides when it names a graphical session. Otherwise
    // (unset, or "tty" when started from a terminal) WAYLAND_DISPLAY wins over
    // DISPLAY, because a Wayland session also sets DISPLAY for Xwayland.
    match env.xdg_session_type.as_deref() {
        Some("wayland") => SessionType::Wayland,
        Some("x11") => SessionType::X11,
        _ if env.wayland_display.is_some() => SessionType::Wayland,
        _ if env.display.is_some() => SessionType::X11,
        _ => SessionType::Unknown,
    }
}

/// What the connected backends can do.
#[derive(Clone, Debug, Default)]
pub struct Backends {
    /// XInput 2 key input and consumption (X11 sessions).
    pub xi2: bool,
    /// Portal chord shortcuts (Wayland sessions), with their hold support.
    pub chord: Option<HoldSupport>,
    /// Paste keys, with the state of the consent that they need.
    pub injection: Option<InjectionConsent>,
}

/// True when XDG_CURRENT_DESKTOP names `name`. It can list several
/// desktops, separated by ':' (for example "ubuntu:GNOME").
pub fn desktop_is(env: &SessionEnv, name: &str) -> bool {
    env.xdg_current_desktop.as_deref().is_some_and(|desktops| {
        desktops
            .split(':')
            .any(|desktop| desktop.eq_ignore_ascii_case(name))
    })
}

pub fn select(env: &SessionEnv, backends: Backends) -> GetHelperCapabilitiesResult {
    let (key_input_mode, hold_support) = match backends.chord {
        Some(hold_support) => (KeyInputMode::Chord, hold_support),
        None if backends.xi2 => (KeyInputMode::PerKey, HoldSupport::Any),
        None => (KeyInputMode::None, HoldSupport::TapOnly),
    };
    GetHelperCapabilitiesResult {
        key_input_mode,
        hold_support,
        injection_available: backends.injection.is_some(),
        injection_consent: backends.injection.unwrap_or(InjectionConsent::None),
        session_type: session_type(env),
        // XDG_CURRENT_DESKTOP as read, for example "ubuntu:GNOME".
        desktop: env.xdg_current_desktop.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_type_comes_from_the_environment() {
        // XDG_SESSION_TYPE, WAYLAND_DISPLAY, DISPLAY, expected type
        #[rustfmt::skip]
        let rows = [
            (Some("x11"), None, Some(":0"), SessionType::X11),
            // Xwayland's DISPLAY does not make a Wayland session X11.
            (Some("wayland"), Some("wayland-0"), Some(":0"), SessionType::Wayland),
            (Some("x11"), Some("wayland-0"), Some(":1"), SessionType::X11),
            // Started from a terminal inside a Wayland session.
            (Some("tty"), Some("wayland-1"), None, SessionType::Wayland),
            (None, None, Some(":0"), SessionType::X11),
            (None, None, None, SessionType::Unknown),
        ];
        for (xdg_session_type, wayland_display, display, expected) in rows {
            let env = SessionEnv {
                xdg_session_type: xdg_session_type.map(str::to_owned),
                wayland_display: wayland_display.map(str::to_owned),
                display: display.map(str::to_owned),
                xdg_current_desktop: None,
            };
            assert_eq!(session_type(&env), expected, "{env:?}");
        }
    }
}
