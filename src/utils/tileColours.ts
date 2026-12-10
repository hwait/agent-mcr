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

/**
 * A hosted session's own key, which it keeps for as long as it runs. The
 * colour is the session's, and it marks every conversation the session holds:
 * a conversation's id changes under a running chat (`/clear` in Claude Code
 * starts a new one), and a colour kept by conversation alone was lost there.
 */
export const hostedColourKey = (h: Hosted): string => `hosted:${h.id}`;

const conversationOf = (h: Hosted): string | undefined => h.harness?.agentSession || undefined;

/** The colours with `key` set to `colour`; `none` removes it. The same object when nothing changes. */
export function setColour(colours: Record<string, TileColour>, key: string, colour: TileColour | 'none'): Record<string, TileColour> {
  if (colour === 'none') {
    if (!(key in colours)) return colours;
    const { [key]: _gone, ...rest } = colours;
    return rest;
  }
  return colours[key] === colour ? colours : { ...colours, [key]: colour };
}

/** A hosted session's own colour: the session's, else its conversation's (a chat continued from history). */
export function ownColour(h: Hosted, colours: Record<string, TileColour>): TileColour | undefined {
  const conversation = conversationOf(h);
  return colours[hostedColourKey(h)] ?? (conversation ? colours[conversation] : undefined);
}

/**
 * The colours with the session `h` set to `colour`: on the session, and on
 * its conversation when it has one, so the earlier row of a closed chat shows
 * it too. `none` removes both. The same object when nothing changes.
 */
export function colourSession(colours: Record<string, TileColour>, h: Hosted, colour: TileColour | 'none'): Record<string, TileColour> {
  const conversation = conversationOf(h);
  const session = setColour(colours, hostedColourKey(h), colour);
  return conversation ? setColour(session, conversation, colour) : session;
}

/**
 * Keeps a session and its conversation in step: the session's colour goes to
 * a conversation that has none (its first one, once the agent reports it, and
 * each new one after), and a session without a colour takes its
 * conversation's (a coloured chat continued from history). Where both have
 * one, neither is changed. The same object when nothing changes.
 */
export function adoptColour(colours: Record<string, TileColour>, h: Hosted): Record<string, TileColour> {
  const conversation = conversationOf(h);
  if (!conversation) return colours;
  const session = hostedColourKey(h);
  const own = colours[session], kept = colours[conversation];
  if (own && !kept) return { ...colours, [conversation]: own };
  if (!own && kept) return { ...colours, [session]: kept };
  return colours;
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
    const own = ownColour(at, colours);
    if (own) return own;
    seen.add(at.id);
    const up: string | null | undefined = at.harness?.supervisor;
    at = up ? byId.get(up) : undefined;
  }
  return undefined;
}
