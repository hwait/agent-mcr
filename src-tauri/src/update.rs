//! Updating the app from within it (MCR-401; the owner's decision of
//! 9 Dec 2026: "detect the new version and ask to update, then run
//! everything as needed via brew"). The app, never the service or the
//! runner, asks Homebrew whether its cask has a version newer than the one
//! running. Homebrew makes the network request; the app has no client of its
//! own. An install that Homebrew did not make is never offered an update.
//!
//! The update itself is one fixed line of the install table
//! (`agent_install::UPDATE`), run in a terminal the runner hosts on the
//! person's click, so it outlives the window it closes. Opening the app again
//! restarts the harness service (`upgrade::settle`); the runner is asked
//! about on the page, once per build.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// The cask's name in the tap (`packaging/homebrew/cask.sh`)
pub const CASK: &str = "agent-mcr";

/// Where Homebrew puts `brew`: Apple silicon, then Intel. A window started by
/// launchd has no shell PATH, so it is looked for there only
const BREWS: [&str; 2] = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"];

/// How long one Homebrew command may take; `brew update` fetches the taps
const DEADLINE: Duration = Duration::from_secs(120);

fn brew() -> Option<PathBuf> {
    BREWS.iter().map(PathBuf::from).find(|p| p.is_file())
}

/// A command's standard output, or why it gave none. Homebrew updates
/// nothing by itself here and gives no hints
fn run(brew: &Path, args: &[&str]) -> Result<String, String> {
    let mut child = Command::new(brew)
        .args(args)
        .env("HOMEBREW_NO_AUTO_UPDATE", "1")
        .env("HOMEBREW_NO_ENV_HINTS", "1")
        .env("HOMEBREW_NO_ANALYTICS", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("brew could not be started: {e}"))?;
    let until = Instant::now() + DEADLINE;
    loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(_) => break,
            None if Instant::now() >= until => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("brew {} did not finish within {} s", args.join(" "), DEADLINE.as_secs()));
            }
            None => std::thread::sleep(Duration::from_millis(200)),
        }
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        let why = String::from_utf8_lossy(&out.stderr);
        let why = why.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no message").trim();
        Err(format!("brew {} failed: {}", args.join(" "), why.chars().take(300).collect::<String>()))
    }
}

/// `MAJOR.MINOR.PATCH` of a version as Homebrew or Cargo writes it; what
/// follows a `-`, `+` or `,` is left out
fn parts(v: &str) -> Option<(u64, u64, u64)> {
    let core = v.trim().split(['-', '+', ',']).next()?;
    let mut it = core.split('.').map(|p| p.parse::<u64>().ok());
    let out = (it.next()??, it.next()??, it.next()??);
    it.next().is_none().then_some(out)
}

/// `latest` is a version after `running`; an unreadable one never is
pub fn newer(latest: &str, running: &str) -> bool {
    matches!((parts(latest), parts(running)), (Some(l), Some(r)) if l > r)
}

/// The cask's version from `brew info --cask --json=v2`
fn cask_version(info: &str) -> Result<String, String> {
    let v: Value = serde_json::from_str(info).map_err(|e| format!("brew info gave no JSON: {e}"))?;
    v["casks"].as_array().and_then(|c| c.iter().find(|c| c["token"] == CASK)).and_then(|c| c["version"].as_str()).map(str::to_string).ok_or_else(|| format!("brew info names no cask {CASK}"))
}

/// What the page shows: `{"via": null}` when Homebrew did not install the
/// app (or this is not a Mac), else `{"via": "brew", "running", "latest",
/// "newer"}`. `brew update` is asked first, so `latest` is the tap's now. It
/// fails as a whole when any tap fails (one removed upstream, on the owner's
/// Mac `homebrew/cask-versions`), though it updated the others: then the
/// check goes on with what Homebrew has, and says why in `updateFailed`
pub fn check() -> Result<Value, String> {
    let running = crate::upgrade::version();
    if !cfg!(target_os = "macos") {
        return Ok(json!({ "via": null, "running": running }));
    }
    let Some(brew) = brew() else { return Ok(json!({ "via": null, "running": running })) };
    // Installed through Homebrew? A list without it, or a failing list, means no
    let installed = match run(&brew, &["list", "--cask", "--versions", CASK]) {
        Ok(listed) if listed.split_whitespace().next() == Some(CASK) => listed.split_whitespace().nth(1).unwrap_or("").to_string(),
        _ => return Ok(json!({ "via": null, "running": running })),
    };
    let update_failed = run(&brew, &["update", "--quiet"]).err();
    let latest = cask_version(&run(&brew, &["info", "--cask", "--json=v2", CASK])?)?;
    Ok(json!({ "via": "brew", "running": running, "latest": latest, "newer": newer(&latest, running), "installed": installed, "install": install_for(&latest, &installed).id, "updateFailed": update_failed }))
}

/// The line that brings the app to `latest`: an upgrade while Homebrew's
/// own record is older, else a reinstall (the app was replaced by hand with
/// an older one, and `brew upgrade` would do nothing)
pub fn install_for(latest: &str, installed: &str) -> &'static crate::agent_install::Install {
    if newer(latest, installed) { &crate::agent_install::UPDATE } else { &crate::agent_install::REINSTALL }
}

/// Homebrew replaced this app's program file since it started: another
/// file at its path, there whole (a missing one is not yet replaced)
pub fn replaced() -> bool {
    let Ok(exe) = std::env::current_exe() else { return false };
    match (crate::upgrade::stamp_of(&exe), crate::upgrade::build()) {
        (Some(now), Some(started)) => now != started,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_later_version_is_newer() {
        assert!(newer("0.3.0", "0.2.9"));
        assert!(newer("0.10.0", "0.9.9"), "numbers, not text");
        assert!(newer("1.0.0,abc123", "0.3.0"), "a cask's version with its build after a comma");
        assert!(!newer("0.3.0", "0.3.0"));
        assert!(!newer("0.2.3", "0.3.0"), "never a downgrade");
        assert!(!newer("0.3.0-rc.1", "0.3.0"));
        assert!(!newer("latest", "0.3.0"), "an unreadable version is never offered");
        assert!(!newer("0.4", "0.3.0"));
        assert!(!newer("0.4.0.1", "0.3.0"));
    }

    #[test]
    fn an_older_record_upgrades_and_a_current_one_reinstalls() {
        assert_eq!(install_for("0.3.1", "0.3.0").id, "agent-mcr-update");
        assert_eq!(install_for("0.3.0", "0.3.0").id, "agent-mcr-reinstall");
        assert_eq!(install_for("0.3.0", "").id, "agent-mcr-reinstall");
    }

    #[test]
    fn the_cask_version_is_read_from_brew_info() {
        let info = r#"{"formulae":[],"casks":[{"token":"other","version":"9.9.9"},{"token":"agent-mcr","version":"0.3.0","installed":"0.2.3"}]}"#;
        assert_eq!(cask_version(info).unwrap(), "0.3.0");
        assert!(cask_version(r#"{"casks":[]}"#).unwrap_err().contains("no cask"));
        assert!(cask_version("Error: no").is_err());
    }
}
