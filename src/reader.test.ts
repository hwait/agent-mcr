// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { activeTabOf, focusedGroupOf, scrollKey } from '@lambda-house/reader';

/** The app store as version 1.1 saved it: tabs, zoom and reader settings in it. */
const OLD_APP_STATE = {
  version: 5,
  state: {
    tabs: [{ id: 't1', path: '/a.md', title: 'a.md' }, { id: 't2', path: '/b.md', title: 'b.md' }],
    activeTabId: 't2',
    scrollPositions: { '/b.md': 12 },
    zoom: 130,
    smoothScroll: false,
    languageAliases: { sc: 'scala' },
    tocWidth: 250,
    theme: 'light',
  },
};

describe('the reader takes over the old saved tabs', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('mdviewer-storage', JSON.stringify(OLD_APP_STATE));
    vi.resetModules();
  });

  const check = async () => {
    const { useStore } = await import('./store');
    const { useReader } = await import('./reader');
    const reader = useReader.getState();
    const group = focusedGroupOf(reader);
    // The main window opens none of them (readerTabs.ts): they are kept as saved
    expect(group.tabs).toEqual([]);
    expect(activeTabOf(group)).toBeNull();
    const saved = JSON.parse(localStorage.getItem('mdviewer-reader') as string).state;
    expect(saved.groups.main.tabs.map((t: { path: string }) => t.path)).toEqual(['/a.md', '/b.md']);
    expect(saved.groups.main.activeTabId).toBe('t2');
    expect(saved.groups.main.zoom).toBe(130);
    expect(saved.scroll[scrollKey('main', '/b.md')]).toBe(12);
    expect(reader.settings.smoothScroll).toBe(false);
    expect(reader.settings.languageAliases).toEqual({ sc: 'scala' });
    expect(reader.theme).toBe('light');
    // The app keeps its own part, and saves it without the reader's
    // and its panels are the Documents layout now, with the width it had
    expect(JSON.stringify(useStore.getState().documentsLayout)).toContain('{"px":250}');
    const app = JSON.parse(localStorage.getItem('mdviewer-storage') as string);
    expect(app.version).toBe(7);
    expect([app.state.tabs, app.state.zoom, app.state.smoothScroll]).toEqual([undefined, undefined, undefined]);
    expect(JSON.parse(localStorage.getItem('mdviewer-reader') as string).state.groups.main.tabs).toHaveLength(2);
  };

  it('when the app store loads first', check);

  it('when the reader loads first', async () => {
    await import('./reader');
    await check();
  });
});

describe('the main window keeps the saved tabs but opens none', () => {
  const SAVED = {
    version: 1,
    state: {
      groups: {
        main: { id: 'main', zoom: 120, activeTabId: 'a', tabs: [{ id: 'a', path: '/notes/a.md', title: 'a.md', isDirty: false, isPreview: false }] },
        g2: { id: 'g2', zoom: 100, activeTabId: 'b', tabs: [{ id: 'b', path: '/notes/b.md', title: 'b.md', isDirty: false, isPreview: false }] },
      },
      layout: { kind: 'split', id: 'groups', dir: 'row', children: [{ kind: 'leaf', id: 'main' }, { kind: 'leaf', id: 'g2' }], sizes: [{ fr: 1 }, { fr: 1 }] },
      focusedGroup: 'g2',
      scroll: { [scrollKey('main', '/notes/a.md')]: 40 },
      editMode: false,
      settings: { smoothScroll: true },
    },
  };

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('mdviewer-reader', JSON.stringify(SAVED));
    vi.resetModules();
  });

  it('holds no tab, so nothing can act on a document nobody sees', async () => {
    const { useReader } = await import('./reader');
    const reader = useReader.getState();
    expect(Object.values(reader.groups).flatMap((g) => g.tabs)).toEqual([]);
    expect(reader.documents).toEqual({});
    // What the tab commands and the native menu's Export act on: nothing
    reader.activateTabByIndex(0);
    reader.navigateBack();
    expect(activeTabOf(focusedGroupOf(useReader.getState()))).toBeNull();
  });

  it('writes the reader settings and keeps the tabs, their groups and offsets as saved', async () => {
    const { useReader } = await import('./reader');
    useReader.getState().setSettings({ smoothScroll: false });
    useReader.getState().restoreSession([]);
    const saved = JSON.parse(localStorage.getItem('mdviewer-reader') as string).state;
    expect(saved.settings.smoothScroll).toBe(false);
    expect(saved.groups).toEqual(SAVED.state.groups);
    expect(saved.layout).toEqual(SAVED.state.layout);
    expect(saved.focusedGroup).toBe('g2');
    expect(saved.scroll).toEqual(SAVED.state.scroll);
  });
});
