// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SessionStats from './SessionStats';
import { sessionApi, type Session } from '../utils/sessions';
import { harnessApi, type Hosted } from '../utils/harness';
import { attachCounts } from '../utils/attachCount';

vi.mock('../utils/sessions', async importOriginal => ({ ...await importOriginal<object>(), sessionApi: { stats: vi.fn() } }));
vi.mock('../utils/harness', async importOriginal => ({ ...await importOriginal<object>(), harnessApi: { appCounters: vi.fn() } }));

const hosted = (profile: string, agentSession: string | null): Hosted => ({
  id: 'h1', pid: 1, argv: [], cwd: '/work/repo', started: 1, cols: 80, rows: 24, title: '', lastOutput: 1, exit: null, meta: { profile },
  harness: { name: '', profile, state: 'idle', since: 1, precise: true, agentSession, attention: null, lastMessage: null },
});
const indexed = {
  provider: 'claude', id: 'c1', usageKnown: true, usage: { input: 2_000_000, cached: 1_500_000, cacheWrite: 80_000, output: 40_000, reasoning: 0 },
  models: { opus: { input: 2_000_000, cached: 0, cacheWrite: 0, output: 40_000, reasoning: 0 } }, tools: { Bash: 30, Read: 12, Skill: 1 },
  context: { now: 120_000, first: 30_000, peak: 150_000, window: 0, compactions: 2, toolBytes: { Read: 900_000, Bash: 40_000 }, skills: { deploy: 1 } },
} as unknown as Session;

