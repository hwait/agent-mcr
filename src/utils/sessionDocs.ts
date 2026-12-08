import { AGENT_SECTIONS, type AgentEntry, type AgentKind } from '@lambda-house/agents';
import { pathBelow } from './harness';

// A session's agent documents (its Documents pane, SessionDocuments.tsx): the
// instructions, rules, memory, plans, skills, agents and commands of the
// folder the session works in and the folders below it, then the agents' own
// (the instructions, rules, plans, skills, agents and commands kept in
// ~/.claude, ~/.codex, ~/.gemini and ~/.qwen). Other folders' are left out,
// and so is every memory not about this folder. All of them come from the
// backend's one scan, which its allowlist decides (agent.rs).

const norm = (x: string) => x.replace(/\\/g, '/').replace(/(?<=[^/:])\/+$/, '');

/** Whether `path` is `folder` or lies below it, by whole folder names. */
export function inFolder(path: string, folder: string): boolean {
  return !!folder && !!path && (norm(path) === norm(folder) || !!pathBelow(path, folder));
}

/** Found by the scan of the agents' own folders (scope `user` or `plugin`), not of a project's. */
const fromAgentsFolders = (e: AgentEntry) => e.scope !== 'project';

/**
 * The agents' own files: found in their folders, about no session folder,
 * and not a memory. A Claude memory is always about one project, also when
 * the backend could not tell which (`folder` null): then it is shown nowhere.
 */
export const agentsOwn = (e: AgentEntry) => fromAgentsFolders(e) && e.folder == null && e.kind !== 'memory';

/** An agent's own folder, as a part of a path below a folder. */
const AGENT_HOME = /(^|\/)\.(claude|codex|gemini|qwen)\//;

/**
 * Whether `folder` holds the agents' own folders: it is the home folder or
 * above it. Every project lies below it, so only what is about this very
 * folder is its own (a Claude memory of the home folder). Told by the home
 * folder when it is known, else by an agents' own file found below `folder`.
 */
export function holdsAgentFolders(entries: AgentEntry[], folder: string, home?: string | null): boolean {
  if (home) return inFolder(home, folder);
  return entries.some((e) => fromAgentsFolders(e) && AGENT_HOME.test(pathBelow(e.path, folder)));
}

export interface SessionDocuments {
  /** The folder's documents: those the backend says belong to it or a folder below it, and a project's files inside it. */
  folder: AgentEntry[];
  /** The agents' own documents, kept in their own folders. */
  own: AgentEntry[];
  /** The folder is the home folder or above it: the folders below it are other projects', left out. */
  home: boolean;
}

/**
 * What a session in `folder` reads: its folder's documents, then the agents'
 * own. A file from the agents' folders counts for a session folder only by
 * the folder the backend names for it, never by where it lies, so a session
 * inside `~/.claude` lists no project's memory as its own.
 */
export function documentsOf(entries: AgentEntry[], folder: string, homeFolder?: string | null): SessionDocuments {
  if (!folder) return { folder: [], own: [], home: false };
  const home = holdsAgentFolders(entries, folder, homeFolder);
  const mine = entries.filter((e) => home
    ? e.folder != null && norm(e.folder) === norm(folder)
    : (e.folder != null && inFolder(e.folder, folder)) || (!fromAgentsFolders(e) && inFolder(e.path, folder)));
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
