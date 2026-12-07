import { useEffect, useState } from 'react';
import { Button, SettingRow } from '@lambda-house/ui';
import { harnessApi, type OpenCodeLocalModel } from '../utils/harness';

const EMPTY: OpenCodeLocalModel = { enabled: false, name: 'Local', baseUrl: 'http://127.0.0.1:11434/v1', models: [], defaultModel: null };

/** The ids typed one per line (or separated by spaces or commas), without blanks or repeats. */
export const parseModelIds = (text: string): string[] => [...new Set(text.split(/[\s,]+/).map(s => s.trim()).filter(Boolean))];

export const OPENCODE_LOCAL_DESCRIPTION = 'New OpenCode sessions get this OpenAI-compatible server (Ollama, LM Studio, llama.cpp, vLLM) as the provider mcr-local, next to your own OpenCode configuration, which is left as it is. No key is used: run a server that needs none. Agent MCR does not contact the server; OpenCode does. Running sessions keep what they were started with.';

/** Settings → Harnesses, under OpenCode: the local model server new OpenCode sessions get. */
export default function OpenCodeLocalModelSettings() {
  const [saved, setSaved] = useState<OpenCodeLocalModel | null>(null);
  const [draft, setDraft] = useState<OpenCodeLocalModel>(EMPTY);
  const [ids, setIds] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const show = (m: OpenCodeLocalModel | null) => {
    setSaved(m);
    setDraft(m ?? EMPTY);
    setIds((m?.models ?? []).join('\n'));
  };
  useEffect(() => {
    let active = true;
    harnessApi.opencodeLocal().then(m => { if (active) { show(m); setLoaded(true); } }).catch(e => { if (active) { setError(String(e)); setLoaded(true); } });
    return () => { active = false; };
  }, []);

  const models = parseModelIds(ids);
  const defaultModel = draft.defaultModel && models.includes(draft.defaultModel) ? draft.defaultModel : null;
  const next: OpenCodeLocalModel = { ...draft, name: draft.name.trim(), baseUrl: draft.baseUrl.trim(), models, defaultModel };
  const changed = JSON.stringify(next) !== JSON.stringify(saved);

  const save = async (value: OpenCodeLocalModel | null) => {
    setBusy(true); setError(''); setNote('');
    try { show(await harnessApi.saveOpencodeLocal(value)); setNote(value ? 'Saved. New OpenCode sessions use it.' : 'Removed.'); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };

  if (!loaded) return null;
  return <>
    <SettingRow label="OpenCode: use a local model server" description={OPENCODE_LOCAL_DESCRIPTION} control={
      <label className="settings-toggle">
        <input type="checkbox" aria-label="Use a local model server for OpenCode" checked={draft.enabled} disabled={busy} onChange={e => setDraft({ ...draft, enabled: e.target.checked })}/>
        <span className="settings-toggle-slider"/>
      </label>
    }/>
    <SettingRow label="Server name" description="As OpenCode's model list shows it." control={
      <input type="text" className="hs-local-field" aria-label="Local model server name" value={draft.name} maxLength={64} disabled={busy} onChange={e => setDraft({ ...draft, name: e.target.value })}/>
    }/>
    <SettingRow label="Base URL" description="The server's OpenAI-compatible address, http or https, with no user name, password or query. Ollama: http://127.0.0.1:11434/v1, LM Studio: http://127.0.0.1:1234/v1." control={
      <input type="url" className="hs-local-field hs-local-url" aria-label="Local model server base URL" value={draft.baseUrl} maxLength={512} placeholder="http://127.0.0.1:11434/v1" spellCheck={false} disabled={busy} onChange={e => setDraft({ ...draft, baseUrl: e.target.value })}/>
    }/>
    <SettingRow label="Model ids" description="The ids the server serves, one per line, as its /v1/models lists them." control={
      <textarea className="hs-local-field hs-local-ids" aria-label="Local model ids" value={ids} rows={Math.min(8, Math.max(2, ids.split('\n').length))} spellCheck={false} disabled={busy} onChange={e => setIds(e.target.value)}/>
    }/>
    <SettingRow label="Default model" description="The model a new OpenCode session starts with. None: OpenCode's own choice." control={
      <select aria-label="Local default model" value={defaultModel ?? ''} disabled={busy} onChange={e => setDraft({ ...draft, defaultModel: e.target.value || null })}>
        <option value="">None</option>
        {models.map(id => <option key={id} value={id}>{id}</option>)}
      </select>
    }/>
    <SettingRow label="OpenCode local model server" description={note || undefined} control={
      <span className="hs-local-actions">
        {saved && <Button size="sm" disabled={busy} onClick={() => void save(null)}>Remove</Button>}
        <Button variant="primary" size="sm" disabled={busy || !changed} onClick={() => void save(next)}>Save</Button>
      </span>
    }/>
    {error && <p role="alert">{error}</p>}
  </>;
}
