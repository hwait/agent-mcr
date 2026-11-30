//! Which coding agents a session could start here (MCR-251 S2, design note
//! in Jira MCR-251 comment 17744 section 3): the welcome card's "On this Mac"
//! line. Asked by the app while the card shows, before the background
//! processes run, never by the service or the runner.
//!
//! The person's login shell runs once as a session's does (`-l -i -c`, from
//! `harness::login_argv`: zsh in place of a shell that is not POSIX, such as
//! fish), from `/`, and prints its PATH after a fresh nonce. Its startup
//! files are where installers add to PATH, so that is the PATH a session
//! sees. Everything after that happens here, without a shell: the first
//! `claude` and `codex` that are executable files on that PATH, then each one's
//! `--version`, from which only a version number is kept. A session's line is
//! `exec <agent> …`: no shell's `exec` runs an alias, and only zsh's runs a
//! shell function (tried on 30 Nov 2026 in scratch shells: zsh 5.9, bash
//! 3.2, sh), so a function counts as found only when the shell is zsh.
//!
//! It reads no project folder: every run starts in `/`, PATH entries that
//! are empty or relative (the working folder) are skipped, and nothing but
//! the programs' file metadata is looked at.

#![cfg_attr(not(unix), allow(dead_code))]

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The agents the card names, by their launch profile ids and commands
pub const AGENTS: [&str; 2] = ["claude", "codex"];
/// The shell's time to print its PATH: startup files can be slow (nvm, conda)
pub const SHELL_DEADLINE: Duration = Duration::from_secs(4);
/// Each `--version`'s time; both run at once
pub const VERSION_DEADLINE: Duration = Duration::from_secs(3);
/// PATH entries looked at, at most
const MAX_ENTRIES: usize = 256;
/// The longest version shown
const MAX_VERSION: usize = 32;
/// What is read of the shell's output; startup files may print a lot
const MAX_OUTPUT: usize = 64 * 1024;
/// What is read of a `--version`
const MAX_VERSION_OUTPUT: usize = 4096;
const PATH_TAG: &str = "AMCR-PATH";
const FUNCTION_TAG: &str = "AMCR-FN";

/// How the check ended
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Checked {
    /// The shell printed its PATH
    Done,
    /// The shell did not print it within `SHELL_DEADLINE`
    Timeout,
    /// The shell ended, or could not start, without printing it
    NoAnswer,
    /// Not checked on this platform
    #[cfg_attr(unix, allow(dead_code))]
    NotHere,
}

/// One agent as the check found it
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Found {
    pub id: &'static str,
    /// The program on PATH a session would run
    pub path: Option<String>,
    /// A zsh function of that name, which a session's `exec` runs first
    pub function: bool,
    /// Only the version number its `--version` printed, if one was found
    pub version: Option<String>,
}

impl Found {
    fn none(id: &'static str) -> Found {
        Found { id, path: None, function: false, version: None }
    }
}

/// The check's answer to the page
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Check {
    pub checked: Checked,
    /// The login shell's name (`zsh`, `fish`), for the card's words
    pub shell: String,
    /// Whether the login shell is POSIX; if not, agents start through zsh
    pub posix: bool,
    pub agents: Vec<Found>,
}

/// The line the shell runs: its PATH after the nonce, then which agent
/// names are shell functions. The leading newline keeps the line apart from
/// a startup file's output that did not end its line.
pub fn script(nonce: &str) -> String {
    let names = AGENTS.join(" ");
    format!("printf '\\n{PATH_TAG} %s %s\\n' {nonce} \"$PATH\"; for a in {names}; do typeset -f \"$a\" >/dev/null 2>&1 && printf '{FUNCTION_TAG} %s %s\\n' {nonce} \"$a\"; done; :")
}

