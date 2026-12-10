//! A local model server: an external OpenAI-compatible inference server
//! (Ollama, LM Studio, llama.cpp's `llama-server`, vLLM), a setting of its
//! own in Settings → Local model server. The agents it lists in `agents`
//! get it in their sessions: today only OpenCode, as the provider
//! `mcr-local` through `OPENCODE_CONFIG_CONTENT` (see
//! `agents::plugins::opencode`).
//!
//! A file of its own, not a field of `harness-preferences.json`: that file
//! refuses unknown fields, so an earlier build would read it as corrupt and
//! reset the enabled harnesses. Keyless by design: no field holds a key, and
//! a URL with credentials in it is refused. The app never contacts the server.

use serde::{Deserialize, Serialize};
use std::path::Path;

pub(crate) const FILE: &str = "local-model-server.json";
/// The agents that can be given the server: those whose launch can carry a
/// provider of its kind
pub const AGENTS: [&str; 1] = ["opencode"];
const MAX_URL: usize = 512;
const MAX_NAME: usize = 64;
const MAX_MODELS: usize = 32;
const MAX_MODEL_ID: usize = 128;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalModelServer {
    /// Shown in an agent's model picker
    pub name: String,
    /// `http(s)://host[:port][/path]`, e.g. `http://127.0.0.1:11434/v1`
    pub base_url: String,
    /// The model ids the server serves
    pub models: Vec<String>,
    /// One of `models`: the model a new session starts with
    #[serde(default)]
    pub default_model: Option<String>,
    /// The agents (`AGENTS`) whose new sessions get the server; none: it is
    /// kept and given to nobody
    #[serde(default)]
    pub agents: Vec<String>,
}

impl LocalModelServer {
    /// Fails closed. A server no agent uses is still checked, so it can be
    /// given to one later as it is
    pub fn validate(&self) -> Result<(), String> {
        let name = self.name.trim();
        if name.is_empty() || name.chars().count() > MAX_NAME || name.chars().any(char::is_control) {
            return Err(format!("Name: 1 to {MAX_NAME} printable characters"));
        }
        check_url(&self.base_url)?;
        if self.models.is_empty() || self.models.len() > MAX_MODELS {
            return Err(format!("Model ids: 1 to {MAX_MODELS}"));
        }
        for (i, id) in self.models.iter().enumerate() {
            let good = !id.is_empty() && id.len() <= MAX_MODEL_ID && id.chars().all(|c| c.is_ascii_alphanumeric() || "._:/@-".contains(c));
            if !good {
                return Err(format!("Model id {id:?}: 1 to {MAX_MODEL_ID} of letters, digits and . _ : / @ -"));
            }
            if self.models[..i].contains(id) {
                return Err(format!("Model id {id:?} is listed twice"));
            }
        }
        if let Some(d) = &self.default_model {
            if !self.models.contains(d) {
                return Err(format!("Default model {d:?} is not one of the model ids"));
            }
        }
        for (i, agent) in self.agents.iter().enumerate() {
            if !AGENTS.contains(&agent.as_str()) || self.agents[..i].contains(agent) {
                return Err(format!("Agent {agent:?}: one of {}, once", AGENTS.join(", ")));
            }
        }
        Ok(())
    }

    /// The server, when there is one and it is given to `agent` (a profile id)
    pub fn for_agent(dir: &Path, agent: &str) -> Option<Self> {
        Self::load(dir).ok().flatten().filter(|m| m.agents.iter().any(|a| a == agent))
    }

