/**
 * PR #186 — work out of the box, and one click to the rest.
 *
 * Three things are asserted here, in the order the owner meets them:
 *
 *  a) three sources are public JSON APIs that answer the service worker with an
 *     open `Access-Control-Allow-Origin` — no cookies, no DNR rule — so holding
 *     them back until an optional origin is granted only makes a fresh install
 *     look broken. They run like `bundled` does; every OTHER source keeps its
 *     gate untouched, because their endpoints do not promise that.
 *  b) the popup can grant the essentials in ONE gesture. It runs on a real
 *     extension page, so `chrome.permissions.request` is available there — the
 *     one place besides onboarding where it is.
 *  c) inside the player the panel CANNOT prompt, so it must say so once, not
 *     repeat the same button in all six rows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const sendMessage = vi.fn((..._args: unknown[]) => Promise.resolve({ ok: true }));
vi.mock('webext-bridge/popup', () => ({
  sendMessage: (...args: unknown[]) => sendMessage(...args),
}));
vi.mock('webext-bridge/content-script', () => ({
  sendMessage: (...args: unknown[]) => sendMessage(...args),
}));

import { splitByPermission } from '../../src/background/enrichment/permissions-gate';
import { CORE_HOST_PROVIDERS, missingCoreOrigins } from '../../src/shared/core-host-groups';
import { hostsForProviders } from '../../src/shared/provider-hosts';
import { refreshHostPermissions } from '../../src/shared/host-permissions-store';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import { Popup } from '../../src/popup/Popup';
import { HostPermissionsRow } from '../../src/app/components/HostPermissionsRow';

interface ChromeStub {
  granted: string[];
  request: ReturnType<typeof vi.fn>;
}

/** A chrome whose optional origins are exactly `granted`. */
function installChrome(granted: string[]): ChromeStub {
  const request = vi.fn(async ({ origins }: { origins: string[] }) => {
    for (const o of origins) if (!granted.includes(o)) granted.push(o);
    return true;
  });
  const noopAsync = async () => undefined;
  (globalThis as { chrome?: unknown }).chrome = {
    permissions: {
      getAll: async () => ({ origins: [...granted] }),
      contains: async ({ origins }: { origins: string[] }) =>
        origins.every((o) => granted.includes(o)),
      request,
      remove: noopAsync,
    },
    storage: {
      local: { get: async () => ({}), set: noopAsync, remove: noopAsync },
      sync: { get: async () => ({}), set: noopAsync, remove: noopAsync },
      session: { get: async () => ({}), set: noopAsync, remove: noopAsync },
      onChanged: { addListener: () => {}, removeListener: () => {} },
    },
    runtime: { id: 'test', lastError: undefined, sendMessage: noopAsync },
    tabs: { query: async () => [], sendMessage: noopAsync },
    i18n: { getUILanguage: () => 'es' },
  };
  return { granted, request };
}

const sourceList = (ids: string[]) => ids.map((id) => ({ id })) as never;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  delete (globalThis as { chrome?: unknown }).chrome;
  vi.restoreAllMocks();
});

describe('PR #186 · public JSON APIs run without a grant', () => {
  const ALL = [
    'freeDictionary',
    'wiktionaryApi',
    'openverse',
    'cambridge',
    'wordReference',
    'datamuse',
    'tatoeba',
    'forvo',
  ];

  it('lets the CORS-open three through and keeps gating the rest', () => {
    const { reachable, needsAccess } = splitByPermission(sourceList(ALL), []);

    expect(
      reachable.map((s) => s.id),
      'these answer with an open Access-Control-Allow-Origin and need no cookies',
    ).toEqual(['freeDictionary', 'wiktionaryApi', 'openverse']);
    expect(
      needsAccess.map((n) => n.source),
      'the rest keep their gate: their endpoints do not promise CORS open',
    ).toEqual(['cambridge', 'wordReference', 'datamuse', 'tatoeba', 'forvo']);
  });

  it('still holds them back when the SW cannot list permissions… except it then gates nothing', async () => {
    // `gateSources` treats "no permissions API" as "nothing to grant" and calls
    // everything. Asserted here so the three keep behaving exactly like every
    // other source in that context.
    delete (globalThis as { chrome?: unknown }).chrome;
    const { gateSources } = await import('../../src/background/enrichment/permissions-gate');
    const result = await gateSources(sourceList(ALL));
    expect(result.reachable.map((s) => s.id)).toEqual(ALL);
    expect(result.needsAccess).toEqual([]);
  });
});

describe('PR #186 · the popup grants the essentials in one gesture', () => {
  it('offers one button and asks for exactly the missing origins in the click', async () => {
    const chromeStub = installChrome([]);
    useKivaraStore.setState({ enabled: true });
    const expected = hostsForProviders(CORE_HOST_PROVIDERS);

    render(<Popup />);

    const allow = await screen.findByRole('button', { name: /permitir|allow/i });
    fireEvent.click(allow);

    await waitFor(() => expect(chromeStub.request).toHaveBeenCalledTimes(1));
    const asked = (chromeStub.request.mock.calls[0][0] as { origins: string[] }).origins;
    expect([...asked].sort()).toEqual([...expected].sort());
    expect(asked, 'definitions and translation are both in there').toContain('https://lingva.ml/*');
    expect(asked).toContain('https://api.dictionaryapi.dev/*');
  });

  it('disappears once they are granted', async () => {
    installChrome(hostsForProviders(CORE_HOST_PROVIDERS));
    useKivaraStore.setState({ enabled: true });

    render(<Popup />);

    await waitFor(() => expect(screen.queryByRole('button', { name: /permitir|allow/i })).toBeNull());
  });

  it('leaves the number of missing origins computable from the granted list', async () => {
    // `hasOrigin` reads a module-level cache, so start from a known state.
    installChrome([]);
    await refreshHostPermissions();
    const core = hostsForProviders(CORE_HOST_PROVIDERS);
    expect(missingCoreOrigins([]).sort()).toEqual([...core].sort());
    expect(missingCoreOrigins(core)).toEqual([]);
  });
});

describe('PR #186 · the panel says it once', () => {
  it('shows a single way into Settings and no ring of buttons', async () => {
    // A content script: `chrome.permissions` does not exist there.
    (globalThis as { chrome?: unknown }).chrome = {};
    render(<HostPermissionsRow />);

    expect(document.querySelectorAll('[role="switch"]').length, 'no switch pretends to grant').toBe(0);
    expect(
      screen.queryByRole('button', { name: /conceder todo|grant all/i }),
      'nothing offers a grant it cannot make',
    ).toBeNull();

    const open = screen.getAllByRole('button', { name: /opciones|options/i });
    expect(open.length, 'exactly one, in the summary bar').toBe(1);

    fireEvent.click(open[0]);
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith('OPEN_SETTINGS', { section: 'perm' }, 'background'),
    );
  });

  it('still shows the real switches where the API exists', () => {
    installChrome([]);
    render(<HostPermissionsRow />);
    expect(document.querySelectorAll('[role="switch"]').length, 'one per group').toBe(6);
    expect(screen.getByRole('button', { name: /conceder todo|grant all/i })).toBeTruthy();
  });
});