/// What the shell said with this nonce: its PATH (the first such line) and
/// the agent names that are shell functions. Lines with another nonce, and
/// everything else a startup file printed, are ignored, and so is a last
/// line without its newline: output cut at a deadline or a size limit may
/// end in the middle of the PATH.
pub fn parse(out: &str, nonce: &str) -> Option<(String, Vec<&'static str>)> {
    let out = &out[..out.rfind('\n').map_or(0, |end| end + 1)];
    let tagged = |line: &str, tag: &str| -> Option<String> {
        let line = line.strip_suffix('\r').unwrap_or(line);
        line.strip_prefix(tag)?.strip_prefix(' ')?.strip_prefix(nonce)?.strip_prefix(' ').map(str::to_owned)
    };
    let path = out.lines().find_map(|line| tagged(line, PATH_TAG))?;
    let functions = AGENTS.iter().copied().filter(|name| out.lines().any(|line| tagged(line, FUNCTION_TAG).as_deref() == Some(name))).collect();
    Some((path, functions))
}

/// The first executable file `name` in an absolute entry of `path`. With
/// `home` (the line runs in bash, whose `exec` expands it; zsh's and dash's
/// do not, tried on 30 Nov 2026), an entry `~` or `~/…` is read below that
/// folder; `~user` is skipped like any other relative entry.
pub fn search(path: &str, name: &str, home: Option<&Path>) -> Option<PathBuf> {
    let home = home.filter(|h| h.is_absolute());
    path.split(':')
        .take(MAX_ENTRIES)
        .filter_map(|dir| match (dir, home) {
            ("~", Some(home)) => Some(home.to_path_buf()),
            (_, Some(home)) if dir.starts_with("~/") => Some(home.join(&dir[2..])),
            _ if dir.starts_with('/') => Some(PathBuf::from(dir)),
            _ => None,
        })
        .map(|dir| dir.join(name))
        .find(|file| executable(file))
}

#[cfg(unix)]
fn executable(file: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(file).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn executable(_file: &Path) -> bool {
    false
}

/// The text without escape sequences and control characters
fn plain(text: &str) -> String {
    let mut out = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            match chars.next() {
                // CSI: parameters up to a final byte
                Some('[') => {
                    for c in chars.by_ref() {
                        if ('\u{40}'..='\u{7e}').contains(&c) {
                            break;
                        }
                    }
                }
                // OSC: up to BEL or ST
                Some(']') => {
                    while let Some(c) = chars.next() {
                        if c == '\u{7}' || (c == '\u{1b}' && chars.next_if_eq(&'\\').is_some()) {
                            break;
                        }
                    }
                }
                _ => {}
            }
        } else if !c.is_control() {
            out.push(c);
        }
    }
    out
}

fn is_version(word: &str) -> bool {
    if word.is_empty() || word.len() > MAX_VERSION {
        return false;
    }
    let bare = word.strip_prefix('v').unwrap_or(word);
    let (core, rest) = bare.find(['-', '+']).map_or((bare, ""), |at| bare.split_at(at));
    let parts: Vec<&str> = core.split('.').collect();
    (2..=4).contains(&parts.len())
        && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
        && rest.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
        && (rest.is_empty() || rest.len() > 1)
}

/// The version number in a `--version`'s first line that has text, or none:
/// "2.1.326 (Claude Code)" and "codex-cli 0.172.0" give the number, and
/// nothing else of the output is kept
pub fn version_of(out: &str) -> Option<String> {
    let line = out.lines().map(plain).find(|l| !l.trim().is_empty())?;
    line.split(|c: char| c.is_whitespace() || matches!(c, '(' | ')' | ',' | ';' | ':')).find(|w| is_version(w)).map(str::to_owned)
}

