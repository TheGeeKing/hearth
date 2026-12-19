//! Where Hearth keeps its small secrets: access tokens, the store passphrase,
//! API keys and the key that encrypts local files.
//!
//! On desktop that is the system credential store (`keyring`). Android has no
//! such backend in `keyring`, so there the secrets are files in the app's
//! private storage, encrypted with a hardware-backed Android Keystore key.

use anyhow::{Context, Result};

/// The secret stored under `user`, if there is one.
pub fn get(user: &str) -> Result<Option<String>> {
    imp::get(user)
}

pub fn set(user: &str, value: &str) -> Result<()> {
    imp::set(user, value)
}

/// Remove a secret. Removing one that doesn't exist is not an error.
pub fn delete(user: &str) -> Result<()> {
    imp::delete(user)
}

/// Tell the Android file store where to live.
#[cfg(target_os = "android")]
pub fn init(dir: std::path::PathBuf) {
    imp::init(dir);
}

#[cfg(not(target_os = "android"))]
mod imp {
    use super::*;

    const SERVICE: &str = "io.github.thegeeking.hearth";

    /// Turn a keyring error into a readable one; the usual cause is that no
    /// credential store is running (Linux without a Secret Service).
    fn keyring_error(e: keyring::Error) -> anyhow::Error {
        match e {
            keyring::Error::PlatformFailure(_) | keyring::Error::NoStorageAccess(_) => {
                anyhow::anyhow!(
                    "Can't reach the system keyring. Hearth stores its keys there: on Linux, run a Secret Service such as GNOME Keyring or KWallet."
                )
            }
            e => e.into(),
        }
    }

    fn entry(user: &str) -> Result<keyring::Entry> {
        keyring::Entry::new(SERVICE, user)
            .map_err(keyring_error)
            .context("open credential store")
    }

    pub fn get(user: &str) -> Result<Option<String>> {
        match entry(user)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(keyring_error(e)).context("read credential"),
        }
    }

    pub fn set(user: &str, value: &str) -> Result<()> {
        entry(user)?
            .set_password(value)
            .map_err(keyring_error)
            .context("write credential")
    }

    pub fn delete(user: &str) -> Result<()> {
        match entry(user)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(keyring_error(e)).context("delete credential"),
        }
    }
}

#[cfg(target_os = "android")]
mod imp {
    use std::{
        path::PathBuf,
        sync::{
            OnceLock,
            atomic::{AtomicU64, Ordering},
        },
    };

    use super::*;
    use crate::android_bridge;

    static DIR: OnceLock<PathBuf> = OnceLock::new();

    pub fn init(dir: PathBuf) {
        let _ = DIR.set(dir);
    }

    /// One file per secret, named after the hex of its key so any text is a
    /// safe file name.
    fn path(user: &str) -> Result<PathBuf> {
        let dir = DIR.get().context("secret store is not ready")?;
        let name: String = user.bytes().map(|b| format!("{b:02x}")).collect();
        Ok(dir.join(name))
    }

    pub fn get(user: &str) -> Result<Option<String>> {
        let sealed = match std::fs::read(path(user)?) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e).context("read credential"),
        };
        let plain = android_bridge::open(&sealed).context("decrypt credential")?;
        Ok(Some(
            String::from_utf8(plain).context("credential is not text")?,
        ))
    }

    pub fn set(user: &str, value: &str) -> Result<()> {
        let path = path(user)?;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let data = android_bridge::seal(value.as_bytes()).context("encrypt credential")?;
        // Write beside the target and rename, so a crash can't leave half a token.
        // A file of its own: two writes of one secret must not share it.
        static WRITES: AtomicU64 = AtomicU64::new(0);
        let n = WRITES.fetch_add(1, Ordering::Relaxed);
        let tmp = path.with_extension(format!("{}-{n}.tmp", std::process::id()));
        let written = std::fs::write(&tmp, data).and_then(|()| std::fs::rename(&tmp, &path));
        if written.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        written.context("write credential")
    }

    pub fn delete(user: &str) -> Result<()> {
        match std::fs::remove_file(path(user)?) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e).context("delete credential"),
        }
    }
}
