// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentInstall, InstallRun, agentToCheck, installAgent, primaryInstall } from './AgentInstall';
import { harnessApi, type AgentCheck, type Hosted, type InstallOffer, type Resumable } from '../utils/harness';
import { openExternal } from '../utils/tauri';

const platform = vi.hoisted(() => ({ value: 'macos' }));
vi.mock('../utils/platform', async importOriginal => ({ ...await importOriginal<object>(), get PLATFORM() { return platform.value; } }));
vi.mock('../utils/harness', async importOriginal => ({ ...await importOriginal<object>(), harnessApi: { agentCheck: vi.fn(), agentReady: vi.fn(), copyText: vi.fn() } }));
vi.mock('../utils/tauri', () => ({ openExternal: vi.fn() }));

const offer = (id: string, agent: string, line: string, needs: InstallOffer['needs'], ready: boolean, runs = true, note = ''): InstallOffer => ({ id, agent, line, needs, runs, note, docs: `https://docs.example/${agent}`, ready });
const installs = [
  offer('claude-native', 'claude', 'curl -fsSL https://claude.ai/install.sh | bash', 'curl', true),
  offer('claude-brew', 'claude', 'brew install --cask claude-code', 'brew', true),
  offer('codex-brew', 'codex', 'brew install --cask codex', 'brew', false),
  offer('codex-npm', 'codex', 'npm install -g @openai/codex', 'npm', false),
  offer('codex-script', 'codex', 'curl -fsSL https://chatgpt.com/codex/install.sh | sh', 'curl', true, false, 'It adds a PATH line to your shell profile.'),
];
const check = (claude: string | null, more: Partial<AgentCheck> = {}): AgentCheck => ({
  checked: 'done', shell: 'zsh', posix: true, profile: '~/.zshrc', installs,
  agents: [{ id: 'claude', path: claude, function: false, version: claude ? '2.1.326' : null }, { id: 'codex', path: null, function: false, version: null }],
  ...more,
});

let root: Root; let host: HTMLDivElement;
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const byText = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text) as HTMLButtonElement | undefined;

