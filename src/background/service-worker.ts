/// <reference types="chrome" />

// PR #179: BEFORE the bridge — ES modules evaluate in import order, and the
// guard must wrap onConnect before webext-bridge registers its listener.
import './bridge-connect-guard';
import { onMessage } from 'webext-bridge/background';
import type {
  AiEnrichRequest,
  AiEnrichResponse,
  AiExplainRequest,
  AiExplainResponse,
  AnkiAddContextRequest,
  AnkiAddContextResponse,
  AnkiBrowseRequest,
  AnkiBrowseResponse,
  AnkiDeleteNoteResponse,
  AnkiMapping,
  AnkiWordIntervalsRequest,
  AnkiWordIntervalsResponse,
  CaptureSettings,
  CardDismissRequest,
  CardDismissResponse,
  CardRetryAllResponse,
  CardRetryRequest,
  CardRetryResponse,
  CardUpdateDetailsRequest,
  CardUpdateDetailsResponse,
  CardNoteFieldsRequest,
  CardNoteFieldsResponse,
  CardRecaptureFrameRequest,
  CardRecaptureFrameResponse,
  CreateCardRequest,
  UpdateNoteFrameRequest,
  UpdateNoteFrameResponse,
  AnkiPingResponse,
  AnkiListsResponse,
  AnkiFieldsResponse,
  AudioCaptureStatus,
  AudioClipResponse,
  ResolveWordRequest,
  ResolveWordResponse,
  ResolveWordWave,
  ResolveWordStreamMsg,
  TranslateRequest,
  TranslateResponse,
  TtsSpeakRequest,
  TtsResponse,
  DictionaryEntry,
  ExternalSubtitlesRequest,
  ExternalSubtitlesResponse,
} from '../shared/types';
import { explainSentence } from './ai-explain';
import { analyzeSubtitleWindow } from './subtitle-ai-lookahead';
import { suggestHarvestWords } from './ai-harvest';
import type { SubtitleAiWindowRequest } from '../shared/subtitle-ai';
import type { AiHarvestRequest } from '../shared/types';
import { ankiConnect } from './anki-connect';
import { ensureKivaraModel } from './anki-model';
import { KIVARA_MODEL_FIELDS, normalizeAnkiMapping } from '../shared/anki-model';
import { createCardFromRequest, retryPendingNotes } from './capture-orchestrator';
import { handleCreateCard } from './create-card-handler';
import { addContextToNote, browseNote, cardNoteFields, updateCardDetails, wordIntervals } from './card-actions';
import { dismissCard, retryAllCards, retryCard, undoDeleteNote } from './card-lifecycle';
import { cardRegistry } from './card-registry';
import { getDB } from '../shared/db';
import { DEFAULT_ANKI_MAPPING, DEFAULT_CAPTURE, PERSIST_STORE_KEY as STORE_KEY } from '../shared/store';
import { resolveSecret } from '../shared/secret-store';
import { escapeAnkiSearchTerm } from '../shared/anki-search';
import { ankiHostVariants, isLoopbackAnkiUrl, parseAnkiAuthority } from '../shared/anki-host';
import {
  startAudioCapture,
  stopAudioCapture,
  extractAudioClip,
  getAudioCaptureStatus,
  getAudioCaptureStatusWithPath,
} from './audio-capture-manager';
import { translateText } from './translate';
import { getExternalSubtitles } from './external-subtitles';
import { speak } from './tts';
import { enrichWithAi } from './ai-enrich';
import { resolveLocalEntry, resolveWordStreaming } from './resolve-word';
import { extractCueClip } from './cue-clip';
import { lemmaFromTags } from '../shared/word-identity';
import { htmlToPlain } from '../shared/anki-text';
import type { ResolveWordLocalResponse } from '../shared/types';
import { installResolveWordPort } from './enrichment/stream';
import { getVipSettings, loadTranslateTargetLang } from './vip-settings';
import { clearEnrichmentCache, clearMemEnrichmentCache, getEnrichmentSourceHealth, probeEnrichmentSource, seedEnrichmentSourceHealth } from './enrichment/orchestrator';

/** Deep-link section for OPEN_SETTINGS (see the handler below). */
import { dbg, initLogFlag } from '../shared/logger';

import { getCacheStats, clearCaches } from './cache-admin';
import { listYomitanPacks, deleteYomitanPack, setPackEnabled, importYomitanPackStreaming, getYomitanHeadwords } from '../content/nlp/yomitan';
import {
  abortDictPackImport,
  appendDictPackTerms,
  beginDictPackImport,
  beginDictPackOrphanCleanup,
  commitDictPackImport,
  isDictPackId,
  sanitizePackRow,
} from './dict-pack-store';
import {
  DICT_PACK_IMPORT_ABORT,
  DICT_PACK_IMPORT_BEGIN,
  DICT_PACK_IMPORT_COMMIT,
  DICT_PACK_IMPORT_TERMS,
  EXPORT_PACK_STATS,
  GET_PACK_STATS,
  IMPORT_PACK_STATS,
  RESET_PACK_STATS,
} from '../shared/dict-import-protocol';
import {
  exportCoverage,
  importCoverage,
  readPackStats,
  resetCoverage,
} from '../shared/telemetry';
import { t } from '../shared/i18n/sw';
import { fetchGuarded, validateDictPackInstallRequest } from '../shared/net-guard';

// Wire the debug gate (debug-log.ts used to self-init on import; since the
// logger unification the shared flag must be wired explicitly per context).
initLogFlag();

const OPEN_SETTINGS_SECTION_KEY = 'kivara:open-settings-section';

const RETRY_ALARM = 'kivara-lingo-retry-pending';
const OFFSCREEN_KEEPALIVE_ALARM = 'kivara-lingo-offscreen-keepalive';
/** Chrome bounds service-worker start-up; a ping faster than this loses the race. */
const OFFSCREEN_KEEPALIVE_PERIOD_MIN = 0.5;

/**
 * Chrome MV3 offscreen documents auto-close after ~30 s of inactivity.
 * While audio capture is active we ping the offscreen every 30 s (the alarm
 * period above) to keep the document alive. This comment used to say 20 s
 * while the code said 30 — the comment was the stale one, and a reader could
 * not tell which value was authoritative without reading both.
 */
async function ensureOffscreenKeepalive(): Promise<void> {
  const status = await getAudioCaptureStatus();
  if (status.active) {
    // 0.5 min. This alarm keeps the SERVICE WORKER alive during capture,
    // NOT the offscreen document: since Chrome 120 packed extensions clamp
    // any period < 0.5 min up to 30 s anyway (0.33 behaved as 0.5 in
    // production), and the offscreen doc uses USER_MEDIA + WORKERS with a
    // live stream, which is exempt from the 30 s playback-idle auto-close.
    await chrome.alarms.create(OFFSCREEN_KEEPALIVE_ALARM, { periodInMinutes: OFFSCREEN_KEEPALIVE_PERIOD_MIN });
  } else {
    await chrome.alarms.clear(OFFSCREEN_KEEPALIVE_ALARM);
  }
}

/**
 * AnkiConnect's default `webCorsOriginList` is `["http://localhost"]`.
 * MV3 service-worker fetches send `Origin: chrome-extension://<id>` which
 * AnkiConnect rejects — so we rewrite the header to `http://localhost`
 * for every request to the AnkiConnect endpoint. This is the same trick
 * Yomitan / Migaku Toolbar use to avoid asking the user to edit their
 * AnkiConnect config by hand.
 */
const ANKI_DNR_RULE_ID = 9981;

// Hosts that need the Origin rewrite. Rebuilt by refreshAnkiOriginRules()
// whenever the user changes their Anki URL — the static manifest rule only
// covers the 8765 default, and a custom port/remote host would otherwise get
// rejected by AnkiConnect's webCorsOriginList.
let ankiDnrHosts: string[] | null = null;
async function ankiOriginRules(hosts: string[]): Promise<chrome.declarativeNetRequest.Rule[]> {
  // `initiatorDomains` restricted to THIS extension, not just the host.
  //
  // The rule rewrites `Origin: http://localhost` on an XHR to AnkiConnect.
  // AnkiConnect's default `webCorsOriginList` is `["http://localhost"]`, so
  // that header is the thing that authorises the request — and without an
  // initiator restriction, ANY PAGE can satisfy it: youtube.com's ads, a
  // compromised Netflix tab or an XSS could POST `{"action":"deleteDecks"}`
  // to 127.0.0.1:8765 wearing a permitted origin, and AnkiConnect would
  // execute it. Host permissions are not the check; the rewritten header is.
  //
  // Naming our own id here accepts only requests the extension itself starts,
  // which is the intended consumer (audio-service-worker fetch → the SW).
  // A page's own XHR has a web-domain initiator and does not match, so it
  // keeps the CORS failure it had before this rule existed.
  const initiator = chrome.runtime.id;
  return hosts.slice(0, 8).map((host, i) => ({
    id: ANKI_DNR_RULE_ID + i,
    priority: 1,
    action: {
      type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
      requestHeaders: [
        {
          header: 'Origin',
          operation: 'set' as chrome.declarativeNetRequest.HeaderOperation,
          value: 'http://localhost',
        },
      ],
    },
    condition: {
      urlFilter: `|http*://${host}/*`,
      // The extension id is a valid `initiatorDomains` entry: requests fired
      // by an extension carry it as initiator. Listed alongside the host so a
      // page-initiated request can never inherit the rewrite.
      initiatorDomains: [initiator],
      resourceTypes: [
        'xmlhttprequest' as chrome.declarativeNetRequest.ResourceType,
      ],
    },
  }));
}
/** Rebuild the Origin-rewrite rules for the user's ACTUAL Anki URL
 * (loopback with a custom port — a remote host is rejected by the caller
 * and by `applyDnrRules`, see the note there). Serialized through a
 * single-flight lock so concurrent callers (startup + CREATE_CARD +
 * ANKI_PING) can't interleave removeRuleIds/addRules batches and clobber
 * each other. No-op when the hosts already match. */
