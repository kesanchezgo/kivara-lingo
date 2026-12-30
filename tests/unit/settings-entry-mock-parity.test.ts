/**
 * The settings entry must be the mock's, not a page the mock never drew.
 *
 * In the prototype the popup's gear is the PANEL's Preferences tab —
 * `.mock/src/app/App.tsx`:
 *
 *   onOpenOptions={() => {
 *     // Gear = the panel's Preferences tab (keeps floating mode if in use).
 *     setPanelTab('settings'); setIsPanelOpen(true); setShowPopup(false);
 *   }}
 *
 * The extension instead called `chrome.runtime.openOptionsPage()`, which lands
 * on `src/options/index.html`: the 460×860 panel centred on an empty page
 * (`Options.tsx` wraps `SidePanel` in `flex items-center justify-center` with a
 * `shadow-2xl`) — a surface no design ever specified, and the one the owner
 * flagged as "not in the mock".
 *
 * So: gear → ask the active tab's panel to open on Preferences. The options
 * page stays reachable as the fallback for tabs that cannot host a panel (an
 * unsupported site) and for Chrome's own entry in the extension menu.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { openSettingsOnPanel } from '../../src/popup/open-settings';
import { requestedPanelTab } from '../../src/content/ui/panel-message';

const deps = (over: Partial<Parameters<typeof openSettingsOnPanel>[0]> = {}) => {
  const sendToTab = vi.fn(async () => ({ ok: true }));
  const openOptionsPage = vi.fn(async () => undefined);
  const close = vi.fn();
  return {
    queryActiveTab: vi.fn(async () => ({ id: 7 })),
    sendToTab,
    openOptionsPage,
    close,
    ...over,
    spies: { sendToTab, openOptionsPage, close },
  };
};

beforeEach(() => vi.clearAllMocks());

describe('the popup gear opens the PANEL, like the mock', () => {
  it('asks the active tab for its Preferences tab and closes the popup', async () => {
    const d = deps();
    const landed = await openSettingsOnPanel(d);

    expect(landed, 'the panel took it').toBe('panel');
    expect(d.spies.sendToTab).toHaveBeenCalledWith(7, { type: 'OPEN_PANEL', tab: 'settings' });
    expect(d.spies.close, 'the popup closes, as the mock hides it').toHaveBeenCalledTimes(1);
    expect(d.spies.openOptionsPage, 'no detour to the options page').not.toHaveBeenCalled();
  });

  it('falls back to the options page when the tab resolves without an ack (netflix.com/browse)', async () => {
    const d = deps({ sendToTab: vi.fn(async () => undefined) });
    const landed = await openSettingsOnPanel(d);

    expect(landed, 'content scripts answered, but App never mounted').toBe('options');
    expect(d.spies.openOptionsPage).toHaveBeenCalledTimes(1);
    expect(d.spies.close).toHaveBeenCalledTimes(1);
  });

  it('falls back when the panel explicitly refuses the request', async () => {
    const d = deps({ sendToTab: vi.fn(async () => ({ ok: false })) });
    expect(await openSettingsOnPanel(d)).toBe('options');
    expect(d.spies.openOptionsPage).toHaveBeenCalledTimes(1);
  });

  it('falls back to the options page when the tab cannot host a panel', async () => {
    const d = deps({ sendToTab: vi.fn(async () => Promise.reject(new Error('Receiving end does not exist'))) });
    const landed = await openSettingsOnPanel(d);

    expect(landed, 'nothing to open in the page').toBe('options');
    expect(d.spies.openOptionsPage).toHaveBeenCalledTimes(1);
    expect(d.spies.close).toHaveBeenCalledTimes(1);
  });

  it('falls back when there is no active tab at all', async () => {
    const d = deps({ queryActiveTab: vi.fn(async () => undefined) });
    expect(await openSettingsOnPanel(d)).toBe('options');
    expect(d.spies.sendToTab).not.toHaveBeenCalled();
    expect(d.spies.openOptionsPage).toHaveBeenCalledTimes(1);
  });
});

describe('the panel honours the requested tab', () => {
  it('maps the gear message to the Preferences tab', () => {
    expect(requestedPanelTab({ type: 'OPEN_PANEL', tab: 'settings' })).toBe('settings');
  });

  it('leaves any other OPEN_PANEL alone (the toolbar button opens the panel as-is)', () => {
    expect(requestedPanelTab({ type: 'OPEN_PANEL' })).toBeUndefined();
    expect(requestedPanelTab({ type: 'OPEN_PANEL', tab: 'cards' })).toBeUndefined();
    expect(requestedPanelTab(null)).toBeUndefined();
  });

  it('is wired into App, which no longer ignores the requested tab', () => {
    const app = readFileSync(path.resolve(process.cwd(), 'src/content/ui/App.tsx'), 'utf8');
    expect(app, 'App reads the requested tab').toContain('requestedPanelTab(');
    // The handler must not go back to a bare setPanelOpen(true).
    expect(app).toMatch(/msg\??\.type === 'OPEN_PANEL'\)\s*\{[^}]*requestedPanelTab\(msg\)/s);
  });

  it('is wired into the popup, whose gear no longer opens the options page directly', () => {
    const popup = readFileSync(path.resolve(process.cwd(), 'src/popup/Popup.tsx'), 'utf8');
    expect(popup, 'the gear goes through the panel first').toContain('openSettingsOnPanel(');
  });

  it('the Options page defaults to the Preferences tab', () => {
    const options = readFileSync(path.resolve(process.cwd(), 'src/options/Options.tsx'), 'utf8');
    expect(options).toMatch(/<SidePanel[\s\S]*?defaultTab="settings"/);
    const panel = readFileSync(path.resolve(process.cwd(), 'src/content/ui/SidePanel.tsx'), 'utf8');
    expect(panel, 'SidePanel honours defaultTab').toContain('useState<PanelTab>(defaultTab)');
  });
});

describe('R4B.7c pauseOnLookup / watchdog controller symmetry', () => {
  it('App resumes via the controller on hover exit and in the watchdog', () => {
    const app = readFileSync(path.resolve(process.cwd(), 'src/content/ui/App.tsx'), 'utf8');
    expect(app, 'hover resume uses controller.play()').toContain(
      'const p = episode.controller ? episode.controller.play() : videoElement.play();',
    );
    expect(app, 'watchdog resume uses controllerRef.current.play()').toContain(
      'const p = controllerRef.current ? controllerRef.current.play() : videoElement.play();',
    );
  });
});

describe('OPEN_PANEL contract', () => {
  it('App acknowledges OPEN_PANEL only when enabled and mounted', () => {
    const app = readFileSync(path.resolve(process.cwd(), 'src/content/ui/App.tsx'), 'utf8');
    expect(app).toMatch(/msg\??\.type === 'OPEN_PANEL'\)\s*\{[\s\S]*?sendResponse\?\.\(\{ ok: true \}\)/);
    expect(app).toMatch(/msg\??\.type === 'OPEN_PANEL'\)\s*\{[\s\S]*?if \(!useKivaraStore\.getState\(\)\.enabled\) return;/);
  });
});
