//! What a fresh install leaves out until the person turns it on (MCR-251,
//! owner's answers in Jira MCR-251 comment 17707). MCR-246 brings the real
//! switches, with their native dialogs; until then each preview has one
//! condition here, and MCR-246 takes it over.
//!
//! These conditions decide what the app offers, never what the service
//! allows: a profile id the service gets is checked by the service as before.

use std::path::Path;

/// Where the decision is kept, next to the app's other files in the config dir.
const FILE: &str = "previews.json";

/// Whether supervision's preview is on: agent profiles in the folder's "+"
/// menu. Decided once and kept, so the answer does not change when a fresh
/// install later gets sessions of its own: an install that already has hosted
/// sessions in its store, agent profiles of its own (operator files or pins),
/// or whose person decided about the background processes before (a store kept aside, MCR-99,
/// or emptied by Forget still counts: review 17714 P3-10) starts with it on; a
/// fresh install starts with it off. Ask this before anything starts the
/// harness service, which writes the store, and before the person can allow
/// the background processes.
///
/// Any process of the person can write the file, agents included. That is
/// fine while it only shapes a menu; when MCR-246 makes it a switch for what
/// the service does, it needs a native dialog like the other consents.
pub fn supervision(dir: &Path) -> bool {
    let file = dir.join(FILE);
    if let Some(on) = std::fs::read(&file).ok().and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok()).and_then(|v| v["supervision"].as_bool()) {
        return on;
    }
    let on = has_sessions(dir) || has_profiles(dir) || background_decided(dir);
    // Not kept (a folder that cannot be written): asked again next time, same answer while nothing changed
    let _ = std::fs::create_dir_all(dir).and_then(|()| crate::atomic_write(&file, format!("{{\"supervision\": {on}}}\n").as_bytes()));
    on
}

/// The harness store names at least one session.
fn has_sessions(dir: &Path) -> bool {
    std::fs::read(dir.join("harness-state.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|store| store["sessions"].as_object().map(|s| !s.is_empty()))
        .unwrap_or(false)
}

/// The person answered the background question before: `runner::consent`'s
/// file says allowed, or stopped, which only follows an allow. A fresh install
/// has none when this is first asked (the question comes after). The
/// LaunchAgent files that count as allowed there are not read here.
fn background_decided(dir: &Path) -> bool {
    dir.join("background.state").is_file()
}

/// The profiles folder holds anything: an operator's profile file, an
/// approval or the pins of sessions started from a profile.
fn has_profiles(dir: &Path) -> bool {
    std::fs::read_dir(dir.join("profiles")).is_ok_and(|mut entries| entries.next().is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fresh_install_starts_without_supervision_and_keeps_that_answer() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!supervision(dir.path()));
        assert_eq!(std::fs::read_to_string(dir.path().join(FILE)).unwrap(), "{\"supervision\": false}\n");
        // Sessions started later do not turn it on: the person does (MCR-246)
        std::fs::write(dir.path().join("harness-state.json"), r#"{"sessions": {"abc123": {}}}"#).unwrap();
        std::fs::create_dir_all(dir.path().join("profiles")).unwrap();
        std::fs::write(dir.path().join("profiles/mine.toml"), "").unwrap();
        assert!(!supervision(dir.path()));
    }

    #[test]
    fn an_install_with_sessions_or_profiles_starts_with_supervision_on() {
        let sessions = tempfile::tempdir().unwrap();
        std::fs::write(sessions.path().join("harness-state.json"), r#"{"schema": 3, "sessions": {"abc123": {"profile": "claude"}}}"#).unwrap();
        assert!(supervision(sessions.path()));
        assert!(supervision(sessions.path()), "kept");

        let profiles = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(profiles.path().join("profiles/.versions")).unwrap();
        assert!(supervision(profiles.path()));

        // A store kept aside or emptied by Forget, no profiles: the person allowed the background before
        let allowed = tempfile::tempdir().unwrap();
        std::fs::write(allowed.path().join("harness-state.json"), r#"{"sessions": {}}"#).unwrap();
        std::fs::write(allowed.path().join("background.state"), "allowed\n").unwrap();
        assert!(supervision(allowed.path()));
    }

    #[test]
    fn stopped_background_processes_are_a_sign_of_an_earlier_install_too() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("background.state"), "stopped\n").unwrap();
        assert!(supervision(dir.path()));
    }

    #[test]
    fn a_store_without_sessions_or_one_that_cannot_be_read_counts_as_fresh() {
        for store in [r#"{"sessions": {}}"#, "{", r#"{"sessions": []}"#] {
            let dir = tempfile::tempdir().unwrap();
            std::fs::write(dir.path().join("harness-state.json"), store).unwrap();
            assert!(!supervision(dir.path()), "{store}");
        }
    }

    #[test]
    fn a_kept_answer_wins_and_an_unreadable_one_is_decided_again() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(FILE), "{\"supervision\": true}\n").unwrap();
        assert!(supervision(dir.path()));
        std::fs::write(dir.path().join(FILE), "not json").unwrap();
        assert!(!supervision(dir.path()));
        assert_eq!(std::fs::read_to_string(dir.path().join(FILE)).unwrap(), "{\"supervision\": false}\n");
    }
}
