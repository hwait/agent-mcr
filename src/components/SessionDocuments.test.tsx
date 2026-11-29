// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReaderStore, ReaderProvider, type Reader } from '@lambda-house/reader';
import type { AgentEntry } from '@lambda-house/agents';
import SessionDocuments from './SessionDocuments';
import ChangesPane from './ChangesPane';
import { agents, useAgentsShown } from '../agents';
import { changesApi } from '../utils/changes';
import { enableAgentWorkspace } from '../utils/tauri';
import type { Hosted } from '../utils/harness';

vi.mock('../utils/tauri', () => ({
  isTauri: () => true,
  getAgentWorkspace: vi.fn(), enableAgentWorkspace: vi.fn(), disableAgentWorkspace: vi.fn(),
  markRead: vi.fn(async () => {}), readSnapshot: vi.fn(async () => null), onAgentFilesChanged: vi.fn(async () => () => {}),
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
const hosted = (): Hosted => ({ id: 'h1', pid: 1, argv: [], cwd: '/work/repo', started: 1, cols: 80, rows: 24, title: '', exit: null, meta: { profile: 'claude' } });

let root: Root; let host: HTMLDivElement; let reader: Reader;
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const render = (node: React.ReactNode) => act(async () => root.render(<ReaderProvider reader={reader}>{node}</ReaderProvider>));
const titles = () => [...host.querySelectorAll('.hs-docs-list .hs-stats-name')].map(n => n.textContent);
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
  it('lists only its folder’s documents, by kind, with what changed since they were read', async () => {
    await render(<SessionDocuments folder="/work/repo" active/>); await flush();
    expect([...host.querySelectorAll('section h4')].map(h => h.textContent)).toEqual(['Instructions · 1', 'Plans · 1 new · 1', 'Skills · 1 new · 1']);
    expect(titles()).toEqual(['CLAUDE.md', 'Plan', 'ship']);
    expect(host.textContent).toContain('Ship a change');
    expect([...host.querySelectorAll('.hs-docs-status')].map(s => s.textContent)).toEqual(['Changed', 'New']);
    expect(host.querySelector<HTMLButtonElement>('.hs-docs-list button')!.title).toBe('CLAUDE.md');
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
    expect(titles()).toEqual([]);
    expect(host.textContent).toContain('No agent documents in this folder');
  });

  it('asks before reading them, through the backend’s own question', async () => {
    agents.store.setState({ enabled: false, entries: [] });
    vi.mocked(enableAgentWorkspace).mockResolvedValue(false);
    await render(<SessionDocuments folder="/work/repo" active/>); await flush();
    expect(titles()).toEqual([]);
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
    expect(host.textContent).toContain('is not an agent document of this folder');
    expect(host.querySelector('.markdown-body h1')?.textContent).toContain('Repo rules');
    // The browser opens web links; the window never navigates
    await click('the site');
    expect(reader.host.openExternal).toHaveBeenCalledWith('https://example.com/x');
    // One of the folder's own opens in its place
    await click('the plan');
    expect(host.querySelector('.markdown-body h1')?.textContent).toContain('The plan');
    expect(host.querySelector('.hs-docs-place')?.textContent).toBe('docs/PLAN.md');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Back to the agent documents"]')!.click()); await flush();
    expect(titles()).toEqual(['CLAUDE.md', 'Plan', 'ship']);
  });

  it('is the Changes pane’s second tab, which reads no git while shown and is kept for the next time', async () => {
    vi.mocked(changesApi.read).mockResolvedValue({ note: 'This folder is not in a git work tree.', repo: null });
    await render(<ChangesPane session={hosted()} active/>); await flush();
    expect(changesApi.read).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('This folder is not in a git work tree.');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Documents')!.click()); await flush();
    expect(titles()).toEqual(['CLAUDE.md', 'Plan', 'ship']);
    await act(async () => { window.dispatchEvent(new Event('focus')); }); await flush();
    expect(changesApi.read).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('hs-changes-tab')).toBe('documents');
    // Opened again, the pane shows the documents
    await act(async () => root.render(<ReaderProvider reader={reader}>{null}</ReaderProvider>));
    await render(<ChangesPane session={hosted()} active/>); await flush();
    expect(titles()).toEqual(['CLAUDE.md', 'Plan', 'ship']);
    expect(changesApi.read).toHaveBeenCalledTimes(1);
  });
});
