// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { focusedGroupOf } from '@lambda-house/reader';
import { useReader } from '../reader';
import { readerHost } from '../readerHost';
import { useStore } from '../store';
import { buildMenu, commandContext, commandForKey, menuCommands } from './commands';

// The native menu (src-tauri/src/main.rs) has its own list of items; the ones
// Rust does not handle itself reach the frontend as "menu-command" events and
// run the command with that id. A native item without a command does nothing.
const mainRs = readFileSync(join(import.meta.dirname, '../../src-tauri/src/main.rs'), 'utf8');

const nativeIds = [...mainRs.matchAll(/\.text\("([^"]+)"|with_id\("([^"]+)"/g)].map((m) => m[1] ?? m[2]);
const handlerStart = mainRs.indexOf('on_menu_event');
const handledInRust = [...mainRs.slice(handlerStart, mainRs.indexOf('id =>', handlerStart)).matchAll(/"([^"]+)"\s*=>/g)].map((m) => m[1]);

const commands = menuCommands(buildMenu());

describe('the native menu', () => {
  it('was found in main.rs', () => {
    expect(nativeIds.length).toBeGreaterThan(3);
    expect(handledInRust).toContain('app.quit');
  });

  it('has a command for every item the frontend runs', () => {
    const missing = nativeIds.filter((id) => !handledInRust.includes(id) && !commands.some((c) => c.id === id));
    expect(missing).toEqual([]);
  });
});

describe('the command panel', () => {
  const press = (init: KeyboardEventInit) => commandForKey(commands, new KeyboardEvent('keydown', init))?.id;
  const palette = commands.find((c) => c.id === 'app.commandPalette')!;

  it('opens on Ctrl+Shift+P (⇧⌘P); ⌘S is Save and ⇧⌘S Save All', () => {
    expect(press({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true })).toBe('app.commandPalette');
    expect(press({ key: 'P', code: 'KeyP', metaKey: true, shiftKey: true })).toBe('app.commandPalette');
    expect(press({ key: 's', metaKey: true })).toBe('file.save');
    expect(press({ key: 'S', metaKey: true, shiftKey: true })).toBe('file.saveAll');
  });

  it('opens only while Sessions is shown', () => {
    useStore.setState({ surface: 'documents', paletteOpen: false });
    expect(palette.enabled?.(commandContext())).toBe(false);
    palette.run();
    expect(useStore.getState().paletteOpen).toBe(false);
    useStore.setState({ surface: 'sessions' });
    expect(palette.enabled?.(commandContext())).toBe(true);
    palette.run();
    expect(useStore.getState().paletteOpen).toBe(true);
  });
});

describe('the document commands in the main window', () => {
  // The main window has no Documents surface: nothing may act on a document
  // nobody sees, whether from a key, the main menu or the native menu, whose
  // events run a command whenever its `enabled` says so (Workbench's
  // useNativeMenu) and look at no surface
  const DOCUMENT_COMMANDS = [
    'file.save', 'file.saveAll', 'file.exportMarkdown', 'file.exportHtml', 'view.filePanel', 'view.toc', 'view.splitRight', 'view.splitDown',
    'edit.editDocument', 'search.find', 'tabs.next', 'tabs.previous', 'tabs.close', 'tabs.closeAll', 'tabs.reopen',
  ];
  const onDocuments = commands.filter((c) => c.surface === 'documents');
  const snapshot = () => { const r = useReader.getState(); return JSON.stringify([r.groups, r.layout, r.focusedGroup, Object.keys(r.documents), r.editMode, r.saveAllPromptOpen]); };

  it('are every command that acts on a document, the native menu’s File items among them', () => {
    expect(onDocuments.map((c) => c.id).sort()).toEqual([...DOCUMENT_COMMANDS].sort());
    for (const id of nativeIds.filter((id) => id.startsWith('file.'))) expect(DOCUMENT_COMMANDS).toContain(id);
  });

  it('are disabled and do nothing, even with a document open in a tab nobody shows', () => {
    useStore.setState({ surface: 'sessions' });
    useReader.getState().openDocument('/notes/a.md', '# a');
    useReader.getState().openDocument('/notes/b.md', '# b');
    useReader.getState().updateDocumentContent('/notes/b.md', '# b, edited');
    const saveAs = vi.spyOn(readerHost, 'saveAs');
    const writeFile = vi.spyOn(readerHost, 'writeFile');
    const layout = JSON.stringify(useStore.getState().documentsLayout);
    const before = snapshot();
    for (const command of onDocuments) {
      expect(command.enabled?.(commandContext()), command.id).toBe(false);
      command.run();
    }
    // Back and Forward without Live's history, and the zoom without a focused pane
    for (const id of ['tabs.back', 'tabs.forward', 'view.zoomIn', 'view.zoomOut', 'view.resetZoom']) commands.find((c) => c.id === id)?.run();
    expect(snapshot()).toBe(before);
    expect(JSON.stringify(useStore.getState().documentsLayout)).toBe(layout);
    expect(saveAs).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
    expect(focusedGroupOf(useReader.getState()).zoom).toBe(100);
  });

  it('work on the Documents surface (a memory window)', () => {
    useStore.setState({ surface: 'documents' });
    expect(commands.find((c) => c.id === 'file.exportMarkdown')!.enabled!(commandContext())).toBe(true);
    const active = focusedGroupOf(useReader.getState()).activeTabId;
    commands.find((c) => c.id === 'tabs.next')!.run();
    expect(focusedGroupOf(useReader.getState()).activeTabId).not.toBe(active);
    useStore.setState({ surface: 'sessions' });
  });
});