let dnrRefreshPromise: Promise<void> | null = null;
/** Most recent url asked for; consumed by the next queued run. */
let pendingDnrUrl: string | null = null;
export async function refreshAnkiOriginRules(ankiUrl?: string): Promise<void> {
  // Queue semantics: remember the LAST url asked for. When a run finishes,
  // if a newer url arrived while it was in flight we run once more with it
  // — otherwise the boot-time default (empty) would overwrite the custom
  // port the user configured, and the single-flight lock would swallow it.
  pendingDnrUrl = ankiUrl ?? pendingDnrUrl;
  if (dnrRefreshPromise) return dnrRefreshPromise;
  const run = async () => {
    do {
      const url = pendingDnrUrl ?? undefined;
      pendingDnrUrl = null;
      await applyDnrRules(url);
      // Release the lock HERE (same microtask as the drain check): a
      // caller arriving between the last apply and a later `finally`
      // would have been swallowed by the still-set promise.
      if (pendingDnrUrl === null) dnrRefreshPromise = null;
    } while (typeof pendingDnrUrl === 'string');
    dnrRefreshPromise = null;
  };
  dnrRefreshPromise = run();
  await dnrRefreshPromise;
}

async function applyDnrRules(ankiUrl?: string): Promise<void> {
  if (!chrome.declarativeNetRequest?.updateSessionRules) return;
  try {
    const raw = (ankiUrl ?? '').trim() || 'http://127.0.0.1:8765';
    // Loopback, checked on the SETTINGS path too, not just the message path.
    // A saved remote `ankiUrl` used to just raise a console warning what the
    // product intent is: AnkiConnect only exists on this machine (that is the
    // whole cross-origin story) if the manifest grants loopback hosts, and a
    // persistent remote host is AnkiMigration gone wrong. Falls back to the
    // default rule rather than pointing the rewrite at something unreachable.
    if (!isLoopbackAnkiUrl(raw)) {
      console.warn('[Kivara Lingo] stored Anki URL is not loopback; leaving the previous rule', { ankiUrl: raw });
      return;
    }
    // Parsed, not scraped: the previous version stripped the scheme by hand and
    // split on `/`, which let any character the user typed into the `urlFilter`
    // — see shared/anki-host.ts for why that is a matcher injection.
    const authority = parseAnkiAuthority(raw);
    if (!authority) {
      console.warn('[Kivara Lingo] Anki URL host rejected, keeping previous DNR rule', {
        ankiUrl: raw,
      });
      return;
    }
    const hosts = ankiHostVariants(authority);
    if (ankiDnrHosts && ankiDnrHosts.join('|') === hosts.join('|')) return;
    const rules = await ankiOriginRules(hosts);
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: Array.from({ length: 10 }, (_, i) => ANKI_DNR_RULE_ID + i),
      addRules: rules,
    });
    ankiDnrHosts = hosts;
  } catch (err) {
    console.warn('[Kivara Lingo] could not refresh AnkiConnect DNR rule', err);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void loadMapping().then(
    (m) => refreshAnkiOriginRules(m.ankiUrl),
    () => refreshAnkiOriginRules(),
  );
});
// First boot of the SW after a module reload — onStartup doesn't fire on
// unpacked extensions, so refresh here too, plus the alarm. CRITICAL: pass
// the SAVED url; refreshing with no argument would install the 8765 default
// on every wake-up and break a configured custom port (first addNote after
// idle → CORS).
void loadMapping().then((m) => refreshAnkiOriginRules(m.ankiUrl),
  () => refreshAnkiOriginRules(),
);
void chrome.alarms.create(RETRY_ALARM, { periodInMinutes: 1 }).catch(() => {});

// Dictionary-pack imports live under a staging id until COMMIT. Sweep any
// staging pack a torn import left behind; import steps await this pass (see
// dict-pack-store) so a cold start cannot race a fresh BEGIN.
void beginDictPackOrphanCleanup();

/**
 * A grant changes what the enrichment chain can reach, so every cached answer
 * is suspect the moment it arrives — in BOTH layers. Clearing only IndexedDB
 * left the hot layer answering with the pre-grant payload for the rest of the
 * service worker's life, which is the case a user actually hits: they grant,
 * hover the SAME word again, and see the SAME "held back" strip.
 *
 * Registered from TOP-LEVEL SYNCHRONOUS code on purpose. A service worker can
 * be killed at any await point, and this is the one listener whose only job is
 * to close a window that opens and closes within one instant — the gap between
 * `chrome.permissions.request()` resolving and the next hover. If registration
 * sinks behind an await (a controller module that awaits anything before
 * calling this, an async IIFE), that window is open and the CTA looks broken.
 * The gate's read side lives in `enrichment/permissions-gate.ts`; this call is
 * its only invalidation partner and belongs here, with the SW's own chrome
 * wiring.
 */
function registerPermissionInvalidation(): void {
  if (!chrome.permissions?.onAdded) return;
  chrome.permissions.onAdded.addListener(() => {
    clearMemEnrichmentCache();
    void clearEnrichmentCache().catch(() => {});
  });
}

registerPermissionInvalidation();

async function loadMapping(): Promise<AnkiMapping> {
  try {
    const raw = await chrome.storage.sync.get(STORE_KEY);
    const value = raw[STORE_KEY];
    if (typeof value !== 'string') return DEFAULT_ANKI_MAPPING;
    const parsed = JSON.parse(value);
    const mapping = parsed?.state?.ankiMapping ?? parsed?.ankiMapping;
    if (mapping && typeof mapping === 'object') {
      const merged: AnkiMapping = { ...DEFAULT_ANKI_MAPPING, ...mapping };
      // The apiKey lives in a local slot (see secret-store.ts); resolveSecret
      // decrypts it (with legacy blob fallback) and returns '' when
      // unreadable — never `enc:v1:` in a request to Anki.
      merged.apiKey = await resolveSecret('ankiMapping', 'apiKey', merged.apiKey);
      return normalizeAnkiMapping(merged);
    }
  } catch (err) {
    console.warn('[Kivara Lingo] could not read mapping', err);
  }
  return normalizeAnkiMapping(DEFAULT_ANKI_MAPPING);
}

async function loadCaptureSettings(): Promise<CaptureSettings> {
  try {
    const raw = await chrome.storage.sync.get(STORE_KEY);
    const value = raw[STORE_KEY];
    if (typeof value !== 'string') return DEFAULT_CAPTURE;
    const parsed = JSON.parse(value);
    const cap = parsed?.state?.capture ?? parsed?.capture;
    if (cap && typeof cap === 'object') {
      return { ...DEFAULT_CAPTURE, ...cap };
    }
  } catch {
    // ignore
  }
  return DEFAULT_CAPTURE;
}

async function loadCaptureBufferSec(): Promise<number> {
  const cap = await loadCaptureSettings();
  return Math.max(5, cap.bufferSize ?? DEFAULT_CAPTURE.bufferSize);
}


/**
 * The bridge's replies are JSON payloads; each message declares its response
 * type in the handler map (`OnMessageCallback<Req, Res>`), and this helper now
 * carries that type through instead of erasing it to `any`. The handler's
 * return value is checked against `Res` at the registration site, so a shape
 * mistake fails the build instead of shipping.
 */
function asJson<T>(value: T): T {
  return value;
}

onMessage('CREATE_CARD', async ({ data }) => {
  const raw = data as unknown as CreateCardRequest;
  const response = await handleCreateCard(raw, {
    loadMapping,
    loadCaptureSettings,
    refreshAnkiOriginRules,
    invalidateSavedWordsCache,
    createCardFromRequest,
    mirrorRequest: __E2E__
      ? async (request: CreateCardRequest) => {
          // E2E-ONLY mirror of the real message (the registry keeps the
          // sentence but not the cue fields). Compiled out in production.
          try {
            await chrome.storage.local.set({ 'kvl:e2e:last-create': request });
          } catch {
            /* the mirror must never break a save */
          }
        }
      : undefined,
  });
  if (response.ok) {
    dbg('[Kivara Lingo] note created:', response.noteId);
  } else {
    console.warn('[Kivara Lingo] note failed:', response.error);
  }
  return asJson(response);
});

/**
 * ANKI_DELETE_NOTE: Undo. Removes the registry row whether Anki still has the
 * note or not — a note deleted by hand is the same user goal — and drops the
 * word from the F5 interval cache so it flips back to «new/estimate» at once.
 */
onMessage('ANKI_DELETE_NOTE', async ({ data }) => {
  const request = data as { noteId?: number; origin?: 'undo'; cardId?: string };
  if (request?.noteId == null) return asJson({ ok: false, error: 'noteId missing' } satisfies AnkiDeleteNoteResponse);
  const mapping = await loadMapping();
  await refreshAnkiOriginRules(mapping.ankiUrl);
  const result = await undoDeleteNote(request.noteId, mapping, {
    origin: request.origin, cardId: request.cardId,
  });
  // The deck's word set changed (one note fewer): drop the ANKI_SAVED_WORDS
  // cache so the next refresh re-queries Anki instead of serving the stale
  // Set that still holds the undone word.
  if (result.ok) invalidateSavedWordsCache();
  return asJson(result);
});

