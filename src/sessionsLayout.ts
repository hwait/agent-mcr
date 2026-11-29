import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { leaves, normalize, type LayoutNode } from '@lambda-house/workbench';

// The layouts of Sessions' views that hold panes (shared UI spec §5.3): Live
// (its session list, the sessions' panes, any panel: Board's and Slack's) and
// Integrations (`slack`: Slack's panels). Kept per viewer, with the leaf each
// view acts on. A saved layout that is not a tree of leaves with their own
// ids and keys, or that holds a pane its view does not draw, is replaced by
// its view's default. The Board view is gone; a layout saved for it is left
// unread.

export type PanesView = 'live' | 'slack';
export const PANES_VIEWS: readonly PanesView[] = ['live', 'slack'];

/** The pane type that asks what to show (`placeholder`): what a split adds. */
export const EMPTY_PANE = 'empty';
/** Live's session list. */
export const LIVE_LIST = 'live-sessions';
export const LIVE_LIST_LEAF = 'list';
/** The pane a session opens in at first. */
export const LIVE_FIRST_LEAF = 'p1';
/** The session list's width at first, px; it was `hs-list-width` before Live's layout was kept. */
export const LIST_WIDTH = 290;
export const LIST_WIDTH_KEY = 'hs-list-width';
/** The session list is never narrower than this. */
export const LIST_MIN_WIDTH = 200;

/** The width the person gave the list before Live's layout was kept. */
function savedListWidth(): number {
  try { const v = Number(localStorage.getItem(LIST_WIDTH_KEY)); return v >= LIST_MIN_WIDTH ? Math.round(v) : LIST_WIDTH; } catch { return LIST_WIDTH; }
}

const leaf = (id: string, type: string) => ({ kind: 'leaf' as const, id, pane: { type, key: type === EMPTY_PANE ? `${EMPTY_PANE}-${id}` : type } });

/** Each view as it first is. */
export function defaultLayout(view: PanesView): LayoutNode {
  if (view === 'live') {
    return { kind: 'split', id: 'live', dir: 'row', children: [leaf(LIVE_LIST_LEAF, LIVE_LIST), leaf(LIVE_FIRST_LEAF, EMPTY_PANE)], sizes: [{ px: savedListWidth() }, { fr: 1 }] };
  }
  return {
    kind: 'split', id: 'slack', dir: 'row',
    children: [
      { kind: 'split', id: 'slack-posts', dir: 'col', children: [leaf('waiting', 'slack-waiting'), leaf('posts', 'slack-posts'), leaf('received', 'slack-received')], sizes: [{ fr: 1 }, { fr: 1 }, { fr: 1 }] },
      leaf('connection', 'slack-connection'),
    ],
    sizes: [{ fr: 3 }, { fr: 2 }],
  };
}

/**
 * The pane types Integrations draws: Slack's panels and the empty pane
 * (documents.tsx registers them; a test holds the two lists together). A
 * layout saved when every view offered every panel can hold Board's, which
 * Integrations no longer draws: such a layout is the view's default.
 */
export const SLACK_PANELS = ['slack-waiting', 'slack-posts', 'slack-received', 'slack-connection'] as const;
const VIEW_TYPES: Partial<Record<PanesView, readonly string[]>> = { slack: [...SLACK_PANELS, EMPTY_PANE] };

/** A layout `view` can draw: one it can draw at all, whose panes are all of the view's types (Live takes any). */
export function fitsView(view: PanesView, value: unknown): value is LayoutNode {
  const types = VIEW_TYPES[view];
  return isPanesLayout(value) && (!types || leaves(normalize(value)).every(l => !l.pane || types.includes(l.pane.type)));
}

/** A layout that can be drawn: leaves with their own ids, panes with a type and their own keys. */
export function isPanesLayout(value: unknown): value is LayoutNode {
  try {
    const all = leaves(normalize(value as LayoutNode));
    const ids = all.map(l => l.id);
    const panes = all.flatMap(l => l.pane ? [l.pane] : []);
    const keys = panes.map(p => p.key);
    return all.length > 0
      && ids.every(id => typeof id === 'string' && id !== '') && new Set(ids).size === ids.length
      && panes.every(p => typeof p.type === 'string' && typeof p.key === 'string') && new Set(keys).size === keys.length;
  } catch {
    return false;
  }
}

interface SessionsLayouts {
  layouts: Record<PanesView, LayoutNode>;
  /** The leaf each view acts on (Live: the one a session opens in). */
  focused: Record<PanesView, string>;
  setLayout: (view: PanesView, root: LayoutNode) => void;
  focus: (view: PanesView, leaf: string) => void;
  reset: (view: PanesView) => void;
}

const defaults = () => ({
  layouts: { live: defaultLayout('live'), slack: defaultLayout('slack') },
  focused: { live: LIVE_FIRST_LEAF, slack: 'waiting' },
});

export const useSessionsLayout = create<SessionsLayouts>()(persist((set) => ({
  ...defaults(),
  setLayout: (view, root) => set(s => s.layouts[view] === root || !fitsView(view, root) ? s : { layouts: { ...s.layouts, [view]: root } }),
  focus: (view, leafId) => set(s => s.focused[view] === leafId ? s : { focused: { ...s.focused, [view]: leafId } }),
  reset: (view) => set(s => ({ layouts: { ...s.layouts, [view]: defaultLayout(view) }, focused: { ...s.focused, [view]: defaults().focused[view] } })),
}), {
  name: 'agent-mcr-sessions-layout',
  version: 1,
  partialize: s => ({ layouts: s.layouts, focused: s.focused }),
  // What was saved, view by view; a layout that can't be drawn is its default
  merge: (saved, current) => {
    const kept = (saved ?? {}) as Partial<Pick<SessionsLayouts, 'layouts' | 'focused'>>;
    const layouts = { ...current.layouts };
    const focused = { ...current.focused };
    for (const view of PANES_VIEWS) {
      const layout = kept.layouts?.[view];
      if (fitsView(view, layout)) {
        layouts[view] = layout;
        const leafId = kept.focused?.[view];
        if (typeof leafId === 'string') focused[view] = leafId;
      }
    }
    return { ...current, layouts, focused };
  },
}));
