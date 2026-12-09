// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import UpdateBar from './UpdateBar';
import { harnessApi, type Background } from '../utils/harness';
import { RUNNER_ASKED, UPDATE_LAST, UPDATE_LOOK } from '../utils/update';

vi.mock('../utils/harness', async importOriginal => ({
  ...await importOriginal<object>(),
  harnessApi: { background: vi.fn(), restartRunner: vi.fn(), updateCheck: vi.fn(), install: vi.fn(), updateReplaced: vi.fn(), updateRestart: vi.fn() },
}));

const background = (differs: boolean): Background => ({
  consent: 'allowed', sessions: 3, app: { version: '0.3.1', build: 'b1' },
  units: [{ name: 'runner', label: 'Runner', plist: null, installed: true, running: true, pid: 1, since: null, version: '0.3.0', exe: null, differs }],
});

let root: Root; let host: HTMLDivElement;
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const button = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent === name) as HTMLButtonElement | undefined;
const started = vi.fn();
const render = async (home = '/Users/me') => { await act(async () => root.render(<UpdateBar home={home} ready onStarted={started}/>)); await flush(); };

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  vi.mocked(harnessApi.background).mockResolvedValue(background(false));
  vi.mocked(harnessApi.updateCheck).mockResolvedValue({ via: 'brew', running: '0.3.0', latest: '0.3.1', newer: true, installed: '0.3.0', install: 'agent-mcr-update' });
  vi.mocked(harnessApi.install).mockResolvedValue({ id: 'up1' } as never);
  started.mockReset();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it('offers a newer version, asks once more, then runs the update line and shows its terminal; the window stays', async () => {
  await render();
  expect(host.textContent).toContain('Agent MCR 0.3.1 is out; this is 0.3.0.');
  // A pending update is offered again at the next open, not a day later
  expect(localStorage.getItem(UPDATE_LAST)).toBeNull();
  await act(async () => button('Update…')!.click()); await flush();
  expect(host.textContent).toContain('brew upgrade --cask agent-mcr');
  expect(harnessApi.install).not.toHaveBeenCalled();
  await act(async () => button('Update now')!.click()); await flush();
  expect(harnessApi.install).toHaveBeenCalledWith('agent-mcr-update', '/Users/me', 120, 32);
  expect(started).toHaveBeenCalledWith('up1');
  expect(harnessApi.updateRestart).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain('Update now');
});

it('stays quiet when nothing is newer, when Homebrew did not install it, and while turned off', async () => {
  vi.mocked(harnessApi.updateCheck).mockResolvedValueOnce({ via: 'brew', running: '0.3.1', latest: '0.3.1', newer: false });
  await render();
  expect(host.textContent).toBe('');
  expect(Number(localStorage.getItem(UPDATE_LAST))).toBeGreaterThan(0);
  await act(async () => root.unmount()); root = createRoot(host); localStorage.clear();
  vi.mocked(harnessApi.updateCheck).mockResolvedValueOnce({ via: null, running: '0.3.0' });
  await render();
  expect(host.textContent).toBe('');
  await act(async () => root.unmount()); root = createRoot(host); localStorage.clear();
  localStorage.setItem(UPDATE_LOOK, 'off');
  await render();
  expect(harnessApi.updateCheck).toHaveBeenCalledTimes(2);
});

it('Later hides the offer; a failed start keeps the window open and says why', async () => {
  await render();
  await act(async () => button('Later')!.click()); await flush();
  expect(host.textContent).toBe('');
  await act(async () => root.unmount()); root = createRoot(host); localStorage.clear();
  vi.mocked(harnessApi.install).mockRejectedValueOnce(new Error('Install brew first'));
  await render();
  await act(async () => button('Update…')!.click()); await flush();
  await act(async () => button('Update now')!.click()); await flush();
  expect(host.querySelector('[role="alert"]')!.textContent).toBe('Install brew first');
  expect(started).not.toHaveBeenCalled();
});

it('asks about a runner of another build once per build, and keeps its line after Later', async () => {
  vi.mocked(harnessApi.background).mockResolvedValue(background(true));
  vi.mocked(harnessApi.restartRunner).mockResolvedValue(null);
  await render();
  expect(harnessApi.restartRunner).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(RUNNER_ASKED)).toBe('0.3.1/b1');
  expect(host.textContent).toContain('The runner is version 0.3.0 and holds 3 sessions');
  // The next open of the same build does not ask again; the line stays with its button
  await act(async () => root.unmount()); root = createRoot(host);
  await render();
  expect(harnessApi.restartRunner).toHaveBeenCalledTimes(1);
  await act(async () => button('Restart now (restarts 3 sessions)…')!.click()); await flush();
  expect(harnessApi.restartRunner).toHaveBeenCalledTimes(2);
});

it('reinstalls when Homebrew already records the newest version', async () => {
  vi.mocked(harnessApi.updateCheck).mockResolvedValueOnce({ via: 'brew', running: '0.2.9', latest: '0.3.0', newer: true, installed: '0.3.0', install: 'agent-mcr-reinstall' });
  await render();
  await act(async () => button('Update…')!.click()); await flush();
  expect(host.textContent).toContain('brew reinstall --cask agent-mcr');
  await act(async () => button('Update now')!.click()); await flush();
  expect(harnessApi.install).toHaveBeenCalledWith('agent-mcr-reinstall', '/Users/me', 120, 32);
});