/** ANKI_ADD_CONTEXT: "Add this scene" on a note that already exists. */
onMessage('ANKI_ADD_CONTEXT', async ({ data }) => {
  const request = data as unknown as AnkiAddContextRequest;
  const mapping = await loadMapping();
  const known = request.noteId != null ? await cardRegistry.findByNoteId(request.noteId) : undefined;
  const deck = (request.deck ?? '').trim()
    || known?.deck
    || (known ? mapping.decks?.[known.lang] : undefined)
    || mapping.deckName;
  const effective: AnkiMapping = { ...mapping, deckName: deck };
  await refreshAnkiOriginRules(mapping.ankiUrl);
  const result = await addContextToNote({ ...request, deck }, effective);
  return asJson(result satisfies AnkiAddContextResponse);
});

/** ANKI_BROWSE: "See in Anki" from the word card and the recent list. */
onMessage('ANKI_BROWSE', async ({ data }) => {
  const request = data as unknown as AnkiBrowseRequest;
  const mapping = await loadMapping();
  await refreshAnkiOriginRules(mapping.ankiUrl);
  const result = await browseNote(request ?? {}, mapping);
  return asJson(result satisfies AnkiBrowseResponse);
});

/**
 * ANKI_WORD_INTERVALS: word → maturity/seen sentinel SNAPSHOT read from the
 * deck (`findNotes` → batched `notesInfo` → `findCards` property/is predicates).
 * F5 owns the cache: `ok: true` replaces it, `ok: false` keeps it and marks it
 * stale.
 */
onMessage('ANKI_WORD_INTERVALS', async ({ data }) => {
  const request = data as unknown as AnkiWordIntervalsRequest;
  const mapping = await loadMapping();
  const deck = (request?.deck ?? '').trim() || mapping.decks?.[request?.lang] || mapping.deckName;
  await refreshAnkiOriginRules(mapping.ankiUrl);
  const result = await wordIntervals(deck, request?.fieldName ?? 'Front', { ...mapping, deckName: deck });
  return asJson(result satisfies AnkiWordIntervalsResponse);
});

onMessage('CARD_RETRY', async ({ data }) => {
  const request = data as unknown as CardRetryRequest;
  if (!request?.id) return asJson({ ok: false, error: 'id missing' } satisfies CardRetryResponse);
  const [mapping, capture] = await Promise.all([loadMapping(), loadCaptureSettings()]);
  await refreshAnkiOriginRules(mapping.ankiUrl);
  const result = await retryCard(request.id, mapping, capture);
  return asJson(result);
});

onMessage('CARD_RETRY_ALL', async () => {
  const [mapping, capture] = await Promise.all([loadMapping(), loadCaptureSettings()]);
  await refreshAnkiOriginRules(mapping.ankiUrl);
  const result = await retryAllCards(mapping, capture);
  return asJson(result satisfies CardRetryAllResponse);
});

onMessage('CARD_DISMISS', async ({ data }) => {
  const request = data as unknown as CardDismissRequest;
  if (!request?.id) return asJson({ ok: false } satisfies CardDismissResponse);
  const result = await dismissCard(request.id);
  return asJson(result);
});

/**
 * CARD_UPDATE_DETAILS: quick-edit of a recent card from the list (personal
 * note/sense and context sentence). The registry row decides whether the note
 * exists — a SAVED row passes its own `noteId` and patches the mapped Anki
 * fields in place; a pending row has none, so only the registry is patched and
 * the row keeps the edit. The row is always patched on success: it is the one
 * record the panel reads.
 */
onMessage('CARD_UPDATE_DETAILS', async ({ data }) => {
  const request = data as unknown as CardUpdateDetailsRequest;
  if (!request?.cardId) {
    return asJson({ ok: false, error: 'cardId missing' } satisfies CardUpdateDetailsResponse);
  }
  const card = await cardRegistry.get(request.cardId);
  if (!card) {
    return asJson({ ok: false, error: 'card not found' } satisfies CardUpdateDetailsResponse);
  }
  const note = (request.note ?? '').trim();
  const sentence = (request.sentence ?? '').trim();
  if (!sentence) {
    return asJson({ ok: false, error: 'sentence missing' } satisfies CardUpdateDetailsResponse);
  }
  const mapping = await loadMapping();
  await refreshAnkiOriginRules(mapping.ankiUrl);
  // The ROW's noteId wins, never the caller's: a pending row must not be able
  // to target a note the registry does not own.
  const result = await updateCardDetails(
    { cardId: card.id, noteId: card.noteId, note, sentence },
    mapping,
  );
  if (result.ok) {
    // Trimmed like the mock's `updateCardDetails`: an empty note clears the
    // field instead of storing whitespace.
    await cardRegistry.patch(card.id, { note: note || undefined, sentence });
  }
  return asJson(result);
});

/**
 * CARD_NOTE_FIELDS: the LIVE mapped fields of a saved card's note, for the
 * panel editor. The registry row is a snapshot — a note edited by hand in
 * Anki must open with what Anki holds, or the next save overwrites the hand
 * edit with the stale snapshot. Only a SAVED row answers (its own noteId,
 * never the caller's); anything else is `{ ok: false }` and the panel keeps
 * its snapshot baseline.
 */
onMessage('CARD_NOTE_FIELDS', async ({ data }) => {
  const request = data as unknown as CardNoteFieldsRequest;
  if (!request?.cardId) {
    return asJson({ ok: false, error: 'cardId missing' } satisfies CardNoteFieldsResponse);
  }
  const card = await cardRegistry.get(request.cardId);
  if (!card || card.status !== 'saved' || card.noteId == null) {
    return asJson({ ok: false, error: 'card not saved' } satisfies CardNoteFieldsResponse);
  }
  const mapping = await loadMapping();
  await refreshAnkiOriginRules(mapping.ankiUrl);
  const result = await cardNoteFields(card.noteId, mapping);
  return asJson(result satisfies CardNoteFieldsResponse);
});

/**
 * Store one captured JPEG and point the note's frame field at it. Shared by
 * the Alt+V recapture and the per-card recapture so both write identical
 * media/filename shapes.
 */
async function storeFrameOnNote(
  noteId: number,
  frame: string,
  fieldName: string,
  auth: { ankiUrl: string; apiKey?: string },
): Promise<void> {
  const base64 = frame.includes(',') ? frame.slice(frame.indexOf(',') + 1) : frame;
  const filename = `kivara-recapture-${Date.now()}.jpg`;
  await ankiConnect.storeMediaFile(filename, base64, auth.ankiUrl, auth.apiKey);
  // Anki renders pictures via `<img src="filename">` in the field HTML.
  await ankiConnect.updateNoteFields(
    noteId,
    { [fieldName]: `<img src="${filename}">` },
    auth.ankiUrl,
    auth.apiKey,
  );
}

/**
 * UPDATE_NOTE_FRAME: patches the frame field of an existing Anki note with a
 * freshly captured image. Used by the Alt+V hotkey when the auto-captured
 * frame was bad (mid-transition, fade, loading spinner).
 */
onMessage('UPDATE_NOTE_FRAME', async ({ data }) => {
  const request = data as unknown as UpdateNoteFrameRequest;
  // Normalize HERE as well (loadMapping already does): an empty fieldSources
  // on a fresh KivaraLingo install must resolve to `picture`, not {Front,Back}.
  const mapping = normalizeAnkiMapping(await loadMapping());
  let fieldName = request.fieldName ?? null;
  if (!fieldName) {
    const found = Object.entries(mapping.fieldSources ?? {}).find(
      ([, s]) => s === 'frame',
    );
    fieldName = found?.[0] ?? null;
  }
  if (!fieldName) {
    const out: UpdateNoteFrameResponse = {
      ok: false,
      error: t('sw.noFrameField'),
    };
    return asJson(out);
  }
  // OWNERSHIP: a recapture may only patch a note THIS installation saved and
  // that is still 'saved'. After Undo the registry row is gone — without this
  // guard the hotkey could write a frame onto a deleted/foreign note.
  const owner = await cardRegistry.findByNoteId(request.noteId);
  if (!owner || owner.status !== 'saved') {
    return asJson({ ok: false, error: t('cards.undoNotCreated') } satisfies UpdateNoteFrameResponse);
  }
  try {
    await storeFrameOnNote(request.noteId, request.frame, fieldName, mapping);
    const out: UpdateNoteFrameResponse = { ok: true };
    return asJson(out);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'desconocido';
    const out: UpdateNoteFrameResponse = { ok: false, error: reason };
    return asJson(out);
  }
});

/**
 * CARD_RECAPTURE_FRAME: the Recent cards editor's per-card re-capture.
 *
 * The content script owns the video and sends the frame; this handler resolves
 * everything through the CARD id, never `lastSavedNote`. A saved card patches
 * its own noteId; a queued/pending card rewrites the frame carried by its
 * retry payload so the later upload uses the new image.
 */
onMessage('CARD_RECAPTURE_FRAME', async ({ data }) => {
  const request = data as unknown as CardRecaptureFrameRequest;
  const card = await cardRegistry.get(request.cardId);
  if (!card) {
    return asJson({ ok: false, error: t('cards.undoNotCreated') } satisfies CardRecaptureFrameResponse);
  }
  const mapping = normalizeAnkiMapping(await loadMapping());

  if (card.status !== 'saved' || !card.noteId) {
    try {
      const db = getDB();
      const rows = await db.pending_notes.toArray();
      const row = rows.find((candidate) => candidate.request?.cardId === request.cardId);
      if (row?.id == null) {
        return asJson({ ok: false, error: t('recent.recaptureExpired') } satisfies CardRecaptureFrameResponse);
      }
      await db.pending_notes.update(row.id, {
        request: { ...row.request, frame: request.frame },
      });
      await cardRegistry.patch(request.cardId, {
        media: { frame: true, audio: !!card.media?.audio, word: card.media?.word },
      });
      return asJson({ ok: true, queued: true } satisfies CardRecaptureFrameResponse);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'desconocido';
      return asJson({ ok: false, error: reason } satisfies CardRecaptureFrameResponse);
    }
  }

  const fieldName = Object.entries(mapping.fieldSources ?? {}).find(
    ([, source]) => source === 'frame',
  )?.[0] ?? null;
  if (!fieldName) {
    return asJson({ ok: false, error: t('sw.noFrameField') } satisfies CardRecaptureFrameResponse);
  }
  try {
    await storeFrameOnNote(card.noteId, request.frame, fieldName, mapping);
    await cardRegistry.patch(request.cardId, {
      media: { frame: true, audio: !!card.media?.audio, word: card.media?.word },
    });
    return asJson({ ok: true } satisfies CardRecaptureFrameResponse);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'desconocido';
    return asJson({ ok: false, error: reason } satisfies CardRecaptureFrameResponse);
  }
});

