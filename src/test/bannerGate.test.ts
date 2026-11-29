import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLICK_FIRST, FakeHold, HELD, type Input } from './bannerGate';

type Step = { click?: string | null; at?: number; issued?: boolean; input?: Input; ack?: boolean; write?: string; expect?: string; held?: boolean; session?: string | null };
const cases = JSON.parse(readFileSync(new URL('../../src-tauri/src/banner_cases.json', import.meta.url), 'utf8')) as { name: string; armed?: boolean; steps: Step[] }[];
const rust = readFileSync(new URL('../../src-tauri/src/banner.rs', import.meta.url), 'utf8');

describe('the fake banner hold', () => {
  it.each(cases.map(c => [c.name, c] as const))('follows the shared case: %s', (_, c) => {
    const hold = new FakeHold();
    hold.armed = c.armed !== false;
    let clock = 0;
    c.steps.forEach((step, i) => {
      clock += 10;
      const at = step.at ?? clock;
      const place = `${c.name}, step ${i}`;
      if ('click' in step) expect(hold.click(step.click ?? null, at) !== null, place).toBe(step.issued !== false);
      else if (step.input) hold.input(step.input, at);
      else {
        const refusal = hold.check(step.ack ? { ack: true } : { write: step.write! });
        expect(refusal === null ? 'allow' : refusal === HELD ? 'held' : refusal === CLICK_FIRST ? 'click' : refusal, place).toBe(step.expect);
      }
      if (step.held !== undefined) expect(hold.snapshot().held, place).toBe(step.held);
      if ('session' in step) expect(hold.snapshot().session, place).toBe(step.session);
    });
  });

  it('refuses in the words of the app', () => {
    expect(rust).toContain(`pub const HELD: &str = "${HELD}";`);
    expect(rust).toContain(`pub const CLICK_FIRST: &str = "${CLICK_FIRST}";`);
  });
});
