import { describe, expect, it } from 'vitest';
import type { Background, BackgroundUnit } from './harness';
import { DAY_MS, asksRunner, buildKey, dueForCheck, notesFor, releaseUrl, whatsNewSince } from './update';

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

describe('what changed', () => {
  it('says what changed since an older version, and nothing on a new install', () => {
    expect(whatsNewSince('0.3.1', '0.3.2', 'done')).toBe('0.3.1');
    expect(whatsNewSince('0.3.2', '0.3.2', 'done')).toBeNull();
    expect(whatsNewSince('0.4.0', '0.3.2', 'done')).toBeNull();
    // An install updated from a build that kept no version: this version's own notes
    expect(whatsNewSince(null, '0.3.2', 'done')).toBe('');
    expect(whatsNewSince(null, '0.3.2', 'shown')).toBeNull();
    expect(whatsNewSince(null, '0.3.2', undefined)).toBeNull();
  });

  it('reads a newer version\'s notes from the tap, only between the two versions', () => {
    const notes = '# Changelog\n\n## Agent MCR 0.5.0 (x)\n\n- five\n\n## Agent MCR 0.4.0 (x)\n\n- four\n\n## Agent MCR 0.3.2 (x)\n\n- three\n';
    expect(notesFor({ via: 'brew', running: '0.3.2', latest: '0.4.0', newer: true, notes }).map(r => r.version)).toEqual(['0.4.0']);
    expect(notesFor({ via: 'brew', running: '0.3.2', latest: '0.4.0', newer: true })).toEqual([]);
    expect(notesFor({ via: null, running: '0.3.2' })).toEqual([]);
  });
});
