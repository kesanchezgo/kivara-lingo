// PR #180: install BEFORE anything reaches webext-bridge — its content entry
// connects at import time, and a dead context there kills the whole chunk.
import '../shared/bridge-connect-guard';
import { createRoot, type Root } from 'react-dom/client';
import { ShadowHost } from './shadow-host';
import { PortalContainerProvider } from '../ui/portal';
import { detectPlatform } from './platform-adapters';
import { App } from './ui/App';
import type { SubtitleSource } from './platform-adapters/types';
import type { Mount as OverlayMount } from './fullscreen-overlay-core';
import { useKivaraStore } from '../shared/use-kivara-store';
import { clearBus, reprocessLastDashManifest, reprocessLastNetflixManifest } from './platform-adapters/intercepted-bus';
import { dbg, initLogFlag } from '../shared/logger';
import { bumpMountGen, enqueueMount, readMountGen } from './mount-queue';
import { mountDenied, navWaitMs } from './mount-gate';
import { findVideoContainerIn } from './video-container';
import { installNavigationTriggers } from './nav-triggers';
import { setYomitanHeadwords } from './nlp/yomitan-headwords';
import { clearTranslationCache } from './ui/translation-cache';
import { updateOverlayParent, type RestoreState } from './fullscreen-overlay-core';
import { installEnableSync } from './enable-sync';
import { installNetflixUnlock } from './netflix-unlock';
import { teardownMount } from './mount-teardown';

/**
 * Hydrate the in-memory headword cache used by the tokenizer so words
 * outside the bundled `en.json` (excuse, pee, pants, seventh, grade…)
 * but covered by an installed Yomitan pack get classified as `known`.
 *
 * The SW owns the IndexedDB connection (the content-script context sees
 * the host site's DB, not the extension's), so we round-trip through
 * `chrome.runtime.sendMessage`. The response carries up to ~1.5M
 * lowercased strings — large but a one-time cost per tab.
 */
function hydrateYomitanHeadwords() {
  const lang = useKivaraStore.getState().translate.sourceLang || 'en';
  try {
    chrome.runtime.sendMessage(
      { type: 'GET_YOMITAN_HEADWORDS', lang },
      (response: { ok: boolean; headwords?: string[] } | undefined) => {
        // Drain runtime.lastError so an unreachable SW doesn't surface
        // as an unchecked warning.
        void chrome.runtime.lastError;
        if (response?.ok && Array.isArray(response.headwords)) {
          setYomitanHeadwords(response.headwords);
        }
      },
    );
  } catch {
    // Non-extension context (tests / prototype) — silent no-op.
  }
}
hydrateYomitanHeadwords();
// Re-pull whenever the user installs / toggles / deletes a pack so the
// tokenizer reflects the new coverage without a page reload.
chrome.runtime.onMessage.addListener((msg) => {
  if (
    msg?.type === 'DICT_PACK_PROGRESS' &&
    (msg.stage === 'done' || msg.stage === 'error')
  ) {
    hydrateYomitanHeadwords();
  } else if (msg?.type === 'DICT_PACKS_CHANGED') {
    hydrateYomitanHeadwords();
  }
});

// Sync the user's configured source language to a DOM attribute so the
// MAIN-world interceptor (which can't access chrome.storage or the Zustand
// store) can read it and rewrite YouTube's timedtext lang parameter.
function syncSourceLangToDOM() {
  const lang = useKivaraStore.getState().translate.sourceLang || 'en';
  document.documentElement.setAttribute('data-kivara-source-lang', lang);
}
syncSourceLangToDOM();

// Same idea for the user's TARGET (native) language. The intercepted-bus
// reads this attribute to decide which `tlang=` parameter to append when
// auto-fetching YouTube's translated track for the bilingual line.
function syncTargetLangToDOM() {
  const lang = useKivaraStore.getState().translate.targetLanguage || 'es';
  document.documentElement.setAttribute('data-kivara-target-lang', lang);
}
syncTargetLangToDOM();