    /// None when nothing is set. A file that does not parse or validate is
    /// moved aside and read as nothing, as `harness-preferences.json` is
    pub fn load(dir: &Path) -> Result<Option<Self>, String> {
        let path = dir.join(FILE);
        match std::fs::read(&path) {
            Ok(bytes) => {
                let parsed = serde_json::from_slice::<Self>(&bytes)
                    .map_err(|e| format!("Invalid local model server setting: {e}"))
                    .and_then(|m| m.validate().map(|()| m));
                match parsed {
                    Ok(m) => Ok(Some(m)),
                    Err(e) => {
                        eprintln!("{e}; ignoring it");
                        let _ = std::fs::rename(&path, dir.join(format!("{FILE}.corrupt")));
                        Ok(None)
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("Cannot read the local model server setting: {e}")),
        }
    }

    pub fn save(&self, dir: &Path) -> Result<(), String> {
        use std::io::Write;
        self.validate()?;
        let bytes = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        let tmp = dir.join(format!("{FILE}.tmp"));
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(&tmp).map_err(|e| e.to_string())?;
        file.write_all(&bytes).and_then(|_| file.sync_all()).map_err(|e| e.to_string())?;
        std::fs::rename(tmp, dir.join(FILE)).map_err(|e| e.to_string())
    }

    /// Takes the setting away
    pub fn remove(dir: &Path) -> Result<(), String> {
        match std::fs::remove_file(dir.join(FILE)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }
}

/// `http(s)://host[:port][/path]`: no credentials, query or fragment, and a
/// path of plain characters only. Written out rather than parsed loosely:
/// what passes goes into the agent's configuration as it is
fn check_url(url: &str) -> Result<(), String> {
    let bad = |why: &str| Err(format!("Base URL: {why}"));
    if url.len() > MAX_URL {
        return bad(&format!("at most {MAX_URL} characters"));
    }
    let Some(rest) = url.strip_prefix("http://").or_else(|| url.strip_prefix("https://")) else {
        return bad("starts with http:// or https://");
    };
    let (authority, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
    if authority.contains('@') {
        return bad("no user name or password: the server is used without a key");
    }
    // A bracketed IPv6 address is checked in its own branch; `host` then
    // stands for it
    let (host, port) = match authority.strip_prefix('[') {
        Some(v6) => {
            let Some((addr, after)) = v6.split_once(']') else { return bad("an IPv6 address closes with ]") };
            if addr.is_empty() || !addr.chars().all(|c| c.is_ascii_hexdigit() || c == ':' || c == '.') {
                return bad("not an IPv6 address");
            }
            match after {
                "" => ("v6", None),
                p => match p.strip_prefix(':') {
                    Some(port) => ("v6", Some(port)),
                    None => return bad("a port follows a colon"),
                },
            }
        }
        None => match authority.split_once(':') {
            Some((h, p)) => (h, Some(p)),
            None => (authority, None),
        },
    };
    if host.is_empty() || !host.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
        return bad("a host name or address");
    }
    if let Some(port) = port {
        if !port.chars().all(|c| c.is_ascii_digit()) || !port.parse::<u32>().is_ok_and(|n| (1..=65535).contains(&n)) {
            return bad("a port from 1 to 65535");
        }
    }
    if !path.chars().all(|c| c.is_ascii_alphanumeric() || "/._~-".contains(c)) {
        return bad("a path of letters, digits and / . _ ~ - only, with no query or fragment");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(url: &str) -> LocalModelServer {
        LocalModelServer { name: "mermaid".into(), base_url: url.into(), models: vec!["qwen3:8b".into(), "org/model-7B.gguf".into()], default_model: Some("qwen3:8b".into()), agents: vec!["opencode".into()] }
    }

    #[test]
    fn accepts_plain_http_and_https_urls() {
        for url in ["http://127.0.0.1:11434/v1", "https://mermaid.tail1234.ts.net/v1", "http://localhost:1234", "http://[::1]:8080/v1", "http://100.64.148.61:8000/v1/"] {
            assert_eq!(model(url).validate(), Ok(()), "{url}");
        }
    }

    #[test]
    fn refuses_credentials_queries_and_other_schemes() {
        for url in ["http://u:p@host/v1", "http://key@host", "http://host/v1?key=x", "http://host/v1#x", "ftp://host", "host:11434", "http://", "http://host:0", "http://host:99999", "http://host:x", "http://ho st/", "http://host/v 1", "http://[::1/v1", "http://[zz]/", ""] {
            assert!(model(url).validate().is_err(), "{url}");
        }
        assert!(model(&format!("http://host/{}", "a".repeat(MAX_URL))).validate().is_err());
    }

    #[test]
    fn refuses_bad_model_lists_and_names() {
        let mut m = model("http://localhost:11434/v1");
        m.models = vec![];
        assert!(m.validate().is_err());
        m.models = vec!["a b".into()];
        assert!(m.validate().is_err());
        m.models = vec!["a".into(), "a".into()];
        assert!(m.validate().is_err());
        m.models = (0..=MAX_MODELS).map(|i| format!("m{i}")).collect();
        assert!(m.validate().is_err());
        m.models = vec!["a".into()];
        m.default_model = Some("b".into());
        assert!(m.validate().unwrap_err().contains("not one of"));
        m.default_model = None;
        assert_eq!(m.validate(), Ok(()));
        m.name = " ".into();
        assert!(m.validate().is_err());
        m.name = "a\nb".into();
        assert!(m.validate().is_err());
    }

    #[test]
    fn gives_the_server_only_to_agents_that_can_take_it() {
        let mut m = model("http://localhost:11434/v1");
        m.agents = vec![];
        assert_eq!(m.validate(), Ok(()));
        for agents in [vec!["claude"], vec!["opencode", "opencode"], vec![""]] {
            m.agents = agents.into_iter().map(str::to_owned).collect();
            assert!(m.validate().is_err(), "{:?}", m.agents);
        }
    }

    #[test]
    fn has_no_field_for_a_key() {
        let json = br#"{"name":"x","baseUrl":"http://h/v1","models":["m"],"apiKey":"k"}"#;
        assert!(serde_json::from_slice::<LocalModelServer>(json).is_err());
        let json = br#"{"name":"x","baseUrl":"http://h/v1","models":["m"]}"#;
        assert_eq!(serde_json::from_slice::<LocalModelServer>(json).unwrap().agents, Vec::<String>::new());
    }

    #[test]
    fn persists_and_moves_a_broken_file_aside() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(LocalModelServer::load(dir.path()), Ok(None));
        let m = model("http://localhost:11434/v1");
        m.save(dir.path()).unwrap();
        assert_eq!(LocalModelServer::load(dir.path()), Ok(Some(m.clone())));
        assert_eq!(LocalModelServer::for_agent(dir.path(), "opencode"), Some(m.clone()));
        assert_eq!(LocalModelServer::for_agent(dir.path(), "claude"), None);
        LocalModelServer { agents: vec![], ..m.clone() }.save(dir.path()).unwrap();
        assert_eq!(LocalModelServer::for_agent(dir.path(), "opencode"), None);
        assert!(LocalModelServer { base_url: "http://u@h".into(), ..m.clone() }.save(dir.path()).is_err());
        std::fs::write(dir.path().join(FILE), b"broken").unwrap();
        assert_eq!(LocalModelServer::load(dir.path()), Ok(None));
        assert!(!dir.path().join(FILE).exists());
        assert_eq!(std::fs::read(dir.path().join(format!("{FILE}.corrupt"))).unwrap(), b"broken");
        m.save(dir.path()).unwrap();
        LocalModelServer::remove(dir.path()).unwrap();
        LocalModelServer::remove(dir.path()).unwrap();
        assert_eq!(LocalModelServer::load(dir.path()), Ok(None));
    }
}
