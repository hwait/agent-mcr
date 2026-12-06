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
//! sandbox writes that folder and no longer the per-user one. What
//! `confstr(_CS_DARWIN_USER_TEMP_DIR)` (`getconf DARWIN_USER_TEMP_DIR`)
//! reports inside the sandbox is no grant: under plain workspace-write it
//! fell back to `TMPDIR`, under the MCR-162 socket profile it still named
//! the shared per-user folder (validator, review 18202). A tool that asks
//! it there (xcrun) is then told the shared path, and the sandbox denies
//! its writes there: xcrun's cache is only read.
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
//! its session ended, never what is outside it: `remove` opens the root
//! once, without following a link, checks that handle (a private folder of
//! this user's) and works relative to it from there (`openat`, `unlinkat`),
//! so a root or a folder inside renamed or swapped for a link meanwhile
//! never leads it elsewhere (review 18202). An entry is removed as what it
//! is when looked at (a link as a link); a folder or file the session made
//! read-only (build output) gets its owner's write permission back, by its
//! handle, before what is in it goes.

use std::io;
use std::path::{Path, PathBuf};

/// The folder below the per-user temporary folder that holds the sessions'
/// (tests put it below their own folder)
#[cfg(any(target_os = "macos", test))]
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

/// How many folder levels below a session's folder removal enters; a
/// deeper tree is left in place, with an error (each level holds a handle)
#[cfg(unix)]
const DEPTH: usize = 64;

/// Removes `root/id` and what is in it, and nothing outside. The root is
/// opened once (no link followed) and that handle is checked: a private
/// folder of this user's; everything after is relative to it, so a root
/// renamed or swapped meanwhile never leads removal elsewhere. Below it,
/// each entry is removed as what it is when looked at: a folder is opened
/// without following a link (one that became a link since is removed as a
/// link), stays on the root's file system, gets its owner's permissions
/// (and on macOS its user flags) back by its handle, and is emptied the
/// same way. Nothing there is not an error.
#[cfg(unix)]
pub fn remove(root: &Path, id: &str) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    use std::os::unix::ffi::OsStrExt;
    if !valid(id) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let not_private = || io::Error::new(io::ErrorKind::PermissionDenied, format!("{} is not a private folder of this user", root.display()));
    let path = std::ffi::CString::new(root.as_os_str().as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    let pinned = match at::open_dir(libc::AT_FDCWD, &path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) if matches!(e.raw_os_error(), Some(libc::ELOOP | libc::ENOTDIR)) => return Err(not_private()),
        other => other?,
    };
    let held = at::stat(pinned.as_raw_fd())?;
    if !at::is_dir(&held) || held.st_uid != at::me() || held.st_mode as u32 & 0o077 != 0 {
        return Err(not_private());
    }
    #[cfg(test)]
    at::boundary(".");
    let name = std::ffi::CString::new(id).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    at::remove_entry(pinned.as_raw_fd(), &name, held.st_dev, 0)
}

#[cfg(not(unix))]
pub fn remove(_root: &Path, _id: &str) -> io::Result<()> {
    Ok(())
}

