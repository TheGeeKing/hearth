//! What the window keeps for one account and must not lie around in the clear:
//! unsent drafts, which can be from encrypted rooms, and favourite GIFs, which can
//! hold the keys of encrypted files.
//!
//! One encrypted file per kind (see `vault`), in the account's own folder: signing
//! the account out deletes them with it.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::Deserialize;
use tauri::{AppHandle, Manager};

use crate::{session, vault};

type CmdResult<T> = Result<T, String>;

#[derive(Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "snake_case")]
pub enum PrivateKind {
    Drafts,
    FavouriteGifs,
}

impl PrivateKind {
    fn name(self) -> &'static str {
        match self {
            Self::Drafts => "drafts",
            Self::FavouriteGifs => "favourite-gifs",
        }
    }
}

/// How a file is encrypted. A pair of functions so that tests need no keyring.
struct Cipher {
    seal: fn(&str, &[u8]) -> Result<Vec<u8>>,
    open: fn(&str, &[u8]) -> Result<Vec<u8>>,
}

const VAULT: Cipher = Cipher {
    seal: vault::seal,
    open: vault::open,
};

/// One file of one account.
struct PrivateFile {
    path: PathBuf,
    /// Bound to the ciphertext, so that a file can't be passed off as another one.
    context: String,
    cipher: Cipher,
}

impl PrivateFile {
    fn new(folder: &Path, account_id: &str, kind: PrivateKind, cipher: Cipher) -> Self {
        Self {
            path: folder.join(format!("{}.enc", kind.name())),
            context: format!("{}:{account_id}", kind.name()),
            cipher,
        }
    }

    fn load(&self) -> Result<Option<String>> {
        let sealed = match std::fs::read(&self.path) {
            Ok(sealed) => sealed,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e).context("read private data"),
        };
        match (self.cipher.open)(&self.context, &sealed) {
            Ok(plain) => Ok(Some(String::from_utf8(plain)?)),
            Err(e) => {
                // Without a key this may be a keyring that is locked for now: touch nothing.
                (self.cipher.seal)(&self.context, b"")?;
                // The file is damaged: set it aside, or nothing could be saved any more.
                tracing::warn!("could not read {:?}, setting it aside: {e:#}", self.path);
                std::fs::rename(&self.path, self.path.with_extension("enc.unreadable"))?;
                Ok(None)
            }
        }
    }

    fn save(&self, value: &str) -> Result<()> {
        let sealed = (self.cipher.seal)(&self.context, value.as_bytes())?;
        // Write beside the file, then rename: a crash never leaves half a file.
        let temp = self.path.with_extension("enc.tmp");
        std::fs::write(&temp, sealed).context("write private data")?;
        std::fs::rename(&temp, &self.path).context("replace private data")
    }
}

/// The file of a signed-in account. Any other ID is refused: it could be a path, or
/// an account that was signed out while a change was on its way.
fn file(app: &AppHandle, account_id: &str, kind: PrivateKind) -> Result<PrivateFile> {
    let index = session::load_index()?;
    anyhow::ensure!(
        index.accounts.iter().any(|a| a.id == account_id),
        "Unknown account"
    );
    let folder = session::store_dir(&app.path().app_data_dir()?, account_id);
    Ok(PrivateFile::new(&folder, account_id, kind, VAULT))
}

/// What was saved for this account, or null.
#[tauri::command]
pub async fn load_private_data(
    app: AppHandle,
    account_id: String,
    kind: PrivateKind,
) -> CmdResult<Option<String>> {
    file(&app, &account_id, kind)
        .and_then(|f| f.load())
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn save_private_data(
    app: AppHandle,
    account_id: String,
    kind: PrivateKind,
    value: String,
) -> CmdResult<()> {
    file(&app, &account_id, kind)
        .and_then(|f| f.save(&value))
        .map_err(|e| format!("{e:#}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stand-in cipher that checks the context, as the real one does.
    const TEST: Cipher = Cipher {
        seal: |context, plain| {
            let mut out = format!("{context}\n").into_bytes();
            out.extend(plain.iter().map(|b| b ^ 0xff));
            Ok(out)
        },
        open: |context, sealed| {
            let rest = sealed
                .strip_prefix(format!("{context}\n").as_bytes())
                .context("wrong context")?;
            Ok(rest.iter().map(|b| b ^ 0xff).collect())
        },
    };
    const LOCKED: Cipher = Cipher {
        seal: |_, _| anyhow::bail!("keyring locked"),
        open: |_, _| anyhow::bail!("keyring locked"),
    };

    struct Folder(PathBuf);
    impl Folder {
        fn new(name: &str) -> Self {
            let id = crate::session::new_account_id();
            let dir = std::env::temp_dir().join(format!("hearth-private-{name}-{id}"));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn file(&self, account: &str, kind: PrivateKind, cipher: Cipher) -> PrivateFile {
            PrivateFile::new(&self.0, account, kind, cipher)
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn what_is_saved_comes_back_and_is_not_readable_on_disk() {
        let folder = Folder::new("round-trip");
        let drafts = folder.file("a", PrivateKind::Drafts, TEST);
        assert_eq!(drafts.load().unwrap(), None);
        drafts.save("a secret draft").unwrap();
        drafts.save("a secret draft, longer").unwrap();
        assert_eq!(
            drafts.load().unwrap().as_deref(),
            Some("a secret draft, longer")
        );
        let bytes = std::fs::read(&drafts.path).unwrap();
        assert!(!bytes.windows(6).any(|w| w == b"secret"));
        // The kinds have a file each.
        let gifs = folder.file("a", PrivateKind::FavouriteGifs, TEST);
        assert_eq!(gifs.load().unwrap(), None);
    }

    #[test]
    fn a_file_of_another_account_is_set_aside_and_saving_works_again() {
        let folder = Folder::new("damaged");
        folder
            .file("a", PrivateKind::Drafts, TEST)
            .save("from a")
            .unwrap();
        let drafts = folder.file("b", PrivateKind::Drafts, TEST);
        assert_eq!(drafts.load().unwrap(), None);
        assert!(folder.0.join("drafts.enc.unreadable").exists());
        drafts.save("from b").unwrap();
        assert_eq!(drafts.load().unwrap().as_deref(), Some("from b"));
    }

    #[test]
    fn a_locked_keyring_leaves_the_file_alone() {
        let folder = Folder::new("locked");
        folder
            .file("a", PrivateKind::Drafts, TEST)
            .save("kept")
            .unwrap();
        assert!(
            folder
                .file("a", PrivateKind::Drafts, LOCKED)
                .load()
                .is_err()
        );
        let drafts = folder.file("a", PrivateKind::Drafts, TEST);
        assert_eq!(drafts.load().unwrap().as_deref(), Some("kept"));
    }
}
