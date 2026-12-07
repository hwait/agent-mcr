// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import OpenCodeLocalModelSettings, { parseModelIds } from './OpenCodeLocalModel';
import { harnessApi, type OpenCodeLocalModel } from '../utils/harness';

vi.mock('../utils/harness', async importOriginal => ({
  ...await importOriginal<object>(),
  harnessApi: { opencodeLocal: vi.fn(), saveOpencodeLocal: vi.fn() },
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
  vi.mocked(harnessApi.opencodeLocal).mockResolvedValue(null);
  vi.mocked(harnessApi.saveOpencodeLocal).mockImplementation(async m => m);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it('reads model ids one per line, without blanks or repeats', () => {
  expect(parseModelIds(' qwen3:8b\n\ncoder, qwen3:8b  org/m-7B.gguf\n')).toEqual(['qwen3:8b', 'coder', 'org/m-7B.gguf']);
});

it('saves the shape the service validates, with the default model from the list', async () => {
  await act(async () => root.render(<OpenCodeLocalModelSettings/>)); await flush();
  expect(button('Remove')).toBeUndefined();
  await act(async () => field<HTMLInputElement>('Use a local model server for OpenCode').click());
  await type(field('Local model server name'), ' mermaid ');
  await type(field('Local model server base URL'), 'http://100.64.148.61:8080/v1 ');
  await type(field('Local model ids'), 'qwen3:8b\ncoder');
  const select = field<HTMLSelectElement>('Local default model');
  expect([...select.options].map(o => o.value)).toEqual(['', 'qwen3:8b', 'coder']);
  await choose(select, 'coder');
  await act(async () => button('Save')!.click()); await flush();
  const saved: OpenCodeLocalModel = { enabled: true, name: 'mermaid', baseUrl: 'http://100.64.148.61:8080/v1', models: ['qwen3:8b', 'coder'], defaultModel: 'coder' };
  expect(harnessApi.saveOpencodeLocal).toHaveBeenLastCalledWith(saved);
  expect(host.textContent).toContain('New OpenCode sessions use it');
  expect(button('Save')!.disabled).toBe(true);
  // A default taken out of the list is not sent
  await type(field('Local model ids'), 'qwen3:8b');
  await act(async () => button('Save')!.click()); await flush();
  expect(harnessApi.saveOpencodeLocal).toHaveBeenLastCalledWith({ ...saved, models: ['qwen3:8b'], defaultModel: null });
});

it('shows what the service refused and removes a saved setting', async () => {
  vi.mocked(harnessApi.opencodeLocal).mockResolvedValue({ enabled: true, name: 'Local', baseUrl: 'http://127.0.0.1:11434/v1', models: ['m'], defaultModel: null });
  await act(async () => root.render(<OpenCodeLocalModelSettings/>)); await flush();
  expect(field<HTMLInputElement>('Use a local model server for OpenCode').checked).toBe(true);
  vi.mocked(harnessApi.saveOpencodeLocal).mockRejectedValue('Base URL: no user name or password: the server is used without a key');
  await type(field('Local model server base URL'), 'http://u:p@host/v1');
  await act(async () => button('Save')!.click()); await flush();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('no user name or password');
  vi.mocked(harnessApi.saveOpencodeLocal).mockResolvedValue(null);
  await act(async () => button('Remove')!.click()); await flush();
  expect(harnessApi.saveOpencodeLocal).toHaveBeenLastCalledWith(null);
  expect(button('Remove')).toBeUndefined();
  expect(field<HTMLInputElement>('Use a local model server for OpenCode').checked).toBe(false);
});
