// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReaderStore, ReaderProvider, type Reader } from '@lambda-house/reader';
import type { AgentEntry } from '@lambda-house/agents';
import SessionDocuments, { DocumentsPane } from './SessionDocuments';
import { agents, useAgentsShown } from '../agents';
import { changesApi } from '../utils/changes';
import { enableAgentWorkspace } from '../utils/tauri';

vi.mock('../utils/tauri', () => ({
  isTauri: () => true,
  getAgentWorkspace: vi.fn(), enableAgentWorkspace: vi.fn(), disableAgentWorkspace: vi.fn(),
  markRead: vi.fn(async () => {}), readSnapshot: vi.fn(async () => null), onAgentFilesChanged: vi.fn(async () => () => {}),
  homeFolder: vi.fn(async () => '/home/me'),
}));
vi.mock('../utils/agent', () => ({ formatAge: () => 'just now' }));
vi.mock('../utils/changes', async importOriginal => ({ ...await importOriginal<object>(), changesApi: { read: vi.fn() } }));

const entry = (path: string, extra: Partial<AgentEntry> = {}): AgentEntry => ({
  path, kind: 'instructions', title: path.split('/').pop()!, description: null, group: 'Claude Code', scope: 'project',
  modified: 1, unread: false, isNew: false, folder: '/work/repo', ...extra,
});
const ENTRIES = [
  entry('/home/me/.claude/CLAUDE.md', { title: 'My CLAUDE.md', scope: 'user', folder: null }),
  entry('/work/other/CLAUDE.md', { title: 'Other CLAUDE.md', folder: '/work/other' }),
  entry('/work/repo/CLAUDE.md', { title: 'CLAUDE.md' }),
  entry('/work/repo/docs/PLAN.md', { kind: 'plan', title: 'Plan', unread: true }),
  entry('/work/repo/.claude/skills/ship/SKILL.md', { kind: 'skill', title: 'ship', description: 'Ship a change', isNew: true, unread: true }),
];
const FILES: Record<string, string> = {
  '/work/repo/CLAUDE.md': '# Repo rules\n\nSee [the plan](docs/PLAN.md), [elsewhere](../other/CLAUDE.md) and [the site](https://example.com/x).\n',
  '/work/repo/docs/PLAN.md': '# The plan\n\nStep one.\n',
};

function fakeReader(): Reader {
  return {
    store: createReaderStore({ storage: null, name: 'test' }),
    host: {
      readFile: vi.fn(async (path: string) => FILES[path] ?? `# ${path}`),
      writeFile: vi.fn(async () => {}), saveAs: vi.fn(async () => {}), openPath: vi.fn(async () => {}),
      followLocalLink: vi.fn(async () => 'open' as const), openExternal: vi.fn(async () => {}),
    },
  };
}

