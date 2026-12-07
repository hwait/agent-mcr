import { useEffect, useState } from 'react';
import { Button, SettingRow } from '@lambda-house/ui';
import { SettingsSection } from '@lambda-house/workbench';
import { harnessApi, type LocalModelServer } from '../utils/harness';

const EMPTY: LocalModelServer = { name: 'Local', baseUrl: 'http://127.0.0.1:11434/v1', models: [], defaultModel: null, agents: [] };

/** The ids typed one per line (or separated by spaces or commas), without blanks or repeats. */
export const parseModelIds = (text: string): string[] => [...new Set(text.split(/[\s,]+/).map(s => s.trim()).filter(Boolean))];

export const LOCAL_MODEL_DESCRIPTION = 'An OpenAI-compatible model server (Ollama, LM Studio, llama.cpp, vLLM), on this Mac or another, that agents can use next to their own providers. No key is used: run a server that needs none. Agent MCR does not contact the server; the agents you give it to do. Running sessions keep what they were started with.';

/** Settings → Local model server: the server, and the agents whose new sessions get it. */
export default function LocalModelServerSettings() {
  const [saved, setSaved] = useState<LocalModelServer | null>(null);
  const [draft, setDraft] = useState<LocalModelServer>(EMPTY);
  const [ids, setIds] = useState('');
  const [openCodeOn, setOpenCodeOn] = useState<boolean | null>(null);
  const [loaded, setLoaded] = useState(false);
  // A server the page could not read is never written over
  const [unread, setUnread] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const show = (m: LocalModelServer | null) => {
    setSaved(m);
    setDraft(m ?? EMPTY);
    setIds((m?.models ?? []).join('\n'));
  };
  useEffect(() => {
    let active = true;
    harnessApi.localModelServer().then(m => { if (active) { show(m); setLoaded(true); } }).catch(e => { if (active) { setError(String(e)); setUnread(true); setLoaded(true); } });
    harnessApi.preferences().then(p => { if (active) setOpenCodeOn(p.enabledProfiles.includes('opencode')); }).catch(() => {});
    return () => { active = false; };
  }, []);

  const models = parseModelIds(ids);
  const defaultModel = draft.defaultModel && models.includes(draft.defaultModel) ? draft.defaultModel : null;
  const next: LocalModelServer = { ...draft, name: draft.name.trim(), baseUrl: draft.baseUrl.trim(), models, defaultModel };
  const changed = JSON.stringify(next) !== JSON.stringify(saved);
  // What the service would refuse anyway, said before the click
  const missing = !next.name ? 'Give the server a name to save it.' : !next.baseUrl ? 'Give the base URL to save it.' : models.length === 0 ? 'Add at least one model id to save it.' : '';
  // An edit makes the last refusal or note stale
  const edit = (d: LocalModelServer) => { setDraft(d); if (!unread) setError(''); setNote(''); };
  const editIds = (text: string) => { setIds(text); if (!unread) setError(''); setNote(''); };
  const gives = (agent: string) => draft.agents.includes(agent);
  const give = (agent: string, on: boolean) => edit({ ...draft, agents: on ? [...draft.agents.filter(a => a !== agent), agent] : draft.agents.filter(a => a !== agent) });

  const save = async (value: LocalModelServer | null) => {
    setBusy(true); setError(''); setNote('');
    try {
      show(await harnessApi.saveLocalModelServer(value));
      setNote(!value ? 'Removed.' : value.agents.length ? 'Saved. New sessions of the agents above get it.' : 'Saved. No agent gets it until you turn one on above.');
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };

  if (!loaded) return null;
  const status = error
    ? <span role="alert" className="hs-local-error">{unread ? `The saved server could not be read, so nothing can be saved over it: ${error}` : error}</span>
    : missing && changed ? <span role="status">{missing}</span>
    : note ? <span role="status">{note}</span>
    : changed ? 'Not saved yet.' : saved ? 'Saved.' : 'Nothing is set.';
  return <SettingsSection title="Local model server" description={LOCAL_MODEL_DESCRIPTION}>
    <div className="settings-card">
      <SettingRow label="Name" description="As an agent's model list shows it." control={
        <input type="text" className="hs-local-field" aria-label="Local model server name" value={draft.name} maxLength={64} disabled={busy} onChange={e => edit({ ...draft, name: e.target.value })}/>
      }/>
      <SettingRow label="Base URL" description="The server's OpenAI-compatible address, http or https, with no user name, password or query. Ollama: http://127.0.0.1:11434/v1, LM Studio: http://127.0.0.1:1234/v1, llama.cpp: http://127.0.0.1:8080/v1." control={
        <input type="url" className="hs-local-field hs-local-url" aria-label="Local model server base URL" value={draft.baseUrl} maxLength={512} placeholder="http://127.0.0.1:11434/v1" spellCheck={false} disabled={busy} onChange={e => edit({ ...draft, baseUrl: e.target.value })}/>
      }/>
      <SettingRow label="Model ids" description="The ids the server serves, one per line, as its /v1/models lists them. At least one." control={
        <textarea className="hs-local-field hs-local-ids" aria-label="Local model ids" value={ids} placeholder="qwen3:8b" rows={Math.min(8, Math.max(2, ids.split('\n').length))} spellCheck={false} disabled={busy} onChange={e => editIds(e.target.value)}/>
      }/>
      <SettingRow label="Default model" description="The model an agent's new session starts with. None: the agent's own choice." control={
        <select aria-label="Local default model" value={defaultModel ?? ''} disabled={busy} onChange={e => edit({ ...draft, defaultModel: e.target.value || null })}>
          <option value="">None</option>
          {models.map(id => <option key={id} value={id}>{id}</option>)}
        </select>
      }/>
    </div>
    <div className="settings-card">
      <SettingRow label="OpenCode" description={`New OpenCode sessions get it as the provider mcr-local, next to your own OpenCode configuration, which is left as it is.${openCodeOn === false ? ' OpenCode is off in Settings → Harnesses: turn it on there to start OpenCode sessions.' : ''}`} control={
        <label className="settings-toggle">
          <input type="checkbox" aria-label="Give the local model server to OpenCode" checked={gives('opencode')} disabled={busy} onChange={e => give('opencode', e.target.checked)}/>
          <span className="settings-toggle-slider"/>
        </label>
      }/>
    </div>
    <div className="settings-card">
      <SettingRow label="Changes" description={status} control={
        <span className="hs-local-actions">
          {saved && <Button size="sm" disabled={busy || unread} onClick={() => void save(null)}>Remove</Button>}
          <Button variant="primary" size="sm" disabled={busy || unread || !changed || !!missing} onClick={() => void save(next)}>Save</Button>
        </span>
      }/>
    </div>
  </SettingsSection>;
}
