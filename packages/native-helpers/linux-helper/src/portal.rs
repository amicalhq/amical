//! XDG desktop portal facts on the session bus: the host-registry
//! registration and the version of each portal interface that a later
//! backend uses. Every failure is logged and leaves the portal unavailable;
//! none is fatal.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use futures_util::StreamExt as _;
use zbus::proxy::SignalStream;
use zbus::proxy::{Builder as ProxyBuilder, CacheProperties};
use zbus::zvariant::{DynamicType, OwnedObjectPath, OwnedValue, Value};
use zbus::{Connection, Proxy};

use crate::log::log;

pub const PORTAL_SERVICE: &str = "org.freedesktop.portal.Desktop";
pub const PORTAL_PATH: &str = "/org/freedesktop/portal/desktop";
const REGISTRY_INTERFACE: &str = "org.freedesktop.host.portal.Registry";
const PROPERTIES_INTERFACE: &str = "org.freedesktop.DBus.Properties";
const REQUEST_INTERFACE: &str = "org.freedesktop.portal.Request";
const SESSION_INTERFACE: &str = "org.freedesktop.portal.Session";

pub type Error = Box<dyn std::error::Error + Send + Sync>;
/// The results of a Request.Response.
pub type Results = HashMap<String, OwnedValue>;
/// Request.Response codes.
pub const RESPONSE_SUCCESS: u32 = 0;
pub const RESPONSE_CANCELLED: u32 = 1;
/// Covers bus connection, registration and version reads. The portal
/// service starts on demand and can take seconds, so the probe runs in its
/// own task and nothing waits for it this long.
const PROBE_TIMEOUT: Duration = Duration::from_secs(60);

/// 0 means that the portal does not have the interface.
pub struct PortalVersions {
    pub global_shortcuts: u32,
    pub remote_desktop: u32,
}

pub struct PortalProbe {
    versions: Option<PortalVersions>,
    /// The registry binds the app id to this connection, so it stays open
    /// for the life of the helper, and every portal call uses it.
    connection: Option<Connection>,
}

impl PortalProbe {
    fn unavailable() -> Self {
        Self {
            versions: None,
            connection: None,
        }
    }

    pub fn versions(&self) -> Option<&PortalVersions> {
        self.versions.as_ref()
    }

    pub fn connection(&self) -> Option<&Connection> {
        self.connection.as_ref()
    }

    pub fn summary(&self) -> String {
        match &self.versions {
            Some(v) => format!(
                "GlobalShortcuts v{} RemoteDesktop v{}",
                v.global_shortcuts, v.remote_desktop
            ),
            None => "unavailable".to_owned(),
        }
    }
}

pub async fn probe(app_id: Option<&str>) -> PortalProbe {
    match tokio::time::timeout(PROBE_TIMEOUT, probe_bus(app_id)).await {
        Ok(Ok(probe)) => probe,
        Ok(Err(error)) => {
            log!("Portal", "no session bus: {error}");
            PortalProbe::unavailable()
        }
        Err(_) => {
            log!("Portal", "probe timed out after {PROBE_TIMEOUT:?}");
            PortalProbe::unavailable()
        }
    }
}

async fn probe_bus(app_id: Option<&str>) -> zbus::Result<PortalProbe> {
    let connection = Connection::session().await?;
    // The registry accepts an app id only before the first portal call on
    // the connection, so registration comes first.
    if let Some(app_id) = app_id {
        register(&connection, app_id).await;
    }
    let versions = versions(&connection).await;
    Ok(PortalProbe {
        versions,
        connection: Some(connection),
    })
}

pub async fn register(connection: &Connection, app_id: &str) {
    let options: HashMap<&str, Value<'_>> = HashMap::new();
    let reply = connection
        .call_method(
            Some(PORTAL_SERVICE),
            PORTAL_PATH,
            Some(REGISTRY_INTERFACE),
            "Register",
            &(app_id, options),
        )
        .await;
    match reply {
        Ok(_) => log!("Portal", "registered app id {app_id:?}"),
        // Portals older than the registry do not have it. Without it the
        // portal knows no app id for the helper.
        Err(error) => log!("Portal", "registration failed: {}", error_name(&error)),
    }
}

async fn versions(connection: &Connection) -> Option<PortalVersions> {
    let (global_shortcuts, remote_desktop) = tokio::join!(
        version_of(connection, "org.freedesktop.portal.GlobalShortcuts"),
        version_of(connection, "org.freedesktop.portal.RemoteDesktop"),
    );
    for result in [&global_shortcuts, &remote_desktop] {
        if let Err(error) = result {
            if portal_is_missing(error) {
                log!("Portal", "no portal service: {}", error_name(error));
                return None;
            }
        }
    }
    // Any other error means that the portal does not have the interface.
    Some(PortalVersions {
        global_shortcuts: global_shortcuts.unwrap_or(0),
        remote_desktop: remote_desktop.unwrap_or(0),
    })
}

