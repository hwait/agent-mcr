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
/** Sessions whose last attach is kept; the oldest goes first. */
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
  /** The replay has all arrived (said), or a pause ended it (estimated) */
  done: boolean;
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

  constructor(since: number | null, n: number, at: number) {
    this.count = { since, from: null, said: null, replay: 0, done: false, n, at };
  }

  /** The start frame. Returns whether the count changed. */
  start(from: number | null, said: number | null, now: number): boolean {
    if (this.started) return false;
    this.started = true;
    this.last = now;
    Object.assign(this.count, { from, said, done: said === 0 });
    return true;
  }

  /** A data frame of `length` bytes. Returns whether the count changed. */
  data(length: number, now: number): boolean {
    const c = this.count;
    if (c.done || length === 0) return false;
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
}

/** The last attach of each session, for the Usage pane. */
export class AttachCounts {
  private bySession = new Map<string, AttachCount>();
  private listeners = new Set<() => void>();

  constructor(private max = MAX_COUNTED) {}

  /** A new attach of `id`: its counter, whose changes are told through `changed`. */
  begin(id: string, since: number | null, at = Date.now()): AttachCounter {
    const n = (this.bySession.get(id)?.n ?? 0) + 1;
    const counter = new AttachCounter(since, n, at);
    this.bySession.delete(id);
    this.bySession.set(id, counter.count);
    while (this.bySession.size > this.max) this.bySession.delete(this.bySession.keys().next().value as string);
    this.changed();
    return counter;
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

/** One line for the Usage pane: kind, `since` and `from`, and the replay. */
export function attachLine(c: AttachCount): string {
  const kind = attachKind(c);
  const where = c.since === null
    ? `from ${c.from ?? 'not said'}`
    : `since ${c.since} → from ${c.from ?? 'not said'}`;
  const replay = c.said !== null
    ? `replay ${bytes(c.replay)}${c.done ? '' : ` of ${bytes(c.said)}`}`
    : `replay ~${bytes(c.replay)}${c.done ? '' : '+'} (not said by runner)`;
  return `${kind} · ${where} · ${replay}`;
}
