//! A Codex session's own temporary folder on macOS (MCR-243).
//!
//! Codex's workspace-write sandbox, plain and the MCR-162 socket profile
//! alike, may write the folder its own `TMPDIR` names (codex-cli 0.174:
//! `SandboxPolicy::get_writable_roots_with_cwd` and the `:tmpdir` special
//! path both read `std::env::var_os("TMPDIR")`, and nothing else). A hosted
//! session used to inherit the per-user `DARWIN_USER_TEMP_DIR` there, where
//! xcrun keeps the cache that chooses what `/usr/bin/git`, `clang`, `make`
//! and the other stubs run, for the operator's own Terminal and every
//! session. So each Codex session gets `<per-user cache folder>/amcr/<id>/`,
//! made 0700 by the harness before its launch check, as its `TMPDIR`: the
//! sandbox writes that folder and no longer the per-user temporary one.
//! What `confstr(_CS_DARWIN_USER_TEMP_DIR)` reports inside the sandbox is no
//! grant: under the MCR-162 socket profile it still named the shared folder
//! (review 18202), and the sandbox denies writes there.
//!
//! The root is below the per-user cache folder (`DARWIN_USER_CACHE_DIR`,
//! `/var/folders/../C/`), not the temporary one (`T`): the sandbox takes the
//! session's `TMPDIR` by its path when it starts, so whoever can rename an
//! entry of the folder above `amcr` until then could point that path, and
//! the write grant, elsewhere (review 18225). `T` is the writable temporary
//! folder of every Codex the operator starts outside Agent MCR, and of
//! sessions started before this build; `C` is writable by neither Codex
//! profile (measured with codex-cli 0.174 on 6 Dec 2026, with `TMPDIR` the
//! session's folder and with `TMPDIR` the shared `T`). The folder is made
//! through a checked handle of the root, and right before the spawn the
//! harness checks that its path still names that folder (`still_named`).
//! Both paths are the same length: 66 bytes with a session id, which leaves
//! 37 for a Unix socket's name below `TMPDIR` within macOS's 104.
//!
//! The folder belongs to one process: a restart or a resume is a new
//! session id and a new, empty folder. It is removed only once the runner
//! showed its session ended (its exit event, or a list that shows the exit):
//! `ended` renames it `<id>.ended` below the root, which records that across
//! a failed removal and a restart of the service, and `sweep` removes every
//! folder named so. Nothing else is evidence: a folder whose session's end
//! was not seen stays, and is the operator's to remove. Removal never leaves
//! the folder: the root is opened once, without following a link, and that
//! handle is checked (a private folder of this user's); everything after is
//! relative to it (`openat`, `unlinkat`). A permission or a flag is changed
//! only through a handle whose type, owner and file system were checked
//! first; an entry no such handle can be had for stays.

use std::io;
use std::path::{Path, PathBuf};

/// The folder below the per-user cache folder that holds the sessions'
/// (tests put it below their own folder)
#[cfg(any(target_os = "macos", test))]
pub const ROOT: &str = "amcr";

/// The end of the name of a folder whose session the runner showed ended;
/// never part of a session id, so never a running session's folder
#[cfg(unix)]
const ENDED: &str = ".ended";

/// A session id as the runner takes it: 1 to 64 letters, digits, `-` or `_`
#[cfg(unix)]
fn valid(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// `<per-user cache folder>/amcr`, the folder as macOS gives it to this
/// user (`confstr`), by that path (`/var/folders/..`) to keep it short
#[cfg(target_os = "macos")]
pub fn root() -> io::Result<PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    let mut buf = vec![0u8; 1024];
    // SAFETY: the buffer's length is passed; confstr writes at most that
    let n = unsafe { libc::confstr(libc::_CS_DARWIN_USER_CACHE_DIR, buf.as_mut_ptr().cast(), buf.len()) };
    if n == 0 || n > buf.len() {
        return Err(io::Error::other("the per-user cache folder is unknown"));
    }
    buf.truncate(n - 1);
    let cache = PathBuf::from(std::ffi::OsString::from_vec(buf));
    if !cache.is_absolute() || cache.components().any(|c| c == std::path::Component::ParentDir) || !cache.is_dir() {
        return Err(io::Error::other("the per-user cache folder is not an absolute folder"));
    }
    Ok(cache.join(ROOT))
}