/// Removal relative to a folder handle (`*at` calls); never by a path
#[cfg(unix)]
mod at {
    use std::ffi::{CStr, CString};
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};

    fn result(rc: libc::c_int) -> io::Result<libc::c_int> {
        if rc < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(rc)
        }
    }

    pub fn me() -> libc::uid_t {
        // SAFETY: geteuid has no preconditions
        unsafe { libc::geteuid() }
    }

    pub fn is_dir(st: &libc::stat) -> bool {
        st.st_mode & libc::S_IFMT == libc::S_IFDIR
    }

    /// `name` below `dir` as a folder, never through a link
    pub fn open_dir(dir: RawFd, name: &CStr) -> io::Result<OwnedFd> {
        // SAFETY: name is NUL-terminated; a returned descriptor is owned here
        let fd = result(unsafe { libc::openat(dir, name.as_ptr(), libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC) })?;
        // SAFETY: fd was just opened and is owned by nothing else
        Ok(unsafe { OwnedFd::from_raw_fd(fd) })
    }

    pub fn stat(fd: RawFd) -> io::Result<libc::stat> {
        let mut st = std::mem::MaybeUninit::<libc::stat>::uninit();
        // SAFETY: st is written by fstat when it succeeds
        result(unsafe { libc::fstat(fd, st.as_mut_ptr()) })?;
        // SAFETY: fstat succeeded
        Ok(unsafe { st.assume_init() })
    }

    /// What `name` below `dir` is itself, a link not followed
    fn stat_at(dir: RawFd, name: &CStr) -> io::Result<libc::stat> {
        let mut st = std::mem::MaybeUninit::<libc::stat>::uninit();
        // SAFETY: name is NUL-terminated; st is written when fstatat succeeds
        result(unsafe { libc::fstatat(dir, name.as_ptr(), st.as_mut_ptr(), libc::AT_SYMLINK_NOFOLLOW) })?;
        // SAFETY: fstatat succeeded
        Ok(unsafe { st.assume_init() })
    }

    fn unlink(dir: RawFd, name: &CStr, flags: libc::c_int) -> io::Result<()> {
        // SAFETY: name is NUL-terminated
        match result(unsafe { libc::unlinkat(dir, name.as_ptr(), flags) }) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            other => other.map(drop),
        }
    }

    /// A folder of this user's, held open, gets back what its owner needs
    /// to empty it: no user immutable or append-only flag (macOS), and read,
    /// write and search permission for its owner
    fn writable(fd: RawFd, st: &libc::stat) -> io::Result<()> {
        if st.st_uid != me() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        if st.st_flags & (libc::UF_IMMUTABLE | libc::UF_APPEND) != 0 {
            // SAFETY: fd is an open descriptor
            result(unsafe { libc::fchflags(fd, st.st_flags & !(libc::UF_IMMUTABLE | libc::UF_APPEND)) })?;
        }
        if st.st_mode as u32 & 0o700 != 0o700 {
            // SAFETY: fd is an open descriptor
            result(unsafe { libc::fchmod(fd, (st.st_mode | 0o700) & 0o7777) })?;
        }
        Ok(())
    }

    /// A file of this user's that is user immutable or append-only (macOS)
    /// loses those flags, by a handle opened without following a link
    #[cfg(target_os = "macos")]
    fn unflag(dir: RawFd, name: &CStr) -> io::Result<()> {
        // SAFETY: name is NUL-terminated; a returned descriptor is owned here
        let fd = result(unsafe { libc::openat(dir, name.as_ptr(), libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC) })?;
        // SAFETY: fd was just opened and is owned by nothing else
        let fd = unsafe { OwnedFd::from_raw_fd(fd) };
        let st = stat(fd.as_raw_fd())?;
        if st.st_mode & libc::S_IFMT == libc::S_IFREG && st.st_uid == me() && st.st_flags & (libc::UF_IMMUTABLE | libc::UF_APPEND) != 0 {
            // SAFETY: fd is an open descriptor
            result(unsafe { libc::fchflags(fd.as_raw_fd(), st.st_flags & !(libc::UF_IMMUTABLE | libc::UF_APPEND)) })?;
        }
        Ok(())
    }

    /// The names in a folder held open, `.` and `..` left out
    fn names(dir: &OwnedFd) -> io::Result<Vec<CString>> {
        // SAFETY: dup of an open descriptor; the copy goes to the stream
        let copy = result(unsafe { libc::dup(dir.as_raw_fd()) })?;
        // SAFETY: copy is an open folder descriptor that the stream now owns
        let stream = unsafe { libc::fdopendir(copy) };
        if stream.is_null() {
            let e = io::Error::last_os_error();
            // SAFETY: fdopendir failed, so copy is still ours to close
            unsafe { libc::close(copy) };
            return Err(e);
        }
        let mut names = Vec::new();
        loop {
            // SAFETY: stream is open; an entry is valid until the next call
            let entry = unsafe { libc::readdir(stream) };
            if entry.is_null() {
                break;
            }
            // SAFETY: d_name is NUL-terminated
            let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
            if name.to_bytes() != b"." && name.to_bytes() != b".." {
                names.push(name.to_owned());
            }
        }
        // SAFETY: stream is open and closed once (with copy)
        unsafe { libc::closedir(stream) };
        Ok(names)
    }

    /// Removes `name` below the folder `dir` holds, and what is in it
    pub fn remove_entry(dir: RawFd, name: &CStr, device: libc::dev_t, depth: usize) -> io::Result<()> {
        let st = match stat_at(dir, name) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            other => other?,
        };
        if !is_dir(&st) {
            return match unlink(dir, name, 0) {
                #[cfg(target_os = "macos")]
                Err(e) if e.raw_os_error() == Some(libc::EPERM) && st.st_uid == me() => {
                    unflag(dir, name)?;
                    unlink(dir, name, 0)
                }
                other => other,
            };
        }
        if depth >= super::DEPTH {
            return Err(io::Error::other("folders nested too deep to remove"));
        }
        #[cfg(test)]
        boundary(&name.to_string_lossy());
        let held = match open_dir(dir, name) {
            Ok(held) => held,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            // A link or a file in its place since it was looked at: removed as one
            Err(e) if matches!(e.raw_os_error(), Some(libc::ELOOP | libc::ENOTDIR)) => return unlink(dir, name, 0),
            // A folder of this user's that its owner may not read: its
            // owner's permissions back (the entry itself, a link if it
            // became one, never what a link leads to), then opened as above
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied && st.st_uid == me() => {
                // SAFETY: name is NUL-terminated
                result(unsafe { libc::fchmodat(dir, name.as_ptr(), 0o700, libc::AT_SYMLINK_NOFOLLOW) })?;
                open_dir(dir, name)?
            }
            Err(e) => return Err(e),
        };
        let st = stat(held.as_raw_fd())?;
        if st.st_dev != device {
            return Err(io::Error::other("a folder of another file system is not entered"));
        }
        writable(held.as_raw_fd(), &st)?;
        for child in names(&held)? {
            remove_entry(held.as_raw_fd(), &child, device, depth + 1)?;
        }
        drop(held);
        unlink(dir, name, libc::AT_REMOVEDIR)
    }

    /// Tests run code at a boundary of removal: `.` after the root's handle
    /// was checked, a folder's name before it is opened
    #[cfg(test)]
    pub fn boundary(stage: &str) {
        HOOK.with(|hook| {
            if let Some(hook) = hook.borrow_mut().as_mut() {
                hook(stage);
            }
        });
    }

    #[cfg(test)]
    type Hook = Box<dyn FnMut(&str)>;

    #[cfg(test)]
    thread_local! {
        pub static HOOK: std::cell::RefCell<Option<Hook>> = const { std::cell::RefCell::new(None) };
    }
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

    /// Runs `hook` at removal's boundaries on this thread (`at::boundary`)
    fn at_boundary(hook: impl FnMut(&str) + 'static) {
        at::HOOK.with(|h| *h.borrow_mut() = Some(Box::new(hook)));
    }

    fn no_boundary() {
        at::HOOK.with(|h| *h.borrow_mut() = None);
    }

    /// Review 18202 (1): the root renamed and a link to an outside folder
    /// put in its place after its check and before the session's folder is
    /// looked up: removal keeps to the folder it checked, and the outside
    /// folder's same-named entry survives
    #[test]
    fn removal_keeps_to_the_root_it_checked() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join(ROOT);
        let made = create(&root, "one").unwrap();
        std::fs::write(made.join("file"), "x").unwrap();
        let outside = fixture.path().join("outside");
        std::fs::create_dir_all(outside.join("one")).unwrap();
        std::fs::write(outside.join("one/sentinel"), "keep").unwrap();
        let moved = fixture.path().join("moved");
        let (swap_root, swap_moved, swap_outside) = (root.clone(), moved.clone(), outside.clone());
        at_boundary(move |stage| {
            if stage == "." {
                std::fs::rename(&swap_root, &swap_moved).unwrap();
                std::os::unix::fs::symlink(&swap_outside, &swap_root).unwrap();
            }
        });
        let removed = remove(&root, "one");
        no_boundary();
        removed.unwrap();
        assert_eq!(std::fs::read_to_string(outside.join("one/sentinel")).unwrap(), "keep");
        assert!(!moved.join("one").exists(), "the checked folder's session folder went");
        assert!(std::fs::symlink_metadata(&root).unwrap().file_type().is_symlink());
    }

    /// A folder inside the session's swapped for a link to an outside
    /// folder after it was looked at and before it is opened: the link goes,
    /// not what it leads to
    #[test]
    fn removal_never_enters_a_folder_swapped_for_a_link() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join(ROOT);
        let made = create(&root, "one").unwrap();
        std::fs::create_dir(made.join("sub")).unwrap();
        std::fs::write(made.join("sub/file"), "x").unwrap();
        let outside = fixture.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("sentinel"), "keep").unwrap();
        let (sub, stash, target) = (made.join("sub"), fixture.path().join("stash"), outside.clone());
        at_boundary(move |stage| {
            if stage == "sub" {
                std::fs::rename(&sub, &stash).unwrap();
                std::os::unix::fs::symlink(&target, &sub).unwrap();
            }
        });
        let removed = remove(&root, "one");
        no_boundary();
        removed.unwrap();
        assert!(!made.exists());
        assert_eq!(std::fs::read_to_string(outside.join("sentinel")).unwrap(), "keep");
    }

    /// Review 18202 (3): build output the session made read-only (cargo's
    /// and npm's 0444 files, 0555 folders, a folder its owner may not even
    /// read, the session's folder itself 0500) is removed all the same
    #[test]
    fn read_only_build_output_is_removed() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join(ROOT);
        let made = create(&root, "one").unwrap();
        let set = |p: &Path, m: u32| std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
        std::fs::create_dir_all(made.join("target/debug/.fingerprint")).unwrap();
        std::fs::write(made.join("target/debug/.fingerprint/hash"), "x").unwrap();
        std::fs::create_dir_all(made.join("npm/_cacache/content")).unwrap();
        std::fs::write(made.join("npm/_cacache/content/blob"), "x").unwrap();
        std::fs::create_dir(made.join("closed")).unwrap();
        std::fs::write(made.join("closed/file"), "x").unwrap();
        set(&made.join("target/debug/.fingerprint/hash"), 0o444);
        set(&made.join("npm/_cacache/content/blob"), 0o444);
        for folder in ["target/debug/.fingerprint", "target/debug", "target", "npm/_cacache/content", "npm/_cacache"] {
            set(&made.join(folder), 0o555);
        }
        set(&made.join("closed"), 0o000);
        set(&made, 0o500);
        remove(&root, "one").unwrap();
        assert!(std::fs::symlink_metadata(&made).is_err());
        assert_eq!(mode(&root), 0o700);
    }

    /// On macOS, a user immutable or append-only flag the session set on a
    /// file or folder of its own does not keep the folder either
    #[cfg(target_os = "macos")]
    #[test]
    fn user_flags_do_not_keep_a_session_folder() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join(ROOT);
        let made = create(&root, "one").unwrap();
        std::fs::create_dir(made.join("locked")).unwrap();
        std::fs::write(made.join("locked/file"), "x").unwrap();
        std::fs::write(made.join("appended"), "x").unwrap();
        for (flag, path) in [("uchg", "locked/file"), ("uchg", "locked"), ("uappnd", "appended")] {
            let done = std::process::Command::new("/usr/bin/chflags").arg(flag).arg(made.join(path)).status().unwrap();
            assert!(done.success(), "{flag} {path}");
        }
        remove(&root, "one").unwrap();
        assert!(std::fs::symlink_metadata(&made).is_err());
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