/**
 * Resolve the URL + API key for an AnkiConnect request. Callers can
 * override either by passing them explicitly in the message payload
 * (popup / CardsTab "Probar" button); when omitted we read the saved
 * mapping from chrome.storage.sync so background-triggered actions
 * (CREATE_CARD, retry alarm) honour the user's saved settings.
 *
 * A payload `url` is confined to THIS MACHINE. AnkiConnect's entire cross-origin
 * story is `Origin: http://localhost` (the one thing the DNR rule manufactures),
 * so a message that could name any host would let a page ask the extension to
 * carry that origin to an endpoint of the page's choosing — and the extension's
 * DNR entry would be rewritten to make it succeed. Loopback is also the only
 * thing the manifest's host permissions cover, so nothing else is reachable
 * anyway. Rejection is LOUD (the button shows it) rather than a silent fallback
 * to settings, because a user who typed a remote Anki deserves to know it is
 * not supported rather than have their input quietly ignored.
 */
async function resolveAnkiAuth(
  data: unknown,
): Promise<{ url?: string; apiKey?: string; error?: string }> {
  const payload = (data as { url?: string; apiKey?: string } | undefined) ?? {};
  if (payload.url && !isLoopbackAnkiUrl(payload.url)) {
    return { error: t('anki.mustBeLocal') };
  }
  if (payload.url || payload.apiKey != null) {
    return { url: payload.url, apiKey: payload.apiKey };
  }
  const mapping = await loadMapping();
  return { url: mapping.ankiUrl, apiKey: mapping.apiKey };
}

onMessage('ANKI_PING', async ({ data }) => {
  const auth = await resolveAnkiAuth(data);
  // A rejected auth is LOUD, not a fallback to the saved URL: a user who typed
  // a remote Anki must be told it is unsupported rather than have their input
  // silently ignored in favour of whatever settings hold.
  if (auth.error) return asJson({ ok: false, error: auth.error });
  const { url, apiKey } = auth;
  // E2E-ONLY canned answer (parity screenshots, wizard walks): a URL carrying
  // the marker is answered without any network. Production compiles the
  // branch out and dist-artifacts forbids the marker inside dist/.
  if (__E2E__ && url?.includes('kivara-e2e-anki')) {
    return asJson({ ok: true, version: 241119 });
  }
  // Sync the rules BEFORE pinging: the ping itself is an http request that
  // needs the Origin rewrite on a custom port. Awaited for the same reason
  // as CREATE_CARD.
  if (url) await refreshAnkiOriginRules(url);
  const result = await ankiConnect.ping(url, apiKey);
  const out: AnkiPingResponse = result.ok
    ? { ok: true, version: result.version }
    : { ok: false, error: result.error, code: result.code };
  return asJson(out);
});

onMessage('ANKI_DECKS', async ({ data }) => {
  const auth = await resolveAnkiAuth(data);
  // A rejected auth is LOUD, not a fallback to the saved URL: a user who typed
  // a remote Anki must be told it is unsupported rather than have their input
  // silently ignored in favour of whatever settings hold.
  if (auth.error) return asJson({ ok: false, error: auth.error });
  const { url, apiKey } = auth;
  if (url) await refreshAnkiOriginRules(url);
  try {
    const [decks, models] = await Promise.all([
      ankiConnect.deckNames(url, apiKey),
      ankiConnect.modelNames(url, apiKey),
    ]);
    const out: AnkiListsResponse = { decks, models };
    return asJson(out);
  } catch (err) {
    console.warn('[Kivara Lingo] ANKI_DECKS failed', err);
    return asJson({ decks: [], models: [] } satisfies AnkiListsResponse);
  }
});

onMessage('ANKI_MODELS', async ({ data }) => {
  // SW responds to this, but no content script sends `ANKI_MODELS` today —
  // audit #18 flagged "handler with no sender" (the same list is already
  // returned inside ANKI_DECKS). Left wired (the Protocol map and the
  // handler both existed before #18) and marked so a future PR does not
  // wonder how to trigger it. If a caller ships, this case activates.
  const auth = await resolveAnkiAuth(data);
  // A rejected auth is LOUD, not a fallback to the saved URL: a user who typed
  // a remote Anki must be told it is unsupported rather than have their input
  // silently ignored in favour of whatever settings hold.
  if (auth.error) return asJson({ ok: false, error: auth.error });
  const { url, apiKey } = auth;
  try {
    const models = await ankiConnect.modelNames(url, apiKey);
    return asJson({ decks: [], models } satisfies AnkiListsResponse);
  } catch (err) {
    console.warn('[Kivara Lingo] ANKI_MODELS failed', err);
    return asJson({ decks: [], models: [] } satisfies AnkiListsResponse);
  }
});

onMessage('ANKI_FIELDS', async ({ data }) => {
  const auth = await resolveAnkiAuth(data);
  // A rejected auth is LOUD, not a fallback to the saved URL: a user who typed
  // a remote Anki must be told it is unsupported rather than have their input
  // silently ignored in favour of whatever settings hold.
  if (auth.error) return asJson({ ok: false, error: auth.error });
  const { url, apiKey } = auth;
  const modelName = (data as { modelName?: string } | undefined)?.modelName;
  if (!modelName) return asJson({ fields: [] } satisfies AnkiFieldsResponse);
  try {
    const fields = await ankiConnect.modelFieldNames(modelName, url, apiKey);
    const out: AnkiFieldsResponse = { fields };
    return asJson(out);
  } catch (err) {
    console.warn('[Kivara Lingo] ANKI_FIELDS failed', err);
    return asJson({
      fields: [],
      ok: false,
      error: err instanceof Error ? err.message : 'ANKI_FIELDS failed',
    } satisfies AnkiFieldsResponse);
  }
});

onMessage('ANKI_CREATE_DECK', async ({ data }) => {
  // Same "no current caller" note as ANKI_MODELS (audit #18): exists on
  // the Protocol map and here, but nothing in the app sends
  // `ANKI_CREATE_DECK` today. Left wired intentionally.
  const auth = await resolveAnkiAuth(data);
  // A rejected auth is LOUD, not a fallback to the saved URL: a user who typed
  // a remote Anki must be told it is unsupported rather than have their input
  // silently ignored in favour of whatever settings hold.
  if (auth.error) return asJson({ ok: false, error: auth.error });
  const { url, apiKey } = auth;
  const deckName = (data as { deckName?: string } | undefined)?.deckName;
  if (!deckName) return asJson({ ok: false, error: 'deckName missing' });
  try {
    await ankiConnect.createDeck(deckName, url, apiKey);
    return asJson({ ok: true });
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'failed';
    return asJson({ ok: false, error: reason });
  }
});

onMessage('ANKI_ENSURE_MODEL', async ({ data }) => {
  // The MappingStep's "install KivaraLingo" mode and the save-path rescue
  // both land here. Idempotent by construction (see ensureKivaraModel): an
  // existing model costs one modelNames() read and nothing else.
  const auth = await resolveAnkiAuth(data);
  if (auth.error) return asJson({ ok: false, error: auth.error });
  const { url, apiKey } = auth;
  const frontStyle = (data as { frontStyle?: 'word' | 'word-sentence' } | undefined)?.frontStyle;
  const res = await ensureKivaraModel(url, apiKey, frontStyle);
  // The installed model's canonical field list is the one the wizard automaps
  // and the save paths resolve against — never a second hardcoded copy.
  return asJson({ ...res, fields: [...KIVARA_MODEL_FIELDS] });
});

/**
 * Fetch words the user already has in their configured deck. Used by the
 * content script to mark tokens as "saved" (green highlight) from the first
 * frame, without requiring the user to hover each word first.
 *
 * Cached in the SW (module-level, keyed deck+field, 60 s TTL) because the
 * content-side useRef cache died on every SPA remount and re-pulled 5000
 * notes per navigation. Invalidated on every successful CREATE_CARD so a
 * freshly saved word lights up without waiting for the TTL.
 */
