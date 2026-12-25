import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  sendMessage: vi.fn(),
  requestHosts: vi.fn(async (..._args: unknown[]) => [] as string[]),
}));

vi.mock('sonner', () => ({ toast: vi.fn(), Toaster: () => null }));
vi.mock('webext-bridge/content-script', () => ({
  sendMessage: (...args: unknown[]) => h.sendMessage(...args),
  onMessage: vi.fn(),
}));
vi.mock('../../src/shared/host-permissions', () => ({
  ensureProviderHosts: async () => [],
  permissionsApiAvailable: () => true,
  requestHosts: (...args: unknown[]) => h.requestHosts(...args),
  getGrantedOrigins: async () => [],
  subscribeHostPermissions: () => () => {},
}));

import { AiByokSection } from '../../src/app/components/tabs/AiByokSection';
import { SubtitleOverlay } from '../../src/content/ui/SubtitleOverlay';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import { DEFAULT_AI } from '../../src/shared/store';
import {
  clearTranslationCache,
  rememberAiTranslation,
  rememberTranslation,
} from '../../src/content/ui/translation-cache';

function chromeStub(): void {
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage: async () => ({}),
      onMessage: { addListener() {}, removeListener() {} },
      getURL: (p: string) => p, id: 'test', lastError: null,
    },
    storage: {
      sync: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      session: { get: async () => ({}), remove: async () => {} },
      onChanged: { addListener() {}, removeListener() {} },
    },
    i18n: { getUILanguage: () => 'es' },
    permissions: {
      contains: async () => true,
      getAll: async () => ({ origins: [], permissions: [] }),
      request: async () => true,
    },
    tabs: { query: async () => [], sendMessage: async () => ({}), onRemoved: { addListener() {} } },
    commands: { getAll: async () => [] },
    action: {},
  });
}

beforeEach(() => {
  chromeStub();
  clearTranslationCache();
  h.sendMessage.mockReset();
  h.requestHosts.mockReset();
  h.requestHosts.mockResolvedValue([]);
  useKivaraStore.setState({
    ...useKivaraStore.getState(),
    ai: {
      ...DEFAULT_AI,
      provider: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:6660/v1',
      apiFormat: 'openai-chat',
      model: 'tr/deepseek/deepseek-v4.1-flash-1214-free',
      apiKey: '',
      preanalyzeSubtitles: true,
    },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useKivaraStore.setState({ ...useKivaraStore.getState(), ai: { ...DEFAULT_AI } });
});

describe('R4B loopback settings UI', () => {
  it('accepts an empty API key, saves the local endpoint/model and shows real test latency', async () => {
    h.sendMessage.mockResolvedValue({
      ok: true,
      data: { provider: 'openai-compatible', latencyMs: 42, cached: false },
    });
    render(<AiByokSection />);
    const baseInput = document.querySelector<HTMLInputElement>('input[type="url"]')!;
    expect(baseInput.value).toBe('http://127.0.0.1:6660/v1');
    expect(document.body.textContent).not.toContain('Falta la clave de API');
    const modelInput = screen.getByPlaceholderText(/deepseek-chat|llama3\.1/);
    expect((modelInput as HTMLInputElement).value).toBe('tr/deepseek/deepseek-v4.1-flash-1214-free');

    await waitFor(() => expect(h.sendMessage).toHaveBeenCalled(), { timeout: 3000 });
    expect(h.sendMessage.mock.calls[0]![0]).toBe('AI_ENRICH');
    expect(h.sendMessage.mock.calls[0]![1]).toMatchObject({
      token: 'hello',
      platform: 'settings-byok-test',
      bypassCache: true,
    });
    await waitFor(() => expect(document.body.textContent).toContain('42 ms'));

    fireEvent.click(screen.getByText('Guardar endpoint'));
    await waitFor(() => expect(h.requestHosts).toHaveBeenCalledWith(['http://127.0.0.1/*']));
    // No validation error callout appears.
    expect(document.body.textContent).not.toContain('No está en la lista');
  });

  it('shows the preanalyze toggle only with a provider configured and defaults ON', async () => {
    render(<AiByokSection />);
    expect(screen.getByText('Pre-analizar subtítulos con IA')).toBeTruthy();
    const toggle = screen.getByRole('switch', { name: 'Pre-analizar subtítulos con IA' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    cleanup();
    useKivaraStore.setState({ ...useKivaraStore.getState(), ai: { ...DEFAULT_AI, provider: 'disabled' } });
    render(<AiByokSection />);
    expect(screen.queryByText('Pre-analizar subtítulos con IA')).toBeNull();
  });
});

describe('R4B subtitle overlay uses AI scene translation over MT', () => {
  it('paints the AI translation and a late MT answer cannot overwrite it', async () => {
    rememberAiTranslation('She runs the company.', 'en', 'es', 'Ella dirige la empresa. (IA)');
    const { container } = render(
      <div data-popover-boundary>
        <SubtitleOverlay
          subtitleStyles={{} as never}
          cue={{ id: 'c1', text: 'She runs the company.', start: 0, end: 3000, language: 'en' }}
          altCue={null}
          mode="learning"
          onSaveCard={async () => ({ ok: true })}
          onTokenHoverChange={() => {}}
          initialSavedWords={new Set()}
        />
      </div>,
    );
    await waitFor(() => expect(container.textContent).toContain('Ella dirige la empresa. (IA)'));
    rememberTranslation('She runs the company.', 'en', 'es', {
      ok: true,
      translatedText: 'Ella dirige la empresa. (MT)',
    });
    await waitFor(() => expect(container.textContent).toContain('Ella dirige la empresa. (IA)'));
    expect(container.textContent).not.toContain('Ella dirige la empresa. (MT)');
  });
});
