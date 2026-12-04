import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, ArrowLeft, Bot, RotateCw } from 'lucide-react';
import { Button } from '@lambda-house/ui';
import { enableAgents, refreshAgents, useAgents, type AgentEntry, type AgentKind } from '@lambda-house/agents';
import { ErrorBoundary, MarkdownViewer, resolveLinkPath, useReaderContext } from '@lambda-house/reader';
import { agents, useWatchAgents } from '../agents';
import { homeFolder } from '../utils/tauri';
import { formatAge } from '../utils/agent';
import { byKind, documentsOf, placeOf } from '../utils/sessionDocs';
import { AGENT_DOCUMENTS_SETTING } from './AgentDocumentsAccess';

// The agent documents of a session's folder, in its Documents pane beside its
// terminal (next to Changes and Usage): what was the Documents surface, limited to the folder the session works in, then the
// agents' own (utils/sessionDocs.ts). A list by kind, and one document at a
// time in the reader's rendering (Shiki, Mermaid, "changed since you read
// it"). Read only: nothing here edits. Reading them is turned off in Settings
// (AgentDocumentsAccess.tsx).

/** Kinds whose entries show their description (a skill is what it says it does), as in the agents' own list. */
const DESCRIBED: AgentKind[] = ['rule', 'memory', 'skill', 'agent', 'command'];

/**
 * The reader group a shown document's zoom and headings go to. The main
 * window draws no group of the reader's, so none is this one, and the
 * reader falls back to its focused group, which nothing shows either.
 */
export const SESSION_DOCS_GROUP = 'session-docs';

const err = (e: unknown) => e instanceof Error ? e.message : String(e);

/** The home folder, asked once per window; null until it is known (sessionDocs.ts then guesses it from the scan). */
let knownHome: string | null = null;
function useHomeFolder(): string | null {
  const [home, setHome] = useState(knownHome);
  useEffect(() => {
    if (home !== null) return;
    let live = true;
    homeFolder().then(h => { if (h) { knownHome = h; if (live) setHome(h); } }).catch(() => {});
    return () => { live = false; };
  }, [home]);
  return home;
}

/** The Documents pane beside a session's terminal: the agent documents of its folder. */
export function DocumentsPane({ folder, active }: { folder: string; active: boolean }) {
  return <aside className="hs-stats hs-changes hs-documents" aria-label="Session documents">
    <SessionDocuments folder={folder} active={active}/>
  </aside>;
}

export default function SessionDocuments({ folder, active }: { folder: string; active: boolean }) {
  const reader = useReaderContext();
  // Scanned while this list is on screen: now, on every change and when the window gets the focus
  useWatchAgents(active);
  const enabled = useAgents(agents, s => s.enabled);
  const all = useAgents(agents, s => s.entries);
  const home = useHomeFolder();
  const docs = useMemo(() => documentsOf(all, folder, home), [all, folder, home]);
  const listed = useMemo(() => [...docs.folder, ...docs.own], [docs]);
  const groups = useMemo(() => ({ folder: byKind(docs.folder), own: byKind(docs.own) }), [docs]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setChosen(null), [folder]);
  const shown = chosen ? listed.find(e => e.path === chosen) ?? null : null;
  // A document that left the scan goes back to the list, and stays there if it comes back
  useEffect(() => { if (chosen && enabled && !shown) setChosen(null); }, [chosen, enabled, shown]);

  const refresh = useCallback(() => {
    setBusy(true);
    refreshAgents(agents, reader).catch(e => console.error('Failed to list agent files:', e)).finally(() => setBusy(false));
  }, [reader]);

  if (!agents.host.available) return <p className="hs-stats-note">The desktop app reads a session's agent documents.</p>;
  if (enabled === false) {
    return <div className="hs-docs-intro">
      <Bot size={28} aria-hidden/>
      <p>See what the agents in this folder read and write: <code>CLAUDE.md</code>, <code>AGENTS.md</code> and <code>QWEN.md</code>, rules, memory, plans, skills and commands, with what changed since you last looked.</p>
      <p className="hs-stats-note">Covers the agents' own folders and the folders your sessions work in. Settings, keys and transcripts are never read. You can turn it off again in {AGENT_DOCUMENTS_SETTING}.</p>
      <Button variant="primary" size="sm" onClick={() => enableAgents(agents, reader).catch(e => console.error('Failed to turn on the agent workspace:', e))}>Show agent documents</Button>
    </div>;
  }
  if (enabled === null) return <p className="hs-stats-note">Reading agent documents…</p>;
  if (shown) return <DocumentView key={shown.path} entry={shown} folder={folder} listed={listed} open={setChosen} back={() => setChosen(null)}/>;

  return <>
    <header className="hs-changes-head">
      <Bot size={13} aria-hidden/>
      <strong title={folder}>Agent documents</strong>
      <button type="button" className="hs-changes-refresh" onClick={refresh} disabled={busy} title="Look for agent documents again" aria-label="Refresh agent documents">
        <RotateCw size={12}/>
      </button>
    </header>
    <div className="hs-docs-group" role="group" aria-label="This folder">
      <h3>This folder</h3>
      {docs.home && <p className="hs-stats-note">This folder holds your home folder: the folders below it are other projects, and their documents are not listed here.</p>}
      {groups.folder.length === 0
        ? <p className="hs-stats-note">No agent documents in this folder: no <code>CLAUDE.md</code>, <code>AGENTS.md</code>, <code>QWEN.md</code>, rules, memory, plans or skills.</p>
        : groups.folder.map(section => <DocumentList key={section.kind} label={section.label} kind={section.kind} entries={section.entries} folder={folder} open={setChosen}/>)}
    </div>
    {groups.own.length > 0 && <div className="hs-docs-group" role="group" aria-label="The agents’ own">
      <h3>The agents’ own</h3>
      <p className="hs-stats-note">Kept in the agents’ own folders: what Claude Code, Codex, Gemini CLI and Qwen Code keep in your home folder.</p>
      {groups.own.map(section => <DocumentList key={section.kind} label={section.label} kind={section.kind} entries={section.entries} folder={folder} open={setChosen}/>)}
    </div>}
    <p className="hs-stats-note hs-docs-off">Agent MCR reads these while you allow it: stop in {AGENT_DOCUMENTS_SETTING}.</p>
  </>;
}

