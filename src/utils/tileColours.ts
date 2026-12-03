import { isSupervisor, type Hosted } from './harness';

/**
 * Colours a Live list tile may carry, as iTerm2 colours its tabs: the
 * owner's mark for which ticket a chat belongs to. Visual only, kept per
 * window in the Live list settings, never sent to the service.
 */
export const TILE_COLOURS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'grey'] as const;
export type TileColour = typeof TILE_COLOURS[number];

export const TILE_COLOUR_LABEL: Record<TileColour | 'none', string> = {
  none: 'None', red: 'Red', orange: 'Orange', yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple', grey: 'Grey',
};

export const isTileColour = (x: unknown): x is TileColour => (TILE_COLOURS as readonly unknown[]).includes(x);

/** A hosted session's colour key: its conversation id, or `hosted:<id>` until the agent reports one. */
export const hostedColourKey = (h: Hosted): string => h.harness?.agentSession || `hosted:${h.id}`;

/** The colours with `key` set to `colour`; `none` removes it. The same object when nothing changes. */
export function setColour(colours: Record<string, TileColour>, key: string, colour: TileColour | 'none'): Record<string, TileColour> {
  if (colour === 'none') {
    if (!(key in colours)) return colours;
    const { [key]: _gone, ...rest } = colours;
    return rest;
  }
  return colours[key] === colour ? colours : { ...colours, [key]: colour };
}

/**
 * A colour given before the agent reported its conversation moves to the
 * conversation id once it is known; a colour already on that id wins.
 */
export function adoptColour(colours: Record<string, TileColour>, h: Hosted): Record<string, TileColour> {
  const early = `hosted:${h.id}`;
  const conversation = h.harness?.agentSession;
  if (!conversation || !(early in colours)) return colours;
  const { [early]: colour, ...rest } = colours;
  return { ...rest, [conversation]: rest[conversation] ?? colour };
}

/** Steps up the parent links before a walk gives up (the harness allows 5 levels) */
const MAX_WALK = 8;

/**
 * The colour a tile shows: its own, else its nearest ancestor's along the
 * parent link (`harness.supervisor`). The root Supervisor's colour is its own
 * and never passed down; a missing parent or a cycle ends the walk.
 */
export function shownColour(h: Hosted, byId: Map<string, Hosted>, colours: Record<string, TileColour>): TileColour | undefined {
  const seen = new Set<string>();
  for (let at: Hosted | undefined = h, step = 0; at && step <= MAX_WALK && !seen.has(at.id); step++) {
    if (at !== h && isSupervisor(at)) return undefined;
    const own = colours[hostedColourKey(at)];
    if (own) return own;
    seen.add(at.id);
    const up: string | null | undefined = at.harness?.supervisor;
    at = up ? byId.get(up) : undefined;
  }
  return undefined;
}