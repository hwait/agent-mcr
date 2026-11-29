import type { ReaderStore } from '@lambda-house/reader';

// The main window has no Documents surface, so it opens no document: the
// reader's saved tabs (a group's tabs, the groups' arrangement, the focused
// group, the scroll offsets) stay in localStorage as they were, for a later
// build that shows documents again, and are not in the store, so no command,
// key or menu item can act on a document nobody sees. The reader's settings
// and edit mode are written as before. A memory window has its own storage
// (documentWindowReaderStorage). Imports nothing of the app's (reader.ts).

type Saved = { state?: Record<string, unknown>; version?: number };

const parse = (text: string | null): Saved | null => {
  try { return JSON.parse(text ?? 'null') as Saved | null; } catch { return null; }
};

/**
 * The reader's storage for the main window, and `hide`, which takes the tabs
 * out of the store once it is made. A write keeps the tab fields as they were
 * when the store was made (from its saved state, or the older app store's that
 * it took over), whatever the store holds then.
 */
export function keepTabs(source: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  let kept: Record<string, unknown> | null = null;
  const storage = {
    getItem: (name: string) => source.getItem(name),
    setItem: (name: string, value: string) => {
      const next = parse(value);
      if (!kept || !next?.state) { source.setItem(name, value); return; }
      source.setItem(name, JSON.stringify({ ...next, state: { ...next.state, ...kept } }));
    },
    removeItem: (name: string) => source.removeItem(name),
  };
  /** Keep the store's tabs as saved, then empty every group: nothing is open in this window. */
  const hide = (store: ReaderStore) => {
    const state = store.getState();
    kept = {
      groups: Object.fromEntries(Object.values(state.groups).map((g) => [g.id, {
        id: g.id,
        zoom: g.zoom,
        activeTabId: g.activeTabId,
        tabs: g.tabs.map((t) => ({ id: t.id, path: t.path, title: t.title, isDirty: false, isPreview: t.isPreview === true })),
      }])),
      layout: state.layout,
      focusedGroup: state.focusedGroup,
      scroll: state.scroll,
    };
    store.setState((s) => ({
      groups: Object.fromEntries(Object.values(s.groups).map((g) => [g.id, { ...g, tabs: [], activeTabId: null, navHistory: [], navIndex: -1 }])),
      documents: {},
      recentlyClosed: [],
    }));
  };
  return { storage, hide, kept: () => kept };
}
