import { beforeEach, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));

import { harnessApi } from './harness';

beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue({}); });

// MCR-318: what the New agent dialog chose reaches the command, and a start that chose nothing sends nothing
it('passes the plan choice of a start to harness_spawn, and leaves it out when none was made', async () => {
  await harnessApi.spawn('claude', '/w', 120, 32, undefined, undefined, true);
  expect(invoke).toHaveBeenLastCalledWith('harness_spawn', { profile: 'claude', cwd: '/w', cols: 120, rows: 32, resume: undefined, supervisor: null, plan: true });
  await harnessApi.spawn('claude', '/w', 120, 32, undefined, undefined, false);
  expect(invoke).toHaveBeenLastCalledWith('harness_spawn', { profile: 'claude', cwd: '/w', cols: 120, rows: 32, resume: undefined, supervisor: null, plan: false });
  await harnessApi.spawn('claude', '/w', 120, 32);
  const last = invoke.mock.calls[invoke.mock.calls.length - 1];
  expect(last).toEqual(['harness_spawn', { profile: 'claude', cwd: '/w', cols: 120, rows: 32, resume: undefined, supervisor: null }]);
  expect('plan' in last[1]).toBe(false);
});
