// Vanilla store on purpose: `create` from the zustand root export drags
// `useSyncExternalStore` (and all of React) into every bundle that imports a
// constant from here — including the service worker, which never renders.
// The React binding lives in ./use-kivara-store and is UI-only.
import { createStore } from 'zustand/vanilla';
import { normalizeTtlDays } from './cache-ttl';
import { persist, createJSONStorage, StateStorage } from 'zustand/middleware';
import { pushSecretsToLocal, pullSecretsFromLocal, isOwnLocalWrite } from './secret-store';
import type {
  SubtitleStyles,
  AnkiMapping,
  Mode,
  CaptureSettings,
  CleanupSettings,
  NetflixSettings,
  TranslateSettings,
  StudySettings,
  AiSettings,
  TtsSettings,
  OnboardingState,
  VipSettings,
  TelemetrySettings,
} from './types';
import { migrateFieldSources } from './anki-field-detect';
import { setTelemetryEnabled } from './telemetry';
import { DEFAULT_SHORTCUT_MAP, type ShortcutMap } from './shortcuts';

export const DEFAULT_SUBTITLE_STYLES: SubtitleStyles = {
  fontSize: 30,
  color: '#FFFFFF',
  backgroundColor: '#09090D',
  backgroundOpacity: 68,
  position: 'bottom',
  verticalOffset: 85,
  fontWeight: 'bold',
  textShadow: 60,
  // Kivara replaces the platform's defaults with its own layout — single-line
  // wrap, centered. The user can opt back into the platform's defaults from
  // the Subtitles tab.
  keepNativeLineBreaks: false,
  keepNativeAlignment: false,
  // Hover affordance: the plate becomes clearly more opaque while the user
  // reads. Values are the prototype's.
  hoverOpacity: 86,
  // No control renders this any more — the prototype dropped the toggle — but
  // the field stays so a v3 snapshot keeps round-tripping, and `SubtitlesTab`'s
  // `isDefault` ignores it.
  hoverBlur: true,
  // The word card follows the interface theme by default; an explicit
  // dark/light choice in Subtitles still wins.
  cardTheme: 'auto',
};

export const DEFAULT_ANKI_MAPPING: AnkiMapping = {
  ankiUrl: 'http://127.0.0.1:8765',
  apiKey: '',
  // Empty by default — the onboarding wizard prompts the user to pick a
  // deck and model from their actual Anki collection. We don't ship
  // hard-coded defaults like 'Vocabulario Inglés' / 'Basic' because they
  // confuse the picker (looks like a value is selected when it isn't) and
  // some users may not have those deck names at all.
  deckName: '',
  modelName: '',
  fieldSources: {},
};

export const DEFAULT_CAPTURE: CaptureSettings = {
  endDetect: 'vad',
  bufferSize: 30,
  preRoll: 300,
  postRoll: 400,
  cueMerge: 300,
};

export const DEFAULT_CLEANUP: CleanupSettings = {
  hideUI: true,
  hideShadows: true,
};

/**
 * Off by default: the household notice is Netflix's, and hiding it is a
 * deliberate choice the owner makes per browser. Turning it on changes
 * nothing else on the page.
 */
const DEFAULT_NETFLIX: NetflixSettings = {
  unlockHousehold: false,
};

/**
 * Study defaults (store v3). They mirror what the pre-v3 build did, so the
 * upgrade changes no visible behaviour:
 *  • a dual-subtitle user keeps the translation visible;
 *  • Kivara always paused while the card was open → `pauseOnLookup: true`;
 *  • new words were always dotted.
 */
export const DEFAULT_STUDY: StudySettings = {
  translation: 'visible',
  listenFirst: false,
  autoPauseCue: false,
  condenseSilences: false,
  pauseOnLookup: true,
  autoSubtitleTrack: true,
  sounds: true,
  newMarks: 'dotted',
};

export const DEFAULT_TRANSLATE: TranslateSettings = {
  // Chain mode by default — offline first, then free providers, then any
  // configured premium API. Single mode is still selectable in Settings for
  // users who want exact control over which API gets hit.
  mode: 'chain',
  provider: 'offline',
  tiersEnabled: { free: true, premium: true },
  // MyMemory first because for short tokens (most subtitle hovers) its corpus
  // returns better quality than the unauthenticated Google scrape that Lingva
  // performs.
  freeChain: ['mymemory', 'lingva'],
  // Premium chain skips any provider that lacks credentials at call time.
  premiumChain: ['deepl', 'google', 'libretranslate'],
  targetLanguage: 'es',
  sourceLang: 'en',
  deeplToken: '',
  googleToken: '',
  libreTranslateUrl: 'https://libretranslate.com',
  libreTranslateToken: '',
  myMemoryEmail: '',
  // The original lingva.ml went down briefly in 2024 but came back in 2025
  // and is once again the canonical instance. The Vercel deployment at
  // `thedaviddelta.com` was DEPLOYMENT_PAUSED in 2026-Q2, so we no longer
  // default to it. The translator implementation falls back automatically
  // to a curated mirror list (`translate.plausibility.cloud`, `lingva.lunar.icu`)
  // if the configured host returns 5xx, so this default is safe.
  lingvaUrl: 'https://lingva.ml',
  cacheTtlDays: 30,
  // Dual caption (target-language subtitle below the source) is on by default
  // — matches Language Reactor / Trancy behaviour and the user-provided mock.
  showDualSubtitle: true,
  // Off by default — see TranslateSettings.autoSelectSourceAudio docstring.
  autoSelectSourceAudio: false,
};

export const DEFAULT_AI: AiSettings = {
  provider: 'disabled',
  apiKey: '',
  model: 'gpt-4o-mini',
  enrichOnSave: false,
  enrichOnHover: false,
  cacheTtlDays: 30,
  // AI overlay defaults: mnemonic ON (LLMs write better mnemonics
  // than the bundled placeholders), etymology ON (Etymonline often
  // returns nothing for inflected forms, LLM fills the gap), DALL-E
  // OFF (paid, opt-in only).
  preferAiMnemonic: true,
  preferAiEtymology: true,
  enableDalleFallback: false,
  preanalyzeSubtitles: true,
};

/**
 * Default VIP enrichment settings. Master switch off so the public Chrome
 * Web Store build doesn't fan out to third-party domains by accident — the
 * user opts in from Settings. Once on, every individual source defaults
 * to `true` so the user sees the full power immediately and can prune
 * down per source if they prefer a lean popover.
 */