/// A session folder just made, held open with its root; removed again when
/// dropped before `keep`: a launch that stops before its spawn leaves
/// nothing behind
#[cfg(unix)]
pub struct Made {
    root: at::Root,
    folder: std::os::fd::OwnedFd,
    id: String,
    /// `root/id`, as the session's `TMPDIR` names it
    pub path: PathBuf,
    kept: bool,
}

#[cfg(unix)]
impl Made {
    /// Makes `root` (if missing) and `root/id`, new, 0700 and this user's,
    /// the second through the checked handle of the first. Refuses a root
    /// that is a link or that others may enter, and an id whose folder is
    /// already there.
    pub fn create(root: &Path, id: &str) -> io::Result<Self> {
        use std::os::fd::AsRawFd;
        use std::os::unix::fs::DirBuilderExt;
        if !valid(id) || !root.is_absolute() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        match std::fs::DirBuilder::new().mode(0o700).create(root) {
            Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
            _ => {}
        }
        let held = at::Root::open(root)?.ok_or(io::ErrorKind::NotFound)?;
        let name = at::name(id)?;
        at::make_dir(held.fd.as_raw_fd(), &name)?;
        let folder = match at::open_dir(held.fd.as_raw_fd(), &name) {
            Ok(folder) => folder,
            Err(e) => {
                let _ = at::remove_entry(held.fd.as_raw_fd(), &name, held.dev, 0);
                return Err(e);
            }
        };
        // From here a stop removes it again (`Drop`)
        let made = Self { root: held, folder, id: id.to_string(), path: root.join(id), kept: false };
        if !at::private(&at::stat(made.folder.as_raw_fd())?) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("{} is not a private folder of this user", made.path.display())));
        }
        made.still_named()?;
        Ok(made)
    }

    /// The path still leads to the folder that was made, links followed as
    /// the sandbox follows them when it takes the path (review 18225)
    pub fn still_named(&self) -> io::Result<()> {
        use std::os::fd::AsRawFd;
        let held = at::stat(self.folder.as_raw_fd())?;
        let named = at::stat_path(&self.path)?;
        if (named.st_dev, named.st_ino) != (held.st_dev, held.st_ino) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("{} no longer names the folder made for the session", self.path.display())));
        }
        Ok(())
    }

    /// From here the folder goes once the runner shows its session ended
    pub fn keep(mut self) {
        self.kept = true;
    }
}

#[cfg(unix)]
impl Drop for Made {
    fn drop(&mut self) {
        use std::os::fd::AsRawFd;
        if !self.kept {
            if let Ok(name) = at::name(&self.id) {
                let _ = at::remove_entry(self.root.fd.as_raw_fd(), &name, self.root.dev, 0);
            }
        }
    }
}

/// Only macOS has the per-user folders this guards
#[cfg(not(unix))]
pub struct Made {
    pub path: PathBuf,
}

#[cfg(not(unix))]
impl Made {
    pub fn create(root: &Path, id: &str) -> io::Result<Self> {
        unsupported()?;
        Ok(Self { path: root.join(id) })
    }

    pub fn still_named(&self) -> io::Result<()> {
        Ok(())
    }

    pub fn keep(self) {}
}

#[cfg(not(unix))]
fn unsupported() -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

/// The runner showed session `id` ended: its folder is renamed `<id>.ended`
/// below the root, by the root's checked handle, for `sweep`. Nothing there
/// (another agent's session, or a folder already marked) is not an error.
#[cfg(unix)]
pub fn ended(root: &Path, id: &str) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    if !valid(id) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let Some(held) = at::Root::open(root)? else { return Ok(()) };
    let (from, to) = (at::name(id)?, at::name(&format!("{id}{ENDED}"))?);
    let fd = held.fd.as_raw_fd();
    // SAFETY: both names are NUL-terminated
    match at::result(unsafe { libc::renameat(fd, from.as_ptr(), fd, to.as_ptr()) }) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other.map(drop),
    }
}

