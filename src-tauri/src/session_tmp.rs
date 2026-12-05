//! A Codex session's own temporary folder on macOS (MCR-243).
//!
//! Codex's workspace-write sandbox, plain and the MCR-162 socket profile
//! alike, may write the folder its own `TMPDIR` names (codex-cli 0.174:
//! `SandboxPolicy::get_writable_roots_with_cwd` and the `:tmpdir` special
//! path both read `std::env::var_os("TMPDIR")`, and nothing else). A hosted
//! session used to inherit the per-user `DARWIN_USER_TEMP_DIR` there, where
//! xcrun keeps the cache that chooses what `/usr/bin/git`, `clang`, `make`
//! and the other stubs run, for the operator's own Terminal and every
//! session. So each Codex session gets `<per-user temp>/amcr/<id>/`,
//! made 0700 by the harness before its launch check, as its `TMPDIR`: the
//! sandbox writes that folder and no longer the per-user one. Inside the
//! sandbox `confstr(_CS_DARWIN_USER_TEMP_DIR)` falls back to `TMPDIR`
//! (measured 5 Dec 2026), so the session's own xcrun keeps its cache there;
//! outside a sandbox, xcrun keeps using the per-user cache.
//!
//! The path is kept short, as macOS gives it (`/var/folders/..`, 49 bytes,
//! not `/private/var/..`) with a four-letter folder: 66 bytes with a session
//! id, which leaves 37 for a Unix socket's name below `TMPDIR` within
//! macOS's 104 (tmux's `tmux-501/default`, the MCR-162 launch check's
//! probe). Codex takes the `/var` link in a writable root, as it took the
//! per-user folder by that path before.
//!
//! The folder belongs to one process: a restart or a resume is a new
//! session id and a new, empty folder. It is removed when the runner shows
//! its session ended, never what is outside it: `remove` checks that the
//! root is still a folder of this user's, removes a link in a session's
//! place as a link, and `remove_dir_all` follows no link inside.

use std::io;
use std::path::{Path, PathBuf};

/// The folder below the per-user temporary folder that holds the sessions'
pub const ROOT: &str = "amcr";

/// A session id as the runner takes it: 1 to 64 letters, digits, `-` or `_`
fn valid(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// `<per-user temporary folder>/amcr`, the folder as macOS gives it to this
/// user (`confstr`, which xcrun asks too), whatever `TMPDIR` says, and by
/// that path (`/var/folders/..`) to keep it short.
#[cfg(target_os = "macos")]
pub fn root() -> io::Result<PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    let mut buf = vec![0u8; 1024];
    // SAFETY: the buffer's length is passed; confstr writes at most that
    let n = unsafe { libc::confstr(libc::_CS_DARWIN_USER_TEMP_DIR, buf.as_mut_ptr().cast(), buf.len()) };
    if n == 0 || n > buf.len() {
        return Err(io::Error::other("the per-user temporary folder is unknown"));
    }
    buf.truncate(n - 1);
    let temp = PathBuf::from(std::ffi::OsString::from_vec(buf));
    if !temp.is_absolute() || temp.components().any(|c| c == std::path::Component::ParentDir) || !temp.is_dir() {
        return Err(io::Error::other("the per-user temporary folder is not an absolute folder"));
    }
    Ok(temp.join(ROOT))
}

/// Only macOS has the per-user temporary folder this guards
#[cfg(not(target_os = "macos"))]
pub fn root() -> io::Result<PathBuf> {
    Err(io::ErrorKind::Unsupported.into())
}

/// `path` is a folder (not a link to one) of this user's that no one else
/// may enter: owner only, mode 0700 or less
#[cfg(unix)]
fn private_folder(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::symlink_metadata(path)?;
    // SAFETY: geteuid has no preconditions
    let me = unsafe { libc::geteuid() };
    if !meta.file_type().is_dir() || meta.uid() != me || meta.mode() & 0o077 != 0 {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("{} is not a private folder of this user", path.display())));
    }
    Ok(())
}