export const DEFAULT_VIP: VipSettings = {
  enabled: false,
  // Standard tier — on by default since they don't need VIP master
  // switched on (they're free APIs without scraping or tokens).
  freeDictionary: true,
  datamuse: true,
  wiktionary: true,
  wiktionaryHtml: true,
  wiktionaryApi: true,
  wiktApi: true,
  mobyThesaurus: true,
  thesaurusCom: true,
  wordHippo: true,
  theIdioms: true,
  bundled: true,
  wordnet: true,
  yomitanPacks: true,
  // VIP editorial scrapers — gated by the master switch.
  britannicaDictionary: true,
  cambridge: true,
  oxfordLearners: true,
  longman: true,
  collins: true,
  merriamWebster: true,
  merriamWebsterThesaurus: true,
  oxfordCollocations: true,
  ozdic: true,
  pons: true,
  babla: true,
  dictCc: true,
  reverso: true,
  linguee: true,
  promtContext: true,
  wordReference: true,
  spanishDict: true,
  tatoeba: true,
  cambridgeAudio: true,
  oxfordAudio: true,
  forvo: true,
  linguaLibre: true,
  googleTtsFallback: true,
  unsplash: true,
  pixabay: true,
  bingImages: true,
  openverse: true,
  wikimediaCommons: true,
  duckduckgoImages: true,
  youglish: true,
  etymonline: true,
  perSourceTimeoutMs: 4000,
  cacheTtlDays: 14,
  unsplashAccessKey: '',
  pixabayApiKey: '',
};

export const DEFAULT_TTS: TtsSettings = {
  // 'auto' picks ElevenLabs if credentials are set, otherwise OpenAI when
  // the user already has an OpenAI AI provider configured, and finally
  // falls back to the SpeechSynthesis template (Anki's `{{tts}}`).
  provider: 'auto',
  elevenLabsApiKey: '',
  // "Rachel" — the canonical sample voice on the free tier.
  elevenLabsVoiceId: '21m00Tcm4TlvDq8ikWAM',
  // Multilingual v2 supports the languages we care about (EN, ES, FR, …).
  elevenLabsModelId: 'eleven_multilingual_v2',
};

/**
 * Floating panel position. `null` means "use default position" (top-right
 * corner). When the user drags the panel we persist the new offset here so
 * the position sticks across reloads/sessions. Coordinates are
 * **viewport-relative** (top/left CSS), so the panel always lands inside
 * the visible area regardless of scroll position.
 */
export interface PanelPosition {
  /** Pixels from viewport top */
  top: number;
  /** Pixels from viewport left */
  left: number;
}

export const DEFAULT_PANEL_POSITION: PanelPosition | null = null;

export const DEFAULT_ONBOARDING: OnboardingState = {
  completed: false,
  completedAt: null,
};

export const DEFAULT_TELEMETRY: TelemetrySettings = {
  // Local-only by design — no data leaves the device — but the docs and the
  // store copy both say "(opt-in)", and a reviewer comparing the two would
  // read the code as the truth. Off by default matches what the user is told;
  // the dict-packs panel flips it on.
  enabled: false,
};

/**
 * Default user-customisable shortcut combos.
 *
 * Mirrors `DEFAULT_SHORTCUT_MAP` from `./shortcuts`. We re-export the value
 * so the persist `merge` helper can fall back when the persisted snapshot
 * is missing or older than the shortcut feature.
 */
export const DEFAULT_SHORTCUTS: ShortcutMap = DEFAULT_SHORTCUT_MAP;

export interface KivaraState {
  enabled: boolean;
  /**
   * Per-page visibility of the subtitle overlay. Distinct from `enabled`
   * (the master extension toggle): the user can briefly hide the captions
   * via the `toggle_subtitles` hotkey without disabling the whole extension.
   * Defaults to `true`.
   */
  subtitlesVisible: boolean;
  panelOpen: boolean;
  isPopupMode: boolean;
  isDarkMode: boolean;
  mode: Mode;
  subtitleStyles: SubtitleStyles;
  ankiMapping: AnkiMapping;
  capture: CaptureSettings;
  cleanup: CleanupSettings;
  /** Netflix-specific behaviour (household notice). */
  netflix: NetflixSettings;
  translate: TranslateSettings;
  /** Study-mode preferences (store v3). */
  study: StudySettings;
  ai: AiSettings;
  vip: VipSettings;
  tts: TtsSettings;
  panelPosition: PanelPosition | null;
  onboarding: OnboardingState;
  telemetry: TelemetrySettings;
  shortcuts: ShortcutMap;
  audioCaptureActive: boolean;

  setEnabled: (v: boolean) => void;
  setSubtitlesVisible: (v: boolean) => void;
  setPanelOpen: (v: boolean) => void;
  setIsPopupMode: (v: boolean) => void;
  setIsDarkMode: (v: boolean) => void;
  setMode: (m: Mode) => void;
  setSubtitleStyles: (s: SubtitleStyles | ((prev: SubtitleStyles) => SubtitleStyles)) => void;
  setAnkiMapping: (m: AnkiMapping | ((prev: AnkiMapping) => AnkiMapping)) => void;
  setCapture: (c: CaptureSettings | ((prev: CaptureSettings) => CaptureSettings)) => void;
  setCleanup: (c: CleanupSettings | ((prev: CleanupSettings) => CleanupSettings)) => void;
  setNetflix: (n: NetflixSettings | ((prev: NetflixSettings) => NetflixSettings)) => void;
  setTranslate: (t: TranslateSettings | ((prev: TranslateSettings) => TranslateSettings)) => void;
  setStudy: (s: StudySettings | ((prev: StudySettings) => StudySettings)) => void;
  setAi: (a: AiSettings | ((prev: AiSettings) => AiSettings)) => void;
  setVip: (v: VipSettings | ((prev: VipSettings) => VipSettings)) => void;
  setTts: (t: TtsSettings | ((prev: TtsSettings) => TtsSettings)) => void;
  setPanelPosition: (p: PanelPosition | null) => void;
  setOnboarding: (o: OnboardingState | ((prev: OnboardingState) => OnboardingState)) => void;
  setTelemetry: (t: TelemetrySettings | ((prev: TelemetrySettings) => TelemetrySettings)) => void;
  setShortcuts: (s: ShortcutMap | ((prev: ShortcutMap) => ShortcutMap)) => void;
  setAudioCaptureActive: (v: boolean) => void;
  resetSubtitleStyles: () => void;
}

