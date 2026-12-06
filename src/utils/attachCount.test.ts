import { describe, expect, it, vi } from 'vitest';
import { AttachCounter, AttachCounts, attachKind, attachLine, attachTitle, BURST_GAP_MS } from './attachCount';

describe('one attach counted (MCR-155)', () => {
  it('counts the replay the runner said, and nothing of the live output after it, also in the same frame', () => {
    const c = new AttachCounter(null, 0);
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
    const c = new AttachCounter(500, 0);
    c.start(500, 0, 0);
    expect(c.count).toMatchObject({ replay: 0, done: true });
    expect(c.data(100, 1)).toBe(false);
    expect(c.count.replay).toBe(0);
  });

  it('estimates the replay of a runner that does not say it: the frames before the first pause', () => {
    const c = new AttachCounter(500, 0);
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
    const c = new AttachCounter(500, 0);
    c.start(500, null, 0);
    c.data(40, BURST_GAP_MS + 1);
    expect(c.count).toMatchObject({ replay: 0, done: true });
  });

  it('takes only the first start frame', () => {
    const c = new AttachCounter(null, 0);
    c.start(0, 10, 0);
    expect(c.start(99, 99, 1)).toBe(false);
    expect(c.count).toMatchObject({ from: 0, said: 10, replay: 0, done: false, cut: null });
  });

  it('ends a said replay the stream or the view stopped short as cut off, with the bytes it got (review 18379)', () => {
    // The end-of-stream frame (an empty buffer) after 6 of 400 bytes
    const ended = new AttachCounter(null, 0);
    ended.start(0, 400, 0);
    ended.data(6, 1);
    expect(ended.data(0, 2)).toBe(true);
    expect(ended.count).toMatchObject({ said: 400, replay: 6, done: true, cut: 'ended' });
    expect(attachLine(ended.count)).toBe('fresh · from 0 · replay 6 B of 400 B, cut off');
    expect(attachTitle(ended.count)).toBe('since not asked, from 0, replay 6 bytes of 400 the runner said, cut off: the stream ended first');
    // The view closed after 6 of 400; what comes later is not its
    const closed = new AttachCounter(10, 0);
    closed.start(10, 400, 0);
    closed.data(6, 1);
    expect(closed.end('closed')).toBe(true);
    expect(closed.data(394, 2)).toBe(false);
    expect(closed.count).toMatchObject({ replay: 6, done: true, cut: 'closed' });
    expect(attachTitle(closed.count)).toBe('since 10, from 10, replay 6 bytes of 400 the runner said, cut off: the view closed first');
    // A replay that had all come is complete, whatever stops later
    const whole = new AttachCounter(null, 0);
    whole.start(0, 5, 0);
    whole.data(5, 1);
    expect(whole.data(0, 2)).toBe(false);
    expect(whole.end('closed')).toBe(false);
    expect(whole.count).toMatchObject({ replay: 5, done: true, cut: null });
    // An attach the runner never answered has nothing to end
    expect(new AttachCounter(3, 0).end('closed')).toBe(false);
  });

  it('ends an estimate at the end of the stream or the view closing with the bytes that came, never cut off (reviews 18379, 18383)', () => {
    const ended = new AttachCounter(null, 0);
    ended.start(0, null, 0);
    ended.data(12, 1);
    // An ended session's runner writes its tail and closes: all of it came
    expect(ended.data(0, 101)).toBe(true);
    expect(ended.count).toMatchObject({ replay: 12, done: true, cut: null });
    expect(attachLine(ended.count)).toBe('fresh · from 0 · replay ~12 B (not said by runner)');
    expect(attachTitle(ended.count)).not.toContain('still arriving');
    const closed = new AttachCounter(null, 0);
    closed.start(0, null, 0);
    closed.data(12, 1);
    // The runner did not say a size: nothing is known to be missing, the close only ends the estimate
    expect(closed.end('closed')).toBe(true);
    expect(closed.count).toMatchObject({ replay: 12, done: true, cut: null });
    expect(attachLine(closed.count)).toBe('fresh · from 0 · replay ~12 B (not said by runner)');
    expect(attachTitle(closed.count)).toBe('since not asked, from 0, replay 12 bytes, estimated: the runner did not say');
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
    expect(attachLine({ since: 4096, from: 4096, said: 2048, replay: 2048, done: true, cut: null, n: 2, at })).toBe('since · since 4096 → from 4096 · replay 2.0 KB');
    expect(attachLine({ since: null, from: 0, said: 3 * 1024 * 1024, replay: 1024, done: false, cut: null, n: 1, at })).toBe('fresh · from 0 · replay 1.0 KB of 3.0 MB');
    expect(attachLine({ since: 10, from: null, said: null, replay: 900, done: false, cut: null, n: 3, at })).toBe('fell back · since 10 → from not said · replay ~900 B+ (not said by runner)');
  });
});

