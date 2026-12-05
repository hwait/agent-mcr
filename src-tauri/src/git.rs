//! Run local Git operations with a deadline and a cap on each output stream.
//!
//! On Unix most operations here only read: plumbing, `config`, `status`,
//! `diff`, `log`. Their Git runs alone (`runs_alone`): it may start no
//! program at all, no filter driver, textconv, external diff, gpg, fsmonitor,
//! hook, alias or Git subcommand, whatever the configuration says when Git
//! reads it. So a driver written into a shared `.git/config` or
//! `info/attributes` after the guards below looked at the configuration
//! cannot run there (MCR-194).
//!
//! So do the steps of a managed worktree that write refs or the index:
//! `update-ref`, `worktree add` (without `-b` and without a checkout),
//! `read-tree` and `checkout-index` (one checkout worker). Git 2.54 runs
//! hooks registered in configuration (`hook.<name>.*`) at ref updates
//! (`reference-transaction`) and index writes (`post-index-change`), and
//! `core.hooksPath` does not reach them (MCR-204): alone, Git cannot start
//! one, and a reference transaction whose hook cannot start is refused.
//!
//! `worktree remove` runs `git status` for Git's own dirty and submodule
//! check, and `worktree add` on a Git older than 2.44 writes the new HEAD
//! through a child (`runs_alone`). They run with the `-c` and `GIT_CONFIG_*`
//! guards only, which disable the filter drivers and hooks the
//! configuration names when the guard reads it. A driver configured between
//! that read and Git's own can still run for them, at a session's end
//! (tracked on MCR-191). Git 2.54's `worktree remove` has no hook event of
//! its own, but its `git status` refreshes the index and, with optional
//! locks on, writes a stat-changed one and fires `post-index-change`: the
//! runner sets `GIT_OPTIONAL_LOCKS=0` and starts no Git without it, its
//! scans included (`capture_git`, reviews 18097 and 18100). Git before 2.54 has no hook in configuration.
//!
//! Windows confines nothing: every operation runs as with the guards only,
//! through Git for Windows' launcher (`git.exe` on PATH), as before. Its
//! confinement and the race above, for filters and hooks, are MCR-191.
//!
//! The system configuration is read as Git reads it (MCR-194: Git for Windows
//! keeps `core.autocrlf=true` there). Whoever can write it can replace Git
//! itself; the name scan sees its filters too, and on Unix the operations
//! that run alone start no program it names.
//!
//! Known limit, failing closed: on Linux, with `core.ignorecase=true` and
//! 4,000 index entries or more, Git builds its name hash with worker threads,
//! which the process limit refuses, and a confined `status` fails (the
//! worktree is kept, the pane shows an error). Tracked on MCR-191.

use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::fmt;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::thread;
use std::time::{Duration, Instant};

#[derive(Debug)]
pub enum Error {
    OutputLimit { limit: usize },
    Other(io::Error),
}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        Self::Other(error)
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::OutputLimit { limit } => write!(f, "Git output exceeds {limit} bytes"),
            Self::Other(error) => write!(f, "Git: {error}"),
        }
    }
}

impl std::error::Error for Error {}

/// No optional lock, so no Git of the runner writes the index unasked.
/// `capture_git` checks the literal setting, not this constant.
const OPTIONAL_LOCKS: (&str, &str) = ("GIT_OPTIONAL_LOCKS", "0");

/// Settings for a Git that runs alone. Linux counts threads against the
/// process limit, and Git treats a failed worker thread as fatal: preloading
/// starts threads from 1,000 index entries, index reading by the core count.
/// Parallel checkout (`checkout.workers`) starts worker processes.
const ALONE: [&str; 6] = [
    "-c",
    "core.preloadIndex=false",
    "-c",
    "index.threads=1",
    "-c",
    "checkout.workers=1",
];

/// Whether the Git of `args` runs alone (MCR-204): on Unix every operation
/// but `worktree remove`, which runs `git status` for Git's own dirty check,
/// and `worktree add` on a Git older than 2.44, which writes the new HEAD
/// through a `git update-ref` or `git symbolic-ref` child. From 2.44 an add
/// without `-b` or a checkout starts no process of its own. Hooks
/// registered in configuration came with 2.54, and the hooks folder is off
/// (`core.hooksPath`), so an older Git runs no hook there. On Windows none.
fn runs_alone(
    args: &[impl AsRef<OsStr>],
    git: &Path,
    timeout: Duration,
) -> Result<bool, Error> {
    #[cfg(unix)]
    {
        let word = |index: usize| args.get(index).map(|word| word.as_ref());
        if word(0) != Some(OsStr::new("worktree")) {
            return Ok(true);
        }
        if word(1) == Some(OsStr::new("remove")) {
            return Ok(false);
        }
        if word(1) == Some(OsStr::new("add")) {
            return Ok(!writes_head_in_a_child(git, timeout)?);
        }
        Ok(true)
    }
    #[cfg(not(unix))]
    {
        let _ = (args, git, timeout);
        Ok(false)
    }
}

/// Whether `git` is older than 2.44, asked of `git version` run alone. A
/// version it cannot read counts as newer: the add then runs alone and fails
/// if it needs a child, rather than run one.
#[cfg(unix)]
fn writes_head_in_a_child(git: &Path, timeout: Duration) -> Result<bool, Error> {
    Ok(version_of(git, Path::new("/"), timeout)?.is_some_and(|v| v < (2, 44)))
}

/// Major and minor version of `git`, from `git version` run alone on Unix;
/// `None` when it fails or cannot be read.
fn version_of(git: &Path, cwd: &Path, timeout: Duration) -> Result<Option<(u32, u32)>, Error> {
    let mut version = local_command(git, cwd);
    version.arg("version");
    #[cfg(unix)]
    confine(&mut version);
    let found = capture_git(version, timeout, 4096)?;
    Ok(found
        .status
        .success()
        .then(|| parse_version(&String::from_utf8_lossy(&found.stdout)))
        .flatten())
}

/// The major and minor version of the Git the runner uses, read from `git
/// version` in `cwd` (an absolute directory); `None` when it cannot be read.
/// The number is the upstream release a build names: Apple's and Git for
/// Windows' builds say which upstream release they are made from
/// (`2.54.0 (Apple Git-157)`, `2.54.0.windows.1`), and a fix backported to
/// an older release counts for nothing here.
pub fn version(cwd: &Path, timeout: Duration) -> Result<Option<(u32, u32)>, Error> {
    #[cfg(test)]
    if let Some(text) = tests::VERSION.with(|version| version.borrow().clone()) {
        return Ok(parse_version(&text));
    }
    if !cwd.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "requires an absolute working directory",
        )
        .into());
    }
    #[cfg(unix)]
    may_run_alone()?;
    let start = Instant::now();
    let git = git_program(timeout)?;
    version_of(&git, cwd, timeout.saturating_sub(start.elapsed()))
}

/// Callers supply a fixed Git subcommand followed by its arguments. Place user
/// data in operands. Check the exit status before using the output.
///
/// The guards cover the subcommands used so far: plumbing (`rev-parse`,
/// `ls-files`, `show-ref`, `merge-base`, `config`, `read-tree`,
/// `checkout-index`, `symbolic-ref`, `check-ref-format`, `update-ref`),
/// `worktree` (`add` without `-b` or a checkout, `remove`, `list`),
/// `status`, and `diff`, `show` and `log`, which also get `--no-ext-diff` and
/// `--no-textconv`. Formats must not use the `%G` signature placeholders, which
/// run the configured gpg program. `blame`, `grep --textconv` and
/// `cat-file --textconv` are not guarded: they would still run a configured
/// textconv program. Add a guard here before calling them.
///
/// On Unix every operation but those `runs_alone` names may start no child
/// process: one that needs a program, or a Git subcommand, fails. So does a
/// `worktree add -b` or one with a checkout: create the branch with
/// `update-ref` and check out with `read-tree` and `checkout-index`.
pub fn run(
    cwd: &Path,
    args: &[impl AsRef<OsStr>],
    timeout: Duration,
    max_output: usize,
) -> Result<Output, Error> {
    run_from(cwd, &[cwd], args, timeout, max_output)
}