async fn version_of(connection: &Connection, interface: &str) -> zbus::Result<u32> {
    let reply = connection
        .call_method(
            Some(PORTAL_SERVICE),
            PORTAL_PATH,
            Some(PROPERTIES_INTERFACE),
            "Get",
            &(interface, "version"),
        )
        .await?;
    let value: OwnedValue = reply.body().deserialize()?;
    Ok(u32::try_from(value)?)
}

fn portal_is_missing(error: &zbus::Error) -> bool {
    matches!(
        error,
        zbus::Error::MethodError(name, _, _)
            if name.as_str() == "org.freedesktop.DBus.Error.ServiceUnknown"
                || name.as_str() == "org.freedesktop.DBus.Error.NameHasNoOwner"
    )
}

/// A handle token, unique in this process.
pub fn token() -> String {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    format!(
        "amical{}_{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

/// The object path of the Request that a call with `token` creates (the
/// portal spec's rule): the sender's unique name without the leading ':'
/// and with '.' as '_'.
pub fn request_path(unique_name: &str, token: &str) -> String {
    let sender = unique_name.trim_start_matches(':').replace('.', "_");
    format!("{PORTAL_PATH}/request/{sender}/{token}")
}

/// Calls `interface.method` on the portal with `body`, whose options carry
/// `token` as handle_token, and waits for the Request's Response. The
/// subscription exists before the call, so a quick answer is never missed.
pub async fn request<B>(
    conn: &Connection,
    interface: &str,
    method: &str,
    token: &str,
    body: &B,
) -> Result<(u32, Results), Error>
where
    B: serde::Serialize + DynamicType,
{
    let unique_name = conn
        .unique_name()
        .ok_or("the bus connection has no unique name")?;
    let request: Proxy<'_> = ProxyBuilder::new(conn)
        .destination(PORTAL_SERVICE)?
        .path(request_path(unique_name.as_str(), token))?
        .interface(REQUEST_INTERFACE)?
        .cache_properties(CacheProperties::No)
        .build()
        .await?;
    let mut responses = request.receive_signal("Response").await?;
    conn.call_method(
        Some(PORTAL_SERVICE),
        PORTAL_PATH,
        Some(interface),
        method,
        body,
    )
    .await
    .map_err(|error| format!("{method}: {}", error_name(&error)))?;
    let response = responses
        .next()
        .await
        .ok_or_else(|| format!("{method}: no Response"))?;
    Ok(response.body().deserialize()?)
}

/// Closes a Request that is still waiting (its dialog may stay open).
pub async fn close_request(conn: &Connection, token: &str) {
    let Some(unique_name) = conn.unique_name() else {
        return;
    };
    let path = request_path(unique_name.as_str(), token);
    let _ = conn
        .call_method(
            Some(PORTAL_SERVICE),
            path.as_str(),
            Some(REQUEST_INTERFACE),
            "Close",
            &(),
        )
        .await;
}

/// Calls CreateSession of `interface`: the path of the new session.
pub async fn create_session(conn: &Connection, interface: &str) -> Result<OwnedObjectPath, Error> {
    let token = token();
    let options = HashMap::from([
        ("handle_token", Value::from(token.as_str())),
        ("session_handle_token", Value::from(self::token())),
    ]);
    let (code, results) = request(conn, interface, "CreateSession", &token, &(options,)).await?;
    if code != RESPONSE_SUCCESS {
        return Err(format!("CreateSession answered {code}").into());
    }
    let session = String::try_from(
        results
            .get("session_handle")
            .ok_or("CreateSession gave no session handle")?
            .try_clone()?,
    )?;
    Ok(OwnedObjectPath::try_from(session)?)
}

/// The Closed signal of `session`: the portal ended it.
pub async fn session_closed(
    conn: &Connection,
    session: &OwnedObjectPath,
) -> zbus::Result<SignalStream<'static>> {
    let proxy: Proxy<'static> = ProxyBuilder::new(conn)
        .destination(PORTAL_SERVICE)?
        .path(session.clone())?
        .interface(SESSION_INTERFACE)?
        .cache_properties(CacheProperties::No)
        .build()
        .await?;
    proxy.receive_signal("Closed").await
}

pub async fn close_session(conn: &Connection, session: &OwnedObjectPath) -> zbus::Result<()> {
    conn.call_method(
        Some(PORTAL_SERVICE),
        session.as_ref(),
        Some(SESSION_INTERFACE),
        "Close",
        &(),
    )
    .await
    .map(|_| ())
}

/// For a D-Bus error, its name only: never the message text.
pub fn error_name(error: &zbus::Error) -> String {
    match error {
        zbus::Error::MethodError(name, _, _) => name.to_string(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_paths_follow_the_portal_rule() {
        assert_eq!(
            request_path(":1.42", "amical7_0"),
            "/org/freedesktop/portal/desktop/request/1_42/amical7_0"
        );
    }
}
