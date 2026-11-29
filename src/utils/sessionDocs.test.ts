import { describe, expect, it } from 'vitest';
import type { AgentEntry } from '@lambda-house/agents';
import { byKind, inFolder, placeOf, sessionDocuments } from './sessionDocs';

const entry = (path: string, extra: Partial<AgentEntry> = {}): AgentEntry => ({
  path, kind: 'instructions', title: path.split(/[\\/]/).pop()!, description: null, group: 'Claude Code', scope: 'project',
  modified: 1, unread: false, isNew: false, folder: null, ...extra,
});

describe('a session’s agent documents', () => {
  const folder = '/work/repo';
  const mine = [
    entry('/work/repo/CLAUDE.md', { folder: '/work/repo' }),
    entry('/work/repo/wt/x/AGENTS.md', { folder: '/work/repo/wt/x' }),
    // A Claude memory lies under ~/.claude but is about the project
    entry('/home/me/.claude/projects/-work-repo/memory/MEMORY.md', { kind: 'memory', scope: 'user', folder: '/work/repo' }),
    // A file inside the folder, whatever the backend put in its folder
    entry('/work/repo/.claude/skills/ship/SKILL.md', { kind: 'skill', folder: null }),
  ];
  const others = [
    entry('/home/me/.claude/CLAUDE.md', { scope: 'user' }),
    entry('/work/repo2/CLAUDE.md', { folder: '/work/repo2' }),
    entry('/work/CLAUDE.md', { folder: '/work' }),
  ];

  it('are those of its folder and the folders below it, never the agents’ own, a folder above or one that only starts the same', () => {
    expect(sessionDocuments([...others, ...mine], folder)).toEqual(mine);
    expect(sessionDocuments(mine, '')).toEqual([]);
  });

  it('are told by whole folder names, with either separator', () => {
    expect(inFolder('C:\\work\\repo\\CLAUDE.md', 'C:\\work\\repo')).toBe(true);
    expect(inFolder('C:\\work\\repo', 'C:/work/repo/')).toBe(true);
    expect(inFolder('/work/repository/CLAUDE.md', '/work/repo')).toBe(false);
  });

  it('are listed by kind in the agents’ order, and named from the folder when they lie in it', () => {
    expect(byKind(mine).map(s => [s.label, s.entries.length])).toEqual([['Instructions', 2], ['Memory', 1], ['Skills', 1]]);
    expect(placeOf('/work/repo/wt/x/AGENTS.md', folder)).toBe('wt/x/AGENTS.md');
    expect(placeOf('/home/me/.claude/projects/-work-repo/memory/MEMORY.md', folder)).toBe('/home/me/.claude/projects/-work-repo/memory/MEMORY.md');
  });
});