/// As `run`, with the filters configured in each folder of `config_from`
/// disabled. For an operation that reaches into another checkout from `cwd`,
/// such as `worktree remove`, which Windows cannot run from inside the folder
/// it deletes.
pub fn run_from(
    cwd: &Path,
    config_from: &[&Path],
    args: &[impl AsRef<OsStr>],
    timeout: Duration,
    max_output: usize,
) -> Result<Output, Error> {
    #[cfg(test)]
    tests::RAN.with(|ran| {
        ran.borrow_mut().push((
            cwd.to_path_buf(),
            args.iter().map(|a| a.as_ref().to_os_string()).collect(),
        ))
    });
    if !cwd.is_absolute() || config_from.iter().any(|dir| !dir.is_absolute()) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "requires an absolute working directory",
        )
        .into());
    }
    // Even the guard's own config reads run alone.
    #[cfg(unix)]
    may_run_alone()?;
    let start = Instant::now();
    // One Git program for every process of this call: the guard's scans and
    // the operation read the configuration with the same Git.
    let git = git_program(timeout)?;
    let alone = runs_alone(args, &git, timeout.saturating_sub(start.elapsed()))?;
    let mut command = local_command(&git, cwd);
    #[cfg(unix)]
    if alone {
        confine(&mut command);
    }
    if let Some((operation, operands)) = args.split_first() {
        // Worktree checkout and even status/diff can invoke configured filters,
        // and ref and index updates hooks registered in configuration
        // (`hook.<name>.*`, Git 2.54; MCR-204), which `core.hooksPath` does
        // not reach. Inspect only their names, and disable them before
        // running the operation. One registered later still cannot start
        // where Git runs alone.
        let mut filters = BTreeSet::new();
        let mut hooks = BTreeSet::new();
        for dir in config_from {
            let mut config = local_command(&git, dir);
            config.args([
                "config",
                "--name-only",
                "--null",
                "--get-regexp",
                "^(filter|hook)\\.",
            ]);
            #[cfg(unix)]
            confine(&mut config);
            let found = capture_git(config, timeout.saturating_sub(start.elapsed()), 64 * 1024)?;
            match found.status.code() {
                Some(0) => {
                    let names = String::from_utf8(found.stdout).map_err(io::Error::other)?;
                    // Git names a hook by what lies between `hook.` and the
                    // last dot, empty for `hook.command`: `hook.enabled`
                    // then disables it.
                    for key in names.split_terminator('\0') {
                        if let Some((name, _)) = key.rsplit_once('.') {
                            if key.starts_with("hook.") {
                                hooks.insert(name.to_owned());
                            } else {
                                filters.insert(name.to_owned());
                            }
                        }
                    }
                }
                Some(1) if found.stderr.is_empty() => {}
                _ => return Err(io::Error::other("cannot inspect Git filter configuration").into()),
            }
        }
        // Keep keys and values separate. Git's -c syntax splits on the first
        // '=' even when it belongs to a filter driver or hook name.
        let mut settings = Vec::new();
        for filter in &filters {
            for (setting, value) in [
                ("clean", ""),
                ("smudge", ""),
                ("process", ""),
                ("required", "false"),
            ] {
                settings.push((format!("{filter}.{setting}"), value));
            }
        }
        for hook in &hooks {
            settings.push((format!("{hook}.enabled"), "false"));
        }
        if !settings.is_empty() {
            for (index, (key, value)) in settings.iter().enumerate() {
                command.env(format!("GIT_CONFIG_KEY_{index}"), key);
                command.env(format!("GIT_CONFIG_VALUE_{index}"), value);
            }
            command.env("GIT_CONFIG_COUNT", settings.len().to_string());
        }
        if alone {
            command.args(ALONE);
        }
        command.arg(operation);
        let operation = operation.as_ref();
        let shows_diff = ["diff", "show", "log"]
            .iter()
            .any(|name| operation == OsStr::new(name));
        if shows_diff {
            command.args(["--no-ext-diff", "--no-textconv"]);
        }
        if shows_diff || operation == OsStr::new("status") {
            // Gitlinks still show a commit difference. Their worktree contents
            // would require a separate config inspection in each submodule.
            command.arg("--ignore-submodules=dirty");
        }
        command.args(operands);
    }
    let remaining = timeout.saturating_sub(start.elapsed());
    if remaining.is_zero() {
        return Err(timed_out().into());
    }
    #[cfg(test)]
    if let Some(mut hook) = tests::BEFORE_RUN.with(|hook| hook.borrow_mut().take()) {
        hook()
    }
    capture_git(command, remaining, max_output)
}

/// Starts a Git of the runner (`local_command`): the one place every Git
/// process starts, its scans and version reads included. It refuses one
/// whose optional locks are not off (review 18100): an unconfined Git
/// (`worktree remove`, every Git on Windows) must not write the index
/// unasked, as an unforced remove's `git status` would and so fire
/// `post-index-change` for a hook registered after the scan (MCR-204).
/// Checked against the literal setting, not the one `local_command` uses.
fn capture_git(command: Command, timeout: Duration, max_output: usize) -> Result<Output, Error> {
    if !command
        .get_envs()
        .any(|(key, value)| key == "GIT_OPTIONAL_LOCKS" && value == Some(OsStr::new("0")))
    {
        return Err(io::Error::other("refuses to run Git with optional locks on").into());
    }
    capture(command, timeout, max_output)
}

/// Refuses credentials the process limit may not bind. Unix exempts user id
/// 0. Linux also exempts a real user id 0 and the capabilities
/// `CAP_SYS_ADMIN` and `CAP_SYS_RESOURCE`, and capabilities belong to the
/// thread: this reads the spawning thread's own status and refuses any real,
/// effective or saved user id 0 and any permitted, effective or ambient
/// capability. On Linux the child also gets `no_new_privs` (`confine`), so a
/// file capability or set-user-id bit adds none.
#[cfg(unix)]
fn may_run_alone() -> io::Result<()> {
    let refuse = |what: &str| {
        Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("refuses to run with {what}, where it cannot stop Git from starting programs"),
        ))
    };
    // SAFETY: getuid and geteuid have no preconditions.
    if unsafe { libc::getuid() == 0 || libc::geteuid() == 0 } {
        return refuse("user id 0");
    }
    #[cfg(target_os = "linux")]
    {
        // Run on the thread that spawns Git.
        let status = std::fs::read_to_string("/proc/thread-self/status")?;
        if privileged(&status) != Some(false) {
            return refuse("user id 0 or a Linux capability");
        }
    }
    Ok(())
}

/// Whether a Linux `/proc/.../status` shows a real, effective or saved user
/// id 0, or any permitted, effective or ambient capability. None when the
/// text does not say.
#[cfg(any(target_os = "linux", test))]
fn privileged(status: &str) -> Option<bool> {
    let field = |name: &str| status.lines().find_map(|line| line.strip_prefix(name));
    let ids = field("Uid:")?
        .split_whitespace()
        .take(3)
        .map(|id| id.parse::<u32>().ok())
        .collect::<Option<Vec<_>>>()?;
    if ids.len() != 3 {
        return None;
    }
    let mut capabilities = 0;
    for name in ["CapPrm:", "CapEff:", "CapAmb:"] {
        capabilities |= u64::from_str_radix(field(name)?.trim(), 16).ok()?;
    }
    Some(ids.contains(&0) || capabilities != 0)
}

