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

use crate::session::{KEYRING_SERVICE, keyring_error};

const KEYRING_USER: &str = "local-files-key";
/// Marks (and versions) the file format.
const MAGIC: &[u8] = b"HEARTH1";
const NONCE_LEN: usize = 24;

fn entry() -> Result<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .map_err(keyring_error)
        .context("open credential store")
}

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
    let entry = entry()?;
    match entry.get_password() {
        Ok(hex) => decode_key(&hex).ok_or_else(|| anyhow!("stored key is malformed")),
        Err(keyring::Error::NoEntry) => {
            let key: [u8; 32] = rand::rng().random();
            let hex: String = key.iter().map(|b| format!("{b:02x}")).collect();
            entry
                .set_password(&hex)
                .map_err(keyring_error)
                .context("store the key")?;
            Ok(key)
        }
        Err(e) => Err(keyring_error(e)).context("read the key"),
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
    fn decodes_hex_keys() {
        assert_eq!(decode_key(&"07".repeat(32)), Some(KEY));
        assert_eq!(decode_key("07"), None);
        assert_eq!(decode_key(&"zz".repeat(32)), None);
    }
}
