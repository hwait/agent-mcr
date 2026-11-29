/**
 * The app's banner hold (src-tauri/src/banner.rs, MCR-180) for the page's
 * tests: the same states and refusals, behind a fake `invoke`. It runs the
 * same table of cases as the Rust test (banner_cases.json,
 * bannerGate.test.ts), so the fake cannot drift from the hold it stands for.
 */
export const HELD = 'Held: a banner brought Agent MCR forward. Nothing is sent on your behalf until you click, type or scroll in the app.';
export const CLICK_FIRST = 'Click into the terminal to type there: a banner brought Agent MCR forward, and keys reach a session only after a click.';

export type Input = 'key' | 'click' | 'scroll';
export type Snapshot = { at: number; held: boolean; session: string | null };

export function reportKind(data: string): 'presence' | 'answer' | null {
  if (data === '\x1b[I' || data === '\x1b[O' || data.startsWith('\x1b[<') || data.startsWith('\x1b[M')) return 'presence';
  if (data.startsWith('\x1b]') || data.startsWith('\x1bP') || (data.startsWith('\x1b[') && data.length > 3 && /[Rcynt]$/.test(data))) return 'answer';
  return null;
}

export class FakeHold {
  armed = true;
  state: 'open' | 'held' | 'unclicked' = 'open';
  session: string | null = null;
  at = 0;

  click(session: string | null, at: number): Snapshot | null {
    if (!this.armed || at <= this.at) return null;
    this.state = 'held'; this.session = session; this.at = at;
    return this.snapshot();
  }

  input(input: Input, at: number): Snapshot | null {
    if (this.state === 'open') return null;
    const held = this.state === 'held';
    this.state = input === 'click' ? 'open' : 'unclicked';
    if (!held) return null;
    this.session = null;
    this.at = Math.max(at, this.at + 1);
    return this.snapshot();
  }

  snapshot(): Snapshot {
    const held = this.state === 'held';
    return { at: this.at, held, session: held ? this.session : null };
  }

  /** null: it may leave; else the refusal */
  check(exit: { ack: true } | { write: string }): string | null {
    if (this.state === 'open') return null;
    if ('ack' in exit) return this.state === 'held' ? HELD : null;
    const kind = reportKind(exit.write);
    if (kind === 'presence') return HELD;
    if (this.state === 'held' || kind === 'answer') return null;
    return CLICK_FIRST;
  }
}
