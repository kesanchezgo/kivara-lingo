/**
 * PR #181 — the permission panel inside the player must not pretend to grant,
 * and the settings deep link it opens must actually land.
 *
 * Two real defects:
 *
 *  1. every `OPEN_SETTINGS` call site asks for `section: 'permissions'`, which
 *     is NOT one of `VALID_SETTINGS_SECTIONS` ('perm' is). The hash fails
 *     validation, `SettingsTab` scrolls to `kivara-section-permissions` — an id
 *     that does not exist — and the user lands on a plain Options page with no
 *     hint of why they were moved there.
 *  2. in the player's panel `chrome.permissions` does not exist, so every
 *     switch (and "grant all") calls `openOptions()` and throws the user into a
 *     different tab the moment they touch it. The prototype grants in place
 *     (`.mock/src/app/components/HostPermissionsRow.tsx` → `grantAllHosts`),
 *     so the surface the mock models never navigates. Where the API is missing
 *     the honest UI is state + one clearly-labelled way into Settings, not a
 *     switch that navigates.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const sendMessage = vi.fn((..._args: unknown[]) => Promise.resolve());

vi.mock('webext-bridge/content-script', () => ({
  sendMessage: (...args: unknown[]) => sendMessage(...args),
}));

import { HostPermissionsRow } from '../../src/app/components/HostPermissionsRow';
import { VALID_SETTINGS_SECTIONS } from '../../src/shared/open-settings-section';

type Chromeish = { chrome?: unknown };

const setChrome = (permissions: unknown) => {
  (globalThis as Chromeish).chrome = permissions ? { permissions } : {};
};

beforeEach(() => {
  sendMessage.mockClear();
});

afterEach(() => {
  cleanup();
  delete (globalThis as Chromeish).chrome;
  vi.restoreAllMocks();
});

const switches = () => document.querySelectorAll('[role="switch"]');

describe('PR #181 · OPEN_SETTINGS sections', () => {
  it('every call site sends a section SettingsTab can actually open', () => {
    const files = [
      'src/app/components/HostPermissionsRow.tsx',
      'src/app/components/tabs/AiByokSection.tsx',
    ];
    const offenders: string[] = [];
    for (const file of files) {
      const src = readFileSync(path.resolve(process.cwd(), file), 'utf8');
      for (const m of src.matchAll(/OPEN_SETTINGS'?\s*(?:as const)?\s*,\s*\{\s*section:\s*'([^']+)'/g)) {
        if (!VALID_SETTINGS_SECTIONS.has(m[1])) offenders.push(`${file}: ${m[1]}`);
      }
    }
    expect(offenders, 'sections that do not exist in SettingsTab').toEqual([]);
  });
});

describe('PR #181 · the panel cannot prompt', () => {
  it('offers the way into Settings and never a grant button that cannot grant', () => {
    // A content script: no chrome.permissions at all.
    setChrome(undefined);
    render(<HostPermissionsRow />);

    expect(switches().length, 'no switch pretends to grant here').toBe(0);
    expect(
      screen.queryByRole('button', { name: /todo|^all$/i }),
      '"grant all" must not be offered where chrome.permissions does not exist',
    ).toBeNull();

    const open = screen.getAllByRole('button', { name: /opciones|options/i });
    expect(open.length, 'one way into Settings per group').toBeGreaterThan(0);
    fireEvent.click(open[0]);
    expect(sendMessage).toHaveBeenCalledWith('OPEN_SETTINGS', { section: 'perm' }, 'background');
  });
});

describe('PR #181 · an extension page can prompt', () => {
  it('still renders the real switches and requests the hosts', async () => {
    const request = vi.fn(async () => true);
    setChrome({
      getAll: async () => ({ origins: [] }),
      contains: async () => false,
      request,
      remove: async () => true,
    });
    render(<HostPermissionsRow />);
    expect(switches().length, 'one switch per group').toBe(6);
    fireEvent.click(switches()[1]);
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
  });
});