// Same contract for the "Switch subtitles to the language I am learning"
// toggle: the MAIN-world interceptor checks it before borrowing the player's
// subtitle track for native-line hydration.
function syncAutoSubtitleToDOM() {
  const on = useKivaraStore.getState().study.autoSubtitleTrack !== false;
  document.documentElement.setAttribute('data-kivara-auto-subtitle', on ? '1' : '0');
}
syncAutoSubtitleToDOM();
useKivaraStore.subscribe((state, previous) => {
  if (state.study.autoSubtitleTrack !== previous.study.autoSubtitleTrack) syncAutoSubtitleToDOM();
});

// Audio auto-selection toggle — see TranslateSettings.autoSelectSourceAudio
// for rationale. Stored as a DOM attribute so the ISOLATED-world bus can
// branch on it without importing the Zustand store.
function syncAutoSourceAudioToDOM() {
  const on = useKivaraStore.getState().translate.autoSelectSourceAudio;
  document.documentElement.setAttribute(
    'data-kivara-auto-source-audio',
    on ? '1' : '0',
  );
}
syncAutoSourceAudioToDOM();

// Netflix hides playback behind a client-rendered household modal. The
// suppressor lives in this (ISOLATED) context because that is where the
// setting lives; the module no-ops on every other host and stays inactive
// until the owner turns it on in Preferences.
installNetflixUnlock();

useKivaraStore.subscribe((state, prev) => {
  if (state.translate.sourceLang !== prev.translate.sourceLang) {
    syncSourceLangToDOM();
    // Source language changed — the previously-cached translated track
    // was relative to the old source. Drop it so the next caption load
    // re-derives the bilingual line.
    clearBus({ keepManifests: true });
    clearTranslationCache();
    // For DASH platforms (HBO Max, etc.) the manifest URL is stable but
    // the bus has just been emptied; replay the last manifest so the
    // newly-needed source track gets fetched without waiting for the
    // player to reload.
    reprocessLastDashManifest();
    // Yomitan headwords are language-scoped — re-pull for the new lang.
    hydrateYomitanHeadwords();
  }
  if (state.translate.targetLanguage !== prev.translate.targetLanguage) {
    syncTargetLangToDOM();
    // Target language changed — same reasoning. The user wants Portuguese
    // now, the bus has Spanish cached; force a re-fetch. Keep the manifests
    // so BOTH reprocess calls can re-pick for the new language.
    clearBus({ keepManifests: true });
    clearTranslationCache();
    reprocessLastDashManifest();
    reprocessLastNetflixManifest();
  }
  if (
    state.translate.autoSelectSourceAudio !== prev.translate.autoSelectSourceAudio
  ) {
    syncAutoSourceAudioToDOM();
    // Replay the last manifest so the audio-track switch fires
    // immediately when the user flips the toggle on, instead of
    // waiting for the player to reload.
    reprocessLastDashManifest();
  }
});

// PR #176: the DOM attributes above are written with the store's DEFAULTS —
// the persisted values arrive later, from chrome.storage. If the hydrated
// target language differs from the initial one, the manifests already on the
// bus (if any) were picked for the wrong language: re-sync the attribute and
// re-publish both manifest flows once hydration lands.
const initialTargetLang = (useKivaraStore.getState().translate.targetLanguage || 'es').trim().toLowerCase();
function resyncTargetLangAfterHydration(): void {
  // Always mirror the persisted study flags after hydration — the MAIN-world
  // interceptor reads them from <html> before borrowing the player's subtitle
  // track, so writing them only when the target language changed left a
  // persisted autoSubtitleTrack=false invisible after F5.
  syncAutoSubtitleToDOM();
  syncAutoSourceAudioToDOM();
  const lang = (useKivaraStore.getState().translate.targetLanguage || 'es').trim().toLowerCase();
  if (lang === initialTargetLang) return;
  syncTargetLangToDOM();
  reprocessLastNetflixManifest();
  reprocessLastDashManifest();
}
const persistStore = useKivaraStore.persist as {
  onFinishHydration?: (callback: () => void) => void;
  hasHydrated?: () => boolean;
} | undefined;
if (persistStore?.hasHydrated?.()) {
  resyncTargetLangAfterHydration();
} else {
  persistStore?.onFinishHydration?.(resyncTargetLangAfterHydration);
}

