import { describe, expect, it, vi } from 'vitest';
import { AttachCounter, AttachCounts, attachKind, attachLine, BURST_GAP_MS } from './attachCount';

describe('one attach counted (MCR-155)', () => {
  it('counts the replay the runner said, and nothing of the live output after it, also in the same frame', () => {
    const c = new AttachCounter(null, 1, 0);
    expect(c.start(0, 30, 0)).toBe(true);
    expect(c.data(20, 1)).toBe(true);
    // The gatherer may put the replay's end and the first live bytes in one frame
    expect(c.data(25, 2)).toBe(true);
    expect(c.count).toMatchObject({ since: null, from: 0, said: 30, replay: 30, done: true });
    // Live output: no change
    expect(c.data(4000, 3)).toBe(false);
    expect(c.count.replay).toBe(30);
  });

  it('is done at once when the runner says there is no replay', () => {
    const c = new AttachCounter(500, 2, 0);
    c.start(500, 0, 0);
    expect(c.count).toMatchObject({ replay: 0, done: true });
    expect(c.data(100, 1)).toBe(false);
    expect(c.count.replay).toBe(0);
  });

  it('estimates the replay of a runner that does not say it: the frames before the first pause', () => {
    const c = new AttachCounter(500, 1, 0);
    c.start(500, null, 1000);
    c.data(10, 1001);
    c.data(20, 1001 + BURST_GAP_MS);
    expect(c.count).toMatchObject({ said: null, replay: 30, done: false });
    // After a pause: live, and the estimate ends
    expect(c.data(99, 1002 + 2 * BURST_GAP_MS)).toBe(true);
    expect(c.count).toMatchObject({ replay: 30, done: true });
    expect(c.data(5, 1003 + 2 * BURST_GAP_MS)).toBe(false);
  });

  it('estimates no replay when the first frame comes after a pause', () => {
    const c = new AttachCounter(500, 1, 0);
    c.start(500, null, 0);
    c.data(40, BURST_GAP_MS + 1);
    expect(c.count).toMatchObject({ replay: 0, done: true });
  });

  it('takes only the first start frame, and no end-of-stream frame', () => {
    const c = new AttachCounter(null, 1, 0);
    c.start(0, 10, 0);
    expect(c.start(99, 99, 1)).toBe(false);
    expect(c.data(0, 1)).toBe(false);
    expect(c.count).toMatchObject({ from: 0, said: 10, replay: 0 });
  });

  it('tells fresh, since and fell back apart', () => {
    expect(attachKind({ since: null, from: 0 })).toBe('fresh');
    expect(attachKind({ since: 40, from: 40 })).toBe('since');
    // The ring no longer held offset 40, or the runner did not say where it started
    expect(attachKind({ since: 40, from: 7 })).toBe('fell back');
    expect(attachKind({ since: 40, from: null })).toBe('fell back');
  });

  it('says it in one line, marking an estimate and a replay still on its way', () => {
    const at = 0;
    expect(attachLine({ since: 4096, from: 4096, said: 2048, replay: 2048, done: true, n: 2, at })).toBe('since · since 4096 → from 4096 · replay 2.0 KB');
    expect(attachLine({ since: null, from: 0, said: 3 * 1024 * 1024, replay: 1024, done: false, n: 1, at })).toBe('fresh · from 0 · replay 1.0 KB of 3.0 MB');
    expect(attachLine({ since: 10, from: null, said: null, replay: 900, done: false, n: 3, at })).toBe('fell back · since 10 → from not said · replay ~900 B+ (not said by runner)');
  });
});

describe('the last attach of each session', () => {
  it('numbers the attaches of a session, tells listeners, and keeps a bounded number of sessions', () => {
    const counts = new AttachCounts(2);
    const told = vi.fn();
    const stop = counts.subscribe(told);
    counts.begin('a', null, 1);
    const again = counts.begin('a', 10, 2);
    expect(told).toHaveBeenCalledTimes(2);
    again.start(10, 3, 0); again.data(3, 0);
    expect(counts.get('a')).toMatchObject({ n: 2, since: 10, replay: 3, done: true });
    // A copy: what a reader holds does not change under it
    const held = counts.get('a');
    counts.begin('b', null); counts.begin('c', null);
    expect(counts.get('a')).toBeNull();
    expect(held?.n).toBe(2);
    expect(counts.get('c')?.n).toBe(1);
    stop();
    counts.begin('d', null);
    expect(told).toHaveBeenCalledTimes(4);
  });
});