const savedWordsCache = new Map<string, { words: string[]; at: number }>();
const SAVED_WORDS_TTL_MS = 60_000;
export function invalidateSavedWordsCache(deckName?: string): void {
  if (!deckName) { savedWordsCache.clear(); return; }
  const needle = JSON.stringify(deckName);
  for (const key of Array.from(savedWordsCache.keys())) {
    // key = ["<url>","<deck>","<field>"] (JSON) — match any url/field for
    // this deck regardless of '|' or quotes inside the name.
    if (key.includes(needle)) savedWordsCache.delete(key);
  }
}
onMessage('ANKI_SAVED_WORDS', async ({ data }) => {
  const auth = await resolveAnkiAuth(data);
  // A rejected auth is LOUD, not a fallback to the saved URL: a user who typed
  // a remote Anki must be told it is unsupported rather than have their input
  // silently ignored in favour of whatever settings hold.
  if (auth.error) return asJson({ ok: false, error: auth.error });
  const { url, apiKey } = auth;
  const deckName = (data as { deckName?: string } | undefined)?.deckName;
  const fieldName = (data as { fieldName?: string } | undefined)?.fieldName || 'Front';
  if (!deckName) return asJson({ words: [] as string[] });
  // JSON key: deck names may contain "|" — prefix invalidation breaks on
  // plain concatenation. URL joins the key so two Anki profiles never
  // share a cache entry.
  const cacheKey = JSON.stringify([url ?? "", deckName, fieldName]);
  const cached = savedWordsCache.get(cacheKey) as { words: string[]; at: number } | undefined;
  if (cached && Date.now() - cached.at < SAVED_WORDS_TTL_MS) {
    return asJson({ words: cached.words });
  }
  try {
    const noteIds = await ankiConnect.findNotes(`deck:"${escapeAnkiSearchTerm(deckName)}"`, url, apiKey);
    if (!noteIds.length) return asJson({ words: [] as string[] });
    // Limit to last 5000 notes to avoid huge IPC payloads.
    const subset = noteIds.slice(-5000);
    const infos = await ankiConnect.notesInfo(subset, url, apiKey);
    const words = infos
      .map((n) => {
        // New notes carry kivara::lemma::<key>: use it as the identity key so
        // "running" and "run" resolve to the same saved word. Older notes
        // without the tag fall back to the (lowercased) surface field.
        // ONE canonical key per note — hyphen/space variants resolve at
        // LOOKUP time (isInAnki), never inflate the saved-words list.
        const lemmaKey = lemmaFromTags(n.tags);
        if (lemmaKey) return lemmaKey;
        const field = n.fields[fieldName] ?? Object.values(n.fields)[0];
        const text = htmlToPlain(field?.value ?? '');
        return text.toLowerCase().trim();
      })
      .filter(Boolean);
    savedWordsCache.set(cacheKey, { words, at: Date.now() });
    return asJson({ words });
  } catch (err) {
    console.warn('[Kivara Lingo] ANKI_SAVED_WORDS failed', err);
    return asJson({ words: [] as string[] });
  }
});

/**
 * Audio capture handlers, as plain functions.
 *
 * `onMessage` (webext-bridge) is the production path. The E2E bridge
 * (`__E2E__`, see the block at the bottom of this file) re-routes the SAME
 * three functions so a test never exercises a second implementation — only a
 * second door. Keep that property: any new audio message goes here first,
 * and the bridge block only forwards.
 *
 * Each returns the raw response object; `onMessage` wraps it via `asJson`,
 * the bridge sends it as-is.
 */

/** Mirrors the return of `startAudioCapture` (audio-capture-manager.ts). */
type StartCaptureResponse = { ok: boolean; mimeType?: string; error?: string };

export async function startAudioCaptureHandler(data: unknown): Promise<StartCaptureResponse> {
  let tabId = (data as { tabId?: number } | undefined)?.tabId;
  // E2E-only: the synthetic stream lives in the offscreen document itself
  // (see `openStream`), so the tab-capture hop is skipped entirely rather
  // than attempted against activeTab a headless run cannot hold. Production
  // never takes this branch — `__E2E__` compiles it out.
  if (__E2E__ && (data as { synthetic?: boolean } | undefined)?.synthetic === true) {
    const bufferSec = await loadCaptureBufferSec();
    const pcmPath = (data as { pcmPath?: 'audio-worklet' | 'script-processor' }).pcmPath;
    const result = await startAudioCapture(tabId ?? 0, bufferSec, 'kivara-e2e-synthetic', pcmPath);
    if (result.ok) void ensureOffscreenKeepalive();
    return result;
  }
  if (tabId == null) {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      tabId = tab?.id;
    } catch {
      // ignore
    }
  }
  if (tabId == null) {
    return { ok: false, error: t('sw.noActiveTab') };
  }
  const bufferSec = await loadCaptureBufferSec();
  const result = await startAudioCapture(tabId, bufferSec);
  // Start the keepalive ping so Chrome doesn't close the offscreen document.
  if (result.ok) void ensureOffscreenKeepalive();
  return result;
}

export async function stopAudioCaptureHandler(): Promise<{ ok: boolean }> {
  await stopAudioCapture();
  await chrome.alarms.clear(OFFSCREEN_KEEPALIVE_ALARM);
  return { ok: true };
}

export async function extractAudioClipHandler(data: unknown): Promise<AudioClipResponse> {
  const req = (data as { startMs: number; endMs: number; format?: 'mp3' | 'wav' | 'webm'; useVad?: boolean }) ?? {};
  const { startMs, endMs } = req;
  if (typeof startMs !== 'number' || typeof endMs !== 'number') {
    return { ok: false, error: 'startMs/endMs required' };
  }
  const capture = await loadCaptureSettings();
  const result = await extractAudioClip(startMs, endMs, {
    // Honour the caller's format preference; default to 'mp3' for Anki.
    format: req.format ?? 'mp3',
    // An explicit `useVad` always wins (the extract path answers from the same
    // rule); when it is absent the user's saved end-of-line setting decides.
    // otherwise fall back to the capture setting, which is 'vad' by default.
    useVad: req.useVad ?? capture.endDetect === 'vad',
    preRollMs: capture.preRoll,
    postRollMs: capture.postRoll,
  });
  return result;
}

onMessage('START_AUDIO_CAPTURE', async ({ data }) => asJson(await startAudioCaptureHandler(data)));

onMessage('STOP_AUDIO_CAPTURE', async () => asJson(await stopAudioCaptureHandler()));

onMessage('AUDIO_CAPTURE_STATUS', async () => {
  const status: AudioCaptureStatus = await getAudioCaptureStatus();
  return asJson(status);
});

onMessage('EXTRACT_AUDIO_CLIP', async ({ data }) => asJson(await extractAudioClipHandler(data)));

/** EXTRACT_CUE_CLIP: a SAVED cue window (video time) → wall-clock buffer slice. */
onMessage('EXTRACT_CUE_CLIP', async ({ data }) => {
  const req = (data as {
    cueStartMs?: number; cueEndMs?: number; videoTimeAtSave?: number; requestedAt?: number;
  }) ?? {};
  if (typeof req.cueStartMs !== 'number' || typeof req.cueEndMs !== 'number'
    || typeof req.videoTimeAtSave !== 'number') {
    return asJson({ ok: false, error: 'cueStartMs/cueEndMs/videoTimeAtSave required' } satisfies AudioClipResponse);
  }
  const capture = await loadCaptureSettings();
  return asJson(await extractCueClip(
    {
      cueStartMs: req.cueStartMs,
      cueEndMs: req.cueEndMs,
      videoTimeAtSave: req.videoTimeAtSave,
      requestedAt: req.requestedAt,
    },
    {
      extractAudioClip,
      preRollMs: capture.preRoll,
      postRollMs: capture.postRoll,
      useVad: capture.endDetect === 'vad',
    },
  ) as AudioClipResponse);
});

onMessage('TRANSLATE', async ({ data }) => {
  const request = data as unknown as TranslateRequest;
  const response: TranslateResponse = await translateText(request);
  return asJson(response);
});

/**
 * Subtítulos de un addon libre para plataformas que no traen pista propia.
 *
 * mapple.fun (y sitios así) dicen «No hay subtítulos disponibles»: la app no
 * tendría texto que enseñar. Estos addons públicos de Stremio sí lo tienen, sin
 * clave ni cuenta, y devuelven las dos líneas que pide el dueño — el idioma que
 * aprende y el nativo (español: Latino primero).
 */
onMessage('EXTERNAL_SUBTITLES', async ({ data }) => {
  const request = data as unknown as ExternalSubtitlesRequest;
  const response: ExternalSubtitlesResponse = await getExternalSubtitles(request);
  return asJson(response);
});

onMessage('TTS_SPEAK', async ({ data }) => {
  const { text, lang } = (data as TtsSpeakRequest) ?? { text: '', lang: 'en' };
  const response: TtsResponse = await speak(text, lang);
  return asJson(response);
});

onMessage('AI_ENRICH', async ({ data }) => {
  const request = data as unknown as AiEnrichRequest;
  const response: AiEnrichResponse = await enrichWithAi(request);
  return asJson(response);
});

/**
 * "Explain sentence" (F7). Cached in Dexie v7 `explain_cache` for
 * `ai.cacheTtlDays`; unreadable answers come back as an error and are not
 * stored, so the next press retries.
 */
onMessage('AI_EXPLAIN_SENTENCE', async ({ data }) => {
  const request = data as unknown as AiExplainRequest;
  const response: AiExplainResponse = await explainSentence(request);
  return asJson(response);
});

/**
 * R4B — subtitle AI lookahead window. Strictly validated + cached in
 * `subtitle_ai_cache`; failures degrade silently on the content side.
 */
onMessage('SUBTITLE_AI_ANALYZE_WINDOW', async ({ data }) => {
  const request = data as unknown as SubtitleAiWindowRequest;
  const response = await analyzeSubtitleWindow(request);
  return asJson(response);
});

/** R4B — one-call AI suggestions for the end-of-session harvest card. */
onMessage('AI_HARVEST_SUGGEST', async ({ data }) => {
  const request = data as unknown as AiHarvestRequest;
  const response = await suggestHarvestWords(request);
  return asJson(response);
});

/**
 * Per-source latency + last error from the enrichment fan-out (F2). Memory
 * only: a worker restart empties the map and the UI reads that as "not
 * tested yet".
 */
onMessage('ENRICH_SOURCE_HEALTH', async () => asJson(getEnrichmentSourceHealth()));

/**
 * Per-source "Retry" (the VIP tab's row action). Probes ONE source through
 * the real enrich path so the observation the row shows is the kind the
 * daily fan-out records, then answers the fresh snapshot for that source.
 */