/// Makes `root` (if missing) and `root/id`, new, both 0700 and this user's,
/// and returns `root/id` once its canonical path is the root's with `id`.
/// Refuses a root that is a link or that others may enter, and an id whose
/// folder is already there.
#[cfg(unix)]
pub fn create(root: &Path, id: &str) -> io::Result<PathBuf> {
    use std::os::unix::fs::DirBuilderExt;
    if !valid(id) || !root.is_absolute() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    match std::fs::DirBuilder::new().mode(0o700).create(root) {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
        _ => {}
    }
    private_folder(root)?;
    let dir = root.join(id);
    std::fs::DirBuilder::new().mode(0o700).create(&dir)?;
    private_folder(&dir)?;
    if std::fs::canonicalize(&dir)? != std::fs::canonicalize(root)?.join(id) {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("{} moved", dir.display())));
    }
    Ok(dir)
}

#[cfg(not(unix))]
pub fn create(_root: &Path, _id: &str) -> io::Result<PathBuf> {
    Err(io::ErrorKind::Unsupported.into())
}

/// Removes `root/id` and what is in it, and nothing outside: not when the
/// root is no longer a private folder of this user's, and a link in the
/// session's place is removed as a link. Nothing there is not an error.
#[cfg(unix)]
pub fn remove(root: &Path, id: &str) -> io::Result<()> {
    if !valid(id) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    match private_folder(root) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        other => other?,
    }
    let dir = root.join(id);
    match std::fs::symlink_metadata(&dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        // Follows no link inside (std's remove_dir_all, Rust 1.58 and later)
        Ok(meta) if meta.file_type().is_dir() => std::fs::remove_dir_all(&dir),
        Ok(_) => std::fs::remove_file(&dir),
    }
}

#[cfg(not(unix))]
pub fn remove(_root: &Path, _id: &str) -> io::Result<()> {
    Ok(())
}

/// The session ids that have an entry below `root`; none when it cannot be read
pub fn ids(root: &Path) -> Vec<String> {
    std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| valid(name))
        .collect()
}

/// A session folder just made, removed again when dropped before `keep`:
/// a launch that stops before its spawn leaves nothing behind
pub struct Made {
    root: PathBuf,
    id: String,
    /// `root/id`
    pub path: PathBuf,
    kept: bool,
}

impl Made {
    pub fn create(root: &Path, id: &str) -> io::Result<Self> {
        let path = create(root, id)?;
        Ok(Self { root: root.to_path_buf(), id: id.to_string(), path, kept: false })
    }

    /// From here the harness removes it when the session ends
    pub fn keep(mut self) {
        self.kept = true;
    }
}

impl Drop for Made {
    fn drop(&mut self) {
        if !self.kept {
            let _ = remove(&self.root, &self.id);
        }
    }
}