interface Mount {
  hostElement: HTMLElement;
  /** PR #170: the media, so the disable path can release the platform. */
  videoElement?: HTMLVideoElement;
  /** PR #170: the container whose `position: relative` we forced. */
  forcedRelative?: HTMLElement;
  reactRoot: Root;
  videoHostElement?: HTMLElement;
  videoReactRoot?: Root;
  /** Kept so `unmount()` can release the adapter's timers and listeners. */
  adapter: SubtitleSource | null;
}

let mount: Mount | null = null;
let lastVideoElement: HTMLVideoElement | null = null;
let lastVideoContainer: HTMLElement | null = null;
/**
 * Identity of the media currently mounted. YouTube reuses the SAME <video>
 * element across SPA navigation, so element identity alone cannot tell "same
 * video" from "next video in the playlist" — and comparing the whole URL would
 * remount on every `&t=` / `#t=` / `&pp=` tweak the platform makes (auto-skip
 * alone changes the URL several times while a video plays). Only the bits that
 * identify the asset are compared.
 */
let lastMediaId: string | null = null;

/** Stable identifier for what is being played: the YouTube `v=` (or `shorts/`),
 * or the pathname for the platforms that key their player by URL. Timestamps
 * (`#t=`), autoplay and playlist params are ignored — the player rewrites them
 * while a video keeps running, and remounting on each write both loses the
 * panel state and spikes the CPU. */
/**
 * PR #176: only a REAL media change (A → B) may drop the bus. The first
 * mount after `/browse → /watch/<id>` must NOT (Netflix downloads and
 * JSON.parses the MSL manifest BEFORE the `<video>` exists — the episode's
 * tracks are already on the bus when the mount decision runs), and re-enabling
 * Kivara on the SAME video must not either (that was the "menu that did
 * nothing" on hot re-enable). The off-route clear (watch → browse) keeps its
 * own unconditional call.
 */
function shouldClearBusOnNavigation(lastMediaId: string | null, nextMediaId: string | null): boolean {
  return lastMediaId !== null && lastMediaId !== nextMediaId;
}

function currentMediaId(): string {
  const url = new URL(window.location.href);
  // YouTube Shorts: /shorts/<id> — the id is in the path, and it must not be
  // confused with the `v=` namespace above.
  const shorts = /^\/shorts\/([\w-]+)/.exec(url.pathname);
  if (shorts) return `shorts:${shorts[1]}`;
  const videoId =
    url.searchParams.get('v') ?? url.searchParams.get('movieId') ?? url.searchParams.get('jbv');
  if (videoId) return `v:${videoId}`;
  return url.pathname;
}

function findVideoContainer(): { video: HTMLVideoElement | null; container: HTMLElement | null } {
  // Gated (point 1): known platforms mount only on their playback route and
  // container — never over storefront trailers or home-feed previews. The
  // rules and their rationale live in mount-gate.ts / video-container.ts.
  return findVideoContainerIn(document, window.location.hostname, window.location.pathname);
}

