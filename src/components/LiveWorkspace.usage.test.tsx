// @vitest-environment happy-dom
// The Usage pane in the workspace, unmocked (review 18379): its app counters are
// read only while the pane body is on screen with some size, as its terminal is.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LiveWorkspace from './LiveWorkspace';
import { harnessApi, memoryApi, type Hosted } from '../utils/harness';
import { resetMemoryConnection } from '../memoryConnection';
import { sessionApi } from '../utils/sessions';
import { useSessionsLayout } from '../sessionsLayout';

vi.mock('../utils/harness', async importOriginal => ({ ...await importOriginal<object>(), harnessApi: { status: vi.fn(), list: vi.fn(), listSince: vi.fn(), resumable: vi.fn(), ack: vi.fn(), appCounters: vi.fn() }, memoryApi: { status: vi.fn() } }));
vi.mock('../utils/tauri', () => ({ isTauri: () => true, pickDirectory: vi.fn(), getAppVersion: vi.fn(async () => null), openExternal: vi.fn() }));
vi.mock('../utils/sessions', async importOriginal => { const real = await importOriginal<typeof import('../utils/sessions')>(); return { ...real, sessionApi: { ...real.sessionApi, access: vi.fn(), stats: vi.fn() } }; });
// Terminals need a real canvas: a stand-in that says whether it is mounted
vi.mock('./TerminalPane', () => ({ keep: { retain() {}, protect() {}, forget() {} }, default: ({ id }: { id: string }) => <div data-terminal={id}/> }));

const running: Hosted = { id: 'r1', pid: 42, argv: ['/bin/zsh', '-l', '-i', '-c', 'exec claude'], cwd: '/work/repo', started: 2, cols: 120, rows: 32, title: 'Fixing tests', lastOutput: 1, exit: null, meta: { label: 'Claude Code', profile: 'claude' } };
const counters = { liveList: { full: 1, fullBytes: 10, unchanged: 0 }, attach: { fresh: 1, since: 0, fellBack: 0, replayBytes: 0, replayUnknown: 0 }, index: null };

let root: Root; let host: HTMLDivElement;
let slotHeight: number;
const resizes = new Set<() => void>();
const intersections = new Map<Element, () => void>();

beforeEach(() => {
  vi.resetAllMocks();
  slotHeight = 400;
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: (entries: Partial<ResizeObserverEntry>[]) => void) {}
    private notify = () => this.callback([{ contentRect: new DOMRect(0, 0, 600, slotHeight) }]);
    observe() { resizes.add(this.notify); this.notify(); }
    disconnect() { resizes.delete(this.notify); }
  });
  vi.stubGlobal('IntersectionObserver', class {
    private target?: Element;
    constructor(private callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
    observe(target: Element) {
      this.target = target;
      const notify = () => this.callback([{ isIntersecting: slotHeight > 0, intersectionRect: new DOMRect(0, 0, 600, slotHeight) }]);
      intersections.set(target, notify);
      notify();
    }
    unobserve(target: Element) { intersections.delete(target); }
    disconnect() { if (this.target) this.unobserve(this.target); }
    takeRecords() { return []; }
  });
  localStorage.removeItem('hs-side'); localStorage.removeItem('hs-stats');
  useSessionsLayout.getState().reset('live');
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  vi.mocked(harnessApi.status).mockResolvedValue({ runner: { protocol: 1, pid: 7, version: '0.1.0', exe: '/x' }, profiles: [{ id: 'claude', label: 'Claude Code', command: 'claude', optional: false, canSupervise: true, taskTracking: true }], supervisorProfile: 'claude', home: '/Users/me' });
  vi.mocked(harnessApi.list).mockResolvedValue([running]);
  vi.mocked(harnessApi.listSince).mockImplementation(async held => {
    const sessions = (await harnessApi.list()).map(({ lastOutput: _, ...row }) => row);
    const stamp = JSON.stringify(sessions);
    return { stamp, sessions: stamp === held ? null : sessions };
  });
  vi.mocked(harnessApi.resumable).mockResolvedValue([]);
  vi.mocked(harnessApi.ack).mockResolvedValue();
  vi.mocked(harnessApi.appCounters).mockResolvedValue(counters);
  vi.mocked(sessionApi.access).mockResolvedValue(true);
  resetMemoryConnection();
  vi.mocked(memoryApi.status).mockResolvedValue({ state: 'connected', endpoint: 'https://mcp.memory.teob.cc/mcp', since: 5, defaultMemory: 'mcr-agents', suggestedName: 'me' });
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('reads no app counters while the Usage pane body is clipped to no height, and again when it returns (review 18379)', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await act(async () => root.render(<LiveWorkspace active recentDirectories={[]}/>));
  await act(async () => [...host.querySelectorAll('.hs-dir > ul > li')].find(r => r.textContent?.includes('Fixing tests'))!.querySelector('button')!.click());
  const usage = [...host.querySelectorAll('.hs-pane-title .hs-pane-tools button')].find(b => b.textContent?.includes('Usage')) as HTMLButtonElement;
  await act(async () => usage.click());
  await act(async () => { await Promise.resolve(); });
  expect(host.querySelector('[aria-label="Session usage"]')).not.toBeNull();
  expect(host.querySelector('[data-terminal="r1"]')).not.toBeNull();
  expect(harnessApi.appCounters).toHaveBeenCalled();

  // The focused pane's body squeezed to no height in a visible window: its terminal goes, and so do the reads
  slotHeight = 0;
  await act(async () => { resizes.forEach(notify => notify()); });
  expect(host.querySelector('[data-terminal="r1"]')).toBeNull();
  vi.mocked(harnessApi.appCounters).mockClear();
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(harnessApi.appCounters).not.toHaveBeenCalled();

  // Back on screen: read at once, then every 10 s
  slotHeight = 400;
  await act(async () => { resizes.forEach(notify => notify()); intersections.forEach(notify => notify()); });
  expect(host.querySelector('[data-terminal="r1"]')).not.toBeNull();
  expect(harnessApi.appCounters).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(harnessApi.appCounters).toHaveBeenCalledTimes(2);
});
