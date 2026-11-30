//! What the app offers of a feature that a file in the config dir can turn
//! off (MCR-251). Supervision is on by default (owner's decision of
//! 2026-11-30, Jira MCR-246 comment 17750 and MCR-251 comment 17751, which
//! reverse 17707's "off until the person turns it on" for supervision only);
//! memory and Slack stay previews that are off until connected, and have
//! their own state elsewhere.
//!
//! These conditions decide what the app offers, never what the service
//! allows: a profile id the service gets is checked by the service as before.

use std::path::Path;

/// Where an override is kept, next to the app's other files in the config dir.
const FILE: &str = "previews.json";

/// Whether supervision is on: agent profiles in the folder's "+" menu. On,
/// unless `previews.json` says `{"supervision": false}`; a file that says
/// `true` keeps it on, and one without a readable `supervision` is no
/// override. Nothing writes the file: an install of an earlier build may have
/// one (it kept its first answer there), and the person may write one.
///
/// Any process of the person can write the file, agents included. That is
/// fine while it only shapes a menu; when MCR-246 makes it a switch for what
/// the service does, it needs a native dialog like the other consents.
pub fn supervision(dir: &Path) -> bool {
    std::fs::read(dir.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|v| v["supervision"].as_bool())
        .unwrap_or(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fresh_install_starts_with_supervision_on_and_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        assert!(supervision(dir.path()));
        assert!(!dir.path().join(FILE).exists());
        // An empty store and no profiles change nothing
        std::fs::write(dir.path().join("harness-state.json"), r#"{"sessions": {}}"#).unwrap();
        assert!(supervision(dir.path()));
    }

    #[test]
    fn a_kept_answer_wins() {
        let dir = tempfile::tempdir().unwrap();
        // What an earlier build kept for a fresh install, or the person's own override
        std::fs::write(dir.path().join(FILE), "{\"supervision\": false}\n").unwrap();
        assert!(!supervision(dir.path()));
        // Sessions and profiles do not turn it back on
        std::fs::write(dir.path().join("harness-state.json"), r#"{"sessions": {"abc123": {}}}"#).unwrap();
        std::fs::create_dir_all(dir.path().join("profiles")).unwrap();
        std::fs::write(dir.path().join("profiles/mine.toml"), "").unwrap();
        assert!(!supervision(dir.path()));
        assert_eq!(std::fs::read_to_string(dir.path().join(FILE)).unwrap(), "{\"supervision\": false}\n", "left as it was");

        std::fs::write(dir.path().join(FILE), "{\"supervision\": true}\r\n").unwrap();
        assert!(supervision(dir.path()));
    }

    #[test]
    fn a_file_without_a_readable_answer_is_no_override() {
        for text in ["not json", "{}", r#"{"supervision": "no"}"#, r#"{"supervision": null}"#, ""] {
            let dir = tempfile::tempdir().unwrap();
            std::fs::write(dir.path().join(FILE), text).unwrap();
            assert!(supervision(dir.path()), "{text:?}");
            assert_eq!(std::fs::read_to_string(dir.path().join(FILE)).unwrap(), text, "never written over");
        }
    }
}
