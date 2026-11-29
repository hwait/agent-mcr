import { AGENT_SECTIONS, type AgentEntry, type AgentKind } from '@lambda-house/agents';
import { pathBelow } from './harness';

// A session's agent documents (its Changes pane, SessionDocuments.tsx): the
// instructions, rules, memory, plans, skills, agents and commands of the
// folder the session works in and the folders below it. The agents' own
// files (~/.claude, ~/.codex, ~/.gemini) and other folders' are left out.

const norm = (x: string) => x.replace(/\\/g, '/').replace(/(?<=[^/:])\/+$/, '');

/** Whether `path` is `folder` or lies below it, by whole folder names. */
export function inFolder(path: string, folder: string): boolean {
  return !!folder && !!path && (norm(path) === norm(folder) || !!pathBelow(path, folder));
}

/**
 * The documents that belong to `folder`: the backend says which session
 * folder an entry belongs to (for a Claude memory, the project it is about);
 * a file inside the folder counts too.
 */
export function sessionDocuments(entries: AgentEntry[], folder: string): AgentEntry[] {
  return entries.filter((e) => (e.folder != null && inFolder(e.folder, folder)) || inFolder(e.path, folder));
}

/** The documents by kind, in the order the lists show them; kinds with none are left out. */
export function byKind(entries: AgentEntry[]): { kind: AgentKind; label: string; entries: AgentEntry[] }[] {
  return AGENT_SECTIONS
    .map(({ kind, label }) => ({ kind, label, entries: entries.filter((e) => e.kind === kind) }))
    .filter((s) => s.entries.length > 0);
}

/** Where a document lies, said from the session's folder when it is inside it (a memory lies elsewhere). */
export function placeOf(path: string, folder: string): string {
  return pathBelow(path, folder) || path;
}