onMessage('ENRICH_SOURCE_TEST', async ({ data }) => {
  const id = String((data as { source?: string })?.source ?? '');
  try {
    const vip = await getVipSettings();
    const targetLang = (await loadTranslateTargetLang()) || 'es';
    const health = await probeEnrichmentSource(id, {
      // The enrichment chain is the English→native corpus; the probe uses the
      // same direction a real card build would.
      sourceLang: 'en',
      targetLang,
      vip,
    });
    return asJson({ ok: true, source: id, health });
  } catch (err) {
    return asJson({
      ok: false,
      source: id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

/**
 * Three-wave token resolution for the popover. Performs the local dictionary
 * lookup synchronously, falls back to the remote translator when needed, and
 * (if requested) calls the AI provider. The waves are returned as an array so
 * the consumer can render them progressively without needing port-based
 * streaming — in practice the popover already has a 200 ms-ish dictionary
 * spinner so this single round-trip is acceptable.
 */
/**
 * Deep link into Settings.
 *
 * The popover's "held back" strip is the entry point when a word resolves with
 * dictionary sources held back for missing host access: nothing else on that
 * card can fix it, and a grant can only be raised from a user gesture in the
 * options page. A content script cannot open that page directly (options/ is
 * not web-accessible), so the popover asks here.
 *
 * The section lands in `chrome.storage.session` — it survives the page load and
 * disappears when the profile does, unlike `local`.
 */
onMessage(
  'OPEN_SETTINGS',
  async ({ data }) => {
    const section = String((data as { section?: string })?.section ?? '');
    if (section) {
      await chrome.storage.session.set({ [OPEN_SETTINGS_SECTION_KEY]: section }).catch(() => {});
    }
    try {
      await chrome.tabs.create({
        url: `${chrome.runtime.getURL('src/options/index.html')}${
          section ? `#${section}` : ''
        }`,
      });
    } catch (err) {
      console.warn('[Kivara Lingo] could not open settings', err);
    }
    return { ok: true };
  },
);

// Legacy one-shot path (kept for callers that don't use the streaming port).
// Reuses the SAME phased resolver as the stream so quality never diverges — it
// just collects every emit into a waves[] array and maps the stream phases back
// onto the legacy wave shape.
// Light local-only resolution: Yomitan packs + bundled dictionary, no
// remote chain — the save-time gloss must never wait on the network.
onMessage('RESOLVE_WORD_LOCAL', async ({ data }) => {
  const req = data as { token?: string; sourceLang?: string };
  const { entry } = await resolveLocalEntry(
    String(req?.token ?? ''),
    String(req?.sourceLang ?? 'en'),
    { augmentIpa: false },
  );
  return asJson({ ok: true, entry } satisfies ResolveWordLocalResponse);
});

onMessage('RESOLVE_WORD', async ({ data }) => {
  const req = data as unknown as ResolveWordRequest;
  const waves: ResolveWordWave[] = [];
  let lastEntry: DictionaryEntry | null = null;
  // Declared BEFORE the resolver runs, not after: the `done` callback below
  // mutates it (`response.needsAccess = …`) while the stream is still in
  // flight, and a `const` declared afterwards would either land in the TDZ
  // (a ReferenceError the moment the first emitted phase reached the
  // callback) or read as already-serialized once the handler returned.
  // Declaring it first is what makes the held-back sources actually reach
  // the popover through the fallback path.
  const response: ResolveWordResponse = { ok: true, waves };
  await resolveWordStreaming(
    {
      token: req.token ?? '',
      sentence: req.sentence ?? '',
      sourceLang: req.sourceLang || 'en',
      includeAi: !!req.includeAi,
      nativeHint: req.nativeHint,
      nativeHintKind: req.nativeHintKind,
      target: req.target,
      decision: req.decision,
      aiHint: req.aiHint,
      purpose: req.purpose ?? 'popover',
    },
    (msg: ResolveWordStreamMsg) => {
      switch (msg.phase) {
        case 'local':
          lastEntry = msg.entry;
          waves.push({ stage: 'local', entry: msg.entry });
          break;
        case 'translation':
          lastEntry = msg.entry ?? lastEntry;
          // Keep the local wave's entry in sync so the consumer sees the
          // merged entry on the single 'local' wave.
          {
            const lw = waves.find((w) => w.stage === 'local');
            if (lw && lw.stage === 'local') lw.entry = lastEntry;
          }
          waves.push({
            stage: 'remote',
            translation: msg.entry?.translation ?? '',
            provider: msg.provider,
            cached: msg.cached,
          });
          break;
        case 'enrichment':
          lastEntry = msg.entry ?? lastEntry;
          {
            const lw = waves.find((w) => w.stage === 'local');
            if (lw && lw.stage === 'local') lw.entry = lastEntry;
          }
          break;
        case 'ai':
          waves.push({ stage: 'ai', data: msg.data });
          break;
        case 'error':
          if (msg.scope === 'ai') {
            waves.push({ stage: 'error', scope: 'ai', message: msg.message });
          } else {
            waves.push({ stage: 'error', scope: 'remote', message: msg.message });
          }
          break;
        case 'done':
          // The phased resolver reports which sources were skipped for lack of
          // access at the end; the legacy shape carries it on the response.
          if (msg.needsAccess && msg.needsAccess.length > 0) {
            const found = response.needsAccess ?? [];
            for (const entry of msg.needsAccess) {
              if (!found.some((f) => f.source === entry.source)) found.push(entry);
            }
            response.needsAccess = found;
          }
          break;
      }
    },
  );
  return asJson(response);
});

installResolveWordPort(resolveWordStreaming);

async function broadcastToActive(message: { type: string; [k: string]: unknown }) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) await chrome.tabs.sendMessage(tab.id, message);
  } catch {
    // ignore: no content script on this tab
  }
}

/**
 * Tell every tab that the set of installed Yomitan packs (or the
 * `enabled` flag of one of them) just changed, so they re-pull their
 * in-memory headword cache and the tokenizer reflects the new
 * coverage without a page reload.
 */
async function broadcastDictPacksChanged() {
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.all(
      tabs.map(async (tab) => {
        if (tab.id == null) return;
        try {
          await chrome.tabs.sendMessage(tab.id, { type: 'DICT_PACKS_CHANGED' });
        } catch {
          // No content script on this tab — fine.
        }
      }),
    );
  } catch {
    // chrome.tabs.query can throw if the SW is being torn down. Non-fatal.
  }
}

// Chrome listeners discard their return value, so an async listener leaks an
// unobserved promise — multi-step bodies run in a voided async IIFE instead
// (same shape as the tabs.onRemoved listener below).
chrome.commands.onCommand.addListener((command: string) => {
  dbg('[Kivara Lingo] command:', command);
  void broadcastToActive({ type: 'RUN_COMMAND', command });
});

// First-run onboarding: open the onboarding page when the user first installs.
chrome.runtime.onInstalled.addListener((details) => {
  void (async () => {
    dbg('[Kivara Lingo] installed / updated', details.reason);
    if (details.reason === 'install') {
      try {
        await chrome.tabs.create({
          url: chrome.runtime.getURL('src/onboarding/index.html'),
        });
      } catch (err) {
        console.warn('[Kivara Lingo] could not open onboarding', err);
      }
    }
    // Set up periodic retry of any queued AnkiConnect notes.
    await chrome.alarms.create(RETRY_ALARM, { periodInMinutes: 1 });
  })();
});

// Re-create the alarm on every SW wake-up — alarms persist across SW restarts
// but `onInstalled` only fires once. Single onStartup listener (the boot
// block near the top of this file only installs DNR rules + one-shot
// refresh; the alarm lives HERE so the ordering is obvious in one place).
// NOTE: do not add a second chrome.runtime.onStartup listener elsewhere in
// this file — the DNR refresh races itself across listeners.
chrome.runtime.onStartup.addListener(() => {
  void (async () => {
    await chrome.alarms.create(RETRY_ALARM, { periodInMinutes: 1 });
    // Refresh the Origin-rewrite rules for the user's saved Anki URL at
    // every wake-up (custom port / remote host), not just on CREATE_CARD.
    try {
      const mapping = await loadMapping();
      await refreshAnkiOriginRules(mapping.ankiUrl);
    } catch {
      // ignore — CREATE_CARD refreshes again on demand
    }
  })();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    const status = await getAudioCaptureStatus();
    if (status.active && status.tabId === tabId) {
      await stopAudioCapture();
      await chrome.alarms.clear(OFFSCREEN_KEEPALIVE_ALARM);
    }
  })();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  void (async () => {
    if (alarm.name === OFFSCREEN_KEEPALIVE_ALARM) {
      // Ping the offscreen document to reset Chrome's 30 s inactivity timer.
      // If the document is gone (user killed it, unexpected GC), restart capture.
      try {
        const status = await getAudioCaptureStatus();
        if (!status.active) {
          await chrome.alarms.clear(OFFSCREEN_KEEPALIVE_ALARM);
          return;
        }
        await chrome.runtime.sendMessage({ type: 'OFFSCREEN_STATUS' });
      } catch {
        // The offscreen document is gone, so the stale-state bug bites here:
        // `activeTabId` and the stored session still say "capturing", the UI
        // stays in its recording state and the next card saves a frame with
        // no audio. Clear the alarm AND tear the capture state down.
        await chrome.alarms.clear(OFFSCREEN_KEEPALIVE_ALARM);
        await stopAudioCapture().catch(() => {});
      }
      return;
    }
    if (alarm.name !== RETRY_ALARM) return;
    try {
      const [mapping, capture] = await Promise.all([loadMapping(), loadCaptureSettings()]);
      const { retried, succeeded } = await retryPendingNotes(mapping, capture);
      if (retried > 0) {
        dbg('[Kivara Lingo] retry pending notes', { retried, succeeded });
      }
    } catch (err) {
      console.warn('[Kivara Lingo] retry alarm failed', err);
    }
  })();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'TOGGLE_PANEL_FROM_POPUP') {
    void broadcastToActive({ type: 'TOGGLE_PANEL' });
    sendResponse({ ok: true });
    return true;
  }
  // Content script asks for the LIVE manifest command bindings.
  // `chrome.commands` does not exist in content-script context, so the
  // in-page shortcut guard proxies through here — otherwise it would
  // silently fall back to hardcoded defaults and double-fire a combo the
  // user remapped in chrome://extensions.
  if (message?.type === 'GET_COMMANDS') {
    try {
      const api = chrome.commands as unknown as {
        getAll?: (cb: (cmds: Array<{ name?: string; shortcut?: string }>) => void) => void;
      };
      if (typeof api.getAll !== 'function') {
        sendResponse({ ok: false, commands: [] });
        return true;
      }
      api.getAll((cmds) => {
        sendResponse({ ok: true, commands: Array.isArray(cmds) ? cmds : [] });
      });
    } catch {
      sendResponse({ ok: false, commands: [] });
    }
    return true;
  }
  // Content script requests opening a URL in a new tab (Definir / Buscar
  // buttons). Using chrome.tabs.create ensures it opens a real new tab
  // instead of navigating within the YouTube/HBO SPA, which would kill
  // the video playback. Allowlist: only http(s) — never javascript:, file:,
  // data: or chrome: URLs from a compromised/companion page message.
  if (message?.type === 'OPEN_URL' && typeof message.url === 'string') {
    if (!/^https?:\/\//i.test(message.url)) {
      sendResponse({ ok: false, error: t('sw.openUrlHttpOnly') });
      return true;
    }
    void chrome.tabs.create({ url: message.url });
    sendResponse({ ok: true });
    return true;
  }
  if (message?.type === 'OPEN_ONBOARDING') {
    try {
      void Promise.resolve(chrome.tabs.create({ url: chrome.runtime.getURL('src/onboarding/index.html') }))
        .then(() => sendResponse({ ok: true }), (err) => sendResponse({ ok: false, error: (err as Error).message }));
    } catch (err) {
      sendResponse({ ok: false, error: (err as Error).message });
    }
    return true;
  }
  // Content script requests the list of installed dict packs. The content
  // script can't access the extension's IndexedDB directly (it sees the
  // site's DB), so we proxy through the SW which has the right origin.
  if (message?.type === 'LIST_DICT_PACKS') {
    void (async () => {
      try {
        const packs = await listYomitanPacks();
        sendResponse({ ok: true, packs });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message, packs: [] });
      }
    })();
    return true;
  }
  // Cache management — the side-panel asks for per-bucket stats and can
  // request a wipe. Proxied through the SW because the panel and content
  // script can't see the extension-origin IndexedDB directly.
  if (message?.type === 'GET_CACHE_STATS') {
    void (async () => {
      try {
        const stats = await getCacheStats();
        sendResponse({ ok: true, stats });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }
  if (message?.type === 'CLEAR_CACHE') {
    void (async () => {
      try {
        const which = typeof message.which === 'string' ? message.which : 'all';
        const removed = await clearCaches(which);
        sendResponse({ ok: true, removed });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }
  if (message?.type === 'DELETE_DICT_PACK' && typeof message.id === 'string') {
    void (async () => {
      try {
        await deleteYomitanPack(message.id);
        sendResponse({ ok: true });
        void broadcastDictPacksChanged();
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }
  if (message?.type === 'SET_PACK_ENABLED' && typeof message.id === 'string') {
    void (async () => {
      try {
        await setPackEnabled(message.id, !!message.enabled);
        sendResponse({ ok: true });
        void broadcastDictPacksChanged();
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }
  // Local-file import hand-off (issue #32). The settings panel is rendered
  // inside the content script, where IndexedDB is the streaming SITE's
  // database — a pack written there was readable by the site and invisible to
  // this worker. The panel now parses the file and sends the rows; the write
  // happens here, against the extension's own origin.
  //
  // The three steps are stateless on purpose (an MV3 worker can be torn down
  // between messages): BEGIN clears the previous install, TERMS appends a
  // batch, COMMIT publishes the pack row. The sender is a content script, so
  // every field is validated before it reaches the database.
  if (message?.type === DICT_PACK_IMPORT_BEGIN) {
    const pack = sanitizePackRow(message.pack);
    if (!pack) {
      sendResponse({ ok: false, error: 'Invalid pack metadata' });
      return true;
    }
    void (async () => {
      try {
        await beginDictPackImport(pack);
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }
  if (message?.type === DICT_PACK_IMPORT_TERMS && typeof message.packId === 'string') {
    const packId: string = message.packId;
    if (!isDictPackId(packId)) {
      sendResponse({ ok: false, error: 'Invalid pack id' });
      return true;
    }
    void (async () => {
      try {
        const added = await appendDictPackTerms(packId, message.terms);
        sendResponse({ ok: true, added });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }
  if (message?.type === DICT_PACK_IMPORT_COMMIT) {
    const pack = sanitizePackRow(message.pack);
    if (!pack) {
      sendResponse({ ok: false, error: 'Invalid pack metadata' });
      return true;
    }
    void (async () => {
      try {
        const termsImported = await commitDictPackImport(pack);
        sendResponse({ ok: true, termsImported });
        void broadcastDictPacksChanged();
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }
  if (message?.type === DICT_PACK_IMPORT_ABORT && typeof message.packId === 'string') {
    const packId: string = message.packId;
    if (!isDictPackId(packId)) {
      sendResponse({ ok: false, error: 'Invalid pack id' });
      return true;
    }
    void (async () => {
      try {
        await abortDictPackImport(packId);
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }
  // Coverage widget (issue #32, same class as the import above): the panel
  // lives in the content script, so `pack_stats` reads and writes issued from
  // there hit the SITE's database. These four messages keep the table on the
  // extension's origin; `shared/telemetry` still owns the implementation.
  if (message?.type === GET_PACK_STATS) {
    void (async () => {
      try {
        sendResponse({ ok: true, rows: await readPackStats() });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }
  if (message?.type === RESET_PACK_STATS) {
    void (async () => {
      try {
        await resetCoverage();
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }
  if (message?.type === IMPORT_PACK_STATS) {
    // The snapshot is user-supplied JSON that crossed a content-script
    // boundary: importCoverage runs it through parseSnapshot (version, rows
    // array, every row's types and ranges) and throws on the first problem.
    const mode = message.mode === 'replace' ? 'replace' : 'merge';
    const raw: unknown = message.raw;
    void (async () => {
      try {
        if (!raw || typeof raw !== 'object') {
          sendResponse({ ok: false, error: t('telem.invalidNotObject') });
          return;
        }
        const result = await importCoverage(raw, mode);
        sendResponse({ ok: true, ...result });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }
  if (message?.type === EXPORT_PACK_STATS) {
    const source =
      typeof message.source === 'string' ? message.source.trim().slice(0, 80) : undefined;
    void (async () => {
      try {
        sendResponse({ ok: true, snapshot: await exportCoverage(source) });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }
  // Content script asks for the full set of headwords known to the
  // user's enabled packs. Used by the tokenizer so words like `excuse`,
  // `pee`, `pants`, `seventh`, `grade` — which exist in the Wiktionary
  // packs but NOT the bundled `en.json` — get classified as `known`
  // instead of `unknown` (and therefore dressed with a real popover
  // instead of a "SIN DICC." badge).
  if (message?.type === 'GET_YOMITAN_HEADWORDS') {
    const lang = typeof message.lang === 'string' ? message.lang : 'en';
    void (async () => {
      try {
        const headwords = await getYomitanHeadwords(lang);
        sendResponse({ ok: true, headwords });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message, headwords: [] });
      }
    })();
    return true;
  }
  // Fan out a DICT_PACKS_CHANGED to every tab so their tokenizers re-pull.
  // The local-file import no longer needs this (DICT_PACK_IMPORT_COMMIT
  // broadcasts on its own); it stays as the explicit refresh for any other
  // caller that changes packs out of band.
  if (message?.type === 'DICT_PACKS_CHANGED_NOTIFY') {
    void broadcastDictPacksChanged();
    sendResponse({ ok: true });
    return true;
  }
  // REMOVED: FETCH_PACK_URL (deleted 2026-10-08). It downloaded the whole
  // pack into an ArrayBuffer and replied with Array.from(Uint8Array) — a
  // 2× memory blowup that OOM-killed the renderer on the 127 MB EN→EN
  // pack — and no caller used it anymore (DictPacksSection + onboarding
  // both go through INSTALL_DICT_PACK_FROM_URL with streaming import).
  // UI requests downloading + installing a dictionary pack end-to-end in
  // the SW. The previous flow shipped the bytes back to the side-panel
  // page, which then called `unzipSync` — that crashed the renderer for
  // packs whose decompressed size exceeded ~500 MB (the EN→EN Wiktionary
  // pack is the obvious one). Doing the download AND the streaming
  // import here keeps the heavy memory work off the renderer entirely
  // and lets us report progress back via tab broadcast.
  //
  // Deliberate limits, all three:
  //  • WHO may ask — the download entry point is UI-only (side panel and
  //    options page) and, crucially, the manifest declares no
  //    `externally_connectable`, so no web page can open a port to this
  //    worker at all. The `sender.id` check below is defence in depth, not
  //    the boundary: a page-side content script that posts a message is
  //    what it actually filters, and it CAN reach the SW.
  //  • WHERE we may go — public HTTPS only. The SW's host_permissions reach
  //    far beyond any page, so an ungated download is a port scanner pointed
  //    at the user's own machine and LAN.
  //  • HOW LONG — a HEADER deadline (the response must arrive) plus an
  //    INACTIVITY deadline on the body, both enforced against the ACTUAL
  //    stream. A single total timeout (the original 120 s) sized the download
  //    as "127 MB in two minutes", i.e. an 8.5 Mbit/s floor, so the EN→EN
  //    pack failed on any ordinary connection. Only a stall is fatal now.
  //  • HOW MUCH — the byte cap above, against the actual stream and not just
  //    the declared length.
  const DICT_PACK_HEADER_TIMEOUT_MS = 30_000;
  const DICT_PACK_IDLE_TIMEOUT_MS = 30_000;
  const DICT_PACK_MAX_BYTES = 512 * 1024 * 1024;
  if (message?.type === 'INSTALL_DICT_PACK_FROM_URL' && typeof message.url === 'string') {
    void (async () => {
      const url: string = message.url;
      const tabId = _sender.tab?.id;
      const reportProgress = (info: Record<string, unknown>) => {
        const payload = {
          type: 'DICT_PACK_PROGRESS',
          url,
          ...info,
        };
        if (tabId !== undefined && !_sender.url?.startsWith('chrome-extension://')) {
          void chrome.tabs.sendMessage(tabId, payload).catch(() => {
            // sender tab gone — fine, the install still completes.
          });
        } else if (typeof chrome.runtime.sendMessage === 'function') {
          // Onboarding/options are extension pages even when Chrome fills
          // _sender.tab: tabs.sendMessage would target content scripts, so
          // runtime.sendMessage reaches their onMessage listeners.
          try {
            void Promise.resolve(chrome.runtime.sendMessage(payload)).catch(() => {
              // page closed — the install still completes.
            });
          } catch {
            // Test/runtime stub without messaging — best-effort progress.
          }
        }
      };
      try {
        // WHO may ask and WHERE we may go — see validateDictPackInstallRequest.
        const reject = validateDictPackInstallRequest({
          senderId: _sender.id,
          runtimeId: chrome.runtime.id,
          url,
        });
        // Cancellable: the panel can abandon an install, and a pack that is
        // taking longer than the timeout still needs a deadline.
        const abort = new AbortController();
        const downloadSignal = abort.signal;
        const downloadTimer = setTimeout(
          () => abort.abort(),
          DICT_PACK_HEADER_TIMEOUT_MS,
        );
        const stopDownloadTimer = () => clearTimeout(downloadTimer);
        if (reject) {
          reportProgress({ stage: 'error', error: reject });
          sendResponse({ ok: false, error: reject });
          stopDownloadTimer();
          return;
        }
        reportProgress({ stage: 'downloading', received: 0, total: 0 });
        // Streaming download with progress so the side-panel can render
        // a real ratio while the bytes come in. Redirects are FOLLOWED (an
        // opaque 'manual' response cannot be read at all — see net-guard) and
        // the DESTINATION is validated once they have resolved, so a 302 that
        // lands on loopback/LAN is refused before any byte is read.
        //
        // `stopDownloadTimer` belongs inside `finishDownload` AND around the
        // fetch: the deadline must die the moment the last byte is in, and an
        // armed timer that fires after a finished install aborts a controller
        // nobody is listening to — and, in the reject case, arms a second
        // deadline that keeps the SW alive for a minute for nothing.
        // `res` is assigned ONLY by a successful `fetchGuarded`. The old
        // placeholder — `new Response(null, { status: 0 })` — is not a valid
        // Response at all: Chromium rejects any status outside [200, 599], so
        // the constructor threw and the install died before a single byte was
        // read (measured on Chrome 158 against the real pack CDN). A fetch that
        // fails now answers with its own message instead.
        let res: Response;
        let downloadDone: () => void = () => {};
        try {
          const guarded = await fetchGuarded(url, {
            headerTimeoutMs: DICT_PACK_HEADER_TIMEOUT_MS,
            idleTimeoutMs: DICT_PACK_IDLE_TIMEOUT_MS,
            signal: downloadSignal,
          });
          res = guarded.response;
          downloadDone = guarded.done;
        } catch (err) {
          const message = t('dictpack.downloadFailed', { reason: (err as Error)?.message ?? '' });
          reportProgress({ stage: 'error', error: message });
          sendResponse({ ok: false, error: message });
          return;
        } finally {
          // The deadline has done its job the moment the response resolves:
          // the stream itself is bounded by `downloadGuarded`'s own aborters.
          stopDownloadTimer();
        }
        const finishDownload = () => {
          stopDownloadTimer();
          try {
            downloadDone();
          } catch {
            /* already disarmed */
          }
        };
        try {
          const totalHeader = res.headers.get('content-length');
          const total = totalHeader ? parseInt(totalHeader, 10) || 0 : 0;
          if (total > DICT_PACK_MAX_BYTES) {
            finishDownload();
            const packTooBig = t('dictpack.packTooLarge', { total, max: DICT_PACK_MAX_BYTES });
            reportProgress({ stage: 'error', error: packTooBig });
            sendResponse({ ok: false, error: packTooBig });
            return;
          }
          const reader = res.body?.getReader();
          if (!reader) {
            // Fallback for environments without ReadableStream — single-shot.
            const buf = await res.arrayBuffer();
            if (buf.byteLength > DICT_PACK_MAX_BYTES) {
              reportProgress({ stage: 'error', error: t('dictpack.packTooLargeShort') });
              sendResponse({ ok: false, error: t('dictpack.packTooLargeShort') });
              return;
            }
            reportProgress({ stage: 'downloading', received: buf.byteLength, total: buf.byteLength });
            const result = await importYomitanPackStreaming(
              new Uint8Array(buf),
              (p) => reportProgress(p),
            );
            if (result.ok) void broadcastDictPacksChanged();
            sendResponse(result);
            return;
          }
          const chunks: Uint8Array[] = [];
          let received = 0;

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) {
              // Second bound: a server that omits or lies about
              // Content-Length still stops here instead of streaming until
              // the service worker is killed.
              received += value.length;
              if (received > DICT_PACK_MAX_BYTES) {
                await reader.cancel().catch(() => {});
                finishDownload();
                reportProgress({ stage: 'error', error: t('dictpack.packTooLargeShort') });
                sendResponse({ ok: false, error: t('dictpack.packTooLargeShort') });
                return;
              }
              chunks.push(value);
              reportProgress({ stage: 'downloading', received, total });
            }
          }
          // Concatenate. A single up-front allocation plus `set` calls keeps
          // the peak at `size + one chunk`; the previous shape held every
          // chunk AND a full `merged` copy at the same time, which for the
          // 127 MB EN→EN pack peaked near a gigabyte and killed the worker
          // on modest machines.
          const merged = new Uint8Array(received);
          {
            let off = 0;
            for (let i = 0; i < chunks.length; i += 1) {
              merged.set(chunks[i], off);
              off += chunks[i].length;
              chunks[i] = new Uint8Array(0); // release each copy as we go
            }
          }
          chunks.length = 0;
          reportProgress({
            stage: 'unzipping',
            received,
            total: total || received,
            filesDone: 0,
            filesTotal: 0,
            termsParsed: 0,
          });

          const result = await importYomitanPackStreaming(merged, (p) =>
            reportProgress(p),
          );
          if (result.ok) void broadcastDictPacksChanged();
          sendResponse(result);
        } finally {
          finishDownload();
        }
      } catch (err) {
        const errorMessage = (err as Error).message ?? String(err);
        reportProgress({ stage: 'error', error: errorMessage });
        sendResponse({ ok: false, error: errorMessage });
      }
    })();
    return true;
  }
  return false;
});
/**
 * E2E bridge. Compiled ONLY into a `KIVARA_E2E=1` build (see vite.config.ts
 * and the dist guard test), so a production worker has no reference to it.
 *
 * The product speaks webext-bridge, which a Playwright page cannot drive:
 * the bare module specifier does not resolve inside a page and the CSP
 * refuses it. This is the second door — the SAME three handler functions the
 * production path uses (above), reached from a page that only exists in the
 * e2e build. Nothing here is a re-implementation: it forwards, it does not
 * compute.
 *
 * Reachability is the gate: only a sender inside this extension
 * (`sender.id === location.host === chrome.runtime.id`, which is what the
 * e2e page is) can open this door. There is no `externally_connectable`
 * entry, so an outside page has no path to these handlers at all.
 */
if (__E2E__) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;
    if (sender.id !== chrome.runtime.id) return false;
    const type = (message as { type?: string }).type;
    if (!type || !type.startsWith('KIVARA_E2E_')) return false;

    const respond = (fn: Promise<unknown>) => {
      void fn.then(
        (result) => sendResponse(result as object),
        (err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
      );
      return true;
    };

    switch (type) {
      case 'KIVARA_E2E_START_AUDIO_CAPTURE':
        return respond(startAudioCaptureHandler((message as { data?: unknown }).data));
      case 'KIVARA_E2E_STOP_AUDIO_CAPTURE':
        return respond(Promise.resolve(stopAudioCaptureHandler()));
      case 'KIVARA_E2E_AUDIO_CAPTURE_STATUS':
        // With the pcm path, so the parity test can assert on the route it
        // forced rather than the one it requested.
        return respond(Promise.resolve(getAudioCaptureStatusWithPath() as Promise<unknown>));
      case 'KIVARA_E2E_EXTRACT_AUDIO_CLIP':        return respond(extractAudioClipHandler((message as { data?: unknown }).data));
      case 'KIVARA_E2E_SEED_HEALTH':
        // Canned observations for the parity screenshots: real rows, real
        // fix lines, no network.
        seedEnrichmentSourceHealth(
          ((message as { data?: { map?: Record<string, unknown> } }).data?.map ?? {}) as Parameters<typeof seedEnrichmentSourceHealth>[0],
        );
        return respond(Promise.resolve({ ok: true }));
      default:
        return false;
    }
  });
}
