//! Encryption of small local files (user notes), so they aren't readable by
//! anything that can read the app's config folder.
//!
//! The key is random and lives in the system credential store, next to the
//! session secrets; the files hold XChaCha20-Poly1305 ciphertext.

use anyhow::{Context, Result, anyhow, bail};
use chacha20poly1305::{
    XChaCha20Poly1305, XNonce,
    aead::{Aead, KeyInit, Payload},
};
use rand::RngExt;
use std::sync::{Mutex, PoisonError};

use crate::secrets;

const KEYRING_USER: &str = "local-files-key";
/// Marks (and versions) the file format.
const MAGIC: &[u8] = b"HEARTH1";
const NONCE_LEN: usize = 24;

fn decode_key(hex: &str) -> Option<[u8; 32]> {
    if hex.len() != 64 || !hex.is_ascii() {
        return None;
    }
    let mut key = [0u8; 32];
    for (byte, pair) in key.iter_mut().zip(hex.as_bytes().chunks(2)) {
        *byte = u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()?;
    }
    Some(key)
}

/// The key from the credential store, created on first use.
fn key() -> Result<[u8; 32]> {
    key_in(
        || secrets::get(KEYRING_USER),
        |hex| secrets::set(KEYRING_USER, hex),
    )
}

/// `key`, for any store. One caller at a time: two that both found no key would each
/// make one, and what the first encrypted could never be read again.
fn key_in(
    get: impl Fn() -> Result<Option<String>>,
    set: impl Fn(&str) -> Result<()>,
) -> Result<[u8; 32]> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    match get().context("read the key")? {
        Some(hex) => decode_key(&hex).ok_or_else(|| anyhow!("stored key is malformed")),
        None => {
            let key: [u8; 32] = rand::rng().random();
            let hex: String = key.iter().map(|b| format!("{b:02x}")).collect();
            set(&hex).context("store the key")?;
            Ok(key)
        }
    }
}

/// Encrypt `plain`; `context` is bound to the ciphertext, so a file can't be
/// swapped for another kind of file.
pub fn seal(context: &str, plain: &[u8]) -> Result<Vec<u8>> {
    seal_with(&key()?, context, plain)
}

/// Decrypt what `seal` produced. Fails if the key or the file is wrong.
pub fn open(context: &str, sealed: &[u8]) -> Result<Vec<u8>> {
    open_with(&key()?, context, sealed)
}

fn seal_with(key: &[u8; 32], context: &str, plain: &[u8]) -> Result<Vec<u8>> {
    let cipher = XChaCha20Poly1305::new_from_slice(key).map_err(|e| anyhow!("{e}"))?;
    let nonce_bytes: [u8; NONCE_LEN] = rand::rng().random();
    let ciphertext = cipher
        .encrypt(
            &XNonce::from(nonce_bytes),
            Payload {
                msg: plain,
                aad: context.as_bytes(),
            },
        )
        .map_err(|_| anyhow!("encryption failed"))?;
    let mut out = Vec::with_capacity(MAGIC.len() + NONCE_LEN + ciphertext.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

fn open_with(key: &[u8; 32], context: &str, sealed: &[u8]) -> Result<Vec<u8>> {
    let Some(rest) = sealed.strip_prefix(MAGIC) else {
        bail!("not an encrypted Hearth file");
    };
    if rest.len() < NONCE_LEN {
        bail!("encrypted file is truncated");
    }
    let (nonce, ciphertext) = rest.split_at(NONCE_LEN);
    let nonce: [u8; NONCE_LEN] = nonce.try_into()?;
    let cipher = XChaCha20Poly1305::new_from_slice(key).map_err(|e| anyhow!("{e}"))?;
    cipher
        .decrypt(
            &XNonce::from(nonce),
            Payload {
                msg: ciphertext,
                aad: context.as_bytes(),
            },
        )
        .map_err(|_| anyhow!("could not decrypt (wrong key, or the file was changed)"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: [u8; 32] = [7; 32];

    #[test]
    fn round_trips() {
        let sealed = seal_with(&KEY, "notes", b"hello").unwrap();
        assert!(!sealed.windows(5).any(|w| w == b"hello"));
        assert_eq!(open_with(&KEY, "notes", &sealed).unwrap(), b"hello");
    }

    #[test]
    fn rejects_wrong_key_context_and_tampering() {
        let sealed = seal_with(&KEY, "notes", b"hello").unwrap();
        assert!(open_with(&[8; 32], "notes", &sealed).is_err());
        assert!(open_with(&KEY, "other", &sealed).is_err());
        let mut tampered = sealed.clone();
        *tampered.last_mut().unwrap() ^= 1;
        assert!(open_with(&KEY, "notes", &tampered).is_err());
        assert!(open_with(&KEY, "notes", b"plain json").is_err());
        assert!(open_with(&KEY, "notes", MAGIC).is_err());
    }

    #[test]
    fn nonces_are_not_reused() {
        let a = seal_with(&KEY, "notes", b"x").unwrap();
        let b = seal_with(&KEY, "notes", b"x").unwrap();
        assert_ne!(a, b);
    }

    #[test]
    fn first_uses_at_the_same_time_share_one_key() {
        let stored = Mutex::new(None::<String>);
        let first_use = || {
            key_in(
                || {
                    let found = stored.lock().unwrap().clone();
                    // Time for the others to look too.
                    std::thread::sleep(std::time::Duration::from_millis(20));
                    Ok(found)
                },
                |hex| {
                    *stored.lock().unwrap() = Some(hex.to_owned());
                    Ok(())
                },
            )
            .unwrap()
        };
        let keys: Vec<_> = std::thread::scope(|s| {
            let uses: Vec<_> = (0..4).map(|_| s.spawn(first_use)).collect();
            uses.into_iter().map(|u| u.join().unwrap()).collect()
        });
        assert!(keys.iter().all(|k| *k == keys[0]));
    }

    #[test]
    fn decodes_hex_keys() {
        assert_eq!(decode_key(&"07".repeat(32)), Some(KEY));
        assert_eq!(decode_key("07"), None);
        assert_eq!(decode_key(&"zz".repeat(32)), None);
    }
}
