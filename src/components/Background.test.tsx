// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BackgroundPanel, runnerLine, serviceLine } from './Background';
import { SESSIONS_MOVED, harnessApi, type Background, type BackgroundUnit } from '../utils/harness';

vi.mock('../utils/harness', async importOriginal => ({
  ...await importOriginal<object>(),
  harnessApi: { background: vi.fn(), restartRunner: vi.fn(), stopBackground: vi.fn() },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const runner = (over: Partial<BackgroundUnit> = {}): BackgroundUnit => ({
  name: 'runner', label: 'cc.lambdahouse.agent-mcr.runner', plist: null, installed: true,
  running: true, pid: 7, since: null, version: '0.2.0', exe: '/Applications/Agent MCR.app/Contents/MacOS/agent-mcr', differs: true, tooOld: false, ...over,
});
const service = (over: Partial<BackgroundUnit> = {}): BackgroundUnit => ({ ...runner(), name: 'harness service', label: 'cc.lambdahouse.agent-mcr.harness', version: '0.2.1', differs: false, ...over });

it('names the runner of another build, its sessions and the restart', () => {
  expect(runnerLine(runner(), 3, '0.2.1')).toEqual({ text: 'The runner is version 0.2.0 and holds 3 sessions; it updates when they end.', button: 'Restart now (restarts 3 sessions)…' });
  expect(runnerLine(runner(), 1, '0.2.1')).toEqual({ text: 'The runner is version 0.2.0 and holds 1 session; it updates when they end.', button: 'Restart now (restarts 1 session)…' });
  expect(runnerLine(runner(), 0, '0.2.1')).toEqual({ text: 'The runner is version 0.2.0 and holds no sessions; it updates within ten minutes.', button: 'Restart now…' });
  expect(runnerLine(runner({ version: '0.2.1' }), 3, '0.2.1')?.text).toBe('The runner runs an earlier build of 0.2.1 and holds 3 sessions; it updates when they end.');
  expect(runnerLine(runner({ version: '0.1.1', tooOld: true }), 3, '0.2.1')?.text).toBe("This app cannot show the runner's 3 sessions: the runner is version 0.1.1, too old for it. They keep running. Restart it to use sessions here; that ends them.");
});

it('says nothing of a runner of the app\'s own build, or one that does not run', () => {
  expect(runnerLine(runner({ differs: false }), 3, '0.2.0')).toBeNull();
  expect(runnerLine(runner({ running: false }), 0, '0.2.1')).toBeNull();
});

it('says what the automatic restart of the service did', () => {
  expect(serviceLine(null)).toBeNull();
  expect(serviceLine({ kind: 'failed', from: '0.2.0', error: 'The harness service did not start: gone', at: 0 })).toBe('Agent MCR tried to restart the harness service of version 0.2.0: The harness service did not start: gone');
  expect(serviceLine({ kind: 'updated', from: '0.2.0', to: '0.2.1', at: Date.UTC(2026, 10, 30, 10, 42) })).toMatch(/^Updated to 0\.2\.1 at .+ \(it was 0\.2\.0\)\.$/);
  expect(serviceLine({ kind: 'unchanged', version: '0.2.0', at: 0 })).toBe('Agent MCR restarted the harness service once, and it came back as version 0.2.0. Its LaunchAgent file (below) may name another copy of the app.');
  expect(serviceLine({ kind: 'other_copy', exe: '/Users/me/work/agent-mcr/Agent MCR.app/Contents/MacOS/agent-mcr', version: '0.2.0' }))
    .toBe('The harness service runs from another copy of Agent MCR (~/work/agent-mcr/Agent MCR.app/Contents/MacOS/agent-mcr). Quit that copy and stop its background processes first.');
});

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

const shown = async (background: Background) => {
  vi.mocked(harnessApi.background).mockResolvedValue(background);
  await act(async () => root.render(<BackgroundPanel onStopped={() => {}}/>));
};
const restartButton = () => [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('Restart now'));

it('offers the restart for a runner of another build and asks Rust, which shows the dialog', async () => {
  await shown({ consent: 'allowed', units: [runner(), service()], sessions: 2, app: { version: '0.2.1', build: 'b' }, serviceUpdate: { kind: 'updated', from: '0.2.0', to: '0.2.1', at: 0 } });
  expect(host.textContent).toContain('The runner is version 0.2.0 and holds 2 sessions; it updates when they end.');
  expect(host.textContent).toContain('Updated to 0.2.1 at');
  vi.mocked(harnessApi.restartRunner).mockResolvedValue(null);
  await act(async () => restartButton()!.click());
  expect(harnessApi.restartRunner).toHaveBeenCalledTimes(1);
  // Cancelled in the dialog: nothing is read again
  expect(harnessApi.background).toHaveBeenCalledTimes(1);
});

it('tells Live which sessions the restart resumed under new ids, and reads the panel again (MCR-271)', async () => {
  await shown({ consent: 'allowed', units: [runner(), service()], sessions: 2, app: { version: '0.2.1', build: 'b' }, serviceUpdate: null });
  const moved: unknown[] = [];
  const listen = (e: Event) => moved.push((e as CustomEvent).detail);
  window.addEventListener(SESSIONS_MOVED, listen);
  try {
    vi.mocked(harnessApi.restartRunner).mockResolvedValue({ moved: { r1: 'r2' } });
    await act(async () => restartButton()!.click());
    expect(moved).toEqual([{ r1: 'r2' }]);
    expect(harnessApi.background).toHaveBeenCalledTimes(2);
    // Cancelled: nothing is moved
    vi.mocked(harnessApi.restartRunner).mockResolvedValue(null);
    await act(async () => restartButton()!.click());
    expect(moved).toHaveLength(1);
  } finally { window.removeEventListener(SESSIONS_MOVED, listen); }
});

it('offers no restart when the runner is the app\'s build', async () => {
  await shown({ consent: 'allowed', units: [runner({ differs: false, version: '0.2.1' }), service()], sessions: 2, app: { version: '0.2.1', build: 'b' }, serviceUpdate: null });
  expect(restartButton()).toBeUndefined();
  expect(host.textContent).not.toContain('updates when they end');
});