/// The child may start no other process: with no process allowed for the
/// user, every fork, posix_spawn and (on Linux) thread of the child fails,
/// also after it has run Git. Exempt credentials are refused in
/// `may_run_alone`.
#[cfg(unix)]
fn confine(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    // SAFETY: prctl and setrlimit are async-signal-safe and touch only this
    // child.
    unsafe {
        command.pre_exec(|| {
            // No file capability or set-user-id bit takes effect at exec.
            #[cfg(target_os = "linux")]
            if libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0 {
                return Err(io::Error::last_os_error());
            }
            let none = libc::rlimit {
                rlim_cur: 0,
                rlim_max: 0,
            };
            if libc::setrlimit(libc::RLIMIT_NPROC, &none) != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

/// The Git program the runner starts.
#[cfg(not(target_os = "macos"))]
fn git_program(_timeout: Duration) -> io::Result<PathBuf> {
    Ok(if cfg!(unix) && Path::new("/usr/bin/git").is_file() {
        "/usr/bin/git"
    } else if cfg!(windows) {
        "git.exe"
    } else {
        "git"
    }
    .into())
}

/// Apple's `/usr/bin/git`, the stub of the developer tools.
#[cfg(target_os = "macos")]
const STUB: &str = "/usr/bin/git";

/// The Git program the runner starts. On macOS `/usr/bin/git` is a stub that
/// finds the real Git through xcrun, and with Xcode selected and git missing
/// from xcrun's per-user cache it starts `xcodebuild` to look it up: a start
/// the process limit refuses, so a confined stub exits 71 (MCR-194 c17662).
/// The cache can go cold at any time (first use, an Xcode update,
/// `xcode-select`, a cleared temporary folder, `xcrun_nocache`), so every
/// call looks the real Git up again, unconfined, through `/usr/bin/xcrun
/// --find git`, and starts it directly for every process of the call. That
/// costs about 6 ms with a warm cache and, when cold, the stub's own lookup
/// (about 1.6 s), which the stub would otherwise repeat for the scan and the
/// operation. The lookup is a fixed system program run in `/`, with the
/// runner's cleaned environment and the call's deadline; it reads no
/// repository and no Git configuration. A Git that cannot be found refuses
/// the call with a fixed message: nothing runs, alone or not.
#[cfg(target_os = "macos")]
fn git_program(timeout: Duration) -> io::Result<PathBuf> {
    use std::os::unix::process::CommandExt;
    if !Path::new(STUB).is_file() {
        return Ok("git".into());
    }
    let cannot = || {
        io::Error::other("cannot find the Git of the developer tools (xcrun --find git failed)")
    };
    let mut find = Command::new("/usr/bin/xcrun");
    strip_git_env(&mut find);
    #[cfg(test)]
    tests::TEST_ENV.with(|vars| {
        for (name, value) in vars.borrow().iter() {
            find.env(name, value);
        }
    });
    find.args(["--find", "git"]).current_dir("/").process_group(0);
    let found = match capture(find, timeout, 4096) {
        Ok(found) => found,
        Err(Error::Other(error)) if error.kind() == io::ErrorKind::TimedOut => {
            return Err(timed_out())
        }
        Err(_) => return Err(cannot()),
    };
    let path = String::from_utf8(found.stdout).map_err(|_| cannot())?;
    let path = Path::new(path.strip_suffix('\n').ok_or_else(cannot)?);
    if !found.status.success()
        || path.as_os_str().is_empty()
        || path.to_string_lossy().contains('\n')
        || !path.is_absolute()
        || path == Path::new(STUB)
        || !path.is_file()
    {
        return Err(cannot());
    }
    Ok(path.to_path_buf())
}

/// Major and minor version from `git version` output, such as `git version
/// 2.54.0 (Apple Git-157)` or `git version 2.54.0.windows.1`.
pub(crate) fn parse_version(text: &str) -> Option<(u32, u32)> {
    let mut parts = text.trim().strip_prefix("git version ")?.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    Some((major, minor))
}

fn local_command(executable: &Path, cwd: &Path) -> Command {
    let no_hooks = if cfg!(windows) {
        "core.hooksPath=NUL"
    } else {
        "core.hooksPath=/dev/null"
    };
    let mut command = Command::new(executable);
    // Inherited Git variables can redirect an operation away from its working directory,
    // add configuration, or send traces to a file.
    strip_git_env(&mut command);
    command
        .args([
            "--no-pager",
            "-c",
            no_hooks,
            "-c",
            "core.fsmonitor=false",
            "-c",
            "credential.helper=",
            "-c",
            "diff.external=",
            "-c",
            "status.submoduleSummary=false",
            "-c",
            "submodule.recurse=false",
            // A signed commit in log or show would run the configured gpg program.
            "-c",
            "log.showSignature=false",
        ])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_NO_LAZY_FETCH", "1")
        // Load-bearing for MCR-204: an unforced `worktree remove` runs
        // unconfined and starts `git status`, which with optional locks on
        // refreshes and writes the index and so fires `post-index-change`.
        // Every Git start checks it (`capture_git`).
        .env(OPTIONAL_LOCKS.0, OPTIONAL_LOCKS.1)
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .current_dir(cwd);
    // Last, so a test can also replace a setting above.
    #[cfg(test)]
    tests::TEST_ENV.with(|vars| {
        for (name, value) in vars.borrow().iter() {
            command.env(name, value);
        }
    });
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn strip_git_env(command: &mut Command) {
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("GIT_")
        {
            command.env_remove(key);
        }
    }
}

fn capture(mut command: Command, timeout: Duration, max_output: usize) -> Result<Output, Error> {
    let start = Instant::now();
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    // Drain both pipes concurrently. Each reader keeps at most max_output + 1 bytes.
    let stdout = read_pipe(child.stdout.take().unwrap(), max_output);
    let stderr = read_pipe(child.stderr.take().unwrap(), max_output);
    let result = (|| {
        let (mut stdout, mut stderr) = (Some(stdout), Some(stderr));
        let (mut out, mut err) = (Vec::new(), Vec::new());
        while stdout.is_some() || stderr.is_some() {
            if stdout.as_ref().is_some_and(thread::JoinHandle::is_finished) {
                out = stdout
                    .take()
                    .unwrap()
                    .join()
                    .map_err(|_| io::Error::other("stdout reader failed"))??;
            }
            if stderr.as_ref().is_some_and(thread::JoinHandle::is_finished) {
                err = stderr
                    .take()
                    .unwrap()
                    .join()
                    .map_err(|_| io::Error::other("stderr reader failed"))??;
            }
            if stdout.is_some() || stderr.is_some() {
                pause(start, timeout)?;
            }
        }
        loop {
            if let Some(status) = child.try_wait()? {
                return Ok(Output {
                    status,
                    stdout: out,
                    stderr: err,
                });
            }
            pause(start, timeout)?;
        }
    })();
    if result.is_err() {
        stop(&mut child);
    }
    result
}

fn read_pipe(
    pipe: impl Read + Send + 'static,
    limit: usize,
) -> thread::JoinHandle<Result<Vec<u8>, Error>> {
    thread::spawn(move || {
        let mut bytes = Vec::new();
        pipe.take((limit as u64).saturating_add(1))
            .read_to_end(&mut bytes)?;
        if bytes.len() > limit {
            return Err(Error::OutputLimit { limit });
        }
        Ok(bytes)
    })
}

fn pause(start: Instant, timeout: Duration) -> io::Result<()> {
    let remaining = timeout.saturating_sub(start.elapsed());
    if remaining.is_zero() {
        return Err(timed_out());
    }
    thread::sleep(remaining.min(Duration::from_millis(5)));
    Ok(())
}

fn timed_out() -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, "command timed out")
}

fn stop(child: &mut Child) {
    #[cfg(unix)]
    // Git can run child processes that inherit the output pipes.
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
pub mod tests {
    use super::*;

    thread_local! {
        /// The folder and arguments of each run on this thread.
        pub static RAN: std::cell::RefCell<Vec<(std::path::PathBuf, Vec<std::ffi::OsString>)>> = const { std::cell::RefCell::new(Vec::new()) };
    }

    thread_local! {
        /// Runs once, after the guards read the configuration and before Git
        /// runs the operation.
        pub static BEFORE_RUN: std::cell::RefCell<Option<Box<dyn FnMut()>>> = const { std::cell::RefCell::new(None) };
        /// Variables for the runner's Git (and, on macOS, its lookup) on this
        /// thread: `GIT_CONFIG_SYSTEM` and `GIT_CONFIG_GLOBAL`, so a test does
        /// not read the person's own files, or xcrun's.
        pub static TEST_ENV: std::cell::RefCell<Vec<(&'static str, std::path::PathBuf)>> = const { std::cell::RefCell::new(Vec::new()) };
        /// `git version` output that `version` reads instead of asking Git.
        pub static VERSION: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
    }

    const TIMEOUT: Duration = Duration::from_secs(5);

    /// Git as a person would run it, outside the runner, without the
    /// person's own global or system configuration.
    pub fn raw(cwd: &Path, args: &[&str]) -> Output {
        let mut command = Command::new("git");
        strip_git_env(&mut command);
        command
            .current_dir(cwd)
            .env(
                "GIT_CONFIG_GLOBAL",
                if cfg!(windows) { "NUL" } else { "/dev/null" },
            )
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .args(args)
            .output()
            .unwrap()
    }

    /// Git as a person would run it with `system` as the system configuration.
    fn raw_system(cwd: &Path, system: &Path, args: &[&str]) -> Output {
        let mut command = Command::new("git");
        strip_git_env(&mut command);
        command
            .current_dir(cwd)
            .env(
                "GIT_CONFIG_GLOBAL",
                if cfg!(windows) { "NUL" } else { "/dev/null" },
            )
            .env("GIT_CONFIG_SYSTEM", system)
            .args(args)
            .output()
            .unwrap()
    }

    /// Git as a person would run it with `system` and `global` as its
    /// configuration files, and none of this process's `GIT_*` variables
    /// (`GIT_DIR`, `GIT_CONFIG_PARAMETERS` and the like), so it stays in
    /// `cwd`'s repository and its fixture's settings (review 18097).
    pub fn raw_with(cwd: &Path, system: &Path, global: &Path, args: &[&str]) -> Output {
        let mut command = Command::new("git");
        strip_git_env(&mut command);
        command
            .current_dir(cwd)
            .env("GIT_CONFIG_GLOBAL", global)
            .env("GIT_CONFIG_SYSTEM", system)
            .args(args)
            .output()
            .unwrap()
    }

    fn ok(output: Output) -> String {
        assert!(output.status.success(), "{output:?}");
        String::from_utf8(output.stdout).unwrap()
    }

    fn committed(repo: &Path, files: &[(&str, &str)]) {
        ok(run(repo, &["init", "-q"], TIMEOUT, 4096).unwrap());
        for (name, text) in files {
            std::fs::write(repo.join(name), text).unwrap();
            ok(run(repo, &["add", "--", name], TIMEOUT, 4096).unwrap());
        }
        ok(raw(
            repo,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgSign=false",
                "commit",
                "-qm",
                "fixture",
            ],
        ));
    }

    /// The runner's Git on this thread reads `system` as its system
    /// configuration and `global` as its global one, until the guard drops.
    pub fn config_files(system: &Path, global: &Path) -> TestEnv {
        test_env(vec![
            ("GIT_CONFIG_SYSTEM", system.to_path_buf()),
            ("GIT_CONFIG_GLOBAL", global.to_path_buf()),
        ])
    }

    /// These variables for the runner on this thread, until the guard drops.
    pub fn test_env(vars: Vec<(&'static str, std::path::PathBuf)>) -> TestEnv {
        TEST_ENV.with(|env| *env.borrow_mut() = vars);
        TestEnv
    }

    pub struct TestEnv;

    impl Drop for TestEnv {
        fn drop(&mut self) {
            TEST_ENV.with(|env| env.borrow_mut().clear());
        }
    }

    /// MCR-194 c17662: with Xcode selected and `git` missing from xcrun's
    /// per-user cache, Apple's `/usr/bin/git` starts `xcodebuild` to find
    /// the real Git, which the process limit refuses: a confined stub exits
    /// 71 and every call failed at its filter scan. Each case starts from a
    /// new, empty cache file, the second with the cache off as well; the
    /// confined calls and an unconfined one must work. On a Mac with only the
    /// Command Line Tools the stub needs no `xcodebuild`, and this passes
    /// without the lookup too.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_cold_xcrun_cache_does_not_stop_the_runner() {
        // A cold lookup runs xcodebuild, about 1.6 s.
        const SLOW: Duration = Duration::from_secs(30);
        for nocache in [false, true] {
            let fixture = tempfile::tempdir().unwrap();
            let db = fixture.path().join("xcrun_db");
            std::fs::write(&db, "").unwrap();
            let mut vars = vec![("xcrun_db", db)];
            if nocache {
                vars.push(("xcrun_nocache", "1".into()));
            }
            let _env = test_env(vars);
            let repo = fixture.path().join("repo");
            std::fs::create_dir(&repo).unwrap();
            let git = |args: &[&str]| run(&repo, args, SLOW, 4096).unwrap();
            ok(git(&["init", "-q"]));
            assert_eq!(ok(git(&["rev-parse", "--git-dir"])), ".git\n", "{nocache}");
            assert_eq!(ok(git(&["status", "--porcelain"])), "", "{nocache}");
            assert!(
                ok(git(&["worktree", "list", "--porcelain"])).starts_with("worktree "),
                "{nocache}"
            );
        }
    }

    /// A real Git that cannot be found refuses the call with a fixed message,
    /// the operation's included: nothing runs, neither alone nor unconfined.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_git_xcrun_cannot_find_refuses_the_call() {
        let fixture = tempfile::tempdir().unwrap();
        let _env = test_env(vec![("DEVELOPER_DIR", fixture.path().join("missing"))]);
        for args in [&["init", "-q"][..], &["worktree", "list"][..]] {
            let error = run(fixture.path(), args, TIMEOUT, 4096).unwrap_err();
            assert_eq!(
                error.to_string(),
                "Git: cannot find the Git of the developer tools (xcrun --find git failed)",
                "{args:?}"
            );
        }
        assert!(!fixture.path().join(".git").exists());
    }

    /// A filter program that records its own start with shell builtins only,
    /// so no second program stands between its start and the record. Git
    /// runs it by this relative path from the top of the checkout. Returns
    /// the record's path.
    fn probe(repo: &Path) -> std::path::PathBuf {
        std::fs::write(
            repo.join(".git/probe"),
            "#!/bin/sh\necho entered >> .git/probe-ran\nexit 1\n",
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(
                repo.join(".git/probe"),
                std::fs::Permissions::from_mode(0o700),
            )
            .unwrap();
        }
        repo.join(".git/probe-ran")
    }

    /// MCR-194: Git for Windows keeps `core.autocrlf=true` in its system
    /// configuration, which the runner used to switch off
    /// (`GIT_CONFIG_NOSYSTEM`), so a clean CRLF checkout read as modified.
    #[test]
    fn a_crlf_checkout_reads_clean_under_a_system_autocrlf() {
        let fixture = tempfile::tempdir().unwrap();
        let dir = fixture.path();
        let system = dir.join("system.gitconfig");
        std::fs::write(&system, "[core]\n\tautocrlf = true\n").unwrap();
        let empty = dir.join("empty.gitconfig");
        std::fs::write(&empty, "").unwrap();
        let repo = dir.join("repo");
        std::fs::create_dir(&repo).unwrap();
        let _files = config_files(&system, &empty);
        committed(&repo, &[("a.txt", "one\ntwo\n")]);
        // What a checkout under core.autocrlf=true writes.
        std::fs::write(repo.join("a.txt"), "one\r\ntwo\r\n").unwrap();
        let git = |args: &[&str]| run(&repo, args, TIMEOUT, 4096).unwrap();
        // Read-tree drops the index's file sizes, so Git compares contents.
        let status = || {
            ok(git(&["read-tree", "HEAD"]));
            ok(git(&["status", "--porcelain"]))
        };
        assert_eq!(ok(git(&["config", "--get", "core.autocrlf"])), "true\n");
        assert_eq!(status(), "");
        assert_eq!(ok(git(&["diff", "--numstat", "HEAD"])), "");
        // A later scope decides, as for Git itself.
        ok(git(&["config", "--local", "core.autocrlf", "false"]));
        assert_eq!(status(), " M a.txt\n");
        ok(git(&["config", "--local", "--unset", "core.autocrlf"]));
        assert_eq!(status(), "");
        // Without the system setting the clean checkout reads as modified.
        let _files = config_files(&empty, &empty);
        assert_eq!(status(), " M a.txt\n");
    }

    /// The system configuration is read in full, so the name scan must see a
    /// filter it names: such a filter does not run through the runner, where
    /// plain Git runs it. On Unix the operation runs alone, so neither does
    /// one written there after the guard looked; on Windows that is the race
    /// of MCR-191.
    #[test]
    fn a_filter_named_only_in_the_system_file_does_not_run() {
        let fixture = tempfile::tempdir().unwrap();
        let dir = fixture.path();
        let system = dir.join("system.gitconfig");
        let empty = dir.join("empty.gitconfig");
        std::fs::write(&empty, "").unwrap();
        std::fs::write(&system, "").unwrap();
        let repo = dir.join("repo");
        std::fs::create_dir(&repo).unwrap();
        let files = config_files(&empty, &empty);
        committed(
            &repo,
            &[
                (".gitattributes", "file filter=sys\n"),
                ("file", "original\n"),
            ],
        );
        drop(files);
        let marker = probe(&repo);
        let driver = "[filter \"sys\"]\n\tclean = .git/probe\n";
        let _files = config_files(&system, &empty);
        let cases: &[bool] = if cfg!(unix) { &[false, true] } else { &[false] };
        for &late in cases {
            std::fs::write(&system, if late { "" } else { driver }).unwrap();
            ok(run(&repo, &["read-tree", "HEAD"], TIMEOUT, 4096).unwrap());
            std::fs::write(repo.join("file"), "changed\n").unwrap();
            if late {
                let system = system.clone();
                BEFORE_RUN.with(|slot| {
                    *slot.borrow_mut() =
                        Some(Box::new(move || std::fs::write(&system, driver).unwrap()))
                });
            }
            let output = run(&repo, &["status", "--porcelain"], TIMEOUT, 4096).unwrap();
            assert!(BEFORE_RUN.with(|slot| slot.borrow().is_none()));
            assert!(
                !marker.exists(),
                "late {late}: the system filter ran: {output:?}"
            );
            assert_eq!(ok(output), " M file\n", "late {late}");
            // Plain Git with the same system file runs it.
            ok(raw(&repo, &["read-tree", "HEAD"]));
            std::fs::write(repo.join("file"), "changed\n").unwrap();
            let _ = raw_system(&repo, &system, &["status", "--porcelain"]);
            assert!(
                marker.exists(),
                "late {late}: plain Git should run the filter"
            );
            std::fs::remove_file(&marker).unwrap();
        }
    }

    /// The runner's Git starts no program on Unix, whatever the configuration
    /// says: here a shell alias. The same alias runs under a plain Git.
    /// `worktree remove` still runs Git's own `git status`; `worktree add -b`
    /// runs alone from Git 2.44, so its `git branch` cannot start.
    #[cfg(unix)]
    #[test]
    fn the_runners_git_starts_no_program_except_to_remove_a_worktree() {
        let fixture = tempfile::tempdir().unwrap();
        let repo = fixture.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        committed(&repo, &[("a.txt", "one\n")]);
        let ran = |repo: &Path| raw(repo, &["config", "--get", "mcr.ran"]).status.success();
        ok(raw(
            &repo,
            &[
                "config",
                "--local",
                "alias.probe",
                "!git config --local mcr.ran yes",
            ],
        ));
        ok(raw(&repo, &["probe"]));
        assert!(ran(&repo), "the alias should run under a plain Git");
        ok(raw(&repo, &["config", "--local", "--unset", "mcr.ran"]));
        let output = run(&repo, &["probe"], TIMEOUT, 4096).unwrap();
        assert!(!output.status.success(), "{output:?}");
        assert!(!ran(&repo), "the alias ran under the runner");
        let tree = fixture.path().join("tree");
        let tree = tree.to_str().unwrap();
        let version = parse_version(&ok(run(&repo, &["version"], TIMEOUT, 4096).unwrap()));
        let branched = run(
            &repo,
            &["worktree", "add", "--no-checkout", "-b", "side", "--", tree],
            TIMEOUT,
            4096,
        )
        .unwrap();
        if version.is_none_or(|v| v >= (2, 44)) {
            assert!(!branched.status.success(), "{branched:?}");
            assert!(!Path::new(tree).exists());
            assert!(!raw(&repo, &["rev-parse", "--verify", "--quiet", "side"]).status.success());
            ok(run(&repo, &["worktree", "add", "--no-checkout", "--detach", "--", tree], TIMEOUT, 4096).unwrap());
        } else {
            ok(branched);
        }
        // `worktree remove` runs `git status`.
        ok(run(&repo, &["worktree", "remove", "--force", "--", tree], TIMEOUT, 4096).unwrap());
    }

    /// Settles a parsed `git version` line for Git's own formats.
    /// Review 18100 P3: no Git starts, not even the guard's scan, while its
    /// optional locks are not off. `GIT_TRACE2_EVENT` shows which Git
    /// processes started; the control shows the scan is one of them.
    #[test]
    fn no_git_starts_with_optional_locks_on() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().canonicalize().unwrap();
        committed(&repo, &[("file", "text")]);
        let trace = repo.join("trace");
        {
            let _env = test_env(vec![("GIT_OPTIONAL_LOCKS", "1".into()), ("GIT_TRACE2_EVENT", trace.clone())]);
            for args in [&["rev-parse", "HEAD"][..], &["worktree", "remove", "--", "elsewhere"]] {
                let error = run(&repo, args, TIMEOUT, 4096).unwrap_err().to_string();
                assert!(error.contains("refuses to run Git with optional locks on"), "{args:?}: {error}");
            }
            let error = version(&repo, TIMEOUT).unwrap_err().to_string();
            assert!(error.contains("optional locks"), "{error}");
            assert!(!trace.exists(), "a Git started: {}", std::fs::read_to_string(&trace).unwrap());
        }
        let _env = test_env(vec![("GIT_TRACE2_EVENT", trace.clone())]);
        ok(run(&repo, &["rev-parse", "HEAD"], TIMEOUT, 4096).unwrap());
        let events = std::fs::read_to_string(&trace).unwrap();
        assert!(events.contains("\"event\":\"cmd_name\",") && events.contains("\"name\":\"config\""), "{events}");
    }

    #[test]
    fn git_versions_parse() {
        for (text, version) in [
            ("git version 2.54.0 (Apple Git-157)\n", Some((2, 54))),
            ("git version 2.54.0.windows.1\n", Some((2, 54))),
            ("git version 2.39.5\n", Some((2, 39))),
            ("git version 2.43.0.vfs.0.0\n", Some((2, 43))),
            ("git version 3.0.0\n", Some((3, 0))),
            ("git versions 2.54.0\n", None),
            ("git version two\n", None),
            ("", None),
        ] {
            assert_eq!(parse_version(text), version, "{text:?}");
        }
    }

    /// MCR-204 (Unix): a hook registered in configuration after the guard
    /// read it, on every event, starts at no step of a managed worktree: the
    /// steps that write a ref or the index run alone. A reference transaction
    /// whose hook cannot start is refused; an index write goes on without it.
    /// `worktree remove` runs unconfined, and its `git status` would write a
    /// stat-changed index and fire `post-index-change` with optional locks on:
    /// `GIT_OPTIONAL_LOCKS=0` keeps it from writing (review 18097).
    #[cfg(unix)]
    #[test]
    fn a_hook_registered_after_the_guard_looked_does_not_run() {
        use crate::worktrees::tests::{config_hooks, hook_config};
        let fixture = tempfile::tempdir().unwrap();
        let empty = fixture.path().join("empty.gitconfig");
        std::fs::write(&empty, "").unwrap();
        let _files = config_files(&empty, &empty);
        let repo = fixture.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        committed(&repo, &[("file", "original\n")]);
        let marker = fixture.path().join("hook-ran");
        let head = ok(raw(&repo, &["rev-parse", "HEAD"])).trim().to_owned();
        let path = |name: &str| fixture.path().join(name).to_str().unwrap().to_owned();
        ok(raw(&repo, &["update-ref", "refs/heads/existing", &head]));
        ok(raw(&repo, &["worktree", "add", "--", &path("checked"), "existing"]));
        ok(raw(&repo, &["worktree", "add", "--detach", "--", &path("removed"), &head]));
        let checked = fixture.path().join("checked");
        let config = repo.join(".git/config");
        let original = std::fs::read_to_string(&config).unwrap();
        let late = hook_config(&marker);
        // Folder, operation, whether it succeeds, and what must hold after.
        type Step<'a> = (&'a Path, Vec<String>, bool, Box<dyn Fn() -> bool + 'a>);
        let strings = |args: &[&str]| args.iter().map(|a| a.to_string()).collect::<Vec<_>>();
        let steps: Vec<Step> = vec![
            (&repo, strings(&["update-ref", "-m", "branch: Created", "refs/heads/new", &head, ""]), false,
                Box::new(|| !raw(&repo, &["rev-parse", "--verify", "--quiet", "new"]).status.success())),
            (&repo, strings(&["worktree", "add", "--no-checkout", "--", &path("added"), "existing2"]), false,
                Box::new(|| !fixture.path().join("added").exists())),
            (&repo, strings(&["worktree", "add", "--no-checkout", "--detach", "--", &path("scratch"), &head]), false,
                Box::new(|| !fixture.path().join("scratch").exists() && !repo.join(".git/worktrees/scratch").exists())),
            (&checked, strings(&["read-tree", "HEAD"]), true, Box::new(|| true)),
            (&checked, strings(&["checkout-index", "--all", "--index"]), true,
                Box::new(|| std::fs::read(checked.join("file")).unwrap() == b"original\n")),
            (&repo, strings(&["worktree", "remove", "--", &path("removed")]), true,
                Box::new(|| !fixture.path().join("removed").exists())),
        ];
        ok(raw(&repo, &["update-ref", "refs/heads/existing2", &head]));
        for (cwd, args, succeeds, holds) in &steps {
            std::fs::write(&config, &original).unwrap();
            let _ = std::fs::remove_file(checked.join("file"));
            if args[0] == "read-tree" {
                std::fs::write(checked.join("file"), "original\n").unwrap();
            }
            if args[0] == "worktree" && args[1] == "remove" {
                // A stat change that `git status` would write back to the
                // index with optional locks on, firing `post-index-change`.
                std::fs::File::options()
                    .write(true)
                    .open(fixture.path().join("removed/file"))
                    .unwrap()
                    .set_modified(std::time::SystemTime::now() + Duration::from_secs(60))
                    .unwrap();
            }
            let (config, late) = (config.clone(), late.clone());
            BEFORE_RUN.with(|slot| {
                *slot.borrow_mut() = Some(Box::new(move || {
                    let mut text = std::fs::read_to_string(&config).unwrap();
                    text.push_str(&late);
                    std::fs::write(&config, text).unwrap();
                }))
            });
            let output = run(cwd, args, TIMEOUT, 64 * 1024).unwrap();
            assert!(BEFORE_RUN.with(|slot| slot.borrow().is_none()), "{args:?}");
            assert!(!marker.exists(), "{args:?} started the late hook: {output:?}");
            // An older Git has no hook to refuse the transaction.
            if config_hooks(&repo) {
                assert_eq!(output.status.success(), *succeeds, "{args:?}: {output:?}");
                assert!(holds(), "{args:?}: {output:?}");
            }
        }
        if config_hooks(&repo) {
            // The same registration runs under a plain Git.
            ok(raw(&repo, &["update-ref", "refs/heads/control", &head]));
            assert!(marker.exists(), "a plain Git should run the hook");
        }
    }

    /// MCR-194 P1 (Unix): on the operations that run alone, a driver
    /// configured after the guard read the configuration, and one named by an
    /// attribute the guard never saw, does not run. The probe records its own
    /// start with shell builtins only, so no second program stands between
    /// its start and the record.
    #[cfg(unix)]
    #[test]
    fn a_filter_driver_written_after_the_guard_looked_does_not_run() {
        let fixture = tempfile::tempdir().unwrap();
        let cwd = &fixture.path().join("repo");
        std::fs::create_dir(cwd).unwrap();
        committed(
            cwd,
            &[
                (".gitattributes", "file filter=late\n"),
                ("file", "original\n"),
            ],
        );
        let marker = probe(cwd);
        type Late = (
            &'static [&'static str],
            &'static [(&'static str, &'static str)],
            bool,
        );
        // Operation, settings written late, whether `info/attributes` names
        // the driver, and what the operation itself must answer.
        let cases: [(Late, Option<&str>); 4] = [
            (
                (
                    &["status", "--porcelain"],
                    &[("filter.late.clean", ".git/probe")],
                    false,
                ),
                Some(" M file\n"),
            ),
            (
                (
                    &["diff", "--numstat", "HEAD"],
                    &[
                        ("filter.late.clean", ".git/probe"),
                        ("filter.late.required", "true"),
                    ],
                    false,
                ),
                // A required filter that cannot start fails the operation.
                None,
            ),
            (
                (
                    &["status", "--porcelain"],
                    &[("filter.later.process", ".git/probe")],
                    true,
                ),
                Some(" M file\n"),
            ),
            (
                (
                    &["diff", "--numstat", "HEAD"],
                    &[("filter.later.clean", ".git/probe")],
                    true,
                ),
                Some("1\t1\tfile\n"),
            ),
        ];
        for ((args, settings, attributes), expected) in cases {
            // Read-tree drops the index's file sizes, so Git reads the file.
            ok(run(cwd, &["read-tree", "HEAD"], TIMEOUT, 4096).unwrap());
            std::fs::write(cwd.join("file"), "changed\n").unwrap();
            let late = cwd.clone();
            BEFORE_RUN.with(|slot| {
                *slot.borrow_mut() = Some(Box::new(move || {
                    for (key, value) in settings {
                        ok(raw(&late, &["config", "--local", key, value]));
                    }
                    if attributes {
                        std::fs::write(late.join(".git/info/attributes"), "* filter=later\n")
                            .unwrap();
                    }
                }))
            });
            let output = run(cwd, args, TIMEOUT, 64 * 1024).unwrap();
            assert!(
                BEFORE_RUN.with(|slot| slot.borrow().is_none()),
                "the hook did not run"
            );
            assert!(
                !marker.exists(),
                "{args:?} started the late driver: {output:?}"
            );
            match expected {
                Some(stdout) => {
                    assert!(output.status.success(), "{args:?}: {output:?}");
                    assert_eq!(String::from_utf8_lossy(&output.stdout), stdout, "{args:?}");
                }
                None => {
                    assert!(!output.status.success(), "{args:?}: {output:?}");
                    assert!(output.stdout.is_empty(), "{args:?}: {output:?}");
                }
            }
            // The same configuration starts the driver under a plain Git.
            ok(raw(cwd, &["read-tree", "HEAD"]));
            std::fs::write(cwd.join("file"), "changed\n").unwrap();
            let _ = raw(cwd, args);
            assert!(
                marker.exists(),
                "{args:?} should start the driver without the runner"
            );
            std::fs::remove_file(&marker).unwrap();
            for section in ["filter.late", "filter.later"] {
                let _ = raw(cwd, &["config", "--local", "--remove-section", section]);
            }
            let _ = std::fs::remove_file(cwd.join(".git/info/attributes"));
        }
    }

    /// Linux counts threads against the process limit. Git preloads the index
    /// with threads from 1,000 entries; on Unix the runner keeps it to one
    /// thread.
    #[cfg(unix)]
    #[test]
    fn a_repository_with_many_index_entries_reads_clean_alone() {
        // 1,500 files: a loaded machine can take longer than `TIMEOUT`; a
        // refused thread or process still fails at once.
        const SLOW: Duration = Duration::from_secs(30);
        let fixture = tempfile::tempdir().unwrap();
        let repo = fixture.path();
        ok(run(repo, &["init", "-q"], TIMEOUT, 4096).unwrap());
        // A system core.autocrlf=true would warn once per file while
        // staging, past the output cap.
        ok(run(
            repo,
            &["config", "--local", "core.autocrlf", "false"],
            TIMEOUT,
            4096,
        )
        .unwrap());
        for dir in 0..30 {
            let dir = repo.join(format!("d{dir:02}"));
            std::fs::create_dir(&dir).unwrap();
            for file in 0..50 {
                std::fs::write(dir.join(format!("f{file:02}")), format!("{file}\n")).unwrap();
            }
        }
        ok(run(repo, &["add", "--", "."], SLOW, 4096).unwrap());
        ok(raw(
            repo,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgSign=false",
                "commit",
                "-qm",
                "many",
            ],
        ));
        let git = |args: &[&str]| run(repo, args, SLOW, 1 << 20).unwrap();
        assert_eq!(
            ok(git(&["ls-files", "-z"])).split_terminator('\0').count(),
            1500
        );
        ok(git(&["config", "--local", "core.preloadIndex", "true"]));
        ok(git(&["config", "--local", "index.threads", "true"]));
        assert_eq!(
            ok(git(&["config", "--get", "core.preloadIndex"])),
            "false\n"
        );
        assert_eq!(ok(git(&["config", "--get", "index.threads"])), "1\n");
        // Read-tree drops the file sizes: every entry is looked at again.
        ok(git(&["read-tree", "HEAD"]));
        assert_eq!(ok(git(&["status", "--porcelain"])), "");
        assert_eq!(ok(git(&["diff", "--numstat", "HEAD"])), "");
    }

    #[test]
    fn privileged_linux_credentials_are_found() {
        let status = |uid: &str, prm: &str, eff: &str, amb: &str| {
            format!(
                "Name:\tx\nUid:\t{uid}\nGid:\t1000\t1000\t1000\t1000\n\
                 CapInh:\t0000000000000000\nCapPrm:\t{prm}\nCapEff:\t{eff}\n\
                 CapBnd:\t000001ffffffffff\nCapAmb:\t{amb}\n"
            )
        };
        let user = "1000\t1000\t1000\t1000";
        let none = "0000000000000000";
        assert_eq!(privileged(&status(user, none, none, none)), Some(false));
        // A user id 0 in the real, effective or saved place.
        for uid in [
            "0\t1000\t1000\t1000",
            "1000\t0\t1000\t1000",
            "1000\t1000\t0\t1000",
        ] {
            assert_eq!(
                privileged(&status(uid, none, none, none)),
                Some(true),
                "{uid}"
            );
        }
        // Any capability, also one that is only permitted, and not only the
        // two the limit exempts: CAP_NET_BIND_SERVICE (10).
        let one = "0000000000000400";
        assert_eq!(privileged(&status(user, one, none, none)), Some(true));
        assert_eq!(privileged(&status(user, none, one, none)), Some(true));
        assert_eq!(privileged(&status(user, none, none, one)), Some(true));
        assert_eq!(
            privileged(&status(user, "000001ffffffffff", none, none)),
            Some(true)
        );
        // Text that does not say refuses.
        assert_eq!(privileged(&status("1000\t1000", none, none, none)), None);
        assert_eq!(privileged(&status(user, "zz", none, none)), None);
        assert_eq!(
            privileged("Name:\tx\nUid:\t1000\t1000\t1000\t1000\nCapPrm:\t0\nCapEff:\t0\n"),
            None
        );
    }

    #[test]
    fn runs_git_in_the_given_folder_with_literal_operands() {
        let repo = tempfile::tempdir().unwrap();
        let output = run(repo.path(), &["init", "-q"], TIMEOUT, 4096).unwrap();
        assert!(output.status.success(), "{output:?}");
        let nested = repo.path().join("a folder & more");
        std::fs::create_dir(&nested).unwrap();
        std::fs::write(nested.join("a file & more"), b"data").unwrap();
        let output = run(&nested, &["add", "--", "a file & more"], TIMEOUT, 4096).unwrap();
        assert!(output.status.success(), "{output:?}");
        let output = run(&nested, &["ls-files", "-z"], TIMEOUT, 4096).unwrap();
        assert!(output.status.success(), "{output:?}");
        assert_eq!(output.stdout, b"a file & more\0");
        let output = run(&nested, &["rev-parse", "--verify", "HEAD"], TIMEOUT, 4096).unwrap();
        assert!(!output.status.success());
        assert!(!output.stderr.is_empty());
    }

    #[test]
    fn refuses_relative_folders() {
        assert!(run(Path::new("."), &["--version"], TIMEOUT, 4096)
            .unwrap_err()
            .to_string()
            .contains("absolute"));
    }

    #[test]
    fn rejects_oversized_output() {
        let cwd = std::env::current_dir().unwrap();
        assert!(matches!(
            run(&cwd, &["--version"], TIMEOUT, 1),
            Err(Error::OutputLimit { limit: 1 })
        ));
        assert!(matches!(
            run(&cwd, &["--mcr-unknown-option"], TIMEOUT, 1),
            Err(Error::OutputLimit { limit: 1 })
        ));
    }

    #[cfg(unix)]
    #[test]
    fn repository_programs_are_disabled() {
        use std::fs;
        use std::os::unix::fs::PermissionsExt;

        let repo = tempfile::tempdir().unwrap();
        let cwd = repo.path();
        let raw = |args: &[&str]| {
            Command::new("git")
                .current_dir(cwd)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .args(args)
                .output()
                .unwrap()
        };
        let setup = |args: &[&str]| {
            let output = raw(args);
            assert!(output.status.success(), "{output:?}");
        };
        setup(&["init", "-q"]);
        fs::write(cwd.join(".gitattributes"), "file filter=a=b diff=probe\n").unwrap();
        fs::write(cwd.join("file"), "original\n").unwrap();
        setup(&["add", "--", ".gitattributes", "file"]);
        setup(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgSign=false",
            "commit",
            "-qm",
            "fixture",
        ]);
        fs::write(cwd.join("file"), "changed content\n").unwrap();

        let marker = cwd.join(".git/probe-ran");
        let probe = cwd.join(".git/probe");
        fs::write(
            &probe,
            format!("#!/bin/sh\ntouch '{}'; exit 1\n", marker.display()),
        )
        .unwrap();
        fs::set_permissions(&probe, fs::Permissions::from_mode(0o700)).unwrap();
        let probe_cmd = probe.to_str().unwrap();
        let hooks = cwd.join(".git/test-hooks");
        fs::create_dir(&hooks).unwrap();
        fs::copy(&probe, hooks.join("post-checkout")).unwrap();
        // A commit with a signature header (no key needed) makes log run gpg.
        let head = raw(&["cat-file", "commit", "HEAD"]).stdout;
        let head = String::from_utf8(head).unwrap();
        let (headers, message) = head.split_once("\n\n").unwrap();
        let signed = format!("{headers}\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n AAAA\n -----END PGP SIGNATURE-----\n\n{message}");
        let mut hash = Command::new("git")
            .current_dir(cwd)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .args(["hash-object", "-t", "commit", "-w", "--stdin"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        std::io::Write::write_all(&mut hash.stdin.take().unwrap(), signed.as_bytes()).unwrap();
        let hash = hash.wait_with_output().unwrap();
        assert!(hash.status.success(), "{hash:?}");
        setup(&["update-ref", "HEAD", String::from_utf8(hash.stdout).unwrap().trim()]);

        for (key, value, args) in [
            (
                "filter.a=b.clean",
                probe_cmd,
                &["diff", "--numstat", "HEAD", "--", "file"][..],
            ),
            (
                "filter.a=b.process",
                probe_cmd,
                &["diff", "--numstat", "HEAD", "--", "file"][..],
            ),
            (
                "diff.probe.textconv",
                probe_cmd,
                &["diff", "HEAD", "--", "file"][..],
            ),
            (
                "diff.external",
                probe_cmd,
                &["diff", "HEAD", "--", "file"][..],
            ),
            ("core.fsmonitor", probe_cmd, &["status", "--porcelain"][..]),
            (
                "core.hooksPath",
                ".git/test-hooks",
                &["checkout", "--", "file"][..],
            ),
            (
                "filter.a=b.smudge",
                probe_cmd,
                &["checkout-index", "--all", "--index"][..],
            ),
            ("gpg.program", probe_cmd, &["log", "-1"][..]),
            ("gpg.program", probe_cmd, &["show", "-s", "HEAD"][..]),
        ] {
            setup(&["config", "--local", key, value]);
            if key == "gpg.program" {
                setup(&["config", "--local", "log.showSignature", "true"]);
            }
            if key.starts_with("filter.") && !key.ends_with(".smudge") {
                setup(&["config", "--local", "filter.a=b.required", "true"]);
            }
            if key.ends_with(".smudge") {
                fs::remove_file(cwd.join("file")).unwrap();
            }
            let baseline = raw(args);
            assert!(
                marker.is_file(),
                "{key} should run without guards: {baseline:?}"
            );
            fs::remove_file(&marker).unwrap();
            if key.ends_with(".smudge") {
                fs::remove_file(cwd.join("file")).unwrap();
            } else {
                fs::write(cwd.join("file"), "changed content\n").unwrap();
            }
            let output = run(cwd, args, TIMEOUT, 4096).unwrap();
            assert!(output.status.success(), "{key}: {output:?}");
            assert!(!marker.exists(), "{key} ran");
            setup(&["config", "--local", "--unset", key]);
            if key == "gpg.program" {
                setup(&["config", "--local", "--unset", "log.showSignature"]);
            }
            if key.starts_with("filter.") && !key.ends_with(".smudge") {
                setup(&["config", "--local", "--unset", "filter.a=b.required"]);
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn status_does_not_run_submodule_summary() {
        use std::fs;

        let fixture = tempfile::tempdir().unwrap();
        let repo = fixture.path().join("repo");
        let module = repo.join("module");
        fs::create_dir_all(&module).unwrap();
        let git = |cwd: &Path, args: &[&str]| {
            let output = run(cwd, args, TIMEOUT, 4096).unwrap();
            assert!(output.status.success(), "{output:?}");
            String::from_utf8(output.stdout).unwrap().trim().to_owned()
        };
        for cwd in [&repo, &module] {
            git(cwd, &["init", "-q"]);
            git(cwd, &["config", "--local", "user.name", "Test"]);
            git(
                cwd,
                &["config", "--local", "user.email", "test@example.invalid"],
            );
            git(cwd, &["config", "--local", "commit.gpgSign", "false"]);
        }
        git(&module, &["commit", "--allow-empty", "-qm", "first"]);
        let commit = git(&module, &["rev-parse", "HEAD"]);
        fs::write(
            repo.join(".gitmodules"),
            "[submodule \"module\"]\n  path = module\n  url = ./module\n",
        )
        .unwrap();
        git(&repo, &["add", "--", ".gitmodules"]);
        git(
            &repo,
            &[
                "update-index",
                "--add",
                "--cacheinfo",
                &format!("160000,{commit},module"),
            ],
        );
        git(&repo, &["commit", "-qm", "add gitlink"]);
        git(
            &module,
            &["commit", "--allow-empty", "-qm", "module changed"],
        );
        git(
            &repo,
            &["config", "--local", "status.submoduleSummary", "true"],
        );
        let raw = Command::new("git")
            .current_dir(&repo)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .args(["status", "--ignore-submodules=dirty"])
            .output()
            .unwrap();
        assert!(raw.status.success());
        assert!(String::from_utf8_lossy(&raw.stdout).contains("* module "));
        let safe = run(&repo, &["status"], TIMEOUT, 4096).unwrap();
        assert!(safe.status.success());
        let status = String::from_utf8_lossy(&safe.stdout);
        assert!(status.contains("module"));
        assert!(!status.contains("* module "));
    }

    #[cfg(unix)]
    #[test]
    fn kills_a_command_on_timeout() {
        use std::os::unix::process::CommandExt;
        let mut command = Command::new("/bin/sleep");
        command.arg("10").process_group(0);
        let start = Instant::now();
        let error = capture(command, Duration::from_millis(30), 4096).unwrap_err();
        assert!(matches!(error, Error::Other(error) if error.kind() == io::ErrorKind::TimedOut));
        assert!(start.elapsed() < Duration::from_secs(5));
    }
}
