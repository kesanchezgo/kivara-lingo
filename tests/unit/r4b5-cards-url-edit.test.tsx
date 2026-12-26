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

function Harness() {
  const [mapping, setMapping] = useState<AnkiMapping>({
    ankiUrl: 'http://127.0.0.1:8765',
    apiKey: '',
    deckName: 'Default',
    modelName: 'KivaraLingo',
    fieldSources: {},
    decks: { en: 'Default' },
  });
  return <CardsTab mapping={mapping} setMapping={setMapping} mockData={buildPreviewData()} />;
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

describe('R4B.5 CardsTab connected auth while editing URL', () => {
  it('does not fetch ANKI_FIELDS on URL keystrokes until Reconnect', async () => {
    const fieldCalls: Array<Record<string, unknown>> = [];
    send.mockImplementation(async (type: string, data?: unknown) => {
      if (type === 'ANKI_PING') return { ok: true, version: 6 } as never;
      if (type === 'ANKI_DECKS') return { decks: ['Default'], models: ['KivaraLingo'] } as never;
      if (type === 'ANKI_FIELDS') {
        fieldCalls.push((data ?? {}) as Record<string, unknown>);
        return { fields: KIVARA_FIELDS } as never;
      }
      return {} as never;
    });
    render(<Harness />);
    await waitFor(() => expect(screen.getByText('activo')).toBeTruthy());
    expect(await screen.findByText('nuance')).toBeTruthy();
    expect(fieldCalls).toHaveLength(1);

    fireEvent.click(screen.getAllByRole('button', { name: /Conexión/ })[0]);
    const urlInput = screen.getByLabelText(/AnkiConnect/i);
    const nextUrl = 'http://127.0.0.1:8766';
    for (let i = 1; i <= nextUrl.length; i += 1) {
      fireEvent.change(urlInput, { target: { value: nextUrl.slice(0, i) } });
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(fieldCalls).toHaveLength(1);
    expect(screen.getByText('nuance')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Reconectar/ }));
    await waitFor(() => expect(fieldCalls).toHaveLength(2));
    expect(fieldCalls[1]).toMatchObject({ url: nextUrl, modelName: 'KivaraLingo' });
  });
});