beforeEach(() => {
  vi.resetAllMocks();
  platform.value = 'macos';
  vi.mocked(harnessApi.copyText).mockResolvedValue();
  vi.mocked(openExternal).mockResolvedValue();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe('what is checked and offered', () => {
  it('checks the agent a start would run, and only Claude Code, Codex and Qwen Code', () => {
    const resumable = [{ agent: 'codex', id: 'r-1', cwd: '/w', modified: 0 } as Resumable];
    const profiles = [{ id: 'implementer@claude-opus', adapter: 'claude' }, { id: 'x@pi', adapter: 'pi' }];
    expect(agentToCheck('claude', '', profiles, resumable)).toBe('claude');
    expect(agentToCheck('codex', '', profiles, resumable)).toBe('codex');
    expect(agentToCheck('qwen', '', profiles, resumable)).toBe('qwen');
    expect(agentToCheck('', 'r-2', profiles, [...resumable, { agent: 'qwen', id: 'r-2', cwd: '/w', modified: 0 } as Resumable])).toBe('qwen');
    expect(agentToCheck('implementer@claude-opus', '', profiles, resumable)).toBe('claude');
    expect(agentToCheck('', 'r-1', profiles, resumable)).toBe('codex');
    for (const p of ['shell', 'pi', 'x@pi', 'unknown@nothing']) expect(agentToCheck(p, '', profiles, resumable)).toBeNull();
    expect(agentToCheck('', 'r-unknown', profiles, resumable)).toBeNull();
    expect(installAgent('codex-npm-windows')).toBe('codex');
    expect(installAgent('qwen-brew')).toBe('qwen');
  });

  it('Install for me offers the first command that runs and whose needs are there', () => {
    expect(primaryInstall(check(null), 'claude')?.id).toBe('claude-native');
    expect(primaryInstall(check(null), 'codex')).toBeUndefined();
    expect(primaryInstall(check(null, { installs: installs.map(o => o.id === 'codex-npm' ? { ...o, ready: true } : o) }), 'codex')?.id).toBe('codex-npm');
    // An answer that did not finish offers nothing to run
    expect(primaryInstall(check(null, { checked: 'timeout' }), 'claude')).toBeUndefined();
  });
});

describe('the panel', () => {
  it('shows the command before it runs, copies the others, opens the guide, and starts once found', async () => {
    const onInstall = vi.fn(); const onStart = vi.fn(); const onClose = vi.fn();
    await act(async () => root.render(<AgentInstall agent="claude" why="before" folder="~/work/app" initial={check(null)} onInstall={onInstall} onStart={onStart} onClose={onClose}/>)); await flush();
    const panel = host.querySelector('[aria-label="Install Claude Code"]')!;
    expect(panel.querySelector('strong')!.textContent).toBe('Claude Code is not installed');
    expect(panel.textContent).toContain('Agent MCR did not start Claude Code in ~/work/app: your login shell does not find the claude command there.');
    expect(panel.querySelector('.hs-install-run')!.textContent).toBe('curl -fsSL https://claude.ai/install.sh | bash');
    expect(harnessApi.agentCheck).not.toHaveBeenCalled();
    await act(async () => byText('Install for me')!.click());
    expect(onInstall).toHaveBeenCalledWith('claude-native');
    const copies = [...panel.querySelectorAll('.hs-welcome-install button')] as HTMLButtonElement[];
    await act(async () => copies[1].click()); await flush();
    expect(harnessApi.copyText).toHaveBeenLastCalledWith('brew install --cask claude-code');
    expect(copies[1].textContent).toBe('Copied');
    await act(async () => (panel.querySelector('a') as HTMLAnchorElement).click());
    expect(openExternal).toHaveBeenCalledWith('https://docs.example/claude');
    expect(byText('Start Claude Code here')).toBeUndefined();
    vi.mocked(harnessApi.agentCheck).mockResolvedValue(check('/Users/me/.local/bin/claude'));
    await act(async () => byText('Check again')!.click()); await flush();
    expect(panel.querySelector('strong')!.textContent).toBe('Claude Code is installed');
    expect(byText('Install for me')).toBeUndefined();
    await act(async () => byText('Start Claude Code here')!.click());
    expect(onStart).toHaveBeenCalled();
    await act(async () => byText('Close')!.click());
    expect(onClose).toHaveBeenCalled();
  });

  it('says what Install for me needs when nothing can run, and offers the script to copy only', async () => {
    await act(async () => root.render(<AgentInstall agent="codex" why="ended" initial={check(null)} onInstall={vi.fn()}/>)); await flush();
    const panel = host.querySelector('[aria-label="Install Codex"]')!;
    expect(panel.textContent).toContain('The session ended at once with exit 127: a command was not found, most likely codex, which your login shell does not find either. The terminal below shows which command it was.');
    expect(panel.textContent).toContain('Install for me needs Homebrew or Node.js (npm) first. You can still install it yourself.');
    expect(byText('Install for me')).toBeUndefined();
    expect(panel.textContent).toContain('curl -fsSL https://chatgpt.com/codex/install.sh | sh Copy It adds a PATH line to your shell profile.');
    expect(panel.textContent).toContain('npm install -g @openai/codex Copy Needs Node.js (npm).');
  });

  it('installed in a known place off PATH: the line for the profile, shown and copied, never written', async () => {
    const elsewhere = check(null, { agents: [{ id: 'claude', path: null, function: false, version: null, elsewhere: { path: '/Users/me/.local/bin/claude', line: 'export PATH="$HOME/.local/bin:$PATH"' } }, { id: 'codex', path: null, function: false, version: null }] });
    await act(async () => root.render(<AgentInstall agent="claude" why="before" initial={elsewhere} onInstall={vi.fn()}/>)); await flush();
    const panel = host.querySelector('[aria-label="Install Claude Code"]')!;
    expect(panel.querySelector('strong')!.textContent).toBe('Claude Code is not on your PATH');
    expect(panel.querySelector('.hs-install-path')!.textContent).toBe('Claude Code is installed at /Users/me/.local/bin/claude, but your login shell\'s PATH does not include its folder. Add this line to ~/.zshrc, then click Check again:export PATH="$HOME/.local/bin:$PATH" CopyAgent MCR does not change your shell profile.');
    await act(async () => (panel.querySelector('.hs-install-path button') as HTMLButtonElement).click()); await flush();
    expect(harnessApi.copyText).toHaveBeenCalledWith('export PATH="$HOME/.local/bin:$PATH"');
  });

  it('on Windows: the user PATH line for PowerShell, and what restarts the PATH', async () => {
    platform.value = 'windows';
    const line = "[Environment]::SetEnvironmentVariable('PATH', [Environment]::GetEnvironmentVariable('PATH', 'User') + ';C:\\Users\\me\\.local\\bin', 'User')";
    const elsewhere = check(null, { shell: 'cmd', profile: '', agents: [{ id: 'claude', path: null, function: false, version: null, elsewhere: { path: 'C:\\Users\\me\\.local\\bin\\claude.exe', line } }, { id: 'codex', path: null, function: false, version: null }] });
    await act(async () => root.render(<AgentInstall agent="claude" why="before" initial={elsewhere} onInstall={vi.fn()}/>)); await flush();
    const panel = host.querySelector('[aria-label="Install Claude Code"]')!;
    expect(panel.textContent).toContain('Windows does not find the claude command there.');
    expect(panel.querySelector('.hs-install-path')!.textContent).toContain('Run this in PowerShell to add it to your user PATH:' + line);
    // Review 17904 P3-2: the app's own PATH is old too, so it must be opened again after the background stops
    expect(panel.textContent).toContain('Stop the background processes in Settings → Harnesses → Background processes, quit Agent MCR and open it again, then start the session.');
  });

  it('offers Start anyway while the agent is not found, and Check again looks in the session\'s folder (review 17904 P2-1)', async () => {
    const onStart = vi.fn(); const onStartAnyway = vi.fn();
    await act(async () => root.render(<AgentInstall agent="claude" why="before" folder="~/work/app" cwd="/Users/me/work/app" initial={check(null)} onInstall={vi.fn()} onStart={onStart} onStartAnyway={onStartAnyway}/>)); await flush();
    expect(host.querySelector('.hs-install-anyway')!.textContent).toContain('Start anyway starts Claude Code as asked.');
    await act(async () => byText('Start anyway')!.click());
    expect(onStartAnyway).toHaveBeenCalledTimes(1);
    expect(onStart).not.toHaveBeenCalled();
    vi.mocked(harnessApi.agentReady).mockResolvedValue({ ready: true, check: check('/Users/me/work/app/node_modules/.bin/claude') });
    await act(async () => byText('Check again')!.click()); await flush();
    expect(harnessApi.agentReady).toHaveBeenCalledWith('claude', '/Users/me/work/app');
    expect(harnessApi.agentCheck).not.toHaveBeenCalled();
    // Found: the start, and no Start anyway
    expect(byText('Start anyway')).toBeUndefined();
    expect(byText('Start Claude Code here')).toBeDefined();
  });

  it('a 127 from an agent that is found says another command was missing (review 17904 P3-4)', async () => {
    await act(async () => root.render(<AgentInstall agent="claude" why="ended" code={127} initial={check('/opt/homebrew/bin/claude')} onInstall={vi.fn()} onStart={vi.fn()}/>)); await flush();
    expect(host.textContent).toContain('Claude Code 2.1.326 was found, but the session ended at once with exit 127: a command was not found, possibly one Claude Code needs (for example node for an npm install). The terminal below shows which.');
    expect(host.textContent).not.toContain('did not find the claude command');
  });

  it('asks the check itself when it has no answer', async () => {
    vi.mocked(harnessApi.agentCheck).mockResolvedValue(check(null));
    await act(async () => root.render(<AgentInstall agent="claude" why="ended" onInstall={vi.fn()}/>)); await flush();
    expect(harnessApi.agentCheck).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.hs-install-run')!.textContent).toBe('curl -fsSL https://claude.ai/install.sh | bash');
  });
});

describe('an install\'s own terminal', () => {
  const installer: Hosted = { id: 'i1', pid: 1, argv: [], cwd: '/w', started: 1, cols: 120, rows: 32, title: '', exit: null, meta: { profile: 'shell', install: 'codex-npm' } };

  it('checks once when the install ended with 0, then offers the start', async () => {
    const onStart = vi.fn(); const onInstalled = vi.fn();
    await act(async () => root.render(<InstallRun session={installer} onStart={onStart} onInstalled={onInstalled}/>)); await flush();
    expect(host.textContent).toBe('Installing Codex. Its output is below; Ctrl-C there stops it.');
    expect(harnessApi.agentCheck).not.toHaveBeenCalled();
    vi.mocked(harnessApi.agentCheck).mockResolvedValue({ ...check(null), agents: [{ id: 'claude', path: null, function: false, version: null }, { id: 'codex', path: '/opt/homebrew/bin/codex', function: false, version: '0.172.0' }] });
    await act(async () => root.render(<InstallRun session={{ ...installer, exit: { code: 0, signal: null, at: 5 } }} onStart={onStart} onInstalled={onInstalled}/>)); await flush();
    expect(harnessApi.agentCheck).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Codex 0.172.0 is installed. The first time it starts it asks you to sign in.');
    expect(onInstalled).toHaveBeenCalledTimes(1);
    await act(async () => byText('Start Codex here')!.click());
    expect(onStart).toHaveBeenCalled();
  });

  it('ended with 0 but still not found: says so and offers Check again; without a target there is no start', async () => {
    vi.mocked(harnessApi.agentCheck).mockResolvedValue(check(null));
    await act(async () => root.render(<InstallRun session={{ ...installer, exit: { code: 0, signal: null, at: 5 } }}/>)); await flush();
    expect(host.textContent).toContain('The install finished, but your login shell does not find the codex command yet.');
    expect(byText('Check again')).toBeDefined();
    expect(byText('Start Codex here')).toBeUndefined();
    await act(async () => root.render(<InstallRun session={{ ...installer, exit: { code: 130, signal: 'SIGINT', at: 5 } }}/>)); await flush();
    expect(host.textContent).toContain('The install ended with SIGINT.');
  });
});