async function waitForVideo(timeoutMs = 15000): Promise<{ video: HTMLVideoElement; container: HTMLElement } | null> {
  const start = performance.now();
  while (performance.now() - start < timeoutMs) {
    const { video, container } = findVideoContainer();
    if (video && container) return { video, container };
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

function unmount() {
  if (!mount) return;
  // The ORDER lives in `mount-teardown.ts` (and is unit-tested there): the
  // site's subtitles come back BEFORE the adapter is destroyed, which is what
  // the disable path needs and what a plain React unmount never did.
  teardownMount(mount);
  mount = null;
}

/**
 * Mount serialization (race fix) — implementation lives in
 * `mount-queue.ts` (extracted so its generation invariant is unit-testable
 * without importing this entry point, which starts a 15 s video poll).
 *
 * `init()` awaits `waitForVideo()` for up to 15 s before its first mount,
 * while `handleNavigation()` can fire from popstate / yt-navigate during
 * that window. Without serialization, two concurrent `mountFor()` calls
 * interleave unmount → createRoot → assign `mount`, orphaning React roots.
 * Without the generation guard, a stale `init()` could mount the OLD video
 * after a navigation already mounted the new one.
 */

async function mountFor(video: HTMLVideoElement, container: HTMLElement, adapter: SubtitleSource | null) {
  unmount();
  // PR #170: with the extension OFF this script must not paint anything —
  // not even for the frame before the store finishes hydrating, because the
  // rehydrate is what carries `enabled` across contexts.
  if (!shouldMountNow()) {
    dbg('[Kivara Lingo] disabled — not mounting');
    adapter?.destroy?.();
    return;
  }

  // Ensure the container can host an absolutely-positioned overlay
  const computed = window.getComputedStyle(container);
  let forcedRelative: HTMLElement | undefined;
  if (computed.position === 'static') {
    container.style.position = 'relative';
    forcedRelative = container;
  }

  const host = ShadowHost.mount(document.body);
  const videoHost = ShadowHost.mount(container, { isOverlay: true });

  const reactRoot = createRoot(host.reactRoot);
  const videoReactRoot = createRoot(videoHost.reactRoot);

  // We use a single React tree mounted in the main host (which uses a portal
  // to render into the video-overlay shadow root). This keeps state in one
  // tree even though the DOM lives in two shadow hosts.
  // To keep it simple, we render `App` once and pass the overlay root.
  videoReactRoot.unmount();

  // Portals (InfoHint tooltip, toasts, dialogs) must mount INSIDE the closed
  // shadow roots — document.body is outside the boundary (page CSS / Dark
  // Reader repaint it, native fullscreen hides it). Each shadow root gets the
  // dedicated container ShadowHost.mount created for it: the panel tree reads
  // the main host's one from the provider below, and App re-provides the
  // video host's one around the subtrees it portals into videoOverlayRoot.
  reactRoot.render(
    <PortalContainerProvider container={host.portalContainer}>
      <App
        adapter={adapter}
        videoElement={video}
        videoOverlayRoot={videoHost.reactRoot}
        videoPortalContainer={videoHost.portalContainer}
      />
    </PortalContainerProvider>,
  );

  adapter?.hideNativeSubtitles?.();

  mount = {
    hostElement: host.hostElement,
    reactRoot,
    videoHostElement: videoHost.hostElement,
    adapter,
    videoElement: video,
    forcedRelative,
  };
  lastVideoElement = video;
  lastVideoContainer = container;
  lastMediaId = currentMediaId();
  updateOverlayParentForFullscreen();
}

/**
 * Fullscreen (medium finding): the overlay host is mounted on `<body>`, and in
 * native fullscreen only the element that requested it (usually the `<video>`'s
 * wrapper) is visible — so the panel and the subtitles disappeared exactly when
 * the user was using them. Moving the host INSIDE the fullscreen element keeps
 * everything on screen, and moving it back out restores the normal layout.
 *
 * The fullscreen element is a site element, so the host is re-parented, not
 * re-created: remounting React would cost the panel's state (the whole point
 * of watching in fullscreen).
 *
 * The mechanics live in `fullscreen-overlay-core.ts` and are unit-tested there;
 * this is the glue that feeds them the real document, host and focus trail.
 */
const overlayCoreState: { restore: RestoreState | null } = { restore: null };

function updateOverlayParentForFullscreen(): void {
  if (!mount) return;
  updateOverlayParent(
    {
      mount: mount as unknown as OverlayMount,
      getFullscreenElement: () =>
        (document.fullscreenElement ??
          (document as Document & { webkitFullscreenElement?: Element | null })
            .webkitFullscreenElement ??
          null) as HTMLElement | null,
      getPosition: (el) => window.getComputedStyle(el).position,
      getFallbackParent: () => document.body,
      getPreviousFocus: () => lastFocusedBeforeFullscreen,
    },
    overlayCoreState,
  );
}

/**
 * Focus trail. `fullscreenchange` fires AFTER focus has already been pulled
 * into the fullscreen element (or dropped on <body>), so reading
 * `document.activeElement` there records the wrong element and the "give the
 * focus back" step restores nothing the user chose.
 *
 * Two rules keep the value honest, and only one of them is time-based:
 *  - a focus event INSIDE the fullscreen element (or on it) is the player
 *    taking over, never something to remember;
 *  - the PRE-ENTRY window: a fullscreen button clicked a moment ago is usually
 *    re-rendered by the site and comes back as a fresh synthetic element that
 *    would replace a perfectly good trail. That window is armed by
 *    `armPreEntryWindow` (a `pointerdown`/`click` on anything, so it is running
 *    exactly around an entry) — NOT around every focus, which would also drop
 *    a legitimate quick Tab.
 */
let lastFocusedBeforeFullscreen: HTMLElement | null = null;
const ENTRY_WINDOW_MS = 500;
let preEntryWindowUntil = 0;

/** Arms the window; called from a cheap pointerdown/click listener so it is
 *  only ever running right around an entry the user just made. */
function armPreEntryWindow(): void {
  preEntryWindowUntil = Date.now() + ENTRY_WINDOW_MS;
}

function currentFullscreenElement(): Element | null {
  return (
    document.fullscreenElement ??
    (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement ??
    null
  );
}

function insideFullscreenElement(el: Element): boolean {
  const fs = currentFullscreenElement();
  return !!fs && (fs === el || fs.contains(el));
}

function observeFocusTrail(): void {
  document.addEventListener('pointerdown', armPreEntryWindow, true);
  document.addEventListener('click', armPreEntryWindow, true);
  document.addEventListener(
    'focusin',
    (event) => {
      const target = event.target as HTMLElement | null;
      if (!target || !target.isConnected || target === document.body) return;
      // The player grabbing focus on itself is not a focus change to record.
      if (insideFullscreenElement(target)) return;
      // Only the moment right after a user gesture is suspect: a quick Tab or
      // click anywhere later is a real focus change and must replace the trail.
      if (lastFocusedBeforeFullscreen && lastFocusedBeforeFullscreen !== target &&
          Date.now() < preEntryWindowUntil) {
        return;
      }
      lastFocusedBeforeFullscreen = target;
    },
    true,
  );
}

function observeFullscreen(): void {
  document.addEventListener('fullscreenchange', updateOverlayParentForFullscreen);
  document.addEventListener('webkitfullscreenchange', updateOverlayParentForFullscreen);
}

/**
 * PR #170: is the user asking for Kivara right now?
 *
 * `enabled !== false` (not `=== true`) so callers that run before the first
 * hydration — the store starts from its defaults — still mount.
 */
function shouldMountNow(): boolean {
  const hydrate = (useKivaraStore.persist as { hasHydrated?: () => boolean } | undefined)?.hasHydrated;
  if (typeof hydrate === 'function' && !hydrate()) return true;
  return useKivaraStore.getState().enabled !== false;
}

async function init() {
  // Read the generation BEFORE waiting: a navigation during the wait
  // bumps it and this task must then be dropped, not mount the old video.
  // PR #170: the popup broadcasts SET_ENABLED so a tab reacts in the same
  // tick instead of waiting for the 250 ms-debounced storage rehydrate.
  installEnableSync({
    isMounted: () => mount !== null,
    mount: () => { void handleNavigation(); },
    unmount,
    // Before the adapter dies: put the MEDIA back (rate 1×) while we still
    // have the controller that can reach the platform through the bridge.
    releasePlayback: () => {
      const controller = mount?.adapter?.playback ?? null;
      try {
        controller?.setRate(1);
      } catch (err) {
        console.warn('[Kivara Lingo] rate restore failed', err);
      }
      const media = mount?.videoElement;
      if (media && media.playbackRate !== 1) {
        try {
          media.playbackRate = 1;
        } catch {
          /* a detached element: nothing to restore */
        }
      }
    },
    restoreNativeSubtitles: () => {
      try {
        mount?.adapter?.showNativeSubtitles?.();
      } catch (err) {
        console.warn('[Kivara Lingo] subtitle restore failed', err);
      }
    },
  });
  const gen = readMountGen();
  const result = await waitForVideo();
  if (!result) {
    dbg('[Kivara Lingo] no <video> element on this page yet — staying idle');
    return;
  }
  const { video, container } = result;
  if (!shouldMountNow()) {
    dbg('[Kivara Lingo] disabled — staying idle');
    return;
  }
  // Enqueued: a navigation that fires while we waited for the video must
  // not mount in parallel (see enqueueMount). The adapter is created
  // INSIDE the task, after the generation survived — not before.
  await enqueueMount(gen, async () => {
    dbg('[Kivara Lingo] init mount task running');
    const adapter = await detectPlatform();
    // Final generation check before actually mounting: a navigation that
    // landed during the adapter creation would mount the OLD video. The
    // created adapter MUST be destroyed rather than left alive — the
    // audit's #3 flagged a similar orphan and the bail-out path is the
    // second one: the listers (cuechange, addtrack, polling) are all
    // registered at detectPlatform() time, and a destroy() call here is
    // the only thing that will notice.
    if (gen !== readMountGen()) {
      adapter?.destroy?.();
      return;
    }
    await mountFor(video, container, adapter);
  });
}

function observeNavigation() {
  // YouTube SPA navigation. Coalesced: YouTube fires `yt-navigate-finish`
  // AND a pushState burst for the SAME navigation, so the two paths used to
  // run `handleNavigation` twice or three times per click — each one waiting
  // for a video, re-detecting the adapter and possibly remounting.
  document.addEventListener('yt-navigate-finish', () => scheduleNavigation(600));

  // Generic SPA fallback: pushState/replaceState patches, popstate, Chrome's
  // Navigation API and a 1 Hz href watchdog. The patch alone is NOT enough:
  // Netflix's framework captured the native history methods before this
  // script ran, so its navigations bypassed the patch and `popstate` does not
  // fire for pushState — Kivara never mounted on /watch (QA stage A3).
  installNavigationTriggers(window, scheduleLocationChange);
  window.addEventListener('kivara-locationchange', () => scheduleNavigation(600));
}

/**
 * One navigation task per ACTUAL navigation, across triggers.
 *
 * A YouTube click produces `yt-navigate-finish` plus a pushState burst, i.e.
 * two or three triggers for one navigation; the URL is identical for all of
 * them. A pending task for the same URL inside the window absorbs the extra
 * triggers — a genuinely different URL resets the window and gets its own
 * wait.
 */
let navTimer: number | null = null;
let navUrl = '';
let navAt = 0;
const NAV_COALESCE_MS = 900;

function scheduleNavigation(delayMs: number): void {
  const url = location.href;
  const now = Date.now();
  if (navTimer != null && url === navUrl && now - navAt < NAV_COALESCE_MS) return;
  if (navTimer != null) clearTimeout(navTimer);
  navUrl = url;
  navAt = now;
  navTimer = window.setTimeout(() => {
    navTimer = null;
    void handleNavigation();
  }, delayMs);
}

/**
 * One dispatch per BURST of history calls.
 *
 * The previous version dispatched immediately on every call and scheduled an
 * extra trailing one, so three pushState calls produced four `handleNavigation`
 * runs (each of which waits for a video, re-detects the adapter and remounts).
 * Now the FIRST change of a burst sets a 250 ms window and only a change
 * arriving INSIDE that window produces exactly one more dispatch at the end —
 * so N calls in a burst = 1 event, and a genuinely new navigation right after
 * the window still gets its own leading dispatch.
 */
let bubbleWindow: number | null = null;
let sawLatestChange = false;
function scheduleLocationChange(): void {
  if (bubbleWindow == null) {
    dispatchLocationChange();
    bubbleWindow = window.setTimeout(() => {
      bubbleWindow = null;
      if (sawLatestChange) {
        sawLatestChange = false;
        dispatchLocationChange();
      }
    }, 250);
    return;
  }
  // Inside the window: replace the pending trailing dispatch.
  sawLatestChange = true;
}

function dispatchLocationChange(): void {
  window.dispatchEvent(new Event('kivara-locationchange'));
}

async function handleNavigation() {
  const gen = bumpMountGen(); // invalidate every pending queued mount
  // PR #176: the media we are heading to, read BEFORE any wait — the manifest
  // lands on the bus DURING waitForVideo, so a real A → B change drops the old
  // tracks HERE (before the wait), never after the video showed up.
  const nextMediaId = currentMediaId();
  if (shouldClearBusOnNavigation(lastMediaId, nextMediaId)) clearBus();
  // Wait for the <video> (the review's "SPA nav uses findVideoContainer
  // instead of waitForVideo"): a fetch/replace in the SPA can leave the
  // window briefly without a video element, and the old synchronous find
  // returned null, fired enqueueMount(unmount), and the next tick — after
  // the video HAS arrived — was never re-dispatched. 3 s is enough for
  // the SPA to paint while not adding a perceptible delay to the
  // interactive case (waitForVideo returns on the very first poll).
  // Per-route wait (QA finding): real Netflix takes longer than the flat 3 s
  // to paint the player after the SPA lands on /watch — the short wait made
  // the handler demount and never mount on the watch page at all.
  const found = await waitForVideo(navWaitMs(window.location.hostname, window.location.pathname));
  // `found` wins over the route table: Max and Disney+ may play on a path the
  // table does not know yet, and `findVideoContainerIn` only answers there
  // when the platform's OWN player container holds the video.
  const offRoute = !found && mountDenied(window.location.hostname, window.location.pathname);
  if (!found || offRoute) {
    // Leaving the playback route (Netflix /watch → /browse) is a demount, and
    // the bus must drop the previous title's tracks with it. Mounting again
    // on the way back is handleNavigation's next call, once per return.
    await enqueueMount(gen, async () => {
      unmount();
      clearBus();
      // PR #177: leaving the playback route resets the mount identity — the
      // NEXT /watch entry must count as a FIRST mount (the bus survives it,
      // its manifest may already be on the bus).
      lastMediaId = null;
      lastVideoElement = null;
      lastVideoContainer = null;
    });
    return;
  }
  const { video, container } = found;
  await enqueueMount(gen, async () => {
    // Identity of the MEDIA, not of the element. YouTube keeps one <video>
    // per player and swaps its source on SPA navigation, so element identity
    // says "same video" while the user has moved to the next one. The URL is
    // what actually changed.
    const sameMedia =
      video === lastVideoElement &&
      container === lastVideoContainer &&
      lastMediaId === currentMediaId() &&
      !!mount;
    // The check must also survive the await above: `lastVideoElement` /
    // `mount` may have changed while earlier queued tasks ran, so the
    // decision is only final once it is this task's turn.
    if (sameMedia) return;
    // The adapter is created HERE, inside the queued task, AFTER the
    // sameMedia check — never before. Creating it earlier meant every SPA
    // navigation spawned one (youtube.ts / generic-html5 each attach a
    // oncuechange listener and read document.querySelector('video')), and
    // the `return` above left every one of them alive with its intervals
    // and listeners piling up per navigation. Now a task that decides not
    // to mount never pays for the adapter it did not use.
    dbg('[Kivara Lingo] nav mount task running');
    const adapter = await detectPlatform();
    // Generation re-check AFTER the await: another navigation may have run
    // (or a task may have been queued) while `detectPlatform` walked the DOM.
    // Without this, a stale adapter was mounted over the current one — the
    // exact "two adapters on the same <video>" window the queue exists to
    // prevent, reproduced from the wrong side of the await.
    if (gen !== readMountGen()) {
      // The adapter we just built attaches a cuechange listener, a poll and
      // (on YouTube) a style node. Returning without destroying it leaked all
      // of that per superseded navigation: every replaced navigation left one
      // dead adapter listening on a <video> nobody renders.
      adapter?.destroy?.();
      return;
    }
    // PR #176: the A → B bus clear happens at the TOP of handleNavigation
    // (see shouldClearBusOnNavigation) — clearing here erased the tracks the
    // new episode's manifest had already published during waitForVideo.
    await mountFor(video, container, adapter);
  });
}

observeNavigation();
// The trail must be attached BEFORE the fullscreen listener: an entry that
// lands between the two would record nothing and the restore focus step would
// have no element to hand back.
observeFocusTrail();
observeFullscreen();
// Wire the debug gate (debug-log.ts used to self-init on import; since the
// logger unification the shared flag must be wired explicitly per context).
initLogFlag();
void init().catch((err) => console.warn('[Kivara Lingo] init failed', err));
