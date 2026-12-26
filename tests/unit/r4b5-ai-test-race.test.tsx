import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  sendMessage: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: vi.fn(), Toaster: () => null }));
vi.mock('webext-bridge/content-script', () => ({
  sendMessage: (...args: unknown[]) => h.sendMessage(...args),
  onMessage: vi.fn(),
}));
vi.mock('../../src/shared/host-permissions', () => ({
  ensureProviderHosts: async () => [],
  permissionsApiAvailable: () => true,
  requestHosts: async () => [],
  getGrantedOrigins: async () => [],
  subscribeHostPermissions: () => () => {},
}));

import { AiByokSection } from '../../src/app/components/tabs/AiByokSection';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import { DEFAULT_AI } from '../../src/shared/store';

function chromeStub(): void {
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage: async () => ({}),
      onMessage: { addListener() {}, removeListener() {} },
      getURL: (p: string) => p,
      id: 'test',
      lastError: null,
    },
    storage: {
      sync: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener() {}, removeListener() {} },
    },
    i18n: { getUILanguage: () => 'es' },
    permissions: { contains: async () => true, getAll: async () => ({ origins: [], permissions: [] }) },
    tabs: { query: async () => [], sendMessage: async () => ({}), onRemoved: { addListener() {} } },
    commands: { getAll: async () => [] },
    action: {},
  });
}

beforeEach(() => {
  chromeStub();
  h.sendMessage.mockReset();
  useKivaraStore.setState({
    ...useKivaraStore.getState(),
    ai: {
      ...DEFAULT_AI,
      provider: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:6660/v1',
      apiFormat: 'openai-chat',
      model: 'model-a',
      apiKey: '',
    },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useKivaraStore.setState({ ...useKivaraStore.getState(), ai: { ...DEFAULT_AI } });
});

describe('R4B.5 AiByokSection test race', () => {
  it('keeps the fast newer result when an older slow test resolves later', async () => {
    let resolveA!: (value: unknown) => void;
    const calls: unknown[] = [];
    h.sendMessage.mockImplementation((_type: string, data?: unknown) => {
      calls.push(data);
      if (calls.length === 1) return new Promise((resolve) => { resolveA = resolve; });
      if (calls.length === 2) {
        return Promise.resolve({
          ok: true,
          data: { provider: 'openai-compatible', latencyMs: 111, cached: false },
        });
      }
      return Promise.resolve({
        ok: true,
        data: { provider: 'openai-compatible', latencyMs: 222, cached: false },
      });
    });

    render(<AiByokSection />);
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1), { timeout: 3000 });

    const modelInput = screen.getByPlaceholderText(/deepseek-chat|llama3\.1/);
    fireEvent.change(modelInput, { target: { value: 'model-b' } });
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(2), { timeout: 3000 });
    await waitFor(() => expect(document.body.textContent).toContain('111 ms'));

    await act(async () => {
      resolveA({ ok: true, data: { provider: 'openai-compatible', latencyMs: 999, cached: false } });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.body.textContent).toContain('111 ms');
    expect(document.body.textContent).not.toContain('999 ms');

    // Late A must not have poisoned lastValidatedKey: switching back revalidates.
    fireEvent.change(modelInput, { target: { value: 'model-a' } });
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(3), { timeout: 3000 });
    await waitFor(() => expect(document.body.textContent).toContain('222 ms'));
  });
});
