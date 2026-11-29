// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildMenu, commandContext, menuCommands } from './commands';
import { liveNav } from './liveNav';
import { useReader } from '../reader';
import { useStore } from '../store';

describe('Back and Forward commands (MCR-108)', () => {
  afterEach(() => { liveNav.current = null; });
  const command = (id: string) => menuCommands(buildMenu()).find(c => c.id === id)!;

  it('go through the Live view\'s history while it is shown', () => {
    const back = vi.fn(); const forward = vi.fn();
    liveNav.current = { canBack: () => true, canForward: () => false, back, forward };
    const navigateBack = vi.spyOn(useReader.getState(), 'navigateBack');
    expect(command('tabs.back').enabled!(commandContext())).toBe(true);
    expect(command('tabs.forward').enabled!(commandContext())).toBe(false);
    command('tabs.back').run();
    command('tabs.forward').run();
    expect([back.mock.calls.length, forward.mock.calls.length]).toEqual([1, 1]);
    expect(navigateBack).not.toHaveBeenCalled();
  });

  it('go through the document tabs on the Documents surface (a memory window), and do nothing elsewhere', () => {
    const navigateBack = vi.fn();
    useReader.setState({ navigateBack });
    // The main window: Sessions, with Past or Integrations shown (no Live history)
    useStore.setState({ surface: 'sessions' });
    expect(command('tabs.back').enabled!(commandContext())).toBe(false);
    command('tabs.back').run();
    expect(navigateBack).not.toHaveBeenCalled();
    useStore.setState({ surface: 'documents' });
    command('tabs.back').run();
    expect(navigateBack).toHaveBeenCalledTimes(1);
    useStore.setState({ surface: 'sessions' });
  });
});