let root: Root; let host: HTMLDivElement; let reader: Reader;
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const render = (node: React.ReactNode) => act(async () => root.render(<ReaderProvider reader={reader}>{node}</ReaderProvider>));
/** The titles listed, in `group` ('This folder', 'The agents’ own') or in the whole tab */
const titles = (group?: string) => [...(group ? host.querySelector(`[role="group"][aria-label="${group}"]`)?.querySelectorAll('.hs-docs-list .hs-stats-name') ?? [] : host.querySelectorAll('.hs-docs-list .hs-stats-name'))].map(n => n.textContent);
const open = async (title: string) => { await act(async () => [...host.querySelectorAll<HTMLButtonElement>('.hs-docs-list button')].find(b => b.textContent?.includes(title))!.click()); await flush(); };
const click = async (text: string) => { await act(async () => [...host.querySelectorAll<HTMLAnchorElement>('.markdown-body a')].find(a => a.textContent === text)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))); await flush(); };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  agents.store.setState({ enabled: true, entries: ENTRIES, folders: ['/work/repo', '/work/other'], watching: true });
  reader = fakeReader();
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe('A session’s agent documents', () => {
  it('lists its folder’s documents, by kind, with what changed since they were read, then the agents’ own, and no other folder’s', async () => {
    await render(<SessionDocuments folder="/work/repo" active/>); await flush();
    const folder = host.querySelector('[role="group"][aria-label="This folder"]')!;
    expect([...folder.querySelectorAll('section h4')].map(h => h.textContent)).toEqual(['Instructions · 1', 'Plans · 1 new · 1', 'Skills · 1 new · 1']);
    expect(titles('This folder')).toEqual(['CLAUDE.md', 'Plan', 'ship']);
    expect(titles('The agents’ own')).toEqual(['My CLAUDE.md']);
    expect(titles()).not.toContain('Other CLAUDE.md');
    expect(host.textContent).toContain('Ship a change');
    expect([...host.querySelectorAll('.hs-docs-status')].map(s => s.textContent)).toEqual(['Changed', 'New']);
    expect(host.querySelector<HTMLButtonElement>('.hs-docs-list button')!.title).toBe('CLAUDE.md');
    // Where reading them is turned off
    expect(host.textContent).toContain('stop in Settings → Session access');
    expect(host.textContent).toContain('Kept in the agents’ own folders');
    expect(host.textContent).not.toContain('Read by every session');
  });

  it('in the home folder lists the agents’ own as theirs, and no project below it as the folder’s', async () => {
    agents.store.setState({ entries: [...ENTRIES, entry('/home/me/.claude/projects/-home-me/memory/MEMORY.md', { kind: 'memory', title: 'Home memory', scope: 'user', folder: '/home/me' })] });
    await render(<SessionDocuments folder="/home/me" active/>); await flush();
    expect(titles('This folder')).toEqual(['Home memory']);
    expect(titles('The agents’ own')).toEqual(['My CLAUDE.md']);
    expect(host.textContent).toContain('This folder holds your home folder');
  });

  it('has them watched while it is on screen, and only then', async () => {
    await render(<SessionDocuments folder="/work/repo" active={false}/>); await flush();
    expect(useAgentsShown.getState().shown).toBe(0);
    await render(<SessionDocuments folder="/work/repo" active/>); await flush();
    expect(useAgentsShown.getState().shown).toBe(1);
    await act(async () => root.render(<ReaderProvider reader={reader}>{null}</ReaderProvider>));
    expect(useAgentsShown.getState().shown).toBe(0);
  });

  it('says so when the folder has none', async () => {
    await render(<SessionDocuments folder="/work/empty" active/>); await flush();
    expect(titles('This folder')).toEqual([]);
    expect(host.textContent).toContain('No agent documents in this folder');
  });

  it('asks before reading them, through the backend’s own question, and says where it is turned off', async () => {
    agents.store.setState({ enabled: false, entries: [] });
    vi.mocked(enableAgentWorkspace).mockResolvedValue(false);
    await render(<SessionDocuments folder="/work/repo" active/>); await flush();
    expect(titles()).toEqual([]);
    expect(host.textContent).toContain('turn it off again in Settings → Session access');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show agent documents')!.click()); await flush();
    expect(enableAgentWorkspace).toHaveBeenCalledTimes(1);
  });

  it('shows one, follows its links to the folder’s other documents and the web, and goes back to the list', async () => {
    await render(<SessionDocuments folder="/work/repo" active/>); await flush();
    await open('CLAUDE.md');
    expect(reader.host.readFile).toHaveBeenCalledWith('/work/repo/CLAUDE.md');
    expect(host.querySelector('.markdown-body h1')?.textContent).toContain('Repo rules');
    // Another folder's document is not opened here
    await click('elsewhere');
    expect(host.textContent).toContain('is not one of these agent documents');
    expect(host.querySelector('.markdown-body h1')?.textContent).toContain('Repo rules');
    // The browser opens web links; the window never navigates
    await click('the site');
    expect(reader.host.openExternal).toHaveBeenCalledWith('https://example.com/x');
    // One of the folder's own opens in its place
    await click('the plan');
    expect(host.querySelector('.markdown-body h1')?.textContent).toContain('The plan');
    expect(host.querySelector('.hs-docs-place')?.textContent).toBe('docs/PLAN.md');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Back to the agent documents"]')!.click()); await flush();
    expect(titles('This folder')).toEqual(['CLAUDE.md', 'Plan', 'ship']);
  });

  it('goes back to the list when the shown document leaves the scan, and stays there when it comes back', async () => {
    await render(<SessionDocuments folder="/work/repo" active/>); await flush();
    await open('Plan');
    expect(host.querySelector('.markdown-body h1')?.textContent).toContain('The plan');
    await act(async () => agents.store.setState({ entries: ENTRIES.filter(e => e.title !== 'Plan') })); await flush();
    expect(host.querySelector('.markdown-body')).toBeNull();
    await act(async () => agents.store.setState({ entries: ENTRIES })); await flush();
    expect(host.querySelector('.markdown-body')).toBeNull();
    expect(titles('This folder')).toEqual(['CLAUDE.md', 'Plan', 'ship']);
  });

  it('opens an agents’ own document and follows a link from the folder’s to it', async () => {
    FILES['/work/repo/docs/PLAN.md'] = '# The plan\n\nAs [my rules](/home/me/.claude/CLAUDE.md) say.\n';
    await render(<SessionDocuments folder="/work/repo" active/>); await flush();
    await open('Plan');
    await click('my rules');
    expect(reader.host.readFile).toHaveBeenCalledWith('/home/me/.claude/CLAUDE.md');
    expect(host.querySelector('.hs-docs-view strong')?.textContent).toBe('My CLAUDE.md');
    FILES['/work/repo/docs/PLAN.md'] = '# The plan\n\nStep one.\n';
  });

  it('is a pane of its own beside Changes, which reads no git', async () => {
    await render(<DocumentsPane folder="/work/repo" active/>); await flush();
    expect(host.querySelector('aside')?.getAttribute('aria-label')).toBe('Session documents');
    expect(titles('This folder')).toEqual(['CLAUDE.md', 'Plan', 'ship']);
    // No Git/Documents switch: the pane is the documents alone
    expect([...host.querySelectorAll('button')].map(b => b.textContent)).not.toContain('Git');
    await act(async () => { window.dispatchEvent(new Event('focus')); }); await flush();
    expect(changesApi.read).not.toHaveBeenCalled();
  });
});
