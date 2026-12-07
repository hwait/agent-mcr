#[cfg(any(unix, test))]
use super::cli_prompt;
#[cfg(any(unix, test))]
use super::super::sh;
#[cfg(any(unix, test))]
use super::super::Launch;
use super::super::{Adapter, Profile};
use serde_json::{json, Value};

pub struct OpenCode;

/// The configuration OpenCode reads from the environment, merged over the
/// person's own global and project files, which stay as they are. Only a
/// private server (`--standalone`) reads it: the shared background service
/// does not (OpenCode 2.4.5)
pub const CONFIG_VAR: &str = "OPENCODE_CONFIG_CONTENT";

/// Our provider's id: a name of our own, so none of the person's is replaced
pub const PROVIDER: &str = "mcr-local";

impl Adapter for OpenCode {
    // shortcut: task tracking stays off until this adapter reports turn-end hooks.
    // at_prompt keeps the default (false): its menus are not known yet, so no inbox notice is typed.
    fn profile(&self) -> Profile {
        Profile { id: "opencode", label: "OpenCode", command: "opencode", optional: true, can_supervise: true, task_tracking: false, plan_first: false }
    }
    #[cfg(any(unix, test))]
    fn command_line(&self, base: &str, l: &Launch) -> Result<String, String> {
        // A private server keeps CLI-tool process ancestry inside this hosted
        // session, and is the only one that reads `CONFIG_VAR`
        let mut cmd = format!("exec {base} --standalone");
        if let Some(id) = l.resume { cmd += &format!(" --session {}", sh(id)); }
        if let Some(t) = cli_prompt(l) { cmd += &format!(" --prompt {}", sh(&t)); }
        Ok(cmd)
    }
    /// Through the environment on every system: the JSON never stands in a
    /// command line, so it needs no quoting there
    fn env(&self, l: &super::super::Launch) -> Vec<(&'static str, String)> {
        vec![(CONFIG_VAR, config(l).to_string())]
    }
    fn takes_mcp(&self) -> bool {
        true
    }
}

/// The `mcr` server (and `mcr-memory` while memory is on), started by the
/// private server below the session, so `peer.rs` finds the session in its
/// ancestry; and the local model server when it is given to OpenCode.
///
/// Never the `supervisor` server: `terminal_write` is only for a Supervisor
/// whose agent asks the operator at each call (MCR-76). An OpenCode
/// Supervisor has its management tools on the CLI, without `terminal_write`.
/// No key: none is stored, and none goes into a session's config
pub fn config(l: &super::super::Launch) -> Value {
    let server = |flag: &str| json!({ "type": "local", "command": [l.exe, flag], "enabled": true });
    let mut mcp = serde_json::Map::new();
    mcp.insert(crate::harness::AGENT_SERVER.into(), server("--harness-mcp"));
    if l.memory {
        mcp.insert(crate::memory::SERVER.into(), server("--memory-mcp"));
    }
    // OpenCode 2.x keeps its servers under `mcp.servers` (what its own
    // `opencode mcp add` writes; the flat 1.x form is migrated into it)
    let mut c = json!({ "$schema": "https://opencode.ai/config.json", "mcp": { "servers": mcp } });
    if let Some(m) = l.local_model.filter(|m| m.agents.iter().any(|a| a == "opencode")) {
        let models: serde_json::Map<String, Value> = m.models.iter().map(|id| (id.clone(), json!({ "name": id }))).collect();
        c["provider"] = json!({ PROVIDER: { "npm": "@ai-sdk/openai-compatible", "name": m.name.trim(), "options": { "baseURL": m.base_url }, "models": models } });
        // A profile names no model for OpenCode (`profile_words` refuses
        // one), so the setting's default is the session's model
        if let Some(d) = &m.default_model {
            c["model"] = json!(format!("{PROVIDER}/{d}"));
        }
    }
    c
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_model::LocalModelServer;

    fn local(given: bool) -> LocalModelServer {
        let agents = if given { vec!["opencode".into()] } else { vec![] };
        LocalModelServer { name: "mermaid".into(), base_url: "http://100.64.148.61:8080/v1".into(), models: vec!["qwen3:8b".into(), "coder".into()], default_model: Some("coder".into()), agents }
    }

    #[test]
    fn config_has_the_mcr_server_and_no_supervisor_server() {
        for supervisor in [false, true] {
            let l = Launch { profile: "opencode", exe: "/A p/agent-mcr", supervisor, ..Default::default() };
            let c = config(&l);
            assert_eq!(c["mcp"]["servers"].as_object().unwrap().keys().collect::<Vec<_>>(), ["mcr"]);
            assert_eq!(c["mcp"]["servers"]["mcr"], json!({ "type": "local", "command": ["/A p/agent-mcr", "--harness-mcp"], "enabled": true }));
            assert!(c.get("provider").is_none() && c.get("model").is_none());
        }
        let l = Launch { profile: "opencode", exe: "/x", memory: true, supervisor: true, ..Default::default() };
        let c = config(&l);
        assert_eq!(c["mcp"]["servers"].as_object().unwrap().keys().collect::<Vec<_>>(), ["mcr", "mcr-memory"]);
        assert_eq!(c["mcp"]["servers"]["mcr-memory"]["command"], json!(["/x", "--memory-mcp"]));
    }

    #[test]
    fn config_adds_the_local_server_only_while_it_is_given_to_opencode() {
        let on = local(true);
        let l = Launch { profile: "opencode", exe: "/x", local_model: Some(&on), ..Default::default() };
        let c = config(&l);
        let p = &c["provider"][PROVIDER];
        assert_eq!(p["npm"], "@ai-sdk/openai-compatible");
        assert_eq!(p["name"], "mermaid");
        assert_eq!(p["options"], json!({ "baseURL": "http://100.64.148.61:8080/v1" }));
        assert_eq!(p["models"], json!({ "qwen3:8b": { "name": "qwen3:8b" }, "coder": { "name": "coder" } }));
        assert_eq!(c["model"], "mcr-local/coder");
        assert!(!c.to_string().to_lowercase().contains("apikey"));
        let none = LocalModelServer { default_model: None, ..local(true) };
        let c = config(&Launch { profile: "opencode", exe: "/x", local_model: Some(&none), ..Default::default() });
        assert!(c.get("model").is_none() && c["provider"][PROVIDER].is_object());
        let off = local(false);
        let c = config(&Launch { profile: "opencode", exe: "/x", local_model: Some(&off), ..Default::default() });
        assert!(c.get("provider").is_none() && c.get("model").is_none());
    }

    #[test]
    fn the_config_goes_through_the_environment_never_the_line() {
        let on = local(true);
        let l = Launch { profile: "opencode", exe: "/x", local_model: Some(&on), resume: Some("ses_1"), ..Default::default() };
        let env = OpenCode.env(&l);
        assert_eq!(env.len(), 1);
        assert_eq!(env[0].0, CONFIG_VAR);
        assert_eq!(serde_json::from_str::<Value>(&env[0].1).unwrap(), config(&l));
        let line = OpenCode.command_line("opencode", &l).unwrap();
        assert_eq!(line, "exec opencode --standalone --session 'ses_1'");
        assert!(OpenCode.takes_mcp());
    }
}
