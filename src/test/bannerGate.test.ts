import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLICK_FIRST, FakeHold, HELD, inputOf, reportKind } from './bannerGate';

type Step = { click?: string | null; at?: number; issued?: boolean; event?: number; ack?: boolean; write?: string; expect?: string; snapshot?: unknown };
type Table = { events: [number, string | null][]; writes: [string, string][]; cases: { name: string; armed?: boolean; steps: Step[] }[] };
const table = JSON.parse(readFileSync(new URL('../../src-tauri/src/banner_cases.json', import.meta.url), 'utf8')) as Table;
const rust = readFileSync(new URL('../../src-tauri/src/banner.rs', import.meta.url), 'utf8');

describe('the fake banner hold, against the table the Rust hold runs', () => {
  it.each(table.events)('NSEventType %i is %s', (raw, expected) => {
    expect(inputOf(raw)).toBe(expected);
  });

  it.each(table.writes.map(([data, kind]) => [JSON.stringify(data), kind, data] as const))('%s is a %s', (_, kind, data) => {
    expect(reportKind(data)).toBe(kind);
  });

  it.each(table.cases.map(c => [c.name, c] as const))('follows the case: %s', (_, c) => {
    const hold = new FakeHold();
    hold.armed = c.armed !== false;
    let clock = 0;
    c.steps.forEach((step, i) => {
      clock += 10;
      const at = step.at ?? clock;
      const place = `${c.name}, step ${i}`;
      if ('click' in step) expect(hold.click(step.click ?? null, at) !== null, place).toBe(step.issued !== false);
      else if (step.event !== undefined) { const input = inputOf(step.event); if (input) hold.input(input, at); }
      else if (step.ack || step.write !== undefined) {
        const refusal = hold.check(step.ack ? { ack: true } : { write: step.write! });
        expect(refusal === null ? 'allow' : refusal === HELD ? 'held' : refusal === CLICK_FIRST ? 'click' : refusal, place).toBe(step.expect);
      }
      if (step.snapshot) expect(hold.snapshot(), place).toEqual(step.snapshot);
    });
  });

  it('the page tells both refusals of the hold, and only them', async () => {
    const { isBannerRefusal, isHeldRefusal } = await import('../utils/bannerHold');
    expect([HELD, CLICK_FIRST].map(isBannerRefusal)).toEqual([true, true]);
    expect([HELD, CLICK_FIRST].map(isHeldRefusal)).toEqual([true, false]);
    expect(isBannerRefusal('The terminal is detached')).toBe(false);
  });

  it('refuses in the words of the app', () => {
    expect(rust).toContain(`pub const HELD: &str = "${HELD}";`);
    expect(rust).toContain(`pub const CLICK_FIRST: &str = "${CLICK_FIRST}";`);
  });
});
