// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { leaves, type LayoutNode } from '@lambda-house/workbench';
import { defaultLayout, fitsView, isPanesLayout, LIST_WIDTH, LIST_WIDTH_KEY, useSessionsLayout } from './sessionsLayout';

const types = (root: LayoutNode) => leaves(root).map(l => l.pane?.type);
const KEY = 'agent-mcr-sessions-layout';

beforeEach(() => {
  localStorage.clear();
  for (const view of ['live', 'slack'] as const) useSessionsLayout.getState().reset(view);
});

describe('Sessions layouts', () => {
  it('starts Live with its list and an empty pane, Integrations with Slack\'s panels', () => {
    expect(types(defaultLayout('live'))).toEqual(['live-sessions', 'empty']);
    expect(types(defaultLayout('slack'))).toEqual(['slack-waiting', 'slack-posts', 'slack-received', 'slack-connection']);
    for (const view of ['live', 'slack'] as const) expect(isPanesLayout(defaultLayout(view))).toBe(true);
  });

  it('gives the list the width the person gave it before its layout was kept', () => {
    expect(defaultLayout('live')).toMatchObject({ sizes: [{ px: LIST_WIDTH }, { fr: 1 }] });
    localStorage.setItem(LIST_WIDTH_KEY, '412');
    expect(defaultLayout('live')).toMatchObject({ sizes: [{ px: 412 }, { fr: 1 }] });
    // Narrower than the list can be: the default
    localStorage.setItem(LIST_WIDTH_KEY, '20');
    expect(defaultLayout('live')).toMatchObject({ sizes: [{ px: LIST_WIDTH }, { fr: 1 }] });
  });

  it('takes no layout it could not draw', () => {
    const slack = useSessionsLayout.getState().layouts.slack;
    const twice: LayoutNode = { kind: 'split', id: 's', dir: 'row', children: [{ kind: 'leaf', id: 'a', pane: { type: 'slack-posts', key: 'k' } }, { kind: 'leaf', id: 'b', pane: { type: 'slack-waiting', key: 'k' } }], sizes: [{ fr: 1 }, { fr: 1 }] };
    useSessionsLayout.getState().setLayout('slack', twice);
    expect(useSessionsLayout.getState().layouts.slack).toBe(slack);
    const swapped: LayoutNode = { ...slack, kind: 'split', children: [...(slack as Extract<LayoutNode, { kind: 'split' }>).children].reverse() } as LayoutNode;
    useSessionsLayout.getState().setLayout('slack', swapped);
    expect(types(useSessionsLayout.getState().layouts.slack)).toEqual(['slack-connection', 'slack-waiting', 'slack-posts', 'slack-received']);
  });

  it('keeps each view’s layout and leaf for the next start, puts back one it could not draw and reads none of the Board view', async () => {
    const live = defaultLayout('live');
    localStorage.setItem(KEY, JSON.stringify({
      version: 1,
      state: {
        layouts: { live: { ...live, sizes: [{ px: 333 }, { fr: 1 }] }, board: { kind: 'leaf', id: 'x', pane: { type: 'board-notes', key: 'board-notes' } }, slack: { kind: 'leaf', id: 'x', pane: { type: 'slack-posts' } } },
        focused: { live: 'list', board: 'x', slack: 'x' },
      },
    }));
    await useSessionsLayout.persist.rehydrate();
    const { layouts, focused } = useSessionsLayout.getState();
    expect(layouts.live).toMatchObject({ sizes: [{ px: 333 }, { fr: 1 }] });
    expect(focused.live).toBe('list');
    // A pane without a key: the default
    expect(types(layouts.slack)).toEqual(['slack-waiting', 'slack-posts', 'slack-received', 'slack-connection']);
    expect(focused.slack).toBe('waiting');
    // The Board view is gone: what was kept for it is not read
    expect(Object.keys(layouts)).toEqual(['live', 'slack']);
    expect(Object.keys(focused)).toEqual(['live', 'slack']);
  });
});

describe('a saved Integrations layout with a panel it no longer draws', () => {
  const withBoard: LayoutNode = {
    kind: 'split', id: 's', dir: 'row', sizes: [{ fr: 1 }, { fr: 1 }],
    children: [{ kind: 'leaf', id: 'a', pane: { type: 'slack-posts', key: 'slack-posts' } }, { kind: 'leaf', id: 'b', pane: { type: 'board-reports', key: 'board-reports' } }],
  };

  it('is the view’s default, so no pane is drawn blank', async () => {
    localStorage.setItem(KEY, JSON.stringify({ version: 1, state: { layouts: { slack: withBoard }, focused: { slack: 'b' } } }));
    await useSessionsLayout.persist.rehydrate();
    const { layouts, focused } = useSessionsLayout.getState();
    expect(types(layouts.slack)).toEqual(['slack-waiting', 'slack-posts', 'slack-received', 'slack-connection']);
    expect(focused.slack).toBe('waiting');
  });

  it('is not taken from a change either, while Live takes any panel', () => {
    const slack = useSessionsLayout.getState().layouts.slack;
    useSessionsLayout.getState().setLayout('slack', withBoard);
    expect(useSessionsLayout.getState().layouts.slack).toBe(slack);
    expect(fitsView('live', withBoard)).toBe(true);
    expect(fitsView('slack', { ...withBoard, children: [withBoard.kind === 'split' ? withBoard.children[0] : withBoard, { kind: 'leaf', id: 'e', pane: { type: 'empty', key: 'empty-e' } }] } as LayoutNode)).toBe(true);
  });
});
