// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UpdateRun } from './UpdateRun';
import { harnessApi, type Hosted } from '../utils/harness';

vi.mock('../utils/harness', async importOriginal => ({
  ...await importOriginal<object>(),
  harnessApi: { updateReplaced: vi.fn(), updateRestart: vi.fn() },
}));

let root: Root; let host: HTMLDivElement;
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const session = (exit: Hosted['exit']) => ({ id: 'up1', exit, meta: { install: 'agent-mcr-update' } }) as unknown as Hosted;
const render = async (exit: Hosted['exit']) => { await act(async () => root.render(<UpdateRun session={session(exit)}/>)); await flush(); };

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  vi.mocked(harnessApi.updateRestart).mockResolvedValue();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it('starts the window again once the update ended well and replaced the app, and only then', async () => {
  vi.mocked(harnessApi.updateReplaced).mockResolvedValue(true);
  await render(null);
  expect(host.textContent).toContain('answer it there if it asks');
  expect(harnessApi.updateReplaced).not.toHaveBeenCalled();
  await render({ code: 0, signal: null, at: 1 });
  expect(harnessApi.updateRestart).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('starts again');
  // Asked once, also when the session list is read again
  await render({ code: 0, signal: null, at: 1 });
  expect(harnessApi.updateReplaced).toHaveBeenCalledTimes(1);
});

it('leaves the window as it is when the app was not replaced, or the update failed', async () => {
  vi.mocked(harnessApi.updateReplaced).mockResolvedValue(false);
  await render({ code: 0, signal: null, at: 1 });
  expect(harnessApi.updateRestart).not.toHaveBeenCalled();
  expect(host.textContent).toBe('The update finished.');
  await act(async () => root.unmount()); root = createRoot(host);
  await render({ code: 1, signal: null, at: 1 });
  expect(harnessApi.updateReplaced).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('ended with code 1');
});
