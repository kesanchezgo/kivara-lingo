/// <reference types="chrome" />

/**
 * Where the gear in the popup goes.
 *
 * The mock's answer is the PANEL's Preferences tab
 * (`.mock/src/app/App.tsx`: `setPanelTab('settings'); setIsPanelOpen(true);
 * setShowPopup(false)`), so that is what this does: ask the active tab's panel
 * to open on Preferences and let the popup close, the way the mock hides it.
 *
 * The options page stays in the chain only as the fallback for a tab that
 * cannot host a panel at all (an unsupported site, or a page whose content
 * script is gone) and for Chrome's own entry in the extension menu. It is the
 * one surface the design never drew — the panel centred on an empty page — so
 * nothing should reach it while a panel can answer.
 */

export interface OpenSettingsDeps {
  queryActiveTab: () => Promise<{ id?: number } | undefined>;
  sendToTab: (tabId: number, message: unknown) => Promise<unknown>;
  openOptionsPage: () => Promise<unknown> | undefined;
  close: () => void;
}

function defaultDeps(): OpenSettingsDeps {
  return {
    queryActiveTab: async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return tab;
    },
    sendToTab: (tabId, message) => chrome.tabs.sendMessage(tabId, message),
    openOptionsPage: () => chrome.runtime.openOptionsPage?.(),
    close: () => window.close(),
  };
}

/** Returns which surface took the request, for the tests and the logs. */
export async function openSettingsOnPanel(
  deps: OpenSettingsDeps = defaultDeps(),
): Promise<'panel' | 'options'> {
  try {
    const tab = await deps.queryActiveTab();
    if (tab?.id !== undefined) {
      const reply = await deps.sendToTab(tab.id, { type: 'OPEN_PANEL', tab: 'settings' });
      // Routes without a mounted App (netflix.com/browse) still have content
      // scripts listening, so `sendMessage` resolves to `undefined` instead of
      // rejecting. Only an explicit ack proves the panel opened.
      if ((reply as { ok?: unknown } | null | undefined)?.ok === true) {
        deps.close();
        return 'panel';
      }
    }
  } catch {
    // No content script on this tab: nothing to open there.
  }
  await deps.openOptionsPage();
  deps.close();
  return 'options';
}