/**
 * Fields inside the persisted state JSON that hold sensitive credentials
 * and must be cipher-text at rest. Anything else is stored plaintext.
 *
 * The persist middleware sees only the JSON string we hand it from
 * `setItem`, so we transform the JSON in place — but the SECRETS THEMSELVES
 * no longer live in this blob: `pushSecretsToLocal` moves each one into its
 * own `chrome.storage.local` slot and blanks it here (sync carries zero
 * secret material, see secret-store.ts for why ciphertext-in-sync was
 * destroying keys cross-device). If the local write fails we fall back to
 * the old inline-encryption behavior so a storage hiccup can never lose a
 * key. On read, `pullSecretsFromLocal` injects them back as plaintext for
 * the React store.
 */

const fallbackStorage = new Map<string, string>();
/** Sealed content (writer tag excluded) THIS context last wrote per storage
 * key. Compared in `setItem` so an identical blob is not re-sent: writing the
 * same state again costs a fresh writer id, fires `onChanged` in every tab,
 * the popup and the SW, and forces a full rehydrate + decrypt pass in each —
 * while chrome.storage.sync caps us at 120 writes per minute. Cleared on
 * remove and on a genuine remote change, where "what storage holds" is no
 * longer what we think it is. */
const lastSealedContent = new Map<string, string>();
/** Ring of the last blobs THIS context wrote per storage key — used to
 * recognise our own onChanged echo (skip the pointless rehydrate) and to
 * invalidate the write-through fallback only on genuine REMOTE changes.
 *
 * A ring, not a single slot: two saves fired back to back (A then B) make
 * Chrome deliver A's echo AFTER B was written. With one remembered blob,
 * A's echo looked REMOTE, the fallback was dropped and the debounced
 * rehydrate read storage while B was still in flight — the UI silently
 * reverted to A. Remembering the last few writes closes that window. */
const MAX_OWN_SYNC_WRITES = 8;
const ownSyncWrites = new Map<string, string[]>();

function rememberOwnSyncWrite(storageId: string, blob: string): void {
  const list = ownSyncWrites.get(storageId) ?? [];
  if (list[list.length - 1] !== blob) list.push(blob);
  while (list.length > MAX_OWN_SYNC_WRITES) list.shift();
  ownSyncWrites.set(storageId, list);
}

function isOwnSyncWrite(storageId: string, incoming: unknown): boolean {
  const list = ownSyncWrites.get(storageId);
  return typeof incoming === 'string' && !!list && list.includes(incoming);
}

/** Blobs THIS context wrote that never reached chrome.storage, per storage
 * key. Not the same thing as "the fallback is not empty": the fallback also
 * holds successfully written blobs (that is its job). These are the only
 * genuine pending edits, so a remote change that throws them away can say
 * "your changes were replaced" instead of crying wolf — `failed` on its own
 * does not qualify, it can come from an unrelated removeItem. */
const pendingUnsynced = new Set<string>();

/* ──────────────────────────────────────────────────────────────────────────
 * SYNC WRITE NOTICES — visible, not just a console line.
 *
 * chrome.storage.sync writes fail for one boring reason: the 8 KB per-item /
 * 100 KB total quota, or a user who turned sync off / is signed out. The old
 * code warned on the console and moved on, so the settings looked saved while
 * chrome.storage kept the stale blob — and the next rehydrate "reverted" the
 * UI with no explanation. The adapter now records that here and the popup /
 * settings render a discreet banner (i18n keys `storage.syncWriteFailed` and
 * `storage.syncDiscarded`).
 *
 * The second notice exists because a failed write is only half the story: the
 * blob stays in the write-through fallback, and a REMOTE change throws that
 * fallback away to read the fresh state — silently replacing what this device
 * said and lost. The user must be told their edits were dropped instead of
 * watching the banner vanish by itself.
 *
 * Deliberately NOT a field of KivaraState: `setItem` runs INSIDE a persist
 * write, so writing the flag through the store would schedule another
 * persist write, which writes the flag again… A tiny external store breaks
 * that cycle and keeps the notice out of the persisted blob.
 * ────────────────────────────────────────────────────────────────────────── */
export interface SyncWriteStatus {
  /** The last write could not reach chrome.storage.sync. */
  failed: boolean;
  /** Unsynchronised local edits were replaced by a remote change. */
  discarded: boolean;
  /**
   * A save was REFUSED because a secret could not be encrypted, so the
   * credential the user just typed is in memory only. `failed` cannot carry
   * it: that flag means the write failed with a state change the user could
   * retry, and this one is the opposite — NOT writing is the correct
   * behaviour, and the user needs to know the key is not saved.
   */
  secretSaveRefused: boolean;
}

let syncWriteStatus: SyncWriteStatus = {
  failed: false,
  discarded: false,
  secretSaveRefused: false,
};
const syncWriteListeners = new Set<(status: SyncWriteStatus) => void>();

/** Current sync-write status. The object identity changes ONLY when a flag
 * changes, which is what useSyncExternalStore requires of a snapshot. */
export function getSyncWriteStatus(): SyncWriteStatus {
  return syncWriteStatus;
}

/** Subscribe to sync-write notices. Returns the unsubscribe function. */
export function subscribeSyncWriteStatus(listener: (status: SyncWriteStatus) => void): () => void {
  syncWriteListeners.add(listener);
  return () => {
    syncWriteListeners.delete(listener);
  };
}

/** True when the last write could not reach chrome.storage.sync. */
export function getSyncWriteFailed(): boolean {
  return syncWriteStatus.failed;
}

/** True when this context's unsynchronised edits were just replaced by a
 * remote change (only possible after a failed write left them pending). */
export function getSyncWriteDiscarded(): boolean {
  return syncWriteStatus.discarded;
}

/** Acknowledge the "your unsynced changes were replaced" notice — the user
 * read it, there is nothing left to retry. */
export function dismissSyncDiscarded(): void {
  publishSyncWriteStatus({ discarded: false });
}

/** Acknowledge the "this key was not saved" notice. The key IS still in
 * memory, so nothing is lost — the user just needs to know it is not
 * durable yet, and retrying encryption happens on the next save attempt. */