/// The check with its shell line and deadlines given: `argv` runs the
/// script (the login shell, or a fake in tests), `shell` is the login
/// shell's path, as the account names it, and `home` the HOME the shell
/// inherits
#[cfg(unix)]
pub fn check_with(argv: &[String], nonce: &str, shell: &str, home: Option<&Path>, shell_deadline: Duration, version_deadline: Duration) -> Check {
    use crate::bounded::{run, Fault};
    use std::time::Instant;
    let name = Path::new(shell).file_name().and_then(|n| n.to_str()).unwrap_or("").to_owned();
    let posix = crate::harness::posix_shell(shell);
    let mut answer = Check { checked: Checked::NoAnswer, shell: name, posix, agents: AGENTS.iter().map(|&id| Found::none(id)).collect() };
    let env: Vec<(String, String)> = crate::runner::pty_env().into_iter().map(|(k, v)| (k.to_owned(), v.to_owned())).collect();
    let said = match run(argv, Some(Path::new("/")), &env, Instant::now() + shell_deadline, MAX_OUTPUT) {
        Ok(ran) => parse(&ran.out, nonce),
        // The PATH line may have come before the deadline, from a shell whose
        // startup left a process holding stdout: a whole line with this nonce counts
        Err(Fault::Timeout { out }) => match parse(&out, nonce) {
            Some(said) => Some(said),
            None => {
                answer.checked = Checked::Timeout;
                return answer;
            }
        },
        Err(Fault::NotStarted) => None,
    };
    let Some((path, functions)) = said else { return answer };
    answer.checked = Checked::Done;
    // A function runs only where the line runs in zsh, and `~` in PATH is read only by bash:
    // the agent line's shell, not the account's
    let line_shell = argv.first().and_then(|a| Path::new(a).file_name()).and_then(|n| n.to_str()).unwrap_or("");
    let zsh = line_shell == "zsh";
    let home = home.filter(|_| line_shell == "bash");
    let until = Instant::now() + version_deadline;
    let functions = &functions;
    std::thread::scope(|scope| {
        let runs: Vec<_> = answer
            .agents
            .iter_mut()
            .map(|found| {
                let program = search(&path, found.id, home);
                let path = &path;
                scope.spawn(move || {
                    found.function = zsh && functions.contains(&found.id);
                    if let Some(program) = program {
                        let argv = [program.display().to_string(), "--version".to_owned()];
                        let env = [("PATH".to_owned(), path.clone()), ("NO_COLOR".to_owned(), "1".to_owned())];
                        found.version = run(&argv, Some(Path::new("/")), &env, until, MAX_VERSION_OUTPUT).ok().and_then(|ran| version_of(&ran.out));
                        found.path = Some(argv[0].clone());
                    }
                })
            })
            .collect();
        for run in runs {
            let _ = run.join();
        }
    });
    answer
}

/// The check as the welcome card asks it
#[cfg(unix)]
pub fn check() -> Check {
    let nonce = crate::runner::random_id();
    let shell = crate::harness::login_shell();
    let argv = crate::harness::login_argv(script(&nonce));
    let home = std::env::var_os("HOME").map(PathBuf::from);
    check_with(&argv, &nonce, &shell, home.as_deref(), SHELL_DEADLINE, VERSION_DEADLINE)
}

