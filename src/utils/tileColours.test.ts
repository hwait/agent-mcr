import { describe, expect, it } from 'vitest';
import { adoptColour, colourSession, ownColour, shownColour, hostedColourKey, isTileColour, setColour, TILE_COLOURS, type TileColour } from './tileColours';
import { normalizeLiveList } from '../store';
import type { Hosted } from './harness';

const hosted = (id: string, agentSession?: string) => ({ id, harness: agentSession ? { agentSession } : undefined }) as unknown as Hosted;

describe('tile colours', () => {
  it('lists seven colours in iTerm2 order', () => expect(TILE_COLOURS).toEqual(['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'grey']));

  it('keys a running session by its own id, whatever conversation it holds', () => {
    expect(hostedColourKey(hosted('h1', 'c1'))).toBe('hosted:h1');
    expect(hostedColourKey(hosted('h1'))).toBe('hosted:h1');
  });

  it('sets a colour and None removes it', () => {
    const one = setColour({}, 'c1', 'blue');
    expect(one).toEqual({ c1: 'blue' });
    expect(setColour(one, 'c1', 'none')).toEqual({});
    expect(setColour(one, 'c1', 'blue')).toBe(one);
    expect(setColour(one, 'c2', 'none')).toBe(one);
  });

  it('colours a session and its conversation together, and None clears both', () => {
    const both = colourSession({}, hosted('h1', 'c1'), 'blue');
    expect(both).toEqual({ 'hosted:h1': 'blue', c1: 'blue' });
    expect(colourSession(both, hosted('h1', 'c1'), 'blue')).toBe(both);
    expect(colourSession(both, hosted('h1', 'c1'), 'none')).toEqual({});
    // Before the agent reports a conversation there is only the session
    expect(colourSession({}, hosted('h1'), 'red')).toEqual({ 'hosted:h1': 'red' });
    // Another conversation the session held keeps its mark: its earlier row is still that ticket's
    expect(colourSession({ ...both, c0: 'blue' }, hosted('h1', 'c1'), 'none')).toEqual({ c0: 'blue' });
  });

  it("a session's own colour is its session's, else its conversation's", () => {
    expect(ownColour(hosted('h1', 'c1'), { 'hosted:h1': 'red', c1: 'green' })).toBe('red');
    expect(ownColour(hosted('h1', 'c1'), { c1: 'green' })).toBe('green');
    expect(ownColour(hosted('h1'), { c1: 'green' })).toBeUndefined();
  });

  it('gives the colour to the conversation once known, and keeps it on the session', () => {
    expect(adoptColour({ 'hosted:h1': 'red' }, hosted('h1', 'c1'))).toEqual({ 'hosted:h1': 'red', c1: 'red' });
    const same: Record<string, TileColour> = { 'hosted:h1': 'red' };
    expect(adoptColour(same, hosted('h1'))).toBe(same);
    expect(adoptColour(same, hosted('h2', 'c2'))).toBe(same);
  });

  it('follows a session into a new conversation (/clear), the earlier one keeps its mark', () => {
    const before = colourSession({}, hosted('h1', 'c1'), 'red');
    const after = adoptColour(before, hosted('h1', 'c2'));
    expect(after).toEqual({ 'hosted:h1': 'red', c1: 'red', c2: 'red' });
    expect(ownColour(hosted('h1', 'c2'), after)).toBe('red');
    expect(adoptColour(after, hosted('h1', 'c2'))).toBe(after);
  });

  it('a coloured chat continued from history colours its new session', () => {
    expect(adoptColour({ c1: 'green' }, hosted('h2', 'c1'))).toEqual({ c1: 'green', 'hosted:h2': 'green' });
    // Where both have a colour neither is changed, and the session's is shown
    const both: Record<string, TileColour> = { 'hosted:h1': 'red', c1: 'green' };
    expect(adoptColour(both, hosted('h1', 'c1'))).toBe(both);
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

describe('inherited colours', () => {
  const chat = (id: string, supervisor?: string, role?: string): Hosted => ({ id, pid: 1, argv: [], cwd: '/w', started: 1, cols: 80, rows: 24, title: '', exit: null,
    meta: { label: 'Claude Code', profile: 'claude', ...(role ? { role } : {}) }, harness: { name: '', profile: 'claude', state: 'idle', agentSession: `c-${id}`, supervisor: supervisor ?? null } as Hosted['harness'] });
  const byId = (...list: Hosted[]) => new Map(list.map(h => [h.id, h]));

  it("is the tile's own colour first, else its nearest ancestor's", () => {
    const lead = chat('lead'), planner = chat('planner', 'lead'), reviewer = chat('reviewer', 'planner');
    const all = byId(lead, planner, reviewer);
    expect(shownColour(reviewer, all, { 'c-lead': 'blue' })).toBe('blue');
    expect(shownColour(reviewer, all, { 'c-lead': 'blue', 'c-planner': 'green' })).toBe('green');
    expect(shownColour(reviewer, all, { 'c-lead': 'blue', 'c-reviewer': 'red' })).toBe('red');
    expect(shownColour(lead, all, {})).toBeUndefined();
  });

  it("never takes the root Supervisor's colour", () => {
    const root = chat('root', undefined, 'supervisor'), track = chat('track', 'root');
    expect(shownColour(track, byId(root, track), { 'c-root': 'purple' })).toBeUndefined();
    expect(shownColour(root, byId(root, track), { 'c-root': 'purple' })).toBe('purple');
  });

  it('stops at a missing parent or a cycle', () => {
    const a = chat('a', 'b'), b = chat('b', 'a'), orphan = chat('o', 'gone');
    expect(shownColour(a, byId(a, b), {})).toBeUndefined();
    expect(shownColour(orphan, byId(orphan), {})).toBeUndefined();
  });
});
