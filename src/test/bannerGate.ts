/**
 * The app's banner hold (src-tauri/src/banner.rs, MCR-180) for the page's
 * tests: the same states, stamps and refusals, behind a fake `invoke`. It
 * runs the same table as the Rust tests (banner_cases.json: which NSEvent
 * types are input, which writes are reports, and the cases with their
 * stamps; bannerGate.test.ts), so the fake cannot drift from the hold it
 * stands for.
 */
export const HELD = 'Held: a banner brought Agent MCR forward. Nothing is sent on your behalf until you click or type in the app.';
export const CLICK_FIRST = 'Click into the terminal to type there: a banner brought Agent MCR forward, and keys reach a session only after a click.';

export type Input = 'key' | 'click';
export type Snapshot = { at: number; held: boolean; session: string | null };
export type Kind = 'presence' | 'answer' | 'key-shaped' | 'key';

/** `input_of`: a key-down or a mouse button down, by its NSEventType */
export function inputOf(eventType: number): Input | null {
  if (eventType === 10) return 'key';
  if (eventType === 1 || eventType === 3 || eventType === 25) return 'click';
  return null;
}

/** `report_kind` */
export function reportKind(data: string): Kind {
  const wholeString = (data.startsWith('\x1b]') || data.startsWith('\x1bP')) && data.length > 2 && (data.endsWith('\x07') || data.endsWith('\x1b\\'));
  if (data === '\x1b[I' || data === '\x1b[O' || data.startsWith('\x1b[<') || data.startsWith('\x1b[M')) return 'presence';
  const modifier = /^\x1b\[1;(\d+)R$/.exec(data);
  if (modifier && Number(modifier[1]) >= 2 && Number(modifier[1]) <= 16) return 'key-shaped';
  if (wholeString || (data.startsWith('\x1b[') && data.length > 3 && /[Rcynt]$/.test(data))) return 'answer';
  return 'key';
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
