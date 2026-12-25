import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 20_000 });
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { sendMessage } from 'webext-bridge/content-script';
import { CardsTab } from '../../src/app/components/tabs/CardsTab';
import type { AnkiMapping } from '../../src/shared/types';
import { buildPreviewData } from '../../src/shared/preview-data';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import { refreshHostPermissions } from '../../src/shared/host-permissions-store';
import {
  DEFAULT_AI, DEFAULT_CAPTURE, DEFAULT_TTS, DEFAULT_TRANSLATE, DEFAULT_VIP,
} from '../../src/shared/store';

vi.mock('webext-bridge/content-script', () => ({ sendMessage: vi.fn(), onMessage: vi.fn() }));

const send = vi.mocked(sendMessage);

const KIVARA_FIELDS = [
  'word', 'phonetic', 'sentence', 'translation', 'bilingual', 'monolingual', 'picture',
  'sentence audio', 'word audio', 'cloze', 'source', 'frequency', 'synonyms', 'antonyms',
  'collocations', 'examples', 'etymology', 'mnemonic', 'nuance',
];

function baseMapping(overrides: Partial<AnkiMapping> = {}): AnkiMapping {
  return {
    ankiUrl: 'http://127.0.0.1:8765',
    apiKey: '',
    deckName: 'Default',
    modelName: 'KivaraLingo',
    fieldSources: {},
    decks: { en: 'Default' },
    ...overrides,
  };
}

function Harness({ initial }: { initial?: AnkiMapping }) {
  const [mapping, setMapping] = useState<AnkiMapping>(initial ?? baseMapping());
  return (
    <CardsTab
      mapping={mapping}
      setMapping={setMapping}
      mockData={buildPreviewData()}
    />
  );
}

type Message = { type: string; data?: Record<string, unknown> };

function installAnki(options: {
  models: string[];
  fields: (modelName: string, call: number) => unknown;
}): Message[] {
  const calls: Message[] = [];
  let fieldCalls = 0;
  send.mockImplementation(async (type: string, data?: unknown) => {
    const message = { type, data: (data ?? {}) as Record<string, unknown> };
    calls.push(message);
    if (type === 'ANKI_PING') return { ok: true, version: 6 } as never;
    if (type === 'ANKI_DECKS') return { decks: ['Default'], models: options.models } as never;
    if (type === 'ANKI_FIELDS') {
      fieldCalls += 1;
      return options.fields(String(message.data?.modelName ?? ''), fieldCalls) as never;
    }
    return {} as never;
  });
  return calls;
}

function openPreview() {
  const toggle = screen.getByRole('button', { name: /Vista previa/ });
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
}

function visibleFaceText(container: HTMLElement): string {
  const flip = container.querySelector('div[role="button"][aria-label="Voltear"]');
  if (!flip) throw new Error('preview flip missing');
  return Array.from(flip.querySelectorAll('[aria-hidden="false"]'))
    .map((el) => el.textContent ?? '')
    .join(' ');
}

function modelCombobox(): HTMLElement {
  const combos = screen.getAllByRole('combobox');
  return combos[combos.length - 1]!;
}

