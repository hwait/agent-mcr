import { describe, expect, it } from 'vitest';
import type { Background, BackgroundUnit } from './harness';
import { DAY_MS, asksRunner, buildKey, dueForCheck, releaseUrl } from './update';

const runner = (over: Partial<BackgroundUnit> = {}): BackgroundUnit => ({ name: 'runner', label: 'Runner', plist: null, installed: true, running: true, pid: 1, since: null, version: '0.2.3', exe: null, differs: true, ...over });
const bg = (over: Partial<Background> = {}): Background => ({ consent: 'allowed', units: [runner()], sessions: 3, app: { version: '0.3.1', build: 'b1' }, ...over });

describe('update', () => {
  it('asks Homebrew at most once a day, and never while it is turned off', () => {
    const now = 10 * DAY_MS;
    expect(dueForCheck(now, null, null)).toBe(true);
    expect(dueForCheck(now, String(now - DAY_MS + 1), null)).toBe(false);
    expect(dueForCheck(now, String(now - DAY_MS), null)).toBe(true);
    expect(dueForCheck(now, 'garbage', null)).toBe(true);
    expect(dueForCheck(now, String(now + DAY_MS), null), 'a clock set back').toBe(true);
    expect(dueForCheck(now, null, 'off')).toBe(false);
  });

  it('asks about the runner once per build, only when it runs another build', () => {
    expect(buildKey(bg())).toBe('0.3.1/b1');
    expect(asksRunner(bg(), null)).toBe(true);
    expect(asksRunner(bg(), '0.3.1/b1')).toBe(false);
    expect(asksRunner(bg(), '0.3.0/b0'), 'a later build asks again').toBe(true);
    expect(asksRunner(bg({ units: [runner({ differs: false })] }), null)).toBe(false);
    expect(asksRunner(bg({ units: [runner({ differs: false, tooOld: true })] }), null)).toBe(true);
    expect(asksRunner(bg({ units: [runner({ running: false })] }), null)).toBe(false);
    expect(asksRunner(bg({ consent: 'stopped' }), null)).toBe(false);
    expect(asksRunner(bg({ app: undefined }), null)).toBe(false);
  });

  it('links a release by its tag', () => {
    expect(releaseUrl('0.3.1')).toBe('https://github.com/lambda-house/agent-mcr/releases/tag/v0.3.1');
  });
});