export function dismissSecretSaveRefused(): void {
  publishSyncWriteStatus({ secretSaveRefused: false });
}

/**
 * Publish a new status. `failed` and `discarded` can't both be read as
 * "pending": a remote change consumed the pending blob, so it reports the
 * loss instead; a successful write clears both.
 *
 * Two deliberate coarseness calls, documented so they read as decisions:
 *  • the status is GLOBAL, not per adapter — the `local` adapter has nothing
 *    worth throttling and its keys are cleared on remove, so a sync failure
 *    is what the user needs to know about regardless of which area tripped.
 *  • a remote sync change clears `failed`, even when the failure came from an
 *    unrelated `removeItem`: there is no retryable state left in this context
 *    after the rehydrate, so keeping the warning would offer a button that
 *    cannot do anything. `discarded` is only raised when a SET actually left
 *    a blob pending (see `pendingUnsynced`).
 */
function publishSyncWriteStatus(next: Partial<SyncWriteStatus>): void {
  const merged: SyncWriteStatus = { ...syncWriteStatus, ...next };
  if (
    merged.failed === syncWriteStatus.failed &&
    merged.discarded === syncWriteStatus.discarded &&
    merged.secretSaveRefused === syncWriteStatus.secretSaveRefused
  ) {
    return;
  }
  syncWriteStatus = merged;
  for (const listener of syncWriteListeners) {
    try {
      listener(merged);
    } catch {
      // a broken subscriber must not break the storage write
    }
  }
}

/**
 * SAVE: extract secrets into local slots. Returns `null` to mean "do NOT
 * write this blob".
 *
 * `pushSecretsToLocal` writes the slots and blanks the state, so the
 * persisted JSON is never plaintext. When it throws — encryption unavailable,
 * or the local write refused — the CALLER MUST NOT WRITE: the JSON in hand
 * still carries the keys verbatim, and sending it to chrome.storage.sync
 * would push a cleartext credential to Chrome's servers and to every device
 * on the account. That is the exact promise `PRIVACY.md` makes ("the key
 * travels encrypted"), and the previous version returned `raw` right back
 * into `setItem`, which wrote it.
 *
 * `null` therefore means: skip this persist tick entirely, leave the
 * one-shot status raised so the UI can tell the user, and keep the value in
 * memory so the next tick retries.
 */
async function sealForSync(raw: string): Promise<string | null> {
  let parsed: { state?: Record<string, Record<string, unknown>> };
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Unparseable JSON is not our blob; writing it can only be our own bug,
    // but it carries no secrets either, so pass it through unchanged.
    return raw;
  }
  const state = parsed?.state;
  if (!state || typeof state !== 'object') return raw;

  try {
    await pushSecretsToLocal(state);
  } catch (err) {
    console.error('[Kivara] save refused: secrets stay in memory until encryption works', err);
    return null;
  }
  try {
    return JSON.stringify(parsed);
  } catch {
    return raw;
  }
}

/** LOAD: inject local-slot secrets (migrating legacy inline values out). */
async function openFromSync(raw: string): Promise<string> {
  let parsed: { state?: Record<string, Record<string, unknown>> };
  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw;
  }
  const state = parsed?.state;
  if (!state || typeof state !== 'object') return raw;

  await pullSecretsFromLocal(state);
  try {
    return JSON.stringify(parsed);
  } catch {
    return raw;
  }
}

/**
 * chrome.storage adapter for zustand's persist middleware. Falls back to
 * in-memory storage when chrome.storage is unavailable (e.g. unit tests).
 *
 * Wraps the read/write path with `transformSecrets` so credentials are
 * encrypted at rest in chrome.storage but plaintext in the React store.
 *
 * Exported for the unit tests: the fallback priority, the own-echo ring and
 * the write-failure flag are all observable through this surface.
 */
