/**
 * The owner asked for an option in the extension that switches the Netflix
 * household notice off. It lives in Preferences → Advanced, as a normal switch:
 * same store, same persistence, same search. This file drives the real
 * SettingsTab so the row is not just present in the dictionary.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import { searchSettings } from '../../src/app/components/tabs/settingsSearch';

vi.mock('webext-bridge/content-script', () => ({ sendMessage: vi.fn().mockResolvedValue({ ok: true }) }));
vi.mock('../../src/app/hooks/useShortcuts', () => ({ useShortcuts: () => ({ map: {} }) }));
vi.mock('../../src/app/components/tabs/DictPacksSection', () => ({ DictPacksSection: () => null }));
vi.mock('../../src/app/components/SyncWriteErrorBanner', () => ({ SyncWriteErrorBanner: () => null }));
vi.mock('../../src/app/components/ShortcutEditor', () => ({ ShortcutEditor: () => null }));

const chromeStub = () => ({
  runtime: {
    sendMessage: vi.fn(),
    getURL: (path: string) => path,
    lastError: null,
    onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
  },
  permissions: {
    getAll: vi.fn(async () => ({ origins: [] as string[] })),
    contains: vi.fn(() => Promise.resolve(false)),
    request: vi.fn(() => Promise.resolve(true)),
    remove: vi.fn(() => Promise.resolve(true)),
  },
  storage: {
    session: { get: vi.fn().mockResolvedValue({}), remove: vi.fn().mockResolvedValue(undefined) },
    local: { get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined), remove: vi.fn().mockResolvedValue(undefined) },
    sync: { get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined), remove: vi.fn().mockResolvedValue(undefined) },
  },
  i18n: { getUILanguage: () => 'es' },
});

beforeEach(() => {
  cleanup();
  vi.stubGlobal('chrome', chromeStub());
  useKivaraStore.setState({ netflix: { unlockHousehold: false } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Netflix unlock setting', () => {
  it('is off by default', () => {
    expect(useKivaraStore.getState().netflix.unlockHousehold).toBe(false);
  });

  it('renders as a switch in Preferences and writes the store', async () => {
    const { SettingsTab } = await import('../../src/app/components/tabs/SettingsTab');
    await act(async () => {
      render(<SettingsTab initialSection="unlock" initialNonce={1} />);
    });

    const toggle = await screen.findByRole('switch', { name: /ocultar el aviso de hogar/i });
    expect(useKivaraStore.getState().netflix.unlockHousehold, 'starts off').toBe(false);
    fireEvent.click(toggle);
    await waitFor(() => expect(useKivaraStore.getState().netflix.unlockHousehold).toBe(true));
  });

  it('is findable from the Preferences search', () => {
    expect(searchSettings('desbloqueo').has('unlock')).toBe(true);
    expect(searchSettings('household').has('unlock')).toBe(true);
  });
});