let root: Root; let host: HTMLDivElement;
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(harnessApi.appCounters).mockRejectedValue('not in a test');
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe('Session usage pane', () => {
  it('shows context, tokens, tools by what they returned, and skills', async () => {
    vi.mocked(sessionApi.stats).mockResolvedValue(indexed);
    await act(async () => root.render(<SessionStats session={hosted('claude', 'c1')} active/>)); await flush();
    expect(sessionApi.stats).toHaveBeenCalledWith('claude', 'c1');
    // Claude records no limit: 200K is assumed and marked
    expect(host.querySelector('.hs-stats-big')?.textContent).toBe('120K of ~200K · 60%');
    expect(host.querySelector('.hs-cache-warm, .hs-cache-cold')).toBeNull();
    const text = host.textContent ?? '';
    expect(text).toContain('At start30K');
    expect(text).toContain('Compactions2');
    expect(text).toContain('from cache1.5M · 75%');
    // The tool that put most into the context comes first, whatever its call count
    const rows = [...host.querySelectorAll('section:nth-of-type(3) li')].map(li => li.textContent);
    expect(rows).toEqual(['Read12879 KB', 'Bash3039 KB', 'Skill10 B']);
    expect(text).toContain('deploy1');
  });

  it('shows whether the cache is warm, and what cold wakeups cost so far', async () => {
    const withCache = (cacheAt: number) => ({ ...indexed, context: { ...indexed.context!, peak: 250_000, cacheTtl: 3600, cacheAt, coldWakeups: 3, coldTokens: 400_000 } });
    vi.mocked(sessionApi.stats).mockResolvedValue(withCache(Date.now() - 20 * 60_000));
    await act(async () => root.render(<SessionStats session={hosted('claude', 'c1')} active/>)); await flush();
    // Past 200K the session can only be on the long window
    expect(host.querySelector('.hs-stats-big')?.textContent).toBe('120K of ~1M · 12%');
    const warm = host.querySelector('.hs-cache-warm')?.textContent ?? '';
    expect(warm).toMatch(/Warm · (39|40)m left/);
    expect(warm).toContain('Lifetime1 h');
    expect(warm).toContain('Cold wakeups3');
    expect(warm).toContain('read uncached400K · 20%');
    await act(async () => root.unmount()); root = createRoot(host);
    vi.mocked(sessionApi.stats).mockResolvedValue(withCache(Date.now() - 3 * 3600_000));
    await act(async () => root.render(<SessionStats session={hosted('claude', 'c1')} active/>)); await flush();
    const cold = host.querySelector('.hs-cache-cold')?.textContent ?? '';
    expect(cold).toContain('Cold · for 2h 0m');
    expect(cold).toContain('writes about 120K tokens to the cache again');
  });

  it('reads a Qwen Code session like the others: its context window is recorded', async () => {
    const qwen = {
      provider: 'qwen', id: 'q1', usageKnown: true, usage: { input: 300_000, cached: 90_000, cacheWrite: 0, output: 30_000, reasoning: 12_000 },
      models: { 'qwen3-coder-plus': { input: 300_000, cached: 90_000, cacheWrite: 0, output: 30_000, reasoning: 12_000 } },
      tools: { read_file: 12, skill: 1 },
      context: { now: 120_000, first: 30_000, peak: 150_000, window: 1_000_000, compactions: 0, toolBytes: { read_file: 900_000 }, skills: { deploy: 1 } },
    } as unknown as Session;
    vi.mocked(sessionApi.stats).mockResolvedValue(qwen);
    await act(async () => root.render(<SessionStats session={hosted('qwen', 'q1')} active/>)); await flush();
    expect(sessionApi.stats).toHaveBeenCalledWith('qwen', 'q1');
    expect(host.textContent).not.toContain('Usage is not read for Qwen Code sessions yet');
    // The window is recorded, not assumed
    expect(host.querySelector('.hs-stats-big')?.textContent).toBe('120K of 1M · 12%');
    const text = host.textContent ?? '';
    expect(text).toContain('from cache90K · 30%');
    expect(text).toContain('reasoning12K');
    expect(text).toContain('deploy1');
    const rows = [...host.querySelectorAll('section:nth-of-type(3) li')].map(li => li.textContent);
    expect(rows).toEqual(['read_file12879 KB', 'skill10 B']);
  });

  it('reads an OpenCode session from its database: figures, tools, no window and no cost', async () => {
    const opencode = {
      provider: 'opencode', id: 'ses_dad6d8579ffegCfNJF1f66m2SO', usageKnown: true,
      usage: { input: 31_628, cached: 20_608, cacheWrite: 0, output: 546, reasoning: 34 },
      models: { 'big-pickle': { input: 31_628, cached: 20_608, cacheWrite: 0, output: 546, reasoning: 34 } },
      tools: { read: 3, shell: 2 },
      context: { now: 20_289, first: 11_339, peak: 20_289, window: 0, compactions: 1, toolBytes: { read: 4096, shell: 30 }, skills: {} },
    } as unknown as Session;
    vi.mocked(sessionApi.stats).mockResolvedValue(opencode);
    await act(async () => root.render(<SessionStats session={hosted('opencode', 'ses_dad6d8579ffegCfNJF1f66m2SO')} active/>)); await flush();
    expect(sessionApi.stats).toHaveBeenCalledWith('opencode', 'ses_dad6d8579ffegCfNJF1f66m2SO');
    const text = host.textContent ?? '';
    expect(text).not.toContain('Usage is not read for OpenCode');
    // OpenCode records no context limit: the size, without a share of one
    expect(host.querySelector('.hs-stats-big')?.textContent).toBe('20.3K tokens now');
    expect(text).toContain('from cache20.6K · 65%');
    expect(text).toContain('reasoning34');
    expect(text).not.toContain('Estimated cost');
    expect(text).toContain("From OpenCode's session database, as of the last reply.");
    const rows = [...host.querySelectorAll('section:nth-of-type(3) li')].map(li => li.textContent);
    expect(rows).toEqual(['read34 KB', 'shell230 B']);
  });

  it('says why there is nothing to show', async () => {
    vi.mocked(sessionApi.stats).mockRejectedValue('Enable session access first');
    await act(async () => root.render(<SessionStats session={hosted('codex', 't1')} active/>)); await flush();
    expect(host.textContent).toContain('Turn on session access');
    await act(async () => root.render(<SessionStats session={hosted('claude', null)} active/>)); await flush();
    expect(host.textContent).toContain('No conversation yet');
    await act(async () => root.render(<SessionStats session={hosted('shell', null)} active/>)); await flush();
    expect(host.textContent).toContain('A shell has no usage');
    await act(async () => root.render(<SessionStats session={hosted('antigravity', null)} active/>)); await flush();
    expect(host.textContent).toContain('Usage is not read for Antigravity sessions yet.');
    // An OpenCode session is read once its plugin named the conversation
    await act(async () => root.render(<SessionStats session={hosted('opencode', null)} active/>)); await flush();
    expect(host.textContent).toContain('No conversation yet');
    vi.mocked(sessionApi.stats).mockRejectedValue('Enable session access first');
    await act(async () => root.render(<SessionStats session={hosted('opencode', 'ses_dad6d8579ffegCfNJF1f66m2SO')} active/>)); await flush();
    expect(host.textContent).toContain("Usage is read from OpenCode's session database.");
  });

  it('shows estimated cost, single model, session metadata, and expands past 14 tools', async () => {
    const tools = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`Tool${i + 1}`, 16 - i]));
    const toolBytes = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`Tool${i + 1}`, (16 - i) * 1024]));
    const detailed = {
      provider: 'claude', id: 'c2', usageKnown: true,
      usage: { input: 1_000_000, cached: 600_000, cacheWrite: 100_000, output: 10_000, reasoning: 0 },
      models: { 'claude-opus-4-6': { input: 1_000_000, cached: 600_000, cacheWrite: 100_000, output: 10_000, reasoning: 0 } },
      effort: 'high', eventCount: 42, started: '2026-01-01T10:00:00Z', updated: '2026-01-01T10:30:00Z',
      tickets: ['MCR-101'], memoryRefs: ['mem-1'],
      tools,
      context: { now: 120_000, first: 20_000, peak: 140_000, window: 0, compactions: 1, toolBytes, skills: {} },
    } as unknown as Session;
    vi.mocked(sessionApi.stats).mockResolvedValue(detailed);
    await act(async () => root.render(<SessionStats session={hosted('claude', 'c2')} active/>)); await flush();
    const text = host.textContent ?? '';
    expect(text).toContain('Estimated cost≈ $2.67');
    expect(text).toContain('claude-opus-4-61M');
    expect(text).toContain('Efforthigh');
    expect(text).toContain('Events42');
    expect(text).toContain('TicketsMCR-101');
    expect(text).toContain('Memory refs1');
    expect(text).not.toContain('Tool15');
    const toggle = host.querySelector('.hs-stats-toggle') as HTMLButtonElement;
    expect(toggle.textContent).toBe('Show all 16 tools (2 more)');
    await act(async () => toggle.click());
    expect(host.textContent).toContain('Tool15');
    expect(host.textContent).toContain('Tool16');
    expect(host.querySelector('.hs-stats-toggle')?.textContent).toBe('Show fewer tools');
  });

  it('shows what the last terminal attach got and the app counters, also for a shell (MCR-155)', async () => {
    vi.mocked(harnessApi.appCounters).mockResolvedValue({
      liveList: { full: 3, unchanged: 40, fullBytes: 3 * 1024 },
      attach: { fresh: 1, since: 2, fellBack: 0, replayBytes: 100, replayUnknown: 0 },
      index: null,
    });
    await act(async () => root.render(<SessionStats session={hosted('shell', null)} active/>)); await flush();
    expect(host.textContent).toContain('Not attached in this window yet.');
    // The pane attaches while the panel is open: the line follows
    const counter = attachCounts.begin(4096);
    await act(async () => { counter.start(4096, 12, 0); attachCounts.publish('h1', counter); counter.data(12, 1); attachCounts.changed(); });
    const text = host.textContent ?? '';
    expect(text).toContain('#1 · since · since 4096 → from 4096 · replay 12 B');
    expect(text).toContain('Live list, full3 · 3 KB');
    expect(text).toContain('unchanged40');
    expect(text).toContain('Attaches1 · 2 · 0');
    // The line rounds; its tooltip has the exact bytes
    expect(host.querySelector('[title^="since 4096"]')?.getAttribute('title')).toBe('since 4096, from 4096, replay 12 bytes of 12 the runner said');
  });

  it('reads no app counters while the window is hidden (review 18311)', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      await act(async () => root.render(<SessionStats session={hosted('shell', null)} active/>)); await flush();
      expect(harnessApi.appCounters).not.toHaveBeenCalled();
    } finally { hidden.mockRestore(); }
  });
});
