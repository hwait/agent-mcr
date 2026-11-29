import { AGENT_SECTIONS, type AgentEntry, type AgentKind } from '@lambda-house/agents';
import { pathBelow } from './harness';

// A session's agent documents (its Changes pane, SessionDocuments.tsx): the
// instructions, rules, memory, plans, skills, agents and commands of the
// folder the session works in and the folders below it, then the agents' own
// (~/.claude, ~/.codex, ~/.gemini: the instructions, skills and commands every
// session reads). Other folders' are left out. All of them come from the
// backend's one scan, which its allowlist decides (agent.rs).

const norm = (x: string) => x.replace(/\\/g, '/').replace(/(?<=[^/:])\/+$/, '');

/** Whether `path` is `folder` or lies below it, by whole folder names. */
export function inFolder(path: string, folder: string): boolean {
  return !!folder && !!path && (norm(path) === norm(folder) || !!pathBelow(path, folder));
}

/**
 * The agents' own files: the scan of their folders (scope `user` or `plugin`)
 * names no session folder for them; a Claude memory names the project it is
 * about, and a project's own files are of scope `project`.
 */
export const agentsOwn = (e: AgentEntry) => e.folder == null && e.scope !== 'project';

/** An agent's own folder, as a part of a path below a folder. */
const AGENT_HOME = /(^|\/)\.(claude|codex|gemini)\//;

/**
 * Whether `folder` holds the agents' own folders: it is the home folder or
 * above it. Every project lies below it, so only what is about this very
 * folder is its own (a Claude memory of the home folder).
 */
export function holdsAgentFolders(entries: AgentEntry[], folder: string): boolean {
  return entries.some((e) => agentsOwn(e) && AGENT_HOME.test(pathBelow(e.path, folder)));
}

export interface SessionDocuments {
  /** The folder's documents: those the backend says belong to it or a folder below it, and files inside it. */
  folder: AgentEntry[];
  /** The agents' own documents, which every session reads. */
  own: AgentEntry[];
  /** The folder is the home folder or above it: the folders below it are other projects', left out. */
  home: boolean;
}

/** What a session in `folder` reads: its folder's documents, then the agents' own. */
export function documentsOf(entries: AgentEntry[], folder: string): SessionDocuments {
  if (!folder) return { folder: [], own: [], home: false };
  const home = holdsAgentFolders(entries, folder);
  const mine = entries.filter((e) => home
    ? e.folder != null && norm(e.folder) === norm(folder)
    : (e.folder != null && inFolder(e.folder, folder)) || inFolder(e.path, folder));
  const listed = new Set(mine);
  return { folder: mine, own: entries.filter((e) => agentsOwn(e) && !listed.has(e)), home };
}

/** The documents that belong to `folder` (documentsOf's first group). */
export function sessionDocuments(entries: AgentEntry[], folder: string): AgentEntry[] {
  return documentsOf(entries, folder).folder;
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