beforeEach(async () => {
  cleanup();
  const state = useKivaraStore.getState();
  useKivaraStore.setState({
    ...state,
    ai: { ...DEFAULT_AI },
    vip: { ...DEFAULT_VIP },
    tts: { ...DEFAULT_TTS },
    capture: { ...DEFAULT_CAPTURE },
    translate: { ...DEFAULT_TRANSLATE },
  }, true);
  (globalThis as unknown as { chrome: { permissions?: unknown } }).chrome.permissions = {
    getAll: vi.fn(async () => ({ origins: [] as string[] })),
  };
  await act(async () => { await refreshHostPermissions(); });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('R4B.4 CardsTab field loading', () => {
  it('loads ANKI_FIELDS only for the selected model when Anki has 55 models', async () => {
    const models = [
      'KivaraLingo',
      'Basic',
      ...Array.from({ length: 53 }, (_, i) => `Model ${i + 1}`),
    ];
    const calls = installAnki({
      models,
      fields: () => ({ fields: KIVARA_FIELDS }),
    });
    render(<Harness />);
    await waitFor(() => expect(screen.getByText('activo')).toBeTruthy());
    const fieldCalls = calls.filter((c) => c.type === 'ANKI_FIELDS');
    expect(fieldCalls).toHaveLength(1);
    expect(fieldCalls[0]!.data).toMatchObject({ modelName: 'KivaraLingo' });
    expect(await screen.findByText('nuance')).toBeTruthy();
    expect(screen.getByText('19/19')).toBeTruthy();
  });

  it('loads fields lazily when switching models and caches them on return', async () => {
    const calls = installAnki({
      models: ['KivaraLingo', 'Basic'],
      fields: (modelName) => ({
        fields: modelName === 'Basic' ? ['Front', 'Back'] : KIVARA_FIELDS,
      }),
    });
    render(<Harness />);
    await waitFor(() => expect(screen.getByText('activo')).toBeTruthy());
    expect(await screen.findByText('nuance')).toBeTruthy();

    fireEvent.change(modelCombobox(), { target: { value: 'Basic' } });
    await waitFor(() => expect(screen.getByText('Front')).toBeTruthy());
    expect(screen.getByText('Back')).toBeTruthy();
    let fieldCalls = calls.filter((c) => c.type === 'ANKI_FIELDS');
    expect(fieldCalls.map((c) => c.data?.modelName)).toEqual(['KivaraLingo', 'Basic']);

    fireEvent.change(modelCombobox(), { target: { value: 'KivaraLingo' } });
    await waitFor(() => expect(screen.getByText('nuance')).toBeTruthy());
    fieldCalls = calls.filter((c) => c.type === 'ANKI_FIELDS');
    expect(fieldCalls).toHaveLength(2);
  });

  it('retries once after ANKI_FIELDS failure and loads fields when the retry succeeds', async () => {
    const calls = installAnki({
      models: ['KivaraLingo'],
      fields: (_model, call) => (call === 1
        ? { fields: [], ok: false, error: 'transient' }
        : { fields: KIVARA_FIELDS }),
    });
    render(<Harness />);
    await waitFor(() => expect(screen.getByText('activo')).toBeTruthy(), { timeout: 2000 });
    expect(calls.filter((c) => c.type === 'ANKI_FIELDS')).toHaveLength(2);
    expect(await screen.findByText('nuance')).toBeTruthy();
  });

  it('keeps FALLBACK_FIELDS when both ANKI_FIELDS attempts fail', async () => {
    const calls = installAnki({
      models: ['KivaraLingo'],
      fields: () => ({ fields: [], ok: false, error: 'down' }),
    });
    render(<Harness />);
    await waitFor(() => expect(screen.getByText('activo')).toBeTruthy(), { timeout: 2000 });
    expect(calls.filter((c) => c.type === 'ANKI_FIELDS')).toHaveLength(2);
    expect(screen.getByText('nuance')).toBeTruthy();
    expect(screen.queryByText(/no tiene campos|no fields/i)).toBeNull();
  });
});

describe('R4B.4 Card preview nuance sample', () => {
  it('shows the deterministic NUANCE block with AI enabled and hides it with AI disabled', async () => {
    expect(buildPreviewData().ai?.nuance).toContain('Colloquial');
    installAnki({ models: ['KivaraLingo'], fields: () => ({ fields: KIVARA_FIELDS }) });
    useKivaraStore.setState({
      ai: {
        ...DEFAULT_AI,
        provider: 'openai-compatible',
        apiKey: '',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'mock-good',
      },
    });
    const { container, unmount } = render(<Harness />);
    await waitFor(() => expect(screen.getByText('activo')).toBeTruthy());
    openPreview();
    fireEvent.click(screen.getByRole('radio', { name: 'Reverso' }));
    await waitFor(() => expect(visibleFaceText(container)).toContain('Matiz y contexto'));
    expect(visibleFaceText(container)).toContain('Colloquial — refers to the current period');
    unmount();

    cleanup();
    useKivaraStore.setState({ ai: { ...DEFAULT_AI } });
    installAnki({ models: ['KivaraLingo'], fields: () => ({ fields: KIVARA_FIELDS }) });
    const off = render(<Harness />);
    await waitFor(() => expect(screen.getByText('activo')).toBeTruthy());
    openPreview();
    fireEvent.click(screen.getByRole('radio', { name: 'Reverso' }));
    await waitFor(() => expect(visibleFaceText(off.container)).toContain('Significado'));
    expect(visibleFaceText(off.container)).not.toContain('Matiz y contexto');
  });
});