#[cfg(not(unix))]
pub fn ended(_root: &Path, _id: &str) -> io::Result<()> {
    Ok(())
}

/// Removes every folder below `root` that `ended` marked, whichever service
/// marked it, except the session ids `skip` names; returns each id tried
/// with its result. An error when the root cannot be opened or read: the
/// marks stay for a later sweep.
#[cfg(unix)]
pub fn sweep(root: &Path, skip: impl Fn(&str) -> bool) -> io::Result<Vec<(String, io::Result<()>)>> {
    use std::os::fd::AsRawFd;
    let Some(held) = at::Root::open(root)? else { return Ok(Vec::new()) };
    let mut tried = Vec::new();
    for name in at::names(&held.fd)? {
        let Some(id) = name.to_str().ok().and_then(|n| n.strip_suffix(ENDED)).filter(|id| valid(id)) else { continue };
        if !skip(id) {
            tried.push((id.to_string(), at::remove_entry(held.fd.as_raw_fd(), &name, held.dev, 0)));
        }
    }
    Ok(tried)
}

#[cfg(not(unix))]
pub fn sweep(_root: &Path, _skip: impl Fn(&str) -> bool) -> io::Result<Vec<(String, io::Result<()>)>> {
    Ok(Vec::new())
}

/// How many folder levels below a session's folder removal enters; a
/// deeper tree is left in place, with an error (each level holds a handle)
#[cfg(unix)]
const DEPTH: usize = 64;

/// Work relative to a folder handle (`*at` calls); never by a path
#[cfg(unix)]
mod at {
    use std::ffi::{CStr, CString};
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
    use std::path::Path;

