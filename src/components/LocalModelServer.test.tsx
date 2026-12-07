// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LocalModelServerSettings, { parseModelIds } from './LocalModelServer';
import { harnessApi, type HarnessPreferences, type LocalModelServer } from '../utils/harness';

vi.mock('../utils/harness', async importOriginal => ({
  ...await importOriginal<object>(),
  harnessApi: { localModelServer: vi.fn(), saveLocalModelServer: vi.fn(), preferences: vi.fn() },
}));
let root: Root; let host: HTMLDivElement;
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const field = <T extends Element>(label: string) => host.querySelector(`[aria-label="${label}"]`) as unknown as T;
const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text) as HTMLButtonElement | undefined;
/** React tracks the value it set; the native setter makes the change visible to it */
const type = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const choose = async (el: HTMLSelectElement, value: string) => {
  await act(async () => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); });
};
beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  vi.mocked(harnessApi.localModelServer).mockResolvedValue(null);
  vi.mocked(harnessApi.saveLocalModelServer).mockImplementation(async m => m);
  vi.mocked(harnessApi.preferences).mockResolvedValue({ profiles: [], enabledProfiles: ['claude', 'opencode'], supervisorProfile: null } as HarnessPreferences);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it('reads model ids one per line, without blanks or repeats', () => {
  expect(parseModelIds(' qwen3:8b\n\ncoder, qwen3:8b  org/m-7B.gguf\n')).toEqual(['qwen3:8b', 'coder', 'org/m-7B.gguf']);
});

it('saves the shape the service validates, with the default model from the list and the agents it is given to', async () => {
  await act(async () => root.render(<LocalModelServerSettings/>)); await flush();
  expect(host.querySelector('h3')?.textContent).toBe('Local model server');
  expect(button('Remove')).toBeUndefined();
  await act(async () => field<HTMLInputElement>('Give the local model server to OpenCode').click());
  await type(field('Local model server name'), ' mermaid ');
  await type(field('Local model server base URL'), 'http://100.64.148.61:8080/v1 ');
  await type(field('Local model ids'), 'qwen3:8b\ncoder');
  const select = field<HTMLSelectElement>('Local default model');
  expect([...select.options].map(o => o.value)).toEqual(['', 'qwen3:8b', 'coder']);
  await choose(select, 'coder');
  await act(async () => button('Save')!.click()); await flush();
  const saved: LocalModelServer = { name: 'mermaid', baseUrl: 'http://100.64.148.61:8080/v1', models: ['qwen3:8b', 'coder'], defaultModel: 'coder', agents: ['opencode'] };
  expect(harnessApi.saveLocalModelServer).toHaveBeenLastCalledWith(saved);
  expect(host.textContent).toContain('New sessions of the agents above get it');
  expect(button('Save')!.disabled).toBe(true);
  // A default taken out of the list is not sent
  await type(field('Local model ids'), 'qwen3:8b');
  await act(async () => button('Save')!.click()); await flush();
  expect(harnessApi.saveLocalModelServer).toHaveBeenLastCalledWith({ ...saved, models: ['qwen3:8b'], defaultModel: null });
  // Kept, and given to nobody
  await act(async () => field<HTMLInputElement>('Give the local model server to OpenCode').click());
  await act(async () => button('Save')!.click()); await flush();
  expect(harnessApi.saveLocalModelServer).toHaveBeenLastCalledWith({ ...saved, models: ['qwen3:8b'], defaultModel: null, agents: [] });
  expect(host.textContent).toContain('No agent gets it');
});

it('says what is missing before Save, instead of a refusal after it', async () => {
  await act(async () => root.render(<LocalModelServerSettings/>)); await flush();
  await act(async () => field<HTMLInputElement>('Give the local model server to OpenCode').click());
  expect(button('Save')!.disabled).toBe(true);
  expect(host.textContent).toContain('Add at least one model id to save it.');
  await type(field('Local model ids'), 'm');
  expect(button('Save')!.disabled).toBe(false);
  await type(field('Local model server name'), ' ');
  expect(button('Save')!.disabled).toBe(true);
  expect(host.textContent).toContain('Give the server a name to save it.');
});

it('says when OpenCode is off in Harnesses', async () => {
  vi.mocked(harnessApi.preferences).mockResolvedValue({ profiles: [], enabledProfiles: ['claude'], supervisorProfile: null } as HarnessPreferences);
  await act(async () => root.render(<LocalModelServerSettings/>)); await flush();
  expect(host.textContent).toContain('OpenCode is off in Settings → Harnesses');
});

it('shows what the service refused and removes a saved server', async () => {
  vi.mocked(harnessApi.localModelServer).mockResolvedValue({ name: 'Local', baseUrl: 'http://127.0.0.1:11434/v1', models: ['m'], defaultModel: null, agents: ['opencode'] });
  await act(async () => root.render(<LocalModelServerSettings/>)); await flush();
  expect(field<HTMLInputElement>('Give the local model server to OpenCode').checked).toBe(true);
  vi.mocked(harnessApi.saveLocalModelServer).mockRejectedValue('Base URL: no user name or password: the server is used without a key');
  await type(field('Local model server base URL'), 'http://u:p@host/v1');
  await act(async () => button('Save')!.click()); await flush();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('no user name or password');
  vi.mocked(harnessApi.saveLocalModelServer).mockResolvedValue(null);
  await act(async () => button('Remove')!.click()); await flush();
  expect(harnessApi.saveLocalModelServer).toHaveBeenLastCalledWith(null);
  expect(button('Remove')).toBeUndefined();
  expect(field<HTMLInputElement>('Give the local model server to OpenCode').checked).toBe(false);
});

it('never saves over a server it could not read', async () => {
  vi.mocked(harnessApi.localModelServer).mockRejectedValue('Unknown request "local_model_server"');
  await act(async () => root.render(<LocalModelServerSettings/>)); await flush();
  await type(field('Local model ids'), 'm');
  expect(button('Save')!.disabled).toBe(true);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('could not be read');
});

it('drops a refusal once the form is edited, so the current reason shows', async () => {
  await act(async () => root.render(<LocalModelServerSettings/>)); await flush();
  await type(field('Local model ids'), 'm');
  vi.mocked(harnessApi.saveLocalModelServer).mockRejectedValue('Base URL: a host name or address');
  await act(async () => button('Save')!.click()); await flush();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('a host name');
  await type(field('Local model ids'), '');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain('Add at least one model id to save it.');
});