/// The `TMPDIR` value for a session folder: its path with the trailing `/`
/// macOS gives the per-user one, so `"${TMPDIR}name"` keeps working
pub fn env_value(folder: &Path) -> String {
    let mut text = folder.display().to_string();
    if !text.ends_with('/') {
        text.push('/');
    }
    text
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn mode(path: &Path) -> u32 {
        std::fs::symlink_metadata(path).unwrap().permissions().mode() & 0o7777
    }

    #[test]
    fn a_session_folder_is_new_private_and_below_the_root() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join(ROOT);
        let made = create(&root, "abc123").unwrap();
        assert_eq!(made, root.join("abc123"));
        assert_eq!((mode(&root), mode(&made)), (0o700, 0o700));
        assert_eq!(env_value(&made), format!("{}/", made.display()));
        // A second launch never takes a folder that is already there
        assert_eq!(create(&root, "abc123").unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(ids(&root), vec!["abc123".to_string()]);
        for id in ["", "..", "a/b", "../x", &"x".repeat(65)] {
            assert_eq!(create(&root, id).unwrap_err().kind(), io::ErrorKind::InvalidInput, "{id}");
            assert_eq!(remove(&root, id).unwrap_err().kind(), io::ErrorKind::InvalidInput, "{id}");
        }
        assert_eq!(create(Path::new("relative"), "abc").unwrap_err().kind(), io::ErrorKind::InvalidInput);
        // Dropped before `keep`: gone again; kept: stays
        let dropped = Made::create(&root, "dropped").unwrap();
        let path = dropped.path.clone();
        assert!(path.is_dir());
        drop(dropped);
        assert!(!path.exists());
        let kept = Made::create(&root, "kept").unwrap();
        let path = kept.path.clone();
        kept.keep();
        assert!(path.is_dir());
    }

    /// A root someone put in place before the harness (a link, or a folder
    /// others may enter) is refused, and nothing is made through it
    #[test]
    fn a_root_that_is_a_link_or_open_is_refused() {
        let fixture = tempfile::tempdir().unwrap();
        let elsewhere = fixture.path().join("elsewhere");
        std::fs::create_dir(&elsewhere).unwrap();
        std::fs::set_permissions(&elsewhere, std::fs::Permissions::from_mode(0o700)).unwrap();
        let linked = fixture.path().join("linked");
        std::os::unix::fs::symlink(&elsewhere, &linked).unwrap();
        assert_eq!(create(&linked, "abc").unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert!(!elsewhere.join("abc").exists());
        let open = fixture.path().join("open");
        std::fs::create_dir(&open).unwrap();
        std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(create(&open, "abc").unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert!(!open.join("abc").exists());
    }

    /// Removal takes the session's folder and what is in it, never what a
    /// link inside it or in its place leads to, and nothing through a root
    /// that became a link
    #[test]
    fn removal_stays_inside_the_session_folder() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join(ROOT);
        let outside = fixture.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("keep"), "x").unwrap();

        let made = create(&root, "one").unwrap();
        std::fs::create_dir(made.join("nested")).unwrap();
        std::fs::write(made.join("nested/file"), "x").unwrap();
        std::os::unix::fs::symlink(&outside, made.join("link")).unwrap();
        remove(&root, "one").unwrap();
        assert!(!made.exists());
        assert!(outside.join("keep").is_file());

        // A link in a session's place
        std::os::unix::fs::symlink(&outside, root.join("two")).unwrap();
        remove(&root, "two").unwrap();
        assert!(std::fs::symlink_metadata(root.join("two")).is_err());
        assert!(outside.join("keep").is_file());

        // Nothing there, or no root at all
        remove(&root, "three").unwrap();
        remove(&fixture.path().join("no-root"), "three").unwrap();

        // A root swapped for a link is not entered
        let moved = fixture.path().join("moved");
        std::fs::rename(&root, &moved).unwrap();
        std::fs::create_dir(moved.join("four")).unwrap();
        std::os::unix::fs::symlink(&moved, &root).unwrap();
        assert_eq!(remove(&root, "four").unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert!(moved.join("four").is_dir());
    }

    /// The root is the per-user temporary folder's, by confstr, whatever
    /// `TMPDIR` the harness itself was given
    #[cfg(target_os = "macos")]
    #[test]
    fn the_root_is_below_the_per_user_temporary_folder() {
        let root = root().unwrap();
        let temp = std::process::Command::new("/usr/bin/getconf").arg("DARWIN_USER_TEMP_DIR").output().unwrap();
        let temp = PathBuf::from(String::from_utf8(temp.stdout).unwrap().trim_end());
        assert_eq!(root, temp.join(ROOT));
        // Short enough for a socket name of 37 bytes below a session's TMPDIR
        let session = env_value(&root.join("0123456789ab"));
        assert!(session.len() <= 104 - 37, "{session}");
    }
}