    pub fn result(rc: libc::c_int) -> io::Result<libc::c_int> {
        if rc < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(rc)
        }
    }

    pub fn name(text: &str) -> io::Result<CString> {
        CString::new(text).map_err(|_| io::ErrorKind::InvalidInput.into())
    }

    fn me() -> libc::uid_t {
        // SAFETY: geteuid has no preconditions
        unsafe { libc::geteuid() }
    }

    fn is_dir(st: &libc::stat) -> bool {
        st.st_mode & libc::S_IFMT == libc::S_IFDIR
    }

    /// A folder (not a link) of this user's that no one else may enter
    pub fn private(st: &libc::stat) -> bool {
        is_dir(st) && st.st_uid == me() && st.st_mode as u32 & 0o077 == 0
    }

    /// The sessions' root, opened once without following a link and checked
    pub struct Root {
        pub fd: OwnedFd,
        pub dev: libc::dev_t,
    }

    impl Root {
        /// `None` when there is no root
        pub fn open(path: &Path) -> io::Result<Option<Self>> {
            use std::os::unix::ffi::OsStrExt;
            let not_private = || io::Error::new(io::ErrorKind::PermissionDenied, format!("{} is not a private folder of this user", path.display()));
            let text = CString::new(path.as_os_str().as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
            let fd = match open_dir(libc::AT_FDCWD, &text) {
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
                Err(e) if matches!(e.raw_os_error(), Some(libc::ELOOP | libc::ENOTDIR)) => return Err(not_private()),
                other => other?,
            };
            let st = stat(fd.as_raw_fd())?;
            if !private(&st) {
                return Err(not_private());
            }
            #[cfg(test)]
            boundary(".");
            Ok(Some(Self { fd, dev: st.st_dev }))
        }
    }

    /// `name` below `dir` as a folder, never through a link
    pub fn open_dir(dir: RawFd, name: &CStr) -> io::Result<OwnedFd> {
        // SAFETY: name is NUL-terminated; a returned descriptor is owned here
        let fd = result(unsafe { libc::openat(dir, name.as_ptr(), libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC) })?;
        // SAFETY: fd was just opened and is owned by nothing else
        Ok(unsafe { OwnedFd::from_raw_fd(fd) })
    }

    /// A new folder `name` below `dir`, 0700; one already there is an error
    pub fn make_dir(dir: RawFd, name: &CStr) -> io::Result<()> {
        // SAFETY: name is NUL-terminated
        result(unsafe { libc::mkdirat(dir, name.as_ptr(), 0o700) }).map(drop)
    }

    pub fn stat(fd: RawFd) -> io::Result<libc::stat> {
        let mut st = std::mem::MaybeUninit::<libc::stat>::uninit();
        // SAFETY: st is written by fstat when it succeeds
        result(unsafe { libc::fstat(fd, st.as_mut_ptr()) })?;
        // SAFETY: fstat succeeded
        Ok(unsafe { st.assume_init() })
    }

    /// What `path` leads to, every link followed
    pub fn stat_path(path: &Path) -> io::Result<libc::stat> {
        use std::os::unix::ffi::OsStrExt;
        let text = CString::new(path.as_os_str().as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
        let mut st = std::mem::MaybeUninit::<libc::stat>::uninit();
        // SAFETY: text is NUL-terminated; st is written when stat succeeds
        result(unsafe { libc::stat(text.as_ptr(), st.as_mut_ptr()) })?;
        // SAFETY: stat succeeded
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

    /// A folder held open, checked (this user's, on the root's file
    /// system), gets back what its owner needs to empty it: no user
    /// immutable or append-only flag (macOS), and read, write and search
    /// permission for its owner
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

    /// A file that is user immutable or append-only (macOS) loses those
    /// flags, by a handle opened without following a link and checked
    /// first: a regular file of this user's, on the root's file system, with
    /// one name only (a flag belongs to the file, so a second name, which
    /// may be outside the session's folder, keeps it). A file its owner may
    /// not read cannot be opened so, and stays.
    #[cfg(target_os = "macos")]
    fn unflag(dir: RawFd, name: &CStr, device: libc::dev_t) -> io::Result<()> {
        // SAFETY: name is NUL-terminated; a returned descriptor is owned here
        let fd = result(unsafe { libc::openat(dir, name.as_ptr(), libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC) })?;
        // SAFETY: fd was just opened and is owned by nothing else
        let fd = unsafe { OwnedFd::from_raw_fd(fd) };
        let st = stat(fd.as_raw_fd())?;
        if st.st_mode & libc::S_IFMT != libc::S_IFREG || st.st_uid != me() || st.st_dev != device || st.st_nlink != 1 {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "a flagged file that is not this user's alone keeps its flags"));
        }
        // SAFETY: fd is an open descriptor
        result(unsafe { libc::fchflags(fd.as_raw_fd(), st.st_flags & !(libc::UF_IMMUTABLE | libc::UF_APPEND)) }).map(drop)
    }

    /// The names in a folder held open, `.` and `..` left out
    pub fn names(dir: &OwnedFd) -> io::Result<Vec<CString>> {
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
        let read = loop {
            // readdir tells an error from the end by errno only
            errno_clear();
            // SAFETY: stream is open; an entry is valid until the next call
            let entry = unsafe { libc::readdir(stream) };
            if entry.is_null() {
                let e = io::Error::last_os_error();
                break if e.raw_os_error().unwrap_or(0) == 0 { Ok(()) } else { Err(e) };
            }
            // SAFETY: d_name is NUL-terminated
            let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
            if name.to_bytes() != b"." && name.to_bytes() != b".." {
                names.push(name.to_owned());
            }
        };
        // SAFETY: stream is open and closed once (with copy)
        unsafe { libc::closedir(stream) };
        read.map(|()| names)
    }

    fn errno_clear() {
        // SAFETY: the calling thread's errno is always writable
        #[cfg(target_os = "macos")]
        unsafe {
            *libc::__error() = 0
        };
        // SAFETY: the calling thread's errno is always writable
        #[cfg(not(target_os = "macos"))]
        unsafe {
            *libc::__errno_location() = 0
        };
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
                    unflag(dir, name, device)?;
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
        // A folder its owner may not read stays: no handle, no change (review 18225)
        let held = match open_dir(dir, name) {
            Ok(held) => held,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            // A link or a file in its place since it was looked at: removed as one
            Err(e) if matches!(e.raw_os_error(), Some(libc::ELOOP | libc::ENOTDIR)) => return unlink(dir, name, 0),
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

    /// Tests run code at a boundary: `.` after the root's handle was
    /// checked, a folder's name before it is opened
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

/// The `TMPDIR` value for a session folder: its path with the trailing `/`
/// macOS gives the per-user one, so `"${TMPDIR}name"` keeps working
pub fn env_value(folder: &Path) -> String {
    let mut text = folder.display().to_string();
    if !text.ends_with('/') {
        text.push('/');
    }
    text
}

/// Removes `root/id` as `sweep` removes a marked folder (tests)
#[cfg(all(test, unix))]
fn remove(root: &Path, id: &str) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    if !valid(id) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let Some(held) = at::Root::open(root)? else { return Ok(()) };
    at::remove_entry(held.fd.as_raw_fd(), &at::name(id)?, held.dev, 0)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn mode(path: &Path) -> u32 {
        std::fs::symlink_metadata(path).unwrap().permissions().mode() & 0o7777
    }

    fn set(path: &Path, mode: u32) {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    /// A folder made and kept, as a launch keeps it after its spawn
    fn kept(root: &Path, id: &str) -> PathBuf {
        let made = Made::create(root, id).unwrap();
        let path = made.path.clone();
        made.keep();
        path
    }

    /// The names below `root`, sorted
    fn left(root: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(root).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    #[test]
    fn a_session_folder_is_new_private_and_below_the_root() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join(ROOT);
        let made = kept(&root, "abc123");
        assert_eq!(made, root.join("abc123"));
        assert_eq!((mode(&root), mode(&made)), (0o700, 0o700));
        assert_eq!(env_value(&made), format!("{}/", made.display()));
        // A second launch never takes a folder that is already there
        assert_eq!(Made::create(&root, "abc123").err().unwrap().kind(), io::ErrorKind::AlreadyExists);
        for id in ["", "..", "a/b", "../x", "a.ended", &"x".repeat(65)] {
            assert_eq!(Made::create(&root, id).err().unwrap().kind(), io::ErrorKind::InvalidInput, "{id}");
            assert_eq!(ended(&root, id).unwrap_err().kind(), io::ErrorKind::InvalidInput, "{id}");
        }
        assert_eq!(Made::create(Path::new("relative"), "abc").err().unwrap().kind(), io::ErrorKind::InvalidInput);
        // Dropped before `keep`: gone again; kept: stays
        let dropped = Made::create(&root, "dropped").unwrap();
        let path = dropped.path.clone();
        assert!(path.is_dir());
        drop(dropped);
        assert!(!path.exists());
        assert!(kept(&root, "kept").is_dir());
    }

    /// A root someone put in place before the harness (a link, or a folder
    /// others may enter) is refused, and nothing is made through it
    #[test]
    fn a_root_that_is_a_link_or_open_is_refused() {
        let fixture = tempfile::tempdir().unwrap();
        let elsewhere = fixture.path().join("elsewhere");
        std::fs::create_dir(&elsewhere).unwrap();
        set(&elsewhere, 0o700);
        let linked = fixture.path().join("linked");
        std::os::unix::fs::symlink(&elsewhere, &linked).unwrap();
        assert_eq!(Made::create(&linked, "abc").err().unwrap().kind(), io::ErrorKind::PermissionDenied);
        assert!(!elsewhere.join("abc").exists());
        let open = fixture.path().join("open");
        std::fs::create_dir(&open).unwrap();
        set(&open, 0o755);
        assert_eq!(Made::create(&open, "abc").err().unwrap().kind(), io::ErrorKind::PermissionDenied);
        assert!(!open.join("abc").exists());
    }

    /// Review 18225 (4): the path a session's TMPDIR names is checked to
    /// still lead to the folder that was made: a folder swapped for a link
    /// to another, or for another folder, is seen, and so is a root swapped
    #[test]
    fn a_swapped_session_folder_is_seen_before_the_spawn() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join(ROOT);
        let outside = fixture.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        let made = Made::create(&root, "one").unwrap();
        made.still_named().unwrap();
        let stash = fixture.path().join("stash");
        std::fs::rename(&made.path, &stash).unwrap();
        std::os::unix::fs::symlink(&outside, &made.path).unwrap();
        assert_eq!(made.still_named().unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        std::fs::remove_file(&made.path).unwrap();
        std::fs::create_dir(&made.path).unwrap();
        assert_eq!(made.still_named().unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        std::fs::remove_dir(&made.path).unwrap();
        std::fs::rename(&stash, &made.path).unwrap();
        made.still_named().unwrap();
        // The root swapped: the folder below the new one is not the one made
        let moved = fixture.path().join("moved");
        std::fs::rename(&root, &moved).unwrap();
        std::fs::create_dir_all(root.join("one")).unwrap();
        assert_eq!(made.still_named().unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        // Dropped unkept, it removes what its held root has under its id,
        // and nothing at the path
        drop(made);
        assert!(!moved.join("one").exists());
        assert!(root.join("one").is_dir() && outside.is_dir());
    }

    /// Only a folder `ended` marked is swept, whoever marked it; a running
    /// session's folder, and one whose end was not seen, stay. Nothing
    /// there, or no root, is not an error
    #[test]
    fn only_folders_marked_ended_are_swept() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join(ROOT);
        assert!(sweep(&root, |_| false).unwrap().is_empty());
        ended(&root, "none").unwrap();
        for id in ["done", "running", "skipped"] {
            std::fs::write(kept(&root, id).join("file"), "x").unwrap();
        }
        ended(&root, "done").unwrap();
        ended(&root, "skipped").unwrap();
        ended(&root, "absent").unwrap();
        assert_eq!(left(&root), ["done.ended", "running", "skipped.ended"]);
        let tried = sweep(&root, |id| id == "skipped").unwrap();
        assert_eq!(tried.iter().map(|(id, r)| (id.as_str(), r.is_ok())).collect::<Vec<_>>(), [("done", true)]);
        assert_eq!(left(&root), ["running", "skipped.ended"]);
        // A name that only looks marked is no session's, and stays
        std::fs::create_dir(root.join("a.b.ended")).unwrap();
        sweep(&root, |_| false).unwrap();
        assert_eq!(left(&root), ["a.b.ended", "running"]);
    }

    /// Review 18225 (5): a root that cannot be read is an error, not an
    /// empty sweep, and the marks stay for the next one
    #[test]
    fn a_root_that_cannot_be_read_keeps_its_marks() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join(ROOT);
        kept(&root, "done");
        ended(&root, "done").unwrap();
        set(&root, 0o300);
        assert!(sweep(&root, |_| false).is_err());
        set(&root, 0o755);
        assert_eq!(sweep(&root, |_| false).unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(ended(&root, "other").unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        set(&root, 0o700);
        assert_eq!(left(&root), ["done.ended"]);
        sweep(&root, |_| false).unwrap();
        assert!(left(&root).is_empty());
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

        let made = kept(&root, "one");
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
        assert_eq!(sweep(&root, |_| false).unwrap_err().kind(), io::ErrorKind::PermissionDenied);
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
        let made = kept(&root, "one");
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
        let made = kept(&root, "one");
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
    /// and npm's 0444 files, 0555 folders, the session's folder itself 0500)
    /// is removed all the same, by its handles
    #[test]
    fn read_only_build_output_is_removed() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join(ROOT);
        let made = kept(&root, "one");
        std::fs::create_dir_all(made.join("target/debug/.fingerprint")).unwrap();
        std::fs::write(made.join("target/debug/.fingerprint/hash"), "x").unwrap();
        std::fs::create_dir_all(made.join("npm/_cacache/content")).unwrap();
        std::fs::write(made.join("npm/_cacache/content/blob"), "x").unwrap();
        set(&made.join("target/debug/.fingerprint/hash"), 0o444);
        set(&made.join("npm/_cacache/content/blob"), 0o444);
        for folder in ["target/debug/.fingerprint", "target/debug", "target", "npm/_cacache/content", "npm/_cacache"] {
            set(&made.join(folder), 0o555);
        }
        set(&made, 0o500);
        remove(&root, "one").unwrap();
        assert!(std::fs::symlink_metadata(&made).is_err());
        assert_eq!(mode(&root), 0o700);
    }

    /// Review 18225 (1): a folder its owner may not read cannot be opened,
    /// so it has no handle to check, and its mode is not changed by its
    /// name: it stays as it is, and the removal fails (to be tried again)
    #[test]
    fn a_folder_its_owner_may_not_read_is_left_unchanged() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join(ROOT);
        let made = kept(&root, "one");
        std::fs::create_dir(made.join("closed")).unwrap();
        std::fs::write(made.join("closed/file"), "x").unwrap();
        set(&made.join("closed"), 0o000);
        assert_eq!(remove(&root, "one").unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(mode(&made.join("closed")), 0o000);
        set(&made.join("closed"), 0o700);
        remove(&root, "one").unwrap();
        assert!(!made.exists());
    }

    #[cfg(target_os = "macos")]
    fn flags(path: &Path) -> u32 {
        std::os::macos::fs::MetadataExt::st_flags(&std::fs::symlink_metadata(path).unwrap())
    }

    #[cfg(target_os = "macos")]
    fn chflags(flag: &str, path: &Path) {
        let done = std::process::Command::new("/usr/bin/chflags").arg(flag).arg(path).status().unwrap();
        assert!(done.success(), "{flag} {}", path.display());
    }

    /// On macOS, a user immutable or append-only flag the session set on a
    /// file or folder of its own does not keep the folder either
    #[cfg(target_os = "macos")]
    #[test]
    fn user_flags_do_not_keep_a_session_folder() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join(ROOT);
        let made = kept(&root, "one");
        std::fs::create_dir(made.join("locked")).unwrap();
        std::fs::write(made.join("locked/file"), "x").unwrap();
        std::fs::write(made.join("appended"), "x").unwrap();
        for (flag, path) in [("uchg", "locked/file"), ("uchg", "locked"), ("uappnd", "appended")] {
            chflags(flag, &made.join(path));
        }
        remove(&root, "one").unwrap();
        assert!(std::fs::symlink_metadata(&made).is_err());
    }

    /// Review 18225 (1, 6): a flag belongs to the file, not to one of its
    /// names: a flagged file with a second name (here outside the session's
    /// folder) keeps its flag and stays; so does a flagged file its owner
    /// may not read (no handle to check), as the limit says
    #[cfg(target_os = "macos")]
    #[test]
    fn a_flag_stays_on_a_file_that_is_not_the_folders_alone() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join(ROOT);
        let made = kept(&root, "one");
        let alias = fixture.path().join("alias");
        std::fs::write(&alias, "x").unwrap();
        std::fs::hard_link(&alias, made.join("linked")).unwrap();
        chflags("uchg", &alias);
        assert_eq!(remove(&root, "one").unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert_ne!(flags(&alias) & libc::UF_IMMUTABLE, 0, "the outside name's file keeps its flag");
        assert!(made.join("linked").is_file());
        chflags("nouchg", &alias);
        remove(&root, "one").unwrap();

        let made = kept(&root, "two");
        std::fs::write(made.join("unreadable"), "x").unwrap();
        set(&made.join("unreadable"), 0o200);
        chflags("uchg", &made.join("unreadable"));
        assert!(remove(&root, "two").is_err());
        assert_ne!(flags(&made.join("unreadable")) & libc::UF_IMMUTABLE, 0);
        chflags("nouchg", &made.join("unreadable"));
        remove(&root, "two").unwrap();
    }

    /// The root is the per-user cache folder's, by confstr, whatever
    /// `TMPDIR` the harness itself was given
    #[cfg(target_os = "macos")]
    #[test]
    fn the_root_is_below_the_per_user_cache_folder() {
        let root = root().unwrap();
        let cache = std::process::Command::new("/usr/bin/getconf").arg("DARWIN_USER_CACHE_DIR").output().unwrap();
        let cache = PathBuf::from(String::from_utf8(cache.stdout).unwrap().trim_end());
        assert_eq!(root, cache.join(ROOT));
        // Short enough for a socket name of 37 bytes below a session's TMPDIR
        let session = env_value(&root.join("0123456789ab"));
        assert!(session.len() <= 104 - 37, "{session}");
    }
}
