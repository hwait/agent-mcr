import { describe, expect, it } from 'vitest';
import { adoptColour, hostedColourKey, isTileColour, setColour, TILE_COLOURS, type TileColour } from './tileColours';
import { normalizeLiveList } from '../store';
import type { Hosted } from './harness';

const hosted = (id: string, agentSession?: string) => ({ id, harness: agentSession ? { agentSession } : undefined }) as unknown as Hosted;

describe('tile colours', () => {
  it('lists seven colours in iTerm2 order', () => expect(TILE_COLOURS).toEqual(['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'grey']));

  it('keys by conversation, else by hosted id', () => {
    expect(hostedColourKey(hosted('h1', 'c1'))).toBe('c1');
    expect(hostedColourKey(hosted('h1'))).toBe('hosted:h1');
  });

  it('sets a colour and None removes it', () => {
    const one = setColour({}, 'c1', 'blue');
    expect(one).toEqual({ c1: 'blue' });
    expect(setColour(one, 'c1', 'none')).toEqual({});
    expect(setColour(one, 'c1', 'blue')).toBe(one);
    expect(setColour(one, 'c2', 'none')).toBe(one);
  });

  it('moves a hosted colour to the conversation once known', () => {
    expect(adoptColour({ 'hosted:h1': 'red' }, hosted('h1', 'c1'))).toEqual({ c1: 'red' });
    expect(adoptColour({ 'hosted:h1': 'red', c1: 'green' }, hosted('h1', 'c1'))).toEqual({ c1: 'green' });
    const same: Record<string, TileColour> = { 'hosted:h1': 'red' };
    expect(adoptColour(same, hosted('h1'))).toBe(same);
    expect(adoptColour(same, hosted('h2', 'c2'))).toBe(same);
  });

  it('knows its colours', () => {
    expect(isTileColour('magenta')).toBe(false);
    expect(isTileColour('none')).toBe(false);
    expect(isTileColour('grey')).toBe(true);
  });

  it('keeps only known colours from stored settings', () => {
    expect(normalizeLiveList({ colours: { a: 'red', b: 'magenta', c: 3 } }).colours).toEqual({ a: 'red' });
    expect(normalizeLiveList({ colours: null }).colours).toEqual({});
    expect(normalizeLiveList({ colours: ['red'] }).colours).toEqual({});
    expect(normalizeLiveList(undefined).colours).toEqual({});
  });
});