const DocumentList = memo(function DocumentList({ label, kind, entries, folder, open }: {
  label: string; kind: AgentKind; entries: AgentEntry[]; folder: string; open: (path: string) => void;
}) {
  const changed = entries.filter(e => e.unread).length;
  return <section aria-label={label}>
    <h4>{label} · {changed > 0 ? `${changed} new · ` : ''}{entries.length}</h4>
    <ul className="hs-changes-files hs-docs-list">
      {entries.map(e => {
        const status = e.isNew ? 'New' : e.unread ? 'Changed' : null;
        return <li key={e.path}>
          <button type="button" onClick={() => open(e.path)} title={placeOf(e.path, folder)} className={e.unread ? 'unread' : undefined}>
            <span className="hs-docs-dot" aria-hidden/>
            <span className="hs-stats-name">{e.title}</span>
            <span className="hs-changes-counts">{status ? <span className="hs-docs-status">{status}</span> : null}{formatAge(e.modified)}</span>
          </button>
          {e.description && DESCRIBED.includes(kind) && <p className="hs-docs-description">{e.description}</p>}
        </li>;
      })}
    </ul>
  </section>;
});

/** One document, rendered as the reader renders it; its links to the folder's other documents open here. */
function DocumentView({ entry, folder, listed, open, back }: {
  entry: AgentEntry; folder: string; listed: AgentEntry[]; open: (path: string) => void; back: () => void;
}) {
  const reader = useReaderContext();
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  // Read again when the scan says it changed on disk (an agent just wrote it)
  useEffect(() => {
    let live = true;
    reader.host.readFile(entry.path)
      .then(text => { if (live) { setContent(text); setError(''); } })
      .catch(e => { if (live) setError(err(e)); });
    return () => { live = false; };
  }, [reader, entry.path, entry.modified]);

  // The window never navigates: anchors scroll here, web and mail links open in the browser
  // (Rust checks them again), and a link to another of this folder's documents shows it here
  const follow = useCallback(async (e: React.MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const link = (e.target as HTMLElement).closest?.('.markdown-body a[href]');
    if (!link) return;
    const href = link.getAttribute('href') ?? '';
    e.preventDefault();
    setNote('');
    if (href.startsWith('#')) {
      let id = href.slice(1);
      try { id = decodeURIComponent(id); } catch { /* as written */ }
      link.closest('.markdown-body')?.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    if (/^(https?|mailto):/i.test(href)) {
      try { await reader.host.openExternal(href); } catch (error) { setNote(`Could not open ${href}: ${err(error)}`); }
      return;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^file:/i.test(href) && !/^[A-Za-z]:[\\/]/.test(href)) return;
    const path = resolveLinkPath(href, entry.path);
    if (listed.some(x => x.path === path)) open(path);
    else setNote(`${href} is not one of these agent documents: open it in your editor.`);
  }, [reader, entry.path, listed, open]);

  return <div className="hs-docs-view">
    <header className="hs-changes-head">
      <Button variant="ghost" size="xs" icon={<ArrowLeft size={13}/>} onClick={back} title="Back to the agent documents" aria-label="Back to the agent documents"/>
      <strong title={entry.path}>{entry.title}</strong>
      <span className="hs-docs-place" title={entry.path}>{placeOf(entry.path, folder)}</span>
    </header>
    {note && <p className="hs-stats-note" role="status">{note}</p>}
    {error
      ? <p className="hs-stats-note hs-changes-error">{error}</p>
      : content === null
        ? <p className="hs-stats-note">Reading {entry.title}…</p>
        : <div className="document-content hs-docs-content" onClick={follow}>
          <div className="document-content-inner">
            <ErrorBoundary fallback={<div className="render-error"><AlertCircle size={24}/><p>This document could not be rendered.</p></div>}>
              <MarkdownViewer group={SESSION_DOCS_GROUP} content={content} documentPath={entry.path}/>
            </ErrorBoundary>
          </div>
        </div>}
  </div>;
}