export function makeChromeStorage(area: 'sync' | 'local' = 'sync'): StateStorage {
  return {
    async getItem(name: string): Promise<string | null> {
      // Write-through fallback FIRST: it holds this context's latest write
      // (tag included, so the ring stays comparable with onChanged). It is
      // deleted on genuine remote onChanged events (see below), so a present
      // entry is always fresher than chrome.storage — which matters when our
      // own chrome write was slow or failed silently.
      const stored = fallbackStorage.get(name);
      // Writer tag stripped before the blob reaches zustand: `_w` is
      // transport metadata, not app state.
      const fb = typeof stored === 'string' ? untagForSync(stored) : null;
      if (fb != null) {
        try {
          return await openFromSync(fb);
        } catch {
          return fb;
        }
      }
      let raw: string | null = null;
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.[area]) {
          const result = await chrome.storage[area].get(name);
          const value = result[name];
          raw = typeof value === 'string' ? value : null;
        }
      } catch {
        // fall through
      }
      if (raw == null) return null;
      try {
        return await openFromSync(untagForSync(raw));
      } catch {
        return untagForSync(raw);
      }
    },
    async setItem(name: string, value: string): Promise<void> {
      let sealed: string | null;
      try {
        sealed = await sealForSync(value);
      } catch {
        // A throw out of the sealer is the same situation as a `null`: the
        // blob in hand may still carry a secret, so it is NOT written.
        sealed = null;
      }
      if (sealed === null) {
        // Do not write, do not arm the no-op guard, and do not touch
        // `lastSealedContent` — leaving it claiming storage holds this blob
        // would let the NEXT identical state skip its own write and the save
        // would never be retried. The state stays in memory (zustand holds
        // it, and the fallback already has an older read-only copy), so
        // nothing is lost; the user just gets a notice instead of a silent
        // success that isn't one.
        publishSyncWriteStatus({ secretSaveRefused: true });
        return;
      }
      // NO-OP GUARD: the state is byte-identical to what this context already
      // sent. Most of those writes carry no app change at all — `partialize`
      // keeps `panelOpen` / `isPopupMode` / `audioCaptureActive` out of the
      // blob, so opening the panel used to re-serialize the SAME JSON and,
      // since every send now stamps a fresh writer id, fire `onChanged` in
      // every tab, the popup and the SW, forcing a full rehydrate + decrypt
      // pass each — while sync caps us at 120 writes per minute. Skip it.
      // The own-echo detection is unaffected: it compares writer ids, and no
      // new id is being minted.
      if (lastSealedContent.get(name) === sealed) return;
      lastSealedContent.set(name, sealed);

      const toStore = tagForSync(sealed);
      // Remember the write BEFORE awaiting chrome: the echo arrives during
      // the await, and a ring that still lacks this blob would read the echo
      // as a remote change.
      rememberOwnSyncWrite(`${area}:${name}`, toStore);
      // Write-through: the fallback always mirrors our latest write so a
      // later rehydrate in THIS context reads our value even if the chrome
      // write is still in flight or failed silently. It never sees a plaintext
      // secret: this line is past the `sealed === null` bail-out, which is the
      // only path that ever carries one.
      try {
        fallbackStorage.set(name, toStore);
      } catch {
        // ignore
      }
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.[area]) {
          await chrome.storage[area].set({ [name]: toStore });
          pendingUnsynced.delete(`${area}:${name}`); // the blob is durable now
          // Durable again — that also clears a previous "this key was not
          // saved" refusal: the encryption that failed then worked on this
          // write, and leaving the notice up would accuse a save that
          // succeeded.
          publishSyncWriteStatus({ failed: false, discarded: false, secretSaveRefused: false });
          return;
        }
      } catch (err) {
        // VISIBLE failure — the old code swallowed this, so a quota/
        // disabled-sync failure silently left chrome.storage stale while
        // memory moved on; the next rehydrate then "reverted" the UI. The
        // status drives the banner in the popup and in Settings.
        console.warn('[Kivara store] chrome.storage.set failed, using in-memory fallback', err);
        // OUT-OF-ORDER reject: write A can fail AFTER write B already
        // succeeded, so sync holds B — newer than A. A is then not pending at
        // all: "Reintentar" would only re-send B, and a remote change
        // arriving first would raise a "your edits were replaced" notice
        // about nothing. Only a blob that is still OUR latest qualifies.
        if (fallbackStorage.get(name) !== toStore) return;
        pendingUnsynced.add(`${area}:${name}`);
        // The no-op guard just claimed storage holds this blob and it does
        // not. Drop it — but only if a concurrent write hasn't already
        // replaced it with a newer value — so the NEXT save retries by itself,
        // even an identical one (a panel toggle). Without this the failure
        // could only be cleared by pressing Retry or by a real state change.
        if (lastSealedContent.get(name) === sealed) lastSealedContent.delete(name);
        publishSyncWriteStatus({ failed: true });
      }
    },
    async removeItem(name: string): Promise<void> {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.[area]) {
          await chrome.storage[area].remove(name);
          // Drop the write-through copy too: keeping it would make every
          // later getItem in THIS context resurrect the removed state, and
          // the stale own-echo ring would then hide the removal from the
          // cross-context listener. Same for the no-op guard: whatever
          // storage holds now is unknown, so the next identical-looking
          // write must still go out.
          fallbackStorage.delete(name);
          ownSyncWrites.delete(`${area}:${name}`);
          lastSealedContent.delete(name);
          pendingUnsynced.delete(`${area}:${name}`);
          publishSyncWriteStatus({ failed: false, secretSaveRefused: false });
          return;
        }
      } catch (err) {
        console.warn('[Kivara store] chrome.storage.remove failed', err);
        // A failed REMOVE leaves no pending blob — nothing to publish as
        // discarded later, only a warning the user can retry.
        publishSyncWriteStatus({ failed: true });
      }
      try {
        fallbackStorage.delete(name);
      } catch {
        // ignore
      }
      ownSyncWrites.delete(`${area}:${name}`);
      lastSealedContent.delete(name);
      pendingUnsynced.delete(`${area}:${name}`);
    },
  };
}

const STORE_KEY = 'kivara-lingo-state';
/** Single source of truth for the chrome.storage key. Background
 * readers import this instead of re-declaring the literal (six copies
 * used to drift independently). */
export const PERSIST_STORE_KEY = STORE_KEY;

/* ──────────────────────────────────────────────────────────────────────────
 * WRITER TAG — own-echo detection by IDENTITY, not by content.
 *
 * The persisted settings blob is almost deterministic: without the secrets
 * (they live in local slots) two contexts that save the same settings produce
 * byte-identical JSON. Comparing blobs therefore cannot tell "my own echo"
 * from "another context wrote the same thing": if A saves X1 then X2 and B
 * saves X1, A's ring matched its own X1, the echo was ignored and A stayed on
 * X2 while storage held X1. Every write therefore carries `_w: <contextId>:<seq>`
 * — unique per context and per write — and the tag is stripped on read so the
 * app never sees it. Other contexts' tags can never match ours.
 * ────────────────────────────────────────────────────────────────────────── */
