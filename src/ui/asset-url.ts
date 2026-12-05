/**
 * A bundled asset URL that resolves from BOTH worlds the UI renders in.
 *
 * Vite emits an asset import as a root-absolute path
 * (`/assets/player-scene-cinema-<hash>.png`). In an extension page that
 * resolves against the extension origin and loads; the content script's panel,
 * however, lives in the streaming PAGE, where the same path would resolve to
 * e.g. `https://youtube.com/assets/…` and 404. `chrome.runtime.getURL` answers
 * with the extension origin in both worlds, and outside an extension (unit
 * tests) the raw import path stands unchanged.
 */
export function extensionAssetUrl(url: string): string {
  try {
    const runtime = (globalThis as { chrome?: { runtime?: { getURL?: (p: string) => string } } }).chrome?.runtime;
    if (runtime?.getURL) return runtime.getURL(url);
  } catch {
    /* no extension runtime — the raw, root-absolute path is all we have */
  }
  return url;
}
