/**
 * What each terminal attach got (MCR-155): whether it asked `since`, the
 * `from` the runner answered, and the replay bytes that came before the first
 * live byte. Numbers only, kept in the window for the Usage pane; never sent
 * anywhere, stored or logged.
 *
 * The runner says how many replay bytes it writes (`replay` in its attach
 * reply, MCR-155). A runner from before it does not: then the replay is
 * estimated as the frames that came without a pause of `BURST_GAP_MS`, and
 * marked so. That estimate can take in live output, such as the repaint an
 * agent sends after the pane re-sends its size.
 */

/** A pause between frames that ends an estimated replay. */
export const BURST_GAP_MS = 50;
/** Sessions whose last attach is kept: past it the oldest of those with no open view goes first. */
export const MAX_COUNTED = 64;

export type AttachCount = {
  /** The offset asked for (`since`), or null for a new terminal */
  since: number | null;
  /** Where the runner started; null when it did not say */
  from: number | null;
  /** Replay bytes the runner said it writes; null when it did not say */
  said: number | null;
  /** Replay bytes received before the first live byte */
  replay: number;
  /** The replay has all arrived (said), or a pause, the stream's end or the view closing ended it (estimated), or receipt stopped short (`cut`) */
  done: boolean;
  /**
   * Receipt stopped short of the bytes the runner said: the stream ended or
   * the view closed first. `replay` holds what came. Never set for an
   * estimate: without a said size nothing is known to be missing (review 18383).
   */
  cut: 'ended' | 'closed' | null;
  /** This session's attaches in this window, this one included */
  n: number;
  /** When it attached (ms since 1970) */
  at: number;
};

export type AttachKind = 'fresh' | 'since' | 'fell back';

/** Fresh (no `since`), `since` honoured (the runner started there), or fell back to a full replay. */
export function attachKind(c: Pick<AttachCount, 'since' | 'from'>): AttachKind {
  if (c.since === null) return 'fresh';
  return c.from === c.since ? 'since' : 'fell back';
}

/** Counts one attach's bytes; pure, `now` is passed in (performance.now() in the app). */
export class AttachCounter {
  readonly count: AttachCount;
  private last = 0;
  private started = false;

  constructor(since: number | null, at: number) {
    this.count = { since, from: null, said: null, replay: 0, done: false, cut: null, n: 0, at };
  }

  /** The start frame. Returns whether the count changed. */
  start(from: number | null, said: number | null, now: number): boolean {
    if (this.started) return false;
    this.started = true;
    this.last = now;
    Object.assign(this.count, { from, said, done: said === 0 });
    return true;
  }

  /** A data frame of `length` bytes; an empty one is the end of the stream. Returns whether the count changed. */
  data(length: number, now: number): boolean {
    if (length === 0) return this.end('ended');
    const c = this.count;
    if (c.done) return false;
    if (c.said !== null) {
      c.replay += Math.min(length, c.said - c.replay);
      c.done = c.replay >= c.said;
      return true;
    }
    // Estimated: a frame after a pause (from the start frame or the frame before) is live, and ends the replay
    const gap = now - this.last;
    this.last = now;
    if (this.started && gap > BURST_GAP_MS) {
      c.done = true;
    } else {
      c.replay += length;
    }
    return true;
  }

  /**
   * Receipt stopped: the stream ended, or the view closed. A replay still
   * arriving is done from now on, with the bytes that came. Only a said
   * replay is known to be short then (`cut`); an estimate just ends
   * (review 18383). Returns whether the count changed.
   */
  end(why: 'ended' | 'closed'): boolean {
    const c = this.count;
    if (!this.started || c.done) return false;
    c.done = true;
    if (c.said !== null) c.cut = why;
    return true;
  }
}

/**
 * The last completed attach of each session, for the Usage pane. An attach
 * counts from its start frame on (`publish`): one that failed, or whose view
 * was let go before the runner answered, never replaces the last count, so
 * it is never shown as fresh, since or fell back. A session with an open view
 * (`hold`) keeps its count; past `max`, the oldest of the others go.
 */
export class AttachCounts {
  private bySession = new Map<string, AttachCount>();
  private held = new Map<string, number>();
  private listeners = new Set<() => void>();

  constructor(private max = MAX_COUNTED) {}

  /** A new attach: its counter, not shown until `publish`. */
  begin(since: number | null, at = Date.now()): AttachCounter {
    return new AttachCounter(since, at);
  }

  /** The runner answered `counter`'s attach of `id`: it is the session's count from now on. */
  publish(id: string, counter: AttachCounter) {
    counter.count.n = (this.bySession.get(id)?.n ?? 0) + 1;
    this.bySession.delete(id);
    this.bySession.set(id, counter.count);
    this.trim();
    this.changed();
  }

  /** A view of `id` is open: its count stays until `release`. */
  hold(id: string) { this.held.set(id, (this.held.get(id) ?? 0) + 1); }

  /** A view of `id` closed. */
  release(id: string) {
    const n = (this.held.get(id) ?? 0) - 1;
    if (n > 0) this.held.set(id, n);
    else this.held.delete(id);
    this.trim();
  }

  private trim() {
    for (const id of [...this.bySession.keys()]) {
      if (this.bySession.size <= this.max) return;
      if (!this.held.has(id)) this.bySession.delete(id);
    }
  }

  /** A copy, so React sees a new object when it changed. */
  get(id: string): AttachCount | null {
    const c = this.bySession.get(id);
    return c ? { ...c } : null;
  }

  changed() { for (const listener of this.listeners) listener(); }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}

export const attachCounts = new AttachCounts();

const bytes = (n: number) => n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;

/** The exact figures, for the line's tooltip: the line rounds bytes. */
export function attachTitle(c: AttachCount): string {
  const replay = c.said !== null
    ? `replay ${c.replay} bytes of ${c.said} the runner said`
    : `replay ${c.replay} bytes, estimated: the runner did not say`;
  const state = c.cut ? `, cut off: the ${c.cut === 'closed' ? 'view closed' : 'stream ended'} first` : c.done ? '' : ', still arriving';
  return `since ${c.since ?? 'not asked'}, from ${c.from ?? 'not said'}, ${replay}${state}`;
}

/** One line for the Usage pane: kind, `since` and `from`, and the replay. */
export function attachLine(c: AttachCount): string {
  const kind = attachKind(c);
  const where = c.since === null
    ? `from ${c.from ?? 'not said'}`
    : `since ${c.since} → from ${c.from ?? 'not said'}`;
  const cut = c.cut ? ', cut off' : '';
  const replay = c.said !== null
    ? `replay ${bytes(c.replay)}${c.done && !c.cut ? '' : ` of ${bytes(c.said)}`}${cut}`
    : `replay ~${bytes(c.replay)}${c.done ? '' : '+'} (not said by runner)`;
  return `${kind} · ${where} · ${replay}`;
}