describe('the last attach of each session', () => {
  const answered = (counts: AttachCounts, id: string, since: number | null, from: number, said: number) => {
    const c = counts.begin(since);
    c.start(from, said, 0);
    counts.publish(id, c);
    return c;
  };

  it('shows an attach only once the runner answered, numbered, and tells listeners then', () => {
    const counts = new AttachCounts();
    const told = vi.fn();
    const stop = counts.subscribe(told);
    answered(counts, 'a', null, 0, 10);
    // A since attach that never got its answer (refused, or its view let go): nothing changes
    counts.begin(10);
    expect(told).toHaveBeenCalledTimes(1);
    expect(counts.get('a')).toMatchObject({ n: 1, since: null, from: 0 });
    expect(attachKind(counts.get('a')!)).toBe('fresh');
    const again = answered(counts, 'a', 10, 10, 3);
    again.data(3, 0);
    expect(counts.get('a')).toMatchObject({ n: 2, since: 10, replay: 3, done: true });
    // A copy: what a reader holds does not change under it
    const held = counts.get('a');
    again.data(5, 1);
    expect(held?.replay).toBe(3);
    stop();
    answered(counts, 'b', null, 0, 1);
    expect(told).toHaveBeenCalledTimes(2);
  });

  it('never evicts the count of a session with an open view; past the cap the oldest without one go', () => {
    const counts = new AttachCounts(64);
    counts.hold('open');
    answered(counts, 'open', null, 0, 10);
    answered(counts, 'closed', null, 0, 10);
    for (let i = 0; i < 64; i++) answered(counts, `s${i}`, null, 0, 1);
    expect(counts.get('open')).toMatchObject({ n: 1, from: 0 });
    expect(counts.get('closed')).toBeNull();
    expect(counts.get('s0')).toBeNull();
    expect(counts.get('s63')).not.toBeNull();
    // Two views of one session: the count may go only after both closed
    counts.hold('open');
    counts.release('open');
    answered(counts, 's64', null, 0, 1);
    expect(counts.get('open')).not.toBeNull();
    counts.release('open');
    // Closed, it is the oldest: kept while the table is within the cap, the first to go past it
    expect(counts.get('open')).not.toBeNull();
    answered(counts, 's65', null, 0, 1);
    expect(counts.get('open')).toBeNull();
    expect(counts.get('s2')).not.toBeNull();
  });

  it('gives the exact bytes in the tooltip, which the line rounds', () => {
    const at = 0;
    expect(attachLine({ since: 7, from: 7, said: 1537, replay: 1537, done: true, cut: null, n: 1, at })).toContain('1.5 KB');
    expect(attachTitle({ since: 7, from: 7, said: 1537, replay: 1537, done: true, cut: null, n: 1, at })).toBe('since 7, from 7, replay 1537 bytes of 1537 the runner said');
    expect(attachTitle({ since: null, from: null, said: null, replay: 1536, done: false, cut: null, n: 1, at })).toBe('since not asked, from not said, replay 1536 bytes, estimated: the runner did not say, still arriving');
  });
});
