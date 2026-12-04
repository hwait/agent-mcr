//! The transcript formats the parsers read, and the file rules they share
//! (MCR-287). Kept apart from `agents.rs` so the index examples can include
//! it without the harness: `agents.rs` re-exports it, and the app's index
//! (`sessions.rs`) reads the same rules the adapters do.
use std::path::Path;

/// The transcript format the context figures are read from (`transcript_stats`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Records {
    #[default]
    Claude,
    Codex,
    Qwen,
}

/// A conversation id: a UUID as the agents name their files
pub fn is_uuid(s: &str) -> bool {
    s.len() == 36 && s.bytes().enumerate().all(|(i, b)| if [8, 13, 18, 23].contains(&i) { b == b'-' } else { b.is_ascii_hexdigit() })
}

/// Qwen Code: only a UUID-named conversation directly under a `chats` folder
/// is the person's to list; anything deeper (a subagent's file) or named
/// otherwise is not
pub fn qwen_conversation(path: &Path) -> bool {
    path.parent().and_then(Path::file_name).is_some_and(|d| d == "chats")
        && path.file_stem().and_then(|s| s.to_str()).is_some_and(is_uuid)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_uuid_conversation_under_chats_is_qwens_to_list() {
        let id = "0b8c9630-d8ae-4b6f-a765-44266a0929e0";
        assert!(qwen_conversation(Path::new(&format!("/h/.qwen/projects/-w/chats/{id}.jsonl"))));
        assert!(!qwen_conversation(Path::new("/h/.qwen/projects/-w/chats/notes.jsonl")));
        assert!(!qwen_conversation(Path::new(&format!("/h/.qwen/projects/-w/chats/subagents/{id}/22222222-2222-4333-8444-555555555555.jsonl"))));
        assert!(!qwen_conversation(Path::new(&format!("/h/.qwen/projects/-w/{id}.jsonl"))));
        assert!(is_uuid(id) && !is_uuid("not-an-id") && !is_uuid(&format!("{id}x")));
    }
}