/// Not checked outside Unix: Windows launches through cmd.exe, and its
/// first run is not part of this slice
#[cfg(not(unix))]
pub fn check() -> Check {
    Check { checked: Checked::NotHere, shell: String::new(), posix: true, agents: AGENTS.iter().map(|&id| Found::none(id)).collect() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_nonce_line_is_found_among_a_startup_files_output() {
        let out = "Last login: today\nwelcome\r\nAMCR-PATH other /evil\nnoise without end AMCR-PATH abc /x\nAMCR-PATH abc /usr/bin:/opt/homebrew/bin\nAMCR-PATH abc /later\nAMCR-FN abc codex\nAMCR-FN other claude\nAMCR-FN abc vim\n";
        let (path, functions) = parse(out, "abc").unwrap();
        assert_eq!(path, "/usr/bin:/opt/homebrew/bin");
        assert_eq!(functions, ["codex"]);
        // An empty PATH is a PATH
        assert_eq!(parse("AMCR-PATH abc \n", "abc").unwrap().0, "");
        assert_eq!(parse("AMCR-PATH abc /bin\r\n", "abc").unwrap().0, "/bin");
        assert_eq!(parse("nothing here\n", "abc"), None);
        assert_eq!(parse("AMCR-PATH abcd /bin\n", "abc"), None);
        // A last line without its newline may be a PATH cut short: it does not count
        assert_eq!(parse("AMCR-PATH abc /usr/bi", "abc"), None);
        assert_eq!(parse("AMCR-PATH abc /bin\nAMCR-FN abc claude", "abc"), Some(("/bin".to_owned(), vec![])));
    }

    #[test]
    fn the_script_is_one_posix_line_naming_both_agents() {
        let s = script("0123abcd");
        assert!(s.starts_with("printf '\\nAMCR-PATH %s %s\\n' 0123abcd \"$PATH\";"), "{s}");
        assert!(s.contains("for a in claude codex;"), "{s}");
        assert!(!s.contains('\n') && !s.contains('\r'));
    }

    #[test]
    fn version_numbers_are_the_only_text_kept() {
        let table: &[(&str, Option<&str>)] = &[
            ("2.1.326 (Claude Code)\n", Some("2.1.326")),
            ("codex-cli 0.172.0\n", Some("0.172.0")),
            ("v1.2.3-beta.1\n", Some("v1.2.3-beta.1")),
            ("\u{1b}[1;32mcodex-cli\u{1b}[0m \u{1b}[33m0.172.0\u{1b}[0m\n", Some("0.172.0")),
            ("\u{1b}]0;title\u{7}2.0.1\n", Some("2.0.1")),
            ("\n\n  1.4 \n", Some("1.4")),
            ("", None),
            ("\n", None),
            ("Claude Code\n2.1.326\n", None),
            ("version 7\n", None),
            ("1.2.3.4.5\n", None),
            ("1.2.x\n", None),
            ("1.2.3-\n", None),
            ("1.2.3-a_b\n", None),
            ("abc\u{7}1.2.3\u{0}\n", None),
        ];
        for (out, want) in table {
            assert_eq!(version_of(out).as_deref(), *want, "{out:?}");
        }
        assert_eq!(version_of(&"x".repeat(200)), None);
        assert_eq!(version_of(&format!("1.2.3-{}\n", "a".repeat(40))), None);
    }

    #[cfg(unix)]
    mod runs {
        use super::super::*;
        use std::os::unix::fs::PermissionsExt;
        use std::time::Instant;

        fn script_file(dir: &Path, name: &str, body: &str) -> PathBuf {
            let file = dir.join(name);
            std::fs::write(&file, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
            file
        }

        /// A stand-in for the login shell, called as `<shell> -l -i -c <script>`:
        /// it prints startup noise, points PATH at `path` and runs the script
        fn fake_shell(dir: &Path, path: &str, before: &str) -> Vec<String> {
            fake_shell_named(dir, "zsh", path, before, "")
        }

        /// The same, named as a shell (the agent line's shell decides functions
        /// and `~`), with commands after the script too
        fn fake_shell_named(dir: &Path, name: &str, path: &str, before: &str, after: &str) -> Vec<String> {
            let shell = script_file(dir, name, &format!("echo 'Last login: Mon'\nprintf 'no newline'\n{before}\nPATH='{path}'\nshift 3\neval \"$1\"\n{after}"));
            let nonce = "n0nce";
            vec![shell.display().to_string(), "-l".into(), "-i".into(), "-c".into(), script(nonce)]
        }

        fn ids(check: &Check) -> Vec<(&str, bool, Option<&str>)> {
            check.agents.iter().map(|f| (f.id, f.path.is_some(), f.version.as_deref())).collect()
        }

        #[test]
        fn found_agents_come_with_their_version_and_the_others_are_missing() {
            let dir = tempfile::tempdir().unwrap();
            let bin = dir.path().join("bin");
            std::fs::create_dir(&bin).unwrap();
            script_file(&bin, "claude", "echo '2.1.326 (Claude Code)'");
            let argv = fake_shell(dir.path(), &format!("relative:{}:/usr/bin:/bin", bin.display()), "");
            let check = check_with(&argv, "n0nce", "/bin/zsh", None, Duration::from_secs(4), Duration::from_secs(3));
            assert_eq!(check.checked, Checked::Done);
            assert_eq!(ids(&check), [("claude", true, Some("2.1.326")), ("codex", false, None)]);
            assert_eq!(check.agents[0].path.as_deref(), Some(bin.join("claude").display().to_string().as_str()));
            assert_eq!((check.shell.as_str(), check.posix), ("zsh", true));
        }

        #[test]
        fn the_first_executable_file_on_path_wins() {
            let dir = tempfile::tempdir().unwrap();
            let (a, b, c) = (dir.path().join("a"), dir.path().join("b"), dir.path().join("c"));
            for d in [&a, &b, &c] {
                std::fs::create_dir(d).unwrap();
            }
            // A directory and a file that cannot run do not count
            std::fs::create_dir(a.join("claude")).unwrap();
            std::fs::write(b.join("claude"), "#!/bin/sh\necho 9.9.9\n").unwrap();
            script_file(&c, "claude", "echo 1.0.0");
            let path = format!(":.:{}:{}:{}", a.display(), b.display(), c.display());
            assert_eq!(search(&path, "claude", None), Some(c.join("claude")));
            assert_eq!(search(&path, "codex", None), None);
            assert_eq!(search("", "claude", None), None);
        }

        #[test]
        fn a_shell_that_prints_no_path_gives_no_answer() {
            let dir = tempfile::tempdir().unwrap();
            let argv = fake_shell(dir.path(), "/usr/bin", "exit 0");
            let check = check_with(&argv, "n0nce", "/bin/zsh", None, Duration::from_secs(4), Duration::from_secs(3));
            assert_eq!(check.checked, Checked::NoAnswer);
            assert_eq!(ids(&check), [("claude", false, None), ("codex", false, None)]);
            let gone = check_with(&["/nonexistent/shell".to_owned()], "n0nce", "/bin/zsh", None, Duration::from_secs(1), Duration::from_secs(1));
            assert_eq!(gone.checked, Checked::NoAnswer);
        }

        #[test]
        fn a_slow_shell_times_out_within_its_deadline() {
            let dir = tempfile::tempdir().unwrap();
            // The shell leaves a child behind in its group, then hangs itself
            let pid_file = dir.path().join("pid");
            let argv = fake_shell(dir.path(), "/usr/bin", &format!("echo $$ > '{}'\nsleep 30 &\nsleep 30", pid_file.display()));
            let started = Instant::now();
            let check = check_with(&argv, "n0nce", "/bin/zsh", None, Duration::from_millis(400), Duration::from_secs(1));
            assert_eq!(check.checked, Checked::Timeout);
            assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
            // Its whole process group is gone: the shell was the group's leader (its pid is the group's id)
            let group: libc::pid_t = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
            assert!(group_gone(group), "process group {group} still has members");
        }

        /// Whether no process of group `group` is left; one reparented to init may take a moment to be reaped
        fn group_gone(group: libc::pid_t) -> bool {
            let until = Instant::now() + Duration::from_secs(2);
            loop {
                // SAFETY: signal 0 only asks whether the group has members
                let alive = unsafe { libc::killpg(group, 0) } == 0;
                if !alive || Instant::now() > until {
                    return !alive;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        }

        #[test]
        fn a_path_line_read_before_the_deadline_counts() {
            let dir = tempfile::tempdir().unwrap();
            let bin = dir.path().join("bin");
            std::fs::create_dir(&bin).unwrap();
            script_file(&bin, "claude", "echo 2.1.326");
            // The script ran and printed its line, then something keeps the shell from ending
            let argv = fake_shell_named(dir.path(), "zsh", &bin.display().to_string(), "", "/bin/sleep 30");
            let check = check_with(&argv, "n0nce", "/bin/zsh", None, Duration::from_millis(600), Duration::from_secs(3));
            assert_eq!(check.checked, Checked::Done);
            assert_eq!(ids(&check), [("claude", true, Some("2.1.326")), ("codex", false, None)]);
        }

        #[test]
        fn a_tilde_in_path_is_read_as_home_only_where_the_line_runs_in_bash() {
            let dir = tempfile::tempdir().unwrap();
            let home = dir.path().join("home");
            std::fs::create_dir_all(home.join(".local/bin")).unwrap();
            script_file(&home.join(".local/bin"), "claude", "echo 2.1.326");
            script_file(&home, "codex", "echo 0.172.0");
            // As bash's exec reads them: "~/…" and "~" below HOME, "~user/…" not at all
            assert_eq!(search("~nobody/bin:~/.local/bin", "claude", Some(&home)), Some(home.join(".local/bin/claude")));
            assert_eq!(search("~", "codex", Some(&home)), Some(home.join("codex")));
            assert_eq!(search("~/.local/bin", "claude", None), None);
            assert_eq!(search("~/.local/bin", "claude", Some(Path::new("relative"))), None);
            let path = "~/.local/bin:~:/usr/bin";
            let bash = fake_shell_named(dir.path(), "bash", path, "", "");
            let check = check_with(&bash, "n0nce", "/bin/bash", Some(&home), Duration::from_secs(4), Duration::from_secs(3));
            assert_eq!(ids(&check), [("claude", true, Some("2.1.326")), ("codex", true, Some("0.172.0"))]);
            // zsh's exec reads "~" in PATH as a folder named "~": nothing is found there
            let zsh = fake_shell_named(dir.path(), "zsh", path, "", "");
            let check = check_with(&zsh, "n0nce", "/bin/zsh", Some(&home), Duration::from_secs(4), Duration::from_secs(3));
            assert_eq!(ids(&check), [("claude", false, None), ("codex", false, None)]);
        }

        #[test]
        fn a_version_that_hangs_leaves_the_agent_found_without_a_number() {
            let dir = tempfile::tempdir().unwrap();
            let bin = dir.path().join("bin");
            std::fs::create_dir(&bin).unwrap();
            script_file(&bin, "codex", "sleep 30");
            script_file(&bin, "claude", "echo 'Claude Code, no number'");
            let argv = fake_shell(dir.path(), &bin.display().to_string(), "");
            let started = Instant::now();
            let check = check_with(&argv, "n0nce", "/bin/zsh", None, Duration::from_secs(4), Duration::from_millis(500));
            assert!(started.elapsed() < Duration::from_secs(3), "{:?}", started.elapsed());
            assert_eq!(ids(&check), [("claude", true, None), ("codex", true, None)]);
        }

        #[test]
        fn a_function_counts_only_where_the_line_runs_in_zsh() {
            let dir = tempfile::tempdir().unwrap();
            // The fake shell prints the function line itself: /bin/sh has no typeset -f
            let argv = fake_shell(dir.path(), "/usr/bin", "printf '\\nAMCR-FN n0nce claude\\n'");
            let check = check_with(&argv, "n0nce", "/bin/zsh", None, Duration::from_secs(4), Duration::from_secs(1));
            assert!(check.agents[0].function && check.agents[0].path.is_none());
            // The same answer from a shell that is not zsh: bash's exec runs no function
            let bash = dir.path().join("bash");
            std::fs::copy(dir.path().join("zsh"), &bash).unwrap();
            let mut argv = argv;
            argv[0] = bash.display().to_string();
            let check = check_with(&argv, "n0nce", "/bin/bash", None, Duration::from_secs(4), Duration::from_secs(1));
            assert!(!check.agents[0].function);
        }

        /// The real check on this machine, by hand: it runs the account's
        /// login shell and the agents' `--version`, as the card would
        #[test]
        #[ignore]
        fn live_check_of_this_machine() {
            let started = Instant::now();
            let check = check();
            eprintln!("{check:?} in {:?}", started.elapsed());
            assert_ne!(check.checked, Checked::NotHere);
        }

        #[test]
        fn a_login_shell_that_is_not_posix_is_named_for_the_card() {
            let dir = tempfile::tempdir().unwrap();
            let argv = fake_shell(dir.path(), "/usr/bin", "");
            let check = check_with(&argv, "n0nce", "/opt/homebrew/bin/fish", None, Duration::from_secs(4), Duration::from_secs(1));
            assert_eq!((check.shell.as_str(), check.posix), ("fish", false));
            // Its agent lines go to zsh, as a session's do
            assert!(!crate::harness::posix_shell("/usr/local/bin/fish") && crate::harness::posix_shell("/bin/zsh") && crate::harness::posix_shell("/bin/bash"));
        }
    }
}
