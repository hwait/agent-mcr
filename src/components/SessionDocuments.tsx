import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, ArrowLeft, Bot, RotateCw } from 'lucide-react';
import { Button } from '@lambda-house/ui';
import { enableAgents, refreshAgents, useAgents, type AgentEntry, type AgentKind } from '@lambda-house/agents';
import { ErrorBoundary, MarkdownViewer, resolveLinkPath, useReaderContext } from '@lambda-house/reader';
import { agents, useWatchAgents } from '../agents';
import { formatAge } from '../utils/agent';
import { byKind, placeOf, sessionDocuments } from '../utils/sessionDocs';

// The agent documents of a session's folder, in its Changes pane: what was
// the Documents surface, limited to the folder the session works in. A list
// by kind, and one document at a time in the reader's rendering (Shiki,
// Mermaid, "changed since you read it"). Read only: nothing here edits.

/** Kinds whose entries show their description (a skill is what it says it does), as in the agents' own list. */
const DESCRIBED: AgentKind[] = ['rule', 'memory', 'skill', 'agent', 'command'];

/**
 * The reader group a shown document's zoom and headings go to. The main
 * window draws no group of the reader's, so none is this one, and the
 * reader falls back to its focused group, which nothing shows either.
 */
export const SESSION_DOCS_GROUP = 'session-docs';

const err = (e: unknown) => e instanceof Error ? e.message : String(e);

export default function SessionDocuments({ folder, active }: { folder: string; active: boolean }) {
  const reader = useReaderContext();
  // Scanned while this list is on screen: now, on every change and when the window gets the focus
  useWatchAgents(active);
  const enabled = useAgents(agents, s => s.enabled);
  const all = useAgents(agents, s => s.entries);
  const entries = useMemo(() => sessionDocuments(all, folder), [all, folder]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setChosen(null), [folder]);
  const shown = chosen ? entries.find(e => e.path === chosen) ?? null : null;

  const refresh = useCallback(() => {
    setBusy(true);
    refreshAgents(agents, reader).catch(e => console.error('Failed to list agent files:', e)).finally(() => setBusy(false));
  }, [reader]);

  if (!agents.host.available) return <p className="hs-stats-note">The desktop app reads a session's agent documents.</p>;
  if (enabled === false) {
    return <div className="hs-docs-intro">
      <Bot size={28} aria-hidden/>
      <p>See what the agents in this folder read and write: <code>CLAUDE.md</code> and <code>AGENTS.md</code>, rules, memory, plans, skills and commands, with what changed since you last looked.</p>
      <p className="hs-stats-note">Covers the agents' own folders and the folders your sessions work in. Settings, keys and transcripts are never read.</p>
      <Button variant="primary" size="sm" onClick={() => enableAgents(agents, reader).catch(e => console.error('Failed to turn on the agent workspace:', e))}>Show agent documents</Button>
    </div>;
  }
  if (enabled === null) return <p className="hs-stats-note">Reading agent documents…</p>;
  if (shown) return <DocumentView key={shown.path} entry={shown} folder={folder} listed={entries} open={setChosen} back={() => setChosen(null)}/>;

  return <>
    <header className="hs-changes-head">
      <Bot size={13} aria-hidden/>
      <strong title={folder}>Agent documents</strong>
      <button type="button" className="hs-changes-refresh" onClick={refresh} disabled={busy} title="Look for agent documents again" aria-label="Refresh agent documents">
        <RotateCw size={12}/>
      </button>
    </header>
    {entries.length === 0
      ? <p className="hs-stats-note">No agent documents in this folder: no <code>CLAUDE.md</code>, <code>AGENTS.md</code>, rules, memory, plans or skills.</p>
      : byKind(entries).map(section => <DocumentList key={section.kind} label={section.label} kind={section.kind} entries={section.entries} folder={folder} open={setChosen}/>)}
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
    else setNote(`${href} is not an agent document of this folder: open it in your editor.`);
  }, [reader, entry.path, listed, open]);

  return <div className="hs-docs-view">
    <header className="hs-changes-head">
      <Button variant="ghost" size="xs" icon={<ArrowLeft size={13}/>} onClick={back} title="Back to this folder's agent documents" aria-label="Back to the agent documents"/>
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
