import { describe, expect, it } from 'vitest';
import type { AgentEntry } from '@lambda-house/agents';
import { byKind, documentsOf, inFolder, placeOf, sessionDocuments } from './sessionDocs';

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
    // A file inside the folder, whatever the backend put in its folder (its own .claude is not an agent's home)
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

  it('are followed by the agents’ own, which every session reads, and no other project’s', () => {
    const plugin = entry('/home/me/.claude/plugins/x/skills/y/SKILL.md', { kind: 'skill', scope: 'plugin' });
    const docs = documentsOf([...others, plugin, ...mine], folder);
    expect(docs.folder).toEqual(mine);
    expect(docs.own).toEqual([others[0], plugin]);
    expect(docs.home).toBe(false);
  });

  it('in the home folder, or above it, are only what is about that folder: the agents’ own stay theirs, the projects below it others’', () => {
    const homeMemory = entry('/home/me/.claude/projects/-home-me/memory/MEMORY.md', { kind: 'memory', scope: 'user', folder: '/home/me' });
    const codex = entry('/home/me/.codex/AGENTS.md', { group: 'Codex', scope: 'user' });
    const all = [...others, ...mine, homeMemory, codex];
    for (const home of ['/home/me', '/home/me/', '/home']) {
      const docs = documentsOf(all, home);
      expect(docs.home).toBe(true);
      expect(docs.folder).toEqual(home === '/home' ? [] : [homeMemory]);
      expect(docs.own).toEqual([others[0], codex]);
    }
    // A project below home is not home
    expect(documentsOf(all, '/home/me/work').home).toBe(false);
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
