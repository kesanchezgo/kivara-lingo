/**
 * The panel tab an `OPEN_PANEL` message asks for.
 *
 * The mock routes the popup's gear to the panel's Preferences tab
 * (`setPanelTab('settings')`), so the message may name a tab; the toolbar
 * button and every other sender leave it out and the panel keeps its own
 * default.
 *
 * Takes `unknown` on purpose: the message arrives from `chrome.tabs.sendMessage`
 * and the handler's own type does not declare `tab`, so narrowing here keeps
 * every caller from having to widen its shape.
 */
export function requestedPanelTab(msg: unknown): 'settings' | undefined {
  const tab = (msg as { tab?: unknown } | null | undefined)?.tab;
  return tab === 'settings' ? 'settings' : undefined;
}
