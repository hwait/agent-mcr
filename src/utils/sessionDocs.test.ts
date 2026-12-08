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

  it('never take in a memory whose project the backend could not tell, as the folder’s or as the agents’ own', () => {
    const unknown = entry('/home/me/.claude/projects/-home-me-Documents-gone/memory/MEMORY.md', { kind: 'memory', scope: 'user', folder: null });
    for (const at of [folder, '/home/me', '/home/me/.claude']) {
      const docs = documentsOf([...others, ...mine, unknown], at, '/home/me');
      expect(docs.folder).not.toContain(unknown);
      expect(docs.own).not.toContain(unknown);
    }
  });

  it('inside ~/.claude list no project’s memory as the folder’s: the agents’ files count only by the folder the backend names', () => {
    const other = entry('/home/me/.claude/projects/-work-other/memory/MEMORY.md', { kind: 'memory', scope: 'user', folder: '/work/other' });
    const skill = entry('/home/me/.claude/skills/ship/SKILL.md', { kind: 'skill', scope: 'user' });
    for (const at of ['/home/me/.claude', '/home/me/.claude/projects']) {
      const docs = documentsOf([...others, ...mine, other, skill], at, '/home/me');
      expect(docs.home).toBe(false);
      expect(docs.folder).toEqual([]);
      expect(docs.own).toEqual([others[0], skill]);
    }
  });

  it('tell the home folder by itself when it is known, also with no agents’ file found in it', () => {
    const below = entry('/home/me/work/x/CLAUDE.md', { folder: '/home/me/work/x' });
    const belowMemory = entry('/home/me/.claude/projects/-home-me-work-x/memory/MEMORY.md', { kind: 'memory', scope: 'user', folder: '/home/me/work/x' });
    // Codex only, with nothing in ~/.codex: no file tells it apart, the home folder does
    expect(documentsOf([below], '/home/me').home).toBe(false);
    for (const at of ['/home/me', '/home']) {
      expect(documentsOf([below], at, '/home/me')).toEqual({ folder: [], own: [], home: true });
      expect(documentsOf([below, belowMemory], at, '/home/me')).toEqual({ folder: [], own: [], home: true });
    }
    expect(documentsOf([below, belowMemory], '/home/me/work', '/home/me')).toEqual({ folder: [below, belowMemory], own: [], home: false });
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

  // Qwen Code (MCR-287): the same rules, its own places
  it('a Qwen memory is about the project the backend names, and one it could not tell is shown nowhere', () => {
    const qwenMemory = entry('/home/me/.qwen/projects/-work-repo/memory/MEMORY.md', { kind: 'memory', scope: 'user', group: '~/work/repo', folder: '/work/repo' });
    const otherProject = entry('/home/me/.qwen/projects/-work-other/memory/project/note.md', { kind: 'memory', scope: 'user', group: '~/work/other', folder: '/work/other' });
    const unknown = entry('/home/me/.qwen/projects/-home-me-Documents-gone/memory/MEMORY.md', { kind: 'memory', scope: 'user', folder: null });
    const docs = documentsOf([...others, ...mine, qwenMemory, otherProject, unknown], folder, '/home/me');
    expect(docs.folder).toContain(qwenMemory);
    expect(docs.folder).not.toContain(otherProject);
    expect(docs.folder).not.toContain(unknown);
    expect(docs.own).not.toContain(unknown);
    // Another project's session never sees this project's memory
    const elsewhere = documentsOf([qwenMemory, otherProject], '/work/other', '/home/me');
    expect(elsewhere.folder).toEqual([otherProject]);
  });

  it('Qwen Code’s own instructions and skills are the agents’ own, and a session inside ~/.qwen lists no project’s memory', () => {
    const qwenOwn = entry('/home/me/.qwen/QWEN.md', { scope: 'user', group: 'Qwen Code' });
    const qwenSkill = entry('/home/me/.qwen/skills/ship/SKILL.md', { kind: 'skill', scope: 'user', group: 'Qwen Code' });
    const projectMemory = entry('/home/me/.qwen/projects/-work-repo/memory/MEMORY.md', { kind: 'memory', scope: 'user', folder: '/work/repo' });
    const docs = documentsOf([...others, ...mine, qwenOwn, qwenSkill, projectMemory], folder, '/home/me');
    expect(docs.own).toEqual([others[0], qwenOwn, qwenSkill]);
    for (const at of ['/home/me/.qwen', '/home/me/.qwen/projects']) {
      const inside = documentsOf([qwenOwn, qwenSkill, projectMemory], at, '/home/me');
      expect(inside.folder).toEqual([]);
      expect(inside.own).toEqual([qwenOwn, qwenSkill]);
    }
    // With no home folder known, a Qwen file tells the home folder apart too
    expect(documentsOf([qwenOwn], '/home/me').home).toBe(true);
  });
});