const WRITER_TAG = '_w';
const CONTEXT_ID = `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
let writeSeq = 0;

function tagForSync(raw: string): string {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return raw;
    (parsed as Record<string, unknown>)[WRITER_TAG] = `${CONTEXT_ID}:${++writeSeq}`;
    return JSON.stringify(parsed);
  } catch {
    return raw; // not JSON (legacy blob) — store verbatim
  }
}

function untagForSync(raw: string): string {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return raw;
    if (!(WRITER_TAG in parsed)) return raw;
    delete (parsed as Record<string, unknown>)[WRITER_TAG];
    return JSON.stringify(parsed);
  } catch {
    return raw;
  }
}

/** The sync adapter instance the persist middleware uses. Exported so tests
 * can drive getItem/setItem directly without waiting on zustand's debounce;
 * `retrySyncWrite` deliberately does NOT reuse it (see its docblock — a
 * re-seal there is what used to delete every key). */
const syncStateStorage: StateStorage = makeChromeStorage('sync');

/** Re-send the blob this context already sealed. Called from the banner's
 * retry button once the user frees sync space or re-enables Chrome sync.
 *
 * Deliberately does NOT go back through `setItem`/`sealForSync`. The stored
 * blob is ALREADY sealed — its secret fields are blanked by construction and
 * the values live in local slots — so re-sealing compared those blanked ''
 * fields against the real baselines, concluded "the user cleared every key"
 * and wrote a tombstone per slot: the retry button deleted every credential
 * on the device, then spread the deletion to the other contexts through
 * onChanged(local). A raw chrome write cannot make that mistake, and the
 * writer tag proves the replay is still ours.
 *
 * Returns false when there is nothing to retry — a remote change already
 * dropped our fallback, or storage is unreachable. */
export async function retrySyncWrite(): Promise<boolean> {
  const blob = fallbackStorage.get(STORE_KEY);
  if (typeof blob !== 'string') return false;
  // Remember BEFORE awaiting: chrome echoes during the await, and a ring
  // without this blob would read the echo as a remote change (dropping the
  // fallback we just restored).
  rememberOwnSyncWrite(`sync:${STORE_KEY}`, blob);
  try {
    if (typeof chrome === 'undefined' || !chrome.storage?.sync) return false;
    await chrome.storage.sync.set({ [STORE_KEY]: blob });
  } catch (err) {
    console.warn('[Kivara store] sync retry failed', err);
    publishSyncWriteStatus({ failed: true });
    return false;
  }
  pendingUnsynced.delete(`sync:${STORE_KEY}`);
  publishSyncWriteStatus({ failed: false, discarded: false });
  return true;
}

/**
 * Bumped whenever a persisted snapshot needs a one-off rewrite. Bump this
 * AND add to this table in the same commit; anything not listed here stays
 * untouched.
 */
export const STORE_VERSION = 3;
/**
 * Model ids the providers have retired, mapped to the closest live one.
 * `anthropic-version: 2023-06-01` plus these bodies get a hard error from
 * the API, so a user who picked one before they were removed would save a
 * card and get nothing but a failure toast.
 */
const RETIRED_AI_MODELS: Record<string, string> = {
  'claude-3-5-haiku-latest': 'claude-haiku-4-5',
  'claude-3-5-sonnet-latest': 'claude-sonnet-4-6',
  'gemini-2.0-flash': 'gemini-2.5-flash',
  // Gemini 1.5 both sizes: withdrawn from the API (404), and the onboarding
  // tile offered 1.5 Flash until this pass, so snapshots exist with it.
  'gemini-1.5-flash': 'gemini-2.5-flash',
  'gemini-1.5-pro': 'gemini-2.5-pro',
};

/**
 * Rewrite a retired model id to the closest live one. Idempotent, and safe
 * to call on every hydrate: the mapping is a lookup, so there is no "user
 * preference" here to lose — every source id in the left column is a model
 * the provider no longer serves.
 *
 * Exported for the service worker: `loadAiSettings` reads the persisted
 * snapshot directly for speed and never goes through `persist`, so a
 * version-less read of an un-migrated profile used to hand a withdrawn id
 * to the provider.
 */
export function liveAiModel<T extends { model?: string }>(ai: T): T {
  const model = ai.model;
  if (typeof model === 'string' && RETIRED_AI_MODELS[model]) {
    return { ...ai, model: RETIRED_AI_MODELS[model] };
  }
  return ai;
}

/**
 * One-shot rewrites of older persisted state. Runs exactly once per version
 * bump (zustand records the version alongside the snapshot), so unlike the
 * old merge-time migration it cannot fight the user's own later choices.
 *
 * SHAPE: zustand's `migrate` receives the ALREADY-UNWRAPPED state — storage
 * holds `{ state, version }` and `persist` hands over `state`. The first cut
 * read `persisted.state?.ai` and therefore never fired, while its unit test
 * stayed green because it fed that same wrong shape. The hydrate tests in
 * `store-ai-model-migration.test.ts` drive the real persist pipeline so the
 * shape cannot drift again.
 *
 * Version 2 (not 1): version 1 shipped broken in c2c00bb and still stamped
 * `version: 1` into every snapshot, so "below 2" is exactly the set of
 * profiles that need this.
 *
 * Version 3 adds the `study` slice and the per-language deck map. Both are
 * derived from values that already existed in the snapshot, and every step
 * checks for its own output first, so re-running the migration on an
 * already-migrated state is a no-op (the version gate usually prevents the
 * second run; a hand-edited snapshot version does not).
 */
export function migrateStoreState(
  persisted: unknown,
  fromVersion: number,
): unknown {
  if (fromVersion >= STORE_VERSION || persisted == null || typeof persisted !== 'object') {
    return persisted;
  }
  const state = persisted as {
    ai?: { model?: unknown };
    translate?: { showDualSubtitle?: unknown; sourceLang?: unknown };
    study?: unknown;
    ankiMapping?: { deckName?: unknown; decks?: unknown };
    shortcuts?: unknown;
  };
  if (state.ai && typeof state.ai === 'object') {
    state.ai = liveAiModel(state.ai as { model?: string });
  }

  // ── v2 → v3 ──────────────────────────────────────────────────────────────
  // The old boolean could only express visible / hidden; `false` becomes
  // `hidden`, everything else (including a snapshot that never had the field)
  // keeps the translation visible, which is the pre-v3 render.
  if (!state.study || typeof state.study !== 'object') {
    state.study = {
      translation: state.translate?.showDualSubtitle === false ? 'hidden' : 'visible',
      listenFirst: false,
      autoPauseCue: false,
      condenseSilences: false,
      pauseOnLookup: true,
      // The track auto-switch arrived later; a v2 snapshot predates it, and
      // the default is what the user gets today.
      autoSubtitleTrack: DEFAULT_STUDY.autoSubtitleTrack,
      sounds: true,
      newMarks: 'dotted',
    };
  }

  // One deck per language: the single `deckName` the profile already had
  // becomes the deck of the language being learned (docs/REDESIGN-V2.md H9).
  const mapping = state.ankiMapping;
  if (mapping && typeof mapping === 'object') {
    const hasDecks =
      mapping.decks != null && typeof mapping.decks === 'object' && !Array.isArray(mapping.decks);
    if (!hasDecks) {
      const deckName = typeof mapping.deckName === 'string' ? mapping.deckName.trim() : '';
      if (deckName) {
        const lang =
          typeof state.translate?.sourceLang === 'string' && state.translate.sourceLang
            ? state.translate.sourceLang
            : 'en';
        mapping.decks = { [lang]: deckName };
      }
    }
  }

  // New shortcut actions land with their defaults; a combo the user
  // personalised is never overwritten.
  const shortcuts =
    state.shortcuts && typeof state.shortcuts === 'object'
      ? (state.shortcuts as Record<string, unknown>)
      : {};
  state.shortcuts = { ...DEFAULT_SHORTCUT_MAP, ...shortcuts };

  return persisted;
}

/**
 * Defensive merge for persisted state. Zustand's default shallow merge only
 * fills in MISSING top-level keys — it doesn't recurse, so a snapshot saved
 * before a `translate.tiersEnabled` field existed will load with
 * `translate.tiersEnabled === undefined` and crash SettingsTab.
 *
 * This walks each top-level settings group and re-applies the default if
 * either the group is missing or any of its inner fields are missing. Existing
 * user choices are preserved.
 */
export function mergePersisted(persistedState: unknown, currentState: KivaraState): KivaraState {
  const persisted = (persistedState ?? {}) as Partial<KivaraState>;
  // The VIP block, defaults merged, with the ttl normalized. A value
  // persisted by an older build (or hand-edited) can be 0, -5, NaN or 9999,
  // and a bad ttl either wipes the cache or never expires it.
  //
  // Clamping happens HERE and this object is the only one the return spreads
  // — the previous shape applied `{...DEFAULT_VIP, ...persisted.vip}` further
  // down the same object literal, which re-clobbered the clamp (P1.2). One
  // vip key, one source of truth.
  const vip: KivaraState['vip'] = {
    ...DEFAULT_VIP,
    ...(persisted.vip && typeof persisted.vip === 'object' ? persisted.vip : {}),
    cacheTtlDays: normalizeTtlDays(persisted.vip?.cacheTtlDays),
  };
  return {
    ...currentState,
    ...persisted,
    subtitleStyles: { ...DEFAULT_SUBTITLE_STYLES, ...(persisted.subtitleStyles ?? {}) },
    // One-time v2 repair inside the merge: a mapping persisted by the old
    // detector (Back:'manual') hydrates repaired, so the panel/preview see
    // 'bilingual' and editing another field never re-saves the broken map.
    ankiMapping: migrateFieldSources({
      ...DEFAULT_ANKI_MAPPING,
      ...(persisted.ankiMapping ?? {}),
      fieldSources: {
        ...DEFAULT_ANKI_MAPPING.fieldSources,
        ...(persisted.ankiMapping?.fieldSources ?? {}),
      },
    }),
    capture: { ...DEFAULT_CAPTURE, ...(persisted.capture ?? {}) },
    cleanup: { ...DEFAULT_CLEANUP, ...(persisted.cleanup ?? {}) },
    netflix: { ...DEFAULT_NETFLIX, ...(persisted.netflix ?? {}) },
    study: { ...DEFAULT_STUDY, ...(persisted.study ?? {}) },
    translate: {
      ...DEFAULT_TRANSLATE,
      ...(persisted.translate ?? {}),
      tiersEnabled: {
        ...DEFAULT_TRANSLATE.tiersEnabled,
        ...(persisted.translate?.tiersEnabled ?? {}),
      },
      freeChain: Array.isArray(persisted.translate?.freeChain)
        ? persisted.translate!.freeChain
        : DEFAULT_TRANSLATE.freeChain,
      premiumChain: Array.isArray(persisted.translate?.premiumChain)
        ? persisted.translate!.premiumChain
        : DEFAULT_TRANSLATE.premiumChain,
    },
    ai: liveAiModel({ ...DEFAULT_AI, ...(persisted.ai ?? {}) }),
    vip,
    tts: { ...DEFAULT_TTS, ...(persisted.tts ?? {}) },
    panelPosition: persisted.panelPosition ?? DEFAULT_PANEL_POSITION,
    onboarding: { ...DEFAULT_ONBOARDING, ...(persisted.onboarding ?? {}) },
    telemetry: { ...DEFAULT_TELEMETRY, ...(persisted.telemetry ?? {}) },
    shortcuts: { ...DEFAULT_SHORTCUTS, ...(persisted.shortcuts ?? {}) },
    // Migration that used to live here: it auto-promoted Ctrl+S to
    // Ctrl+Shift+S on every persist merge. The review's #4 caught the
    // problems: (a) it ran on EVERY load, not once, so a user who
    // deliberately reassigns to Ctrl+S was reset on refresh; (b) the
    // rationale was wrong: Ctrl+S in the in-page handler and
    // sync and the migrate hook in `persist` owns anything that has to
    // change an existing snapshot once — see RETIRED_AI_MODELS below.
  };
}

export const kivaraStore = createStore<KivaraState>()(
  persist(
    (set) => ({
      enabled: true,
      subtitlesVisible: true,
      panelOpen: false,
      isPopupMode: false,
      isDarkMode: true,
      mode: 'learning',
      subtitleStyles: DEFAULT_SUBTITLE_STYLES,
      ankiMapping: DEFAULT_ANKI_MAPPING,
      capture: DEFAULT_CAPTURE,
      cleanup: DEFAULT_CLEANUP,
      netflix: DEFAULT_NETFLIX,
      translate: DEFAULT_TRANSLATE,
      study: DEFAULT_STUDY,
      ai: DEFAULT_AI,
      vip: DEFAULT_VIP,
      tts: DEFAULT_TTS,
      panelPosition: DEFAULT_PANEL_POSITION,
      onboarding: DEFAULT_ONBOARDING,
      telemetry: DEFAULT_TELEMETRY,
      shortcuts: DEFAULT_SHORTCUTS,
      audioCaptureActive: false,

      setEnabled: (v) => set({ enabled: v }),
      setSubtitlesVisible: (v) => set({ subtitlesVisible: v }),
      setPanelOpen: (v) => set({ panelOpen: v }),
      setIsPopupMode: (v) => set({ isPopupMode: v }),
      setIsDarkMode: (v) => set({ isDarkMode: v }),
      setMode: (m) => set({ mode: m }),
      setSubtitleStyles: (s) =>
        set((state) => ({
          subtitleStyles: typeof s === 'function' ? s(state.subtitleStyles) : s,
        })),
      setAnkiMapping: (m) =>
        set((state) => ({
          ankiMapping: typeof m === 'function' ? m(state.ankiMapping) : m,
        })),
      setCapture: (c) =>
        set((state) => ({
          capture: typeof c === 'function' ? c(state.capture) : c,
        })),
      setCleanup: (c) =>
        set((state) => ({
          cleanup: typeof c === 'function' ? c(state.cleanup) : c,
        })),
      setNetflix: (n) =>
        set((state) => ({
          netflix: typeof n === 'function' ? n(state.netflix) : n,
        })),
      setTranslate: (t) =>
        set((state) => ({
          translate: typeof t === 'function' ? t(state.translate) : t,
        })),
      setStudy: (s) =>
        set((state) => ({
          study: typeof s === 'function' ? s(state.study) : s,
        })),
      setAi: (a) =>
        set((state) => ({
          ai: typeof a === 'function' ? a(state.ai) : a,
        })),
      setVip: (v) =>
        set((state) => ({
          vip: typeof v === 'function' ? v(state.vip) : v,
        })),
      setTts: (t) =>
        set((state) => ({
          tts: typeof t === 'function' ? t(state.tts) : t,
        })),
      setPanelPosition: (p) => set({ panelPosition: p }),
      setOnboarding: (o) =>
        set((state) => ({
          onboarding: typeof o === 'function' ? o(state.onboarding) : o,
        })),
      setTelemetry: (t) =>
        set((state) => ({
          telemetry: typeof t === 'function' ? t(state.telemetry) : t,
        })),
      setShortcuts: (s) =>
        set((state) => ({
          shortcuts: typeof s === 'function' ? s(state.shortcuts) : s,
        })),
      setAudioCaptureActive: (v) => set({ audioCaptureActive: v }),
      resetSubtitleStyles: () => set({ subtitleStyles: DEFAULT_SUBTITLE_STYLES }),
    }),
    {
      name: STORE_KEY,
      storage: createJSONStorage(() => syncStateStorage),
      partialize: (state) => ({
        enabled: state.enabled,
        subtitlesVisible: state.subtitlesVisible,
        // panelOpen / isPopupMode / audioCaptureActive are per-tab, per-
        // instant UI state — persisting them to sync opened the panel on
        // every tab and every device on rehydrate. They stay in memory only.
        isDarkMode: state.isDarkMode,
        mode: state.mode,
        subtitleStyles: state.subtitleStyles,
        ankiMapping: state.ankiMapping,
        capture: state.capture,
        cleanup: state.cleanup,
        netflix: state.netflix,
        translate: state.translate,
        study: state.study,
        ai: state.ai,
        vip: state.vip,
        tts: state.tts,
        panelPosition: state.panelPosition,
        onboarding: state.onboarding,
        telemetry: state.telemetry,
        shortcuts: state.shortcuts,
      }),
      // Deep-merge defaults into the persisted slice so a snapshot saved by an
      // older build (e.g. missing translate.tiersEnabled) doesn't crash the
      // panel with `Cannot read properties of undefined (reading 'free')`.
      version: STORE_VERSION,
      migrate: (persisted, fromVersion) => migrateStoreState(persisted, fromVersion),
      merge: (persisted, current) => mergePersisted(persisted, current as KivaraState),
    },
  ),
);

// Cross-context state sync. TWO signals now:
//  • area 'sync' + our STORE_KEY → a non-secret setting changed elsewhere.
//  • area 'local' + a `kivara-secret:v1:*` key → a SECRET changed elsewhere.
//    Secrets no longer ride in sync (see secret-store.ts), so changing only
//    a key produces an IDENTICAL sync blob and Chrome fires no 'sync' event.
//    Without this branch the popup/content would keep the OLD key in memory
//    and their next persist could overwrite the new one.
// Debounced (250 ms): a burst of writes (slider drag, rapid toggles) used
// to trigger one full rehydrate + decrypt pass per write.
let rehydrateTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleRehydrate() {
  if (rehydrateTimer) clearTimeout(rehydrateTimer);
  rehydrateTimer = setTimeout(() => {
    rehydrateTimer = null;
    void kivaraStore.persist.rehydrate();
  }, 250);
}
try {
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && Object.prototype.hasOwnProperty.call(changes, STORE_KEY)) {
        const incoming = (changes as Record<string, { newValue?: unknown }>)[STORE_KEY]?.newValue;
        // Own echo — one of the blobs THIS context wrote (ring, so the echo
        // of an earlier write in a burst still matches). Our write-through
        // fallback already holds the newest one; rehydrating would only
        // waste a full decrypt pass — and on a burst it would read storage
        // while the last write was still in flight.
        if (isOwnSyncWrite(`sync:${STORE_KEY}`, incoming)) return;
        // Genuine REMOTE change: drop our write-through copy, the own-echo
        // ring and the no-op guard so the rehydrate reads the fresh
        // chrome.storage blob, and so a subsequent echo of the blobs we just
        // replaced is no longer mistaken for a remote change.
        // `hadPendingWrite` is read BEFORE the delete and comes from the map
        // of blobs that actually failed to reach sync. The fallback is not a
        // signal here: it also holds successfully written blobs, and `failed`
        // on its own does not qualify either — it can come from an unrelated
        // removeItem.
        const hadPendingWrite = pendingUnsynced.has(`sync:${STORE_KEY}`);
        try {
          fallbackStorage.delete(STORE_KEY);
        } catch {
          // ignore
        }
        ownSyncWrites.delete(`sync:${STORE_KEY}`);
        lastSealedContent.delete(STORE_KEY);
        pendingUnsynced.delete(`sync:${STORE_KEY}`);
        // A blob that never reached sync is being thrown away — silently
        // replacing what the user did here with another device's state. Tell
        // them instead of letting the warning banner vanish on its own (it
        // reads as "fixed now"). With nothing pending the old notice is just
        // stale: there is nothing left to retry.
        publishSyncWriteStatus(
          hadPendingWrite ? { failed: false, discarded: true } : { failed: false, discarded: false },
        );
        scheduleRehydrate();
        return;
      }
      if (area === 'local') {
        const entries = Object.entries(changes);
        // Own echo — every touched secret matches the ciphertext/tombstone
        // THIS context just wrote: skip the pointless rehydrate (it would
        // only re-run a full decrypt pass over identical bytes).
        const allOwn = entries.length > 0 && entries.every(([k, c]) =>
          k.startsWith('kivara-secret:v1:') &&
          isOwnLocalWrite(k, (c as { newValue?: unknown })?.newValue),
        );
        if (allOwn) return;
        const touchedSecret = entries.some(([k]) =>
          k.startsWith('kivara-secret:v1:'),
        );
        if (touchedSecret) scheduleRehydrate();
      }
    });
  }
} catch {
  // ignore — chrome.storage may not be available in test environments
}

// Keep the telemetry module's cached toggle in sync with the store so the
// service worker / content script can call `recordLookupHit` etc. without
// reading the store on every lookup.
setTelemetryEnabled(kivaraStore.getState().telemetry.enabled);
kivaraStore.subscribe((state, prev) => {
  if (state.telemetry.enabled !== prev.telemetry.enabled) {
    setTelemetryEnabled(state.telemetry.enabled);
  }
});
