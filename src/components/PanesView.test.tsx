// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { leaves } from '@lambda-house/workbench';
import PanesView, { emptyPane } from './PanesView';
import { slackPanes } from './SlackView';
import { pluginRegistry } from '../plugins';
import { useSessionsLayout } from '../sessionsLayout';
import { harnessApi, slackApi } from '../utils/harness';
import { useFeatures } from '../utils/features';

vi.mock('../utils/harness', async importOriginal => ({ ...await importOriginal<object>(), harnessApi: { status: vi.fn(), list: vi.fn(), board: vi.fn() }, slackApi: { status: vi.fn() } }));
vi.mock('../utils/tauri', () => ({ isTauri: () => true }));
vi.mock('../utils/agent', () => ({ formatAge: () => 'just now' }));

// Slack's panels and the empty pane in Integrations' layout, as App's documentsPlugin contributes them (Board's open in Live only)
pluginRegistry.workbench.register({ id: 'panes-test', name: 'Panes', required: true, setup: api => { for (const type of [...slackPanes, emptyPane]) api.contribute('workbench:pane-type', { view: 'slack', type }); } });
/** Two of Slack's panels side by side: the other two can come in. */
const TWO = { kind: 'split' as const, id: 'two', dir: 'row' as const, children: [{ kind: 'leaf' as const, id: 'w', pane: { type: 'slack-waiting', key: 'slack-waiting' } }, { kind: 'leaf' as const, id: 'p', pane: { type: 'slack-posts', key: 'slack-posts' } }], sizes: [{ fr: 1 }, { fr: 1 }] };

let root: Root; let host: HTMLDivElement;
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const types = () => leaves(useSessionsLayout.getState().layouts.slack).map(l => l.pane?.type);
const leafOf = (type: string) => leaves(useSessionsLayout.getState().layouts.slack).find(l => l.pane?.type === type)!.id;
const items = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
const choose = async (label: string) => { await act(async () => items().find(b => b.textContent === label)!.click()); await flush(); };
const paneMenu = (type: string) => host.querySelector<HTMLButtonElement>(`[data-leaf="${leafOf(type)}"] button[aria-label$="pane menu"]`)!;

beforeEach(() => {
  // Slack on, as with the Experimental preset (features.rs)
  useFeatures.setState({ status: { preset: 'alpha', chosen: true, features: [] } });
  vi.resetAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useSessionsLayout.getState().reset('slack');
  useSessionsLayout.getState().setLayout('slack', TWO);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  vi.mocked(harnessApi.status).mockResolvedValue({ runner: { protocol: 1, pid: 7, version: '0.1.0', exe: '/x' }, profiles: [], home: '/Users/me' });
  vi.mocked(harnessApi.list).mockResolvedValue([]);
  vi.mocked(harnessApi.board).mockResolvedValue({ reports: [], notes: [] });
  vi.mocked(slackApi.status).mockResolvedValue(null as never);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('Integrations as panes', () => {
  it('splits a panel into an empty pane, which offers Slack\'s other panels and none of Board\'s', async () => {
    await act(async () => root.render(<PanesView view="slack"/>)); await flush();
    expect(types()).toEqual(['slack-waiting', 'slack-posts']);
    await act(async () => paneMenu('slack-posts').click());
    await choose('Split Down');
    expect(types()).toEqual(['slack-waiting', 'slack-posts', 'empty']);
    const choices = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Show a panel here"] button')];
    expect(choices.map(b => b.querySelector('strong')?.textContent)).toEqual(['Received', 'Connection']);
    await act(async () => choices[0].click()); await flush();
    expect(types()).toEqual(['slack-waiting', 'slack-posts', 'slack-received']);
    expect(host.querySelector('section[aria-label="Received"]')).not.toBeNull();
    expect(slackApi.status).toHaveBeenCalled();
  });

  it('turns a panel into another from its title, and joins and swaps panels', async () => {
    await act(async () => root.render(<PanesView view="slack"/>)); await flush();
    await act(async () => host.querySelector<HTMLButtonElement>(`[data-leaf="${leafOf('slack-posts')}"] .wb-pane-type`)!.click());
    expect(items().map(b => b.textContent)).toEqual(['Received', 'Connection']);
    await choose('Connection');
    expect(types()).toEqual(['slack-waiting', 'slack-connection']);
    await act(async () => paneMenu('slack-connection').click());
    await choose('Swap with Waiting for you');
    expect(types()).toEqual(['slack-connection', 'slack-waiting']);
    await act(async () => paneMenu('slack-connection').click());
    await choose('Join with Waiting for you');
    expect(types()).toEqual(['slack-connection']);
  });
});
