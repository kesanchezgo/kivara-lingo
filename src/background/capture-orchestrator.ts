/// <reference types="chrome" />

import type {
  AiEnrichment,
  AnkiMapping,
  CaptureSettings,
  CreateCardRequest,
  CreateCardResponse,
  CreateCardKind,
  FieldSource,
} from '../shared/types';
import { DEFAULT_CAPTURE } from '../shared/store';
import { ankiConnect, dataUrlToBase64, AnkiConnectError, type AnkiNoteInfo } from './anki-connect';
import { ensureKivaraModel } from './anki-model';
import { KIVARA_MODEL_NAME, normalizeAnkiMapping } from '../shared/anki-model';
import { buildExactNoteQuery, buildIdentityNoteQuery } from '../shared/anki-search';
import { isClozeModelName } from '../shared/anki-field-detect';
import { lemmaTag, senseTag, classifySense, isPhraseLevelSave, normalizeContextGloss } from '../shared/word-identity';
import { htmlToPlain } from '../shared/anki-text';
import { buildClozeHtml, buildTargetHighlightHtml } from '../shared/cloze';
import type { TokenSpan } from '../shared/types';
import {
  buildCardTags,
  cardSourceFromMedia,
  markFailed,
  markQueued,
  markSaved,
  newRecentCard,
  registryRowFromRequest,
} from '../shared/cards';
import { cardRegistry } from './card-registry';
import { classifyCardError } from '../shared/card-errors';
import { originLabel } from '../shared/study/cardTags';
import { translateText, translateToken } from './translate';
import { extractAudioClip, getAudioCaptureStatus } from './audio-capture-manager';
import { getDB, type PendingNoteRow } from '../shared/db';
import { enrichWithAi, getAiSettings, getResolvedNativeLang } from './ai-enrich';
import { generateTtsAudio } from './tts';
import { getMissingPhonetic } from './phonetic-augment';
import { runEnrichment } from './enrichment/orchestrator';
import { neededBucketsForRequest, shouldUseWebImageFallback } from './enrichment/needed-buckets';
import { aiConfigured } from '../shared/ai-configured';
import { formatFrequencyBand, formatRankBand, pickFrequencyWinner } from '../shared/frequency';
import { frequency, hasFrequencyList } from '../shared/study/frequency';
import { getVipSettings, loadTranslateTargetLang } from './vip-settings';
import { computeCueWindow, shouldFallbackToTts, waitForCueTailMs } from './cue-window';
import { fetchMediaWithLimits, mediaExtFor } from '../shared/net-guard';
import { t } from '../shared/i18n/sw';

/** Outbound media downloads come from scraped pages, so they are bounded:
 * a hung CDN must not hold the card open, and a giant body must not be
 * pulled into the worker's memory. See shared/net-guard.ts. */
const IMAGE_DOWNLOAD_TIMEOUT_MS = 10_000;
const AUDIO_DOWNLOAD_TIMEOUT_MS = 12_000;

interface ResolveContext {
  request: CreateCardRequest;
  mapping: AnkiMapping;
  translation: string;
  bilingual: string;
  monolingual: string;
  phonetic: string;
  examples: string[];
  /** Native-language translation of the full sentence (dual subtitle). */
  sentenceTranslation: string;
  ai: AiEnrichment | null;
  /** R4B: validated AI lookahead lexical hint carried by the request. */
  aiGloss?: string;
  aiSenseNote?: string;
  aiCategory?: string;
  /* Multi-source enrichment fields surfaced as standalone Anki sources. */
  synonyms: string[];
  antonyms: string[];
  collocations: string[];
  frequency: string;
  etymology: string;
  mnemonic: string;
  imageUrl: string;
  videoLink: string;
  /** Word-level audio URLs offered by the enrichment chain, best first
   *  (Forvo / Cambridge / Oxford / Wikimedia / Google TTS fallback). The
   *  orchestrator downloads them IN ORDER and attaches the first one that
   *  really resolves, so one dead host (a 404 from the free-dictionary API
   *  was live-verified) no longer leaves the field empty. */
  wordAudioUrls: string[];
}

function safeFilename(base: string, ext: string): string {
  const slug =
    base
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'kivara';
  return `kivara_${slug}_${Date.now()}.${ext}`;
}

function extForMime(mime: string): string {
  if (/wav|wave/.test(mime)) return 'wav';
  if (/mp3|mpeg/.test(mime)) return 'mp3';
  if (/ogg/.test(mime)) return 'ogg';
  if (/mp4|m4a|aac/.test(mime)) return 'm4a';
  return 'webm';
}

/**
 * Download the first candidate that answers and store it in Anki's media
 * folder, then run `body(filename)` so the caller can attach it.
 *
 * Handles the two things real media feeds do:
 *  • hand out `http://` thumbnails — the fetch gate refuses cleartext, so the
 *    https form of the same URL is tried first and the original last;
 *  • 404 / block one candidate — the NEXT candidate is tried, instead of the
 *    whole field failing (that regression is what the net-guard introduced).
 *
 * Returns the stored filename, or null when every candidate failed.
 */
async function attachMedia(
  mapping: AnkiMapping,
  candidates: Array<string | undefined | null>,
  kind: 'image' | 'audio',
  baseName: string,
  body: (filename: string) => void,
): Promise<string | null> {
  const maxBytes = kind === 'image' ? 8 * 1024 * 1024 : 16 * 1024 * 1024;
  const timeoutMs = kind === 'image' ? IMAGE_DOWNLOAD_TIMEOUT_MS : AUDIO_DOWNLOAD_TIMEOUT_MS;
  const fallbackExt = kind === 'image' ? 'jpg' : 'mp3';

  for (const candidate of candidates) {
    if (!candidate) continue;
    const variants = /^http:\/\//i.test(candidate)
      ? [candidate.replace(/^http:\/\//i, 'https://'), candidate]
      : [candidate];
    for (const url of variants) {
      try {
        const { bytes, contentType } = await fetchMediaWithLimits(url, { timeoutMs, maxBytes });
        const filename = safeFilename(baseName, mediaExtFor(contentType, url, fallbackExt));
        await ankiConnect.storeMediaFile(
          filename,
          arrayBufferToBase64(bytes.buffer as ArrayBuffer),
          mapping.ankiUrl,
          mapping.apiKey,
        );
        body(filename);
        return filename;
      } catch {
        // Try the next variant / candidate; the caller only learns the
        // failure once every option is exhausted.
      }
    }
  }
  return null;
}

function usable(value?: string | null): string {
  const text = value?.trim() ?? '';
  if (!text || /^[-–—]+$/.test(text)) return '';
  return text;
}

/**
 * Anki renders field values as HTML and its reviewer executes them, so every
 * piece of text bound for a field — subtitles, web-scraped definitions,
 * model output, user input — is escaped here. Untrusted text therefore shows
 * up literally instead of running.
 *
 * Intentional markup (`<br>`, `<img src="…">`, `[sound:…]`) is added AFTER
 * escaping, from names Kivara generates itself (`safeFilename` /
 * `storeMediaFile`), never as part of escaped text. Keep it that way: an
 * escaped field plus our own tags is the only safe combination.
 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Trim to a usable value and escape it for an Anki field. */
function escField(value?: string | null): string {
  return escapeHtml(usable(value));
}

/** Escape text destined for an HTML/quoted attribute. */
function escAttr(value: string): string {
  return escapeHtml(value).replace(/`/g, '&#96;');
}

/** BCP-47 language of a request; `lang` is the v2 spelling, `language` legacy. */
function requestLang(request: CreateCardRequest): string {
  return (request.lang ?? request.language ?? 'en').trim() || 'en';
}

/** A multi-word token is an expression; an explicit `kind` always wins. */
function requestKind(request: CreateCardRequest): CreateCardKind {
  if (request.kind) return request.kind;
  return /\s/.test(request.token.trim()) ? 'expression' : 'word';
}

/**
 * Cloze field. Uses the caller's text when present, otherwise wraps the first
 * occurrence of the token inside the escaped sentence — markup is ours, all
 * text is escaped first. On a real Cloze model the wrap is Anki deletion
 * syntax `{{c1::…}}`; anywhere else `cloze` is just highlighting, so `<b>`
 * stays. Shared implementation in `shared/cloze.ts` (benchmarkable).
 */
function targetClozeSpans(request: CreateCardRequest): TokenSpan[] | undefined {
  const t = request.target;
  if (!t) return undefined;
  // Un target de otra oración no cae silenciosamente en la primera
  // aparición: spans vacíos → buildClozeHtml devuelve la oración sin resaltar.
  if (t.sentence !== undefined && t.sentence !== request.sentence) return [];
  if (t.spans && t.spans.length > 0) return t.spans;
  return [{ start: t.startOffset, end: t.endOffset }];
}

function clozeHtml(request: CreateCardRequest, modelName?: string): string {
  return buildClozeHtml({
    token: request.token,
    sentence: request.sentence,
    surface: request.surface,
    ...(request.target ? { spans: targetClozeSpans(request) ?? [] } : {}),
    cloze: request.cloze,
    clozeSyntax: isClozeModelName(modelName),
  });
}


/** Dedupe key for one bilingual gloss row. Folds case and accents, drops every
 * parenthetical label — the POS tag of a bundle gloss ("(verbo) correr") and
 * the English disambiguator of a dictionary gloss ("banco (dinero)") — and
 * collapses whitespace. Two rows that only differ in their annotation are the
 * same target-language meaning, so the card must list it once.
 * Live-verified 2026-12-17: `correr · (verbo) correr` and a replayed joined
 * list both reached the Anki field. */
function glossDedupeKey(text: string): string {
  return usable(text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Separators a joined gloss list uses (`"llamada · anillo, llamar"`). */
const GLOSS_SEPARATOR = /\s*·\s*|\s*;\s*|\s*,\s*/;

function isLexicalGloss(value?: string | null): boolean {
  const text = usable(value);
  if (!text) return false;
  if (/[.!?¿¡]/.test(text)) return false;
  if (text.length > 64) return false;
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length > 5) return false;
  // Reject translated examples or subtitle-like clauses. A bilingual gloss
  // should be a compact lexical value such as "dar", "ofrecer" or
  // "dar a". Sentences from Reverso/SpanishDict examples belong in examples,
  // never in the card's main bilingual definition.
  if (/\b(cuando|porque|aunque|mientras|entonces|taxista|casamos|regal[oó]|dije|guardara)\b/i.test(text)) {
    return false;
  }
  return true;
}

function withSound(existing: string | undefined, filename: string): string {
  const sound = `[sound:${filename}]`;
  const current = existing?.trim() ?? '';
  if (!current) return sound;
  if (current.includes(sound)) return current;
  return `${current}<br>${sound}`;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Encode an ArrayBuffer to base64 (no `data:` prefix). */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  // Chunk the toString to avoid `RangeError: Maximum call stack size`
  // on large MP3s (~> 1 MB).
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }

  // `btoa` is a global in every context this runs in (service worker, page).
  const encode = (globalThis as { btoa?: (data: string) => string }).btoa;
  if (typeof encode !== 'function') throw new Error('btoa unavailable');
  return encode(binary);
}

function resolveField(field: string, source: FieldSource, ctx: ResolveContext): string {
  switch (source) {
    case 'selection':
      return escField(ctx.request.token);
    case 'cue':
      // R4B: the sentence field carries the exact target occurrence wrapped in
      // <b class="kvl-target">…</b> (escaped text first, spans validated).
      return buildTargetHighlightHtml({
        token: ctx.request.token,
        sentence: ctx.request.sentence,
        surface: ctx.request.surface,
        ...(ctx.request.target ? { spans: targetClozeSpans(ctx.request) ?? [] } : {}),
      });
    case 'context': {
      // Surrounding lines as the content script captured them: previous /
      // saved / next, joined the same way `examples` joins entries. Blank or
      // dash-only neighbours are dropped instead of leaving an empty line.
      const { prev, next } = ctx.request.contextLines ?? {};
      return [prev, ctx.request.sentence, next]
        .map((line) => escField(line))
        .filter(Boolean)
        .join('<br>');
    }
    case 'cloze':
      return clozeHtml(ctx.request, ctx.mapping?.modelName);
    case 'source': {
      const origin = originLabel(cardSourceFromMedia(ctx.request.media));
      return escField(origin);
    }
    case 'phonetic':
      return escField(ctx.phonetic);
    case 'translation':
    case 'translate':
      // In the default KivaraLingo model, `translation` is rendered below
      // the full subtitle sentence, so it must be the native-language
      // translation of that sentence. It intentionally does NOT fall back to
      // the word translation, otherwise the card shows values like
      // "cualquier cosa" under "Does anybody want anything else?".
      return escField(ctx.sentenceTranslation);
    case 'bilingual':
      // Word/phrase-level bilingual definition shown near the top of the
      // card. This falls back to the short translation only when the richer
      // bilingual bucket is absent.
      return escField(ctx.bilingual) || escField(ctx.translation);
    case 'monolingual':
      return escField(ctx.monolingual);
    case 'examples':
      return ctx.examples.map(escapeHtml).join('<br>');
    case 'dictionary': {
      // Legacy / deprecated catch-all kept for backward compatibility with
      // mappings persisted before phonetic/bilingual/monolingual got their
      // own explicit FieldSource. We sniff the destination field's name to
      // pick the most reasonable bucket.
      const f = field.toLowerCase();
      if (/phon|ipa|pronun/.test(f)) return escField(ctx.phonetic);
      if (/mono|definition|definición/.test(f)) return escField(ctx.monolingual);
      if (/example|ejemplo|sample/.test(f)) return ctx.examples.map(escapeHtml).join('<br>');
      if (/bilingual|biling/.test(f)) return escField(ctx.bilingual) || escField(ctx.translation);
      if (/translation|traduccion|traducción/.test(f)) return escField(ctx.sentenceTranslation);
      return escField(ctx.bilingual) || escField(ctx.translation) || escField(ctx.sentenceTranslation);
    }
    case 'ai-definition':
      return escField(ctx.ai?.contextualDefinition);
    case 'ai-synonyms':
      return (ctx.ai?.synonyms ?? []).map(escapeHtml).join(', ');
    case 'ai-collocations':
      return (ctx.ai?.collocations ?? []).map(escapeHtml).join(', ');
    case 'ai-nuance': {
      const ai = ctx.ai;
      const main = usable(ai?.nuancedTranslation)
        || usable(ctx.aiGloss)
        || usable(ai?.contextualDefinition)
        || usable(ctx.aiSenseNote);
      if (!main) return '';
      const meta = [
        ai?.register && ai.register !== 'neutral' ? ai.register : '',
        ai?.provider ? `IA · ${ai.provider}` : (ctx.aiCategory ? `IA · ${ctx.aiCategory}` : ''),
      ].filter(Boolean).join(' · ');
      return escField([main, meta].filter(Boolean).join(' — '));
    }
    case 'ai-register':
      return escField(ctx.ai?.register);
    case 'synonyms':
      return ctx.synonyms.map(escapeHtml).join(', ');
    case 'antonyms':
      return ctx.antonyms.map(escapeHtml).join(', ');
    case 'collocations':
      return ctx.collocations.map(escapeHtml).join(', ');
    case 'frequency':
      return escField(ctx.frequency);
    case 'etymology':
      return escField(ctx.etymology);
    case 'mnemonic':
      return escField(ctx.mnemonic);
    case 'image':
      // The wrapper below downloads the URL and attaches it via
      // storeMediaFile + <img> field reference. We leave the field text
      // empty so the binary attachment is the only content for this field.
      // (When the download fails the warning surfaces and the field
      // stays empty — a legible failure mode.)
      return '';
    case 'video-link':
      return usable(ctx.videoLink) ? `<a href="${escAttr(ctx.videoLink!)}">YouGlish</a>` : '';
    case 'word-audio':
      // Audio-only field. The card already renders the headword elsewhere;
      // returning the token here makes Anki display "know ▶" instead of just
      // the pronunciation button.
      return '';
    case 'tts':
      // Legacy text-to-speech alias keeps the old text fallback behavior for
      // mappings created before dedicated `sentence-audio` / `word-audio`.
      return escField(ctx.request.sentence);
    case 'manual':
    case 'frame':
    case 'tabCapture':
    case 'sentence-audio':
      // Media fields start empty; the orchestrator stores media and writes
      // explicit [sound:...] markup after the field map is resolved.
      return '';
    default:
      return '';
  }
}

async function resolveAudio(
  request: CreateCardRequest,
  capture: CaptureSettings,
  /** Pre-resolved clip carried by a pending retry row — the ring buffer
   * no longer holds the cue, so reuse the first attempt's audio verbatim. */
  carriedAudio?: { dataUrl: string; mime: string } | null,
): Promise<{ dataUrl: string; mime: string } | null> {
  // Prefer the explicit audio attached by the caller (e.g. content script
  // already extracted via VAD).
  if (request.audio) {
    const mime = /data:([^;]+)/.exec(request.audio)?.[1] ?? 'audio/webm';
    return { dataUrl: request.audio, mime };
  }
  // Retry path: the pending row stored the first attempt's resolved clip.
  if (carriedAudio) return carriedAudio;

  // Otherwise, ask the offscreen recorder for a slice covering the cue range.
  const status = await getAudioCaptureStatus();
  if (!status.active) return null;
  if (request.cueStart == null || request.cueEnd == null) return null;

  // The cue times are video-time (ms) — i.e. offsets on the media timeline.
  // The offscreen recorder tags chunks with wall-clock `Date.now()`. To slice
  // the correct window we translate video-time → wall-clock using the video's
  // currentTime captured at the moment the user hit save. The relationship is:
  //   wallClock(videoTime) = Date.now() - (videoTimeAtSave - videoTime) * 1
  // because video plays at 1× real-time (assuming no seek between cue and save).
  // An explicit create riding a SAVED scene pins requestedAt to the save
  // instant — the buffer is sliced at the SAVED cue window. The offscreen
  // rejects windows outside the buffer, degrading to TTS.
  const requestedAt = request.anchorWallClock ?? Date.now();
  const videoNowAtRequest = request.videoTimeAtSave ?? request.cueEnd;
  const preRoll = Math.max(0, capture.preRoll ?? DEFAULT_CAPTURE.preRoll);
  const postRoll = Math.max(0, capture.postRoll ?? DEFAULT_CAPTURE.postRoll);

  // Pure video-time -> wall-clock mapping (see `cue-window.ts`). Identical on
  // every platform because each adapter feeds the same three numbers.
  const { start, end, cueEndInFuture } = computeCueWindow({
    cueStart: request.cueStart,
    cueEnd: request.cueEnd,
    videoTimeAtSave: videoNowAtRequest,
    requestedAt,
    preRollMs: preRoll,
    postRollMs: postRoll,
  });

  // If the user saves while the subtitle is still being spoken, the rolling
  // recorder does not yet contain the end of the cue. Hover/save often pauses
  // the video before the subtitle finishes; in that state the missing tail
  // cannot enter the buffer, so return null and let the caller attach sentence
  // TTS instead of a broken live clip.
  if (shouldFallbackToTts(cueEndInFuture, request.videoPausedAtSave ?? false)) {
    return null;
  }
  // Otherwise wait just long enough for the cue end + post-roll to arrive.
  const waitMs = waitForCueTailMs(cueEndInFuture, postRoll);
  if (waitMs > 0) {
    await wait(waitMs);
  }

  // VAD-on-extract trims the WebM/Opus chunk down to actual speech and
  // re-encodes as 16 kHz mono WAV — Anki plays it, file size is small and
  // the same PCM is what the clip carries to Anki.
  const useVad = capture.endDetect === 'vad';
  const clip = await extractAudioClip(start, end, {
    // MP3 keeps Anki's media folder and AnkiWeb sync small (~10× smaller
    // than WAV PCM) and is playable by every Anki client. The offscreen
    // processor encodes MP3 and falls back to WAV by itself when lamejs
    // cannot load, so the request does not need to know.
    format: 'mp3',
    useVad,
    preRollMs: preRoll,
    postRollMs: postRoll,
  });
  if (!clip.ok || !clip.dataUrl) return null;
  return { dataUrl: clip.dataUrl, mime: clip.mimeType || 'audio/mpeg' };
}

/**
 * Retry idempotency: has this exact card already landed?
 *
 * Two checks, in order, BOTH run before any media is uploaded (a retry
 * that finds the note must not leave orphaned files in Anki):
 *  1. Local saved_notes ledger (token+language+sentence+deck) — cheap,
 *     but only records SUCCESSES, so a timeout-after-create misses it.
 *  2. Live findNotes with the shared exact query (deck + note type +
 *     quoted field:value) — catches the note the server created even
 *     though our response timed out. A ledger row is written so the
 *     next retry skips the network too.
 *
 * Returns {ok:true, noteId} when the card already exists, null when we
 * must create it. Never throws: a failed check falls through to addNote.
 */
/** Normalize a note field for identity comparison: Anki stores HTML
 * (`<b>`, `<br>`, `&nbsp;`) so a raw string compare would never match the
 * plain cue the content script sent. Strip tags/entities, collapse
 * whitespace, case-fold. */
function normalizeFieldForCompare(raw: string): string {
  return htmlToPlain(raw).toLowerCase();
}

/**
 * FIRST-save duplicate guard: the same word, in the same deck (already
 * language-specific via `mapping.decks[lang]`), case-insensitive. Unlike the
 * retry path this deliberately does NOT require the cue to match — saving
 * the same word twice in different sessions / with different casing must
 * yield ONE note. The local ledger can't catch a second browser session, so
 * this asks Anki live. Any failure is non-blocking: proceed to addNote.
 */
async function findExistingByWord(
  request: CreateCardRequest,
  mapping: AnkiMapping,
  deck: string,
  /** When set, only notes carrying this sense tag may be reused. */
  requireSenseTag?: string,
  /** Phrase-level saves never claim the lemma identity — skip the backfill. */
  skipBackfill?: boolean,
): Promise<CreateCardResponse | null> {
  try {
    const wordField = Object.entries(mapping.fieldSources ?? {}).find(
      ([, s]) => s === 'selection',
    )?.[0] ?? 'Front';
    // PHRASE-LEVEL saves own their note: the identity key (a WORD lemma) is
    // ignored even when a legacy caller still sends it — dedup falls to the
    // exact selection-field clause below.
    const key = request.phraseLevel === true
      ? request.token.trim().toLowerCase()
      : (request.identityKey ?? '').trim().toLowerCase()
        || request.token.trim().toLowerCase();
    const query = buildIdentityNoteQuery({
      deckName: deck,
      modelName: mapping.modelName,
      fieldName: wordField,
      identityKey: key,
      // A phrase-level save ignores a legacy surface too: the phrase note is
      // found by its EXACT selection text, never by a word lemma.
      surface: request.phraseLevel === true
        ? request.token.trim().toLowerCase()
        : (request.surface ?? request.token).trim().toLowerCase(),
    });
    if (!query) return null;
    const found = await ankiConnect.findNotes(query, mapping.ankiUrl, mapping.apiKey);
    if (found.length === 0) return null;

    // Old notes predate the lemma tag but carry a kivara tag. Backfill the
    // lemma tag (idempotent, only on OUR notes) so future searches unify.
    const tag = lemmaTag(key);
    let senseMatchId: number | null = null;
    let infos: AnkiNoteInfo[] = [];
    try {
      infos = await ankiConnect.notesInfo(found.slice(0, 20), mapping.ankiUrl, mapping.apiKey);
      for (const info of infos) {
        const ourTags = (info.tags ?? []).some(
          (x) => x === 'kivara-lingo' || x.startsWith('kivara::'),
        );
        // Backfill only when the note's OWN selection field carries the
        // lemma. A hit by surface form alone (e.g. "saw" for lemma "see")
        // reuses the note but must NOT claim it is the "see" note — that tag
        // would quietly change future lookups. Phrase-level saves never
        // claim it either: their dedup is the exact selection field.
        const selectionValue = normalizeFieldForCompare(info.fields[wordField]?.value ?? '');
        if (!skipBackfill && info.noteId != null && ourTags && selectionValue === key
          && !(info.tags ?? []).includes(tag)) {
          await ankiConnect.addTags([tag], [info.noteId], mapping.ankiUrl, mapping.apiKey);
        }
        if (requireSenseTag && info.noteId != null
          && (info.tags ?? []).includes(requireSenseTag) && senseMatchId === null) {
          senseMatchId = info.noteId;
        }
      }
    } catch { /* backfill is best-effort; the note is still reused */ }
    if (requireSenseTag) {
      // forceNewSense: only a note already carrying THIS meaning is reused;
      // otherwise fall through to addNote (which writes the lemma+sense tags).
      return senseMatchId != null ? { ok: true, noteId: senseMatchId, warnings: [] } : null;
    }
    // MULTIPLE MATCHES: prefer the note whose own sense tag equals the
    // contextual gloss, then the one carrying this exact sentence, and only
    // then Anki's own ordering (found[0]).
    const wantedSense = request.contextGloss && isLexicalGloss(request.contextGloss)
      ? senseTag(request.contextGloss) : null;
    if (wantedSense) {
      const senseHit = infos.find((n) => n.noteId != null
        && (n.tags ?? []).includes(wantedSense));
      if (senseHit?.noteId != null) return { ok: true, noteId: senseHit.noteId, warnings: [] };
    }
    const cueField = Object.entries(mapping.fieldSources ?? {}).find(
      ([, s]) => s === 'cue',
    )?.[0];
    if (cueField) {
      const want = normalizeFieldForCompare(request.sentence);
      const sentenceHit = infos.find(
        (n) => normalizeFieldForCompare(n.fields?.[cueField]?.value ?? '') === want,
      );
      if (sentenceHit?.noteId != null) return { ok: true, noteId: sentenceHit.noteId, warnings: [] };
    }
    return { ok: true, noteId: found[0], warnings: [] };
  } catch {
    return null; // Anki unreachable for the check → proceed with the add
  }
}

async function findExistingCard(
  request: CreateCardRequest,
  mapping: AnkiMapping,
  deck: string,
): Promise<(CreateCardResponse & { createdByCardId?: boolean }) | null> {
  const language = requestLang(request);
  try {
    const existing = await getDB().saved_notes
      .where('[token+language+sentence+deckName]')
      .equals([request.token, language, request.sentence, deck])
      .first();
    if (existing) {
      // Only the ledger row carrying THIS cardId proves the note was created
      // by this save; anything else is a note this save merely found.
      return {
        ok: true, noteId: existing.ankiNoteId, warnings: [],
        createdByCardId: !!request.cardId && existing.cardId === request.cardId,
      };
    }
  } catch {
    // ledger unreadable — fall through to the live check
  }
  try {
    const wordField = Object.entries(mapping.fieldSources ?? {}).find(
      ([, s]) => s === 'selection',
    )?.[0] ?? 'Front';
    const query = buildExactNoteQuery({
      deckName: deck,
      modelName: mapping.modelName,
      fieldName: wordField,
      value: request.token,
    });
    if (!query) return null;
    const found = await ankiConnect.findNotes(query, mapping.ankiUrl, mapping.apiKey);
    if (found.length === 0) return null;

    // WORD MATCH IS NOT ENOUGH: another card of the same word in a
    // different sentence must be created, not silently reported as this
    // one. Verify the cue field when the model maps one — via notesInfo,
    // because Anki search can't reliably match the sentence against HTML
    // field content (`<b>`, `&nbsp;`, `<br>`).
    const cueField = Object.entries(mapping.fieldSources ?? {}).find(
      ([, s]) => s === 'cue',
    )?.[0];
    let matchedId: number | null = null;
    if (cueField) {
      const infos = await ankiConnect.notesInfo(found.slice(0, 20), mapping.ankiUrl, mapping.apiKey);
      const want = normalizeFieldForCompare(request.sentence);
      matchedId =
        infos.find((n) => normalizeFieldForCompare(n.fields[cueField]?.value ?? '') === want)
          ?.noteId ?? null;
      // No verified match → this is a DIFFERENT card of the same word:
      // do NOT touch the ledger, fall through to addNote.
      if (matchedId === null) return null;
    } else {
      // Model maps no cue field — sentence identity can't be checked, so
      // a word match is the strongest evidence available. Documented
      // best-effort, not a silent claim.
      matchedId = found[0];
    }

    // Ownership: the note counts as THIS save's only when the ledger row
    // for it was written by this very cardId. Reused saves never write.
    let createdByCardId = false;
    try {
      const prior = await getDB().saved_notes
        .where('ankiNoteId').equals(matchedId).first() as { cardId?: string } | undefined;
      createdByCardId = !!request.cardId && !!prior && prior.cardId === request.cardId;
    } catch {
      // best-effort
    }
    if (createdByCardId) {
      try {
        await getDB().saved_notes.put({
          token: request.token,
          language,
          sentence: request.sentence,
          deckName: deck,
          ankiNoteId: matchedId,
          cardId: request.cardId,
          createdAt: Date.now(),
        });
      } catch {
        // best-effort
      }
    }
    return { ok: true, noteId: matchedId, warnings: [], createdByCardId };
  } catch {
    // Anki unreachable for the check — proceed with the add
  }
  return null;
}

/**
 * Reuse classification only: does an ALREADY-FOUND note carry this sentence?
 * No search, no ledger write — findExistingByWord already resolved the note
 * by identity, so we just read its cue field. Used before any translation/AI.
 */
async function hasSameContext(
  noteId: number,
  request: CreateCardRequest,
  mapping: AnkiMapping,
): Promise<boolean> {
  const cueField = Object.entries(mapping.fieldSources ?? {}).find(
    ([, s]) => s === 'cue',
  )?.[0];
  // No mapped cue field: this model cannot prove the sentence is the same,
  // so it is another context — never claim "same-context" (and no add-scene).
  if (!cueField) return false;
  try {
    const infos = await ankiConnect.notesInfo([noteId], mapping.ankiUrl, mapping.apiKey);
    const want = normalizeFieldForCompare(request.sentence);
    const matched = infos.find((n) => normalizeFieldForCompare(n.fields[cueField]?.value ?? '') === want);
    if (!matched) return false;
    // Same sentence is not enough when it carries two senses: e.g. "He runs a
    // company and runs every morning". The stored note's sense must match the
    // requested sense, otherwise it is a new-sense request (never same-context).
    const requestedRaw = normalizeContextGloss(request.contextGloss)
      ?? normalizeContextGloss(request.decision?.mainGloss);
    if (!requestedRaw) return true;
    const noteTags = matched.tags ?? [];
    const senseTags = noteTags.filter((t) => t.startsWith('kivara::sense::'));
    if (senseTags.length > 0) {
      return senseTags.includes(senseTag(requestedRaw));
    }
    // Legacy notes without sense tags: compare the mapped bilingual gloss.
    const glossField = Object.entries(mapping.fieldSources ?? {}).find(
      ([, s]) => s === 'bilingual',
    )?.[0];
    if (glossField) {
      const stored = String(matched.fields[glossField]?.value ?? '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .trim();
      if (stored) return classifySense(requestedRaw, stored) === 'same-sense';
    }
    return true;
  } catch {
    return false; // can't verify → treat as a different scene (offer add-scene)
  }
}

/** Decode the few entities escField emits before reading a field back. */
function unescapeCapturedField(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Primary target-language gloss actually published in the note fields.
 * Sense tags are recomputed from THIS value — never from an intent that lost
 * reconciliation (ring: Meaning orilla but tag banco).
 */
function publishedPrimaryGloss(
  fields: Record<string, string>,
  mapping: AnkiMapping,
  ctx?: { translation?: string },
): string | undefined {
  const entries = Object.entries(mapping.fieldSources ?? {});
  // Basic / unmapped model: the visible fallback Back field carries the
  // lexical word translation (ctx.translation), never the sentence.
  if (entries.length === 0) {
    return ctx?.translation && isLexicalGloss(ctx.translation)
      ? usable(ctx.translation)
      : undefined;
  }
  const ordered = [
    ...entries.filter(([, source]) => source === 'bilingual'),
    ...entries.filter(([field, source]) =>
      source === 'dictionary' && /biling|meaning|significado/i.test(field)),
    ...entries.filter(([, source]) => source === 'translation' || source === 'translate'),
  ];
  for (const [field] of ordered) {
    const raw = fields[field];
    if (!raw) continue;
    const plain = unescapeCapturedField(raw)
      .replace(/<br\s*\/?>/gi, ' · ')
      .replace(/<[^>]*>/g, ' ');
    const parts = plain.split(GLOSS_SEPARATOR).map((part) => part.trim()).filter(Boolean);
    for (const part of parts) {
      if (isLexicalGloss(part)) return part;
    }
  }
  return undefined;
}

/**
 * Read the stored meaning of an existing note. Priority 1: the note's own
 * `kivara::sense::…` tags — they are the authoritative record of the meanings
 * this note was created for. Priority 2: the field mapped to bilingual /
 * translation / translate, with HTML lists split into ';' BEFORE tags are
 * stripped. NO first-field fallback: a note without a sense tag and without a
 * mapped gloss field has an UNKNOWN meaning, never an invented one.
 */
async function readStoredSense(
  noteId: number,
  mapping: AnkiMapping,
): Promise<{ storedGloss: string; senseTags: string[]; posTags: string[]; sense?: 'same-sense' | 'new-sense' }> {
  const empty = { storedGloss: '', senseTags: [], posTags: [] };
  try {
    const infos = await ankiConnect.notesInfo([noteId], mapping.ankiUrl, mapping.apiKey);
    const info = infos[0];
    if (!info) return empty;
    const tags = info.tags ?? [];
    const senseTags = tags.filter((t) => t.startsWith('kivara::sense::'));
    const posTags = tags.filter((t) => t.startsWith('kivara::pos::'));
    let storedGloss = '';
    // ONLY the bilingual field carries meanings. translation/translate hold
    // the SENTENCE translation — reading them as the sense once turned "to
    // run the company" into a fake "new sense" of run.
    const glossField = Object.entries(mapping.fieldSources ?? {}).find(
      ([, s]) => s === 'bilingual',
    )?.[0];
    if (glossField) {
      storedGloss = String(info.fields[glossField]?.value ?? '')
        // Lists must become SEPARATE meanings before the tags disappear —
        // otherwise <li>correr</li><li>dirigir</li> reads as one "correr dirigir".
        .replace(/<\s*\/\s*(?:li|p|div|ul|ol)\s*>/gi, ';')
        .replace(/<\s*br\s*\/?\s*>/gi, ';')
        .replace(/[\r\n]+/g, ';')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\[sound:[^\]]*\]/gi, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s*;\s*/g, ';')
        .replace(/;+/g, ';')
        .replace(/^;|;$/g, '')
        .trim();
    }
    // The note's own sense tags are authoritative — when present they also
    // name the meaning shown in the notice, ahead of any mapped field text.
    const tagGloss = senseTags.length
      ? senseTags.map((t) => t.slice('kivara::sense::'.length).replace(/-/g, ' ')).join(';')
      : '';
    return { storedGloss: tagGloss || storedGloss, senseTags, posTags };
  } catch {
    return empty;
  }
}

/** Sense from a note's own tags, when it has any — authoritative over fields. */
function senseFromTags(
  senseTags: string[],
  contextGloss: string,
): 'same-sense' | 'new-sense' | undefined {
  if (senseTags.length === 0) return undefined;
  const wanted = senseTag(contextGloss);
  return senseTags.includes(wanted) ? 'same-sense' : 'new-sense';
}

export async function createCardFromRequest(
  request: CreateCardRequest,
  mapping: AnkiMapping,
  capture: CaptureSettings = DEFAULT_CAPTURE,
  options: {
    fromRetry?: boolean;
    retryRowId?: number;
    /** Clip resolved on the first attempt, carried by the pending row. */
    carriedAudio?: { dataUrl: string; mime: string } | null;
  } = {},
): Promise<CreateCardResponse> {
  // Retry path skips live-audio re-extraction: resolveAudio slices the
  // CURRENT ring-buffer window, but the cue played minutes ago — re-slicing
  // now captures whatever is playing instead of the phrase. A retry reuses
  // the stored frame + request fields and only re-attempts addNote; TTS
  // fallback was already attached on the first attempt when capture was
  // impossible. (retryRowId is accepted for forward-compat logging; the
  // row update happens in retryPendingNotes.)
  void options.retryRowId;
  // A fresh install may have just created KivaraLingo via the wizard/save
  // rescue with NO fieldSources in the stored mapping. Before ANY field is
  // resolved, automap the model's 9 canonical fields — falling back to
  // { Front, Back } would silently write to fields the model does not have.
  // ONE normalizer for the SW, the orchestrator and the content script:
  // all three resolve fields from the same 9-field KivaraLingo map.
  mapping = normalizeAnkiMapping(mapping);
  const lang = requestLang(request);
  const kind = requestKind(request);
  const source = cardSourceFromMedia(request.media);
  const baseTags = buildCardTags(kind, request.media, lang);
  const identityKeyValue = (request.identityKey ?? '').trim().toLowerCase();
  // New notes carry the lemma tag. A note's identity is the lemma, not the
  // surface, so "ran" and "run" share this tag and future lookups unify.
  // PHRASE-LEVEL saves are scene captures, not vocabulary: no lemma, sense
  // or pos tags — their dedup stays by the exact selection field. The flag
  // comes from the UI's save path; legacy callers (field absent) fall back
  // to the >4-words rule only.
  const phraseSave = request.phraseLevel ?? isPhraseLevelSave(request.token);
  const extraTags = phraseSave ? [] : [
    ...(identityKeyValue ? [lemmaTag(identityKeyValue)] : []),
    ...(normalizeContextGloss(request.contextGloss) && isLexicalGloss(request.contextGloss)
      ? [senseTag(normalizeContextGloss(request.contextGloss)!)] : []),
    ...(request.pos ? [`kivara::pos::${request.pos.trim().toLowerCase().replace(/\s+/g, '-')}`] : []),
  ];
  let tags = extraTags.length
    ? [...new Set([...baseTags, ...extraTags])]
    : baseTags;
  const deck = (request.deck ?? '').trim() || mapping.deckName;

  /** What the note actually carries, filled while the media sections run. */
  const storedMedia = { frame: false, audio: false };

  /**
   * Mirror a terminal state into the SW registry (no-op without a cardId).
   * `stored` is only passed on a real save: the idempotency hit found an
   * existing note whose media we did not inspect, so its row keeps its flags.
   */
  const registryOutcome = async (
    response: CreateCardResponse,
    stored?: { frame: boolean; audio: boolean },
  ): Promise<void> => {
    if (!request.cardId) return;
    if (response.ok && response.noteId != null) {
      await cardRegistry.patch(request.cardId, markSaved(
        (await cardRegistry.get(request.cardId)) ?? newRecentCard({
          id: request.cardId, word: request.token, sentence: request.sentence,
          kind, deck, lang, tags, source, ...registryRowFromRequest(request),
        }),
        response.noteId,
        Date.now(),
        stored,
        // Even an existing row gains a missing identity slice at save time.
        registryRowFromRequest(request),
      ));
      return;
    }
    const current = await cardRegistry.get(request.cardId);
    if (!current) return;
    if (response.queued) {
      await cardRegistry.patch(
        request.cardId,
        markQueued(current, response.error ?? 'unknown', Date.now(), response.errorCode),
      );
    } else {
      await cardRegistry.patch(
        request.cardId,
        markFailed(current, response.error ?? 'unknown', response.errorCode),
      );
    }
  };

  // A manual retry (or the alarm) starts by putting the card back in
  // `sending`; the first attempt was already inserted by the SW handler.
  if (request.cardId) {
    await cardRegistry.patch(request.cardId, { status: 'sending', nextRetryAt: undefined, error: undefined });
  }

  // Validate required mapping fields before attempting any work.
  if (!deck) {
    const out: CreateCardResponse = { ok: false, error: t('capture.noDeck'), errorCode: 'no-deck' };
    await registryOutcome(out);
    return out;
  }
  if (!mapping.modelName) {
    const out: CreateCardResponse = { ok: false, error: t('capture.noModel'), errorCode: 'no-model' };
    await registryOutcome(out);
    return out;
  }

  const warnings: string[] = [];

  // RETRY: the exact/ledger check answers "was the note created by THIS
  // cardId?". Owned → mark saved (timeout-after-create). Anything else —
  // including a match the ledger cannot attribute — is a REUSED note: the
  // registry row dies, nothing is marked saved, no Undo is offered.
  if (options.fromRetry && request.forceNewSense !== true) {
    const existing = await findExistingCard(request, mapping, deck);
    if (existing) {
      if (existing.createdByCardId) {
        await registryOutcome(existing);
        return existing;
      }
      if (request.cardId) await cardRegistry.remove(request.cardId);
      const sameContext = existing.noteId != null
        ? await hasSameContext(existing.noteId, request, mapping)
        : false;
      return {
        ok: true,
        noteId: existing.noteId,
        reused: sameContext ? 'same-context' : 'other-context',
        canAddScene: Object.values(mapping.fieldSources ?? {}).includes('cue'),
        warnings: [],
      };
    }
  }

  // IDENTITY DEDUP — the same-word/lemma lookup runs on FIRST saves AND on
  // retries (a queued retry of an already-saved word must reuse, not add a
  // duplicate). A hit means the note was NOT created by this request:
  //   • the registry row dies (no Recent entry to undo),
  //   • nothing is marked saved,
  //   • the response carries the reused envelope for the UI.
  {
    const forceSense = request.forceNewSense === true;
    const phraseSave = request.phraseLevel ?? isPhraseLevelSave(request.token);
    // Explicit create: without a gloss there is no meaning to look up — the
    // user asked for a NEW note, so skip dedup entirely (created with the
    // lemma tag only). Never fall through to the generic lemma note.
    if (forceSense && !request.contextGloss) {
      // fall through to addNote below
    } else {
    const contextGloss = normalizeContextGloss(request.contextGloss);
    const wantSenseTag = forceSense && contextGloss
      ? senseTag(contextGloss) : undefined;
    const existingWord = await findExistingByWord(
      request, mapping, deck, wantSenseTag, phraseSave,
    );
    if (existingWord) {
      // A reused note leaves NO registry row behind — not pending, not saved.
      if (request.cardId) await cardRegistry.remove(request.cardId);
      const sameContext = existingWord.noteId != null
        ? await hasSameContext(existingWord.noteId, request, mapping)
        : false;
      let sense: 'new-sense' | 'same-sense' | 'unknown' | undefined;
      let storedGloss: string | undefined;
      if (!sameContext && existingWord.noteId != null && contextGloss) {
        const stored = await readStoredSense(existingWord.noteId, mapping);
        storedGloss = stored.storedGloss || undefined;
        // The note's own sense tags outrank any field value. Without either
        // a tag or a mapped gloss field the sense stays UNKNOWN — never the
        // first field, never an invented "new-sense".
        sense = senseFromTags(stored.senseTags, contextGloss)
          ?? classifySense(contextGloss, stored.storedGloss);
      }
      const canAddScene = Object.values(mapping.fieldSources ?? {}).includes('cue');
      return {
        ok: true,
        noteId: existingWord.noteId,
        reused: sameContext ? 'same-context' : 'other-context',
        canAddScene,
        // A forced request NEVER re-offers "Create" — the user already
        // clicked it; re-offering loops the notice.
        ...(forceSense ? { forcedMatch: true } : {}),
        ...(sense ? { sense } : {}),
        ...(storedGloss ? { storedGloss } : {}),
        ...(contextGloss ? { contextGloss } : {}),
        warnings: [],
      };
    }
    }
  }

  const dictionaryHit = await translateToken(request.token, lang);

  // Optional AI enrichment — gated by the user's premium settings.
  let aiData: AiEnrichment | null = null;
  try {
    const aiSettings = await getAiSettings();
    if (aiSettings.enrichOnSave && aiConfigured(aiSettings)) {
      const nativeLang = await getResolvedNativeLang(aiSettings);
      const result = await enrichWithAi({
        token: request.token,
        sentence: request.sentence,
        sourceLang: lang,
        nativeLang,
        platform: request.platform,
      });
      if (result.ok) aiData = result.data;
      else warnings.push(t('capture.aiNoResponse', { reason: result.error }));
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'AI failure';
    warnings.push(t('capture.aiNoResponse', { reason }));
  }

  const blockAiGloss = isLexicalGloss(request.aiGloss)
    ? normalizeContextGloss(usable(request.aiGloss))
    : '';
  const aiDataGloss = aiData && isLexicalGloss(aiData.nuancedTranslation)
    ? normalizeContextGloss(usable(aiData.nuancedTranslation))
    : '';
  // R4B: validated lookahead hint (or enrichOnSave answer) is the semantic
  // authority for bilingual/monolingual/sense.
  const authoritativeAiGloss = blockAiGloss || aiDataGloss;
  const authoritativeAiDefinition = usable(request.aiSenseNote)
    || usable(aiData?.contextualDefinition);
  const aiGlossAuthority = Boolean(authoritativeAiGloss);
  const aiAuthority = aiGlossAuthority || Boolean(authoritativeAiDefinition);

  const ctx: ResolveContext = {
    request,
    mapping,
    translation: authoritativeAiGloss || (isLexicalGloss(dictionaryHit?.translation)
      ? usable(dictionaryHit?.translation)
      : ''),
    // Keep bilingual as its own bucket. `resolveField('bilingual')` already
    // falls back to `translation`, so pre-filling this with the short
    // translation would block richer Reverso / WordReference / SpanishDict
    // data from replacing it below.
    // Auditada 2026-12-15: el gloss CONTEXTUAL que el popover resolvió y
    // mostró (o la segunda línea del botón de frase) viaja en `contextGloss`;
    // antes solo alimentaba tags/dedupe y la tarjeta podía etiquetar un
    // sentido y escribir otro en `Back`. Si es léxico, gana `bilingual`; si es
    // una frase entera, se reserva como traducción de respaldo (abajo).
    bilingual: authoritativeAiGloss
      || (isLexicalGloss(request.contextGloss)
        ? usable(request.contextGloss)
        : (isLexicalGloss(dictionaryHit?.bilingual) ? usable(dictionaryHit?.bilingual) : '')),
    monolingual: authoritativeAiDefinition || usable(dictionaryHit?.monolingual),
    phonetic: usable(dictionaryHit?.phonetic),
    examples: dictionaryHit?.examples ?? [],
    // Do not trust dual-subtitle text as the learning-card translation: it
    // often belongs to a neighbouring subtitle or is adapted/non-literal. We
    // translate the exact captured source sentence below and only use the
    // caller-provided value as a last-resort fallback if MT is unavailable.
    sentenceTranslation: '',
    ai: aiData,
    aiGloss: authoritativeAiGloss || undefined,
    aiSenseNote: usable(request.aiSenseNote) || undefined,
    aiCategory: usable(request.aiCategory) || undefined,
    synonyms: [],
    antonyms: [],
    collocations: [],
    frequency: '',
    etymology: '',
    mnemonic: '',
    imageUrl: '',
    videoLink: '',
    wordAudioUrls: [],
  };

  let targetLang = 'es';
  try {
    targetLang = await loadTranslateTargetLang();
  } catch {
    // keep default target
  }

  const aiSentenceTranslation = usable(request.sentenceTranslation);
  if (request.sentenceTranslationSource === 'ai' && aiSentenceTranslation) {
    // R4B: the validated AI scene translation is the primary translation field.
    ctx.sentenceTranslation = aiSentenceTranslation;
  } else if (request.sentence?.trim()) {
    try {
      const translatedSentence = await translateText({
        text: request.sentence,
        sourceLang: lang,
        targetLang,
      });
      if (translatedSentence.ok && translatedSentence.translatedText) {
        ctx.sentenceTranslation = usable(translatedSentence.translatedText);
      } else if (!translatedSentence.ok) {
        // A normal provider failure is returned, not thrown. It stays visible
        // even when an explicit visible translation later fills the field:
        // the user must know why the sentence translation was substituted.
        warnings.push(t('capture.sentenceTranslationUnavailable', {
          reason: translatedSentence.error ?? 'sentence-translation',
        }));
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'sentence-translation';
      warnings.push(t('capture.sentenceTranslationUnavailable', { reason }));
    }
  }
  if (!ctx.sentenceTranslation) ctx.sentenceTranslation = usable(request.sentenceTranslation);
  // Clean a leading speaker dash from the visible sentence translation
  // ("- ¿De que estás hablando?" → "¿De que estás hablando?"): the dash
  // belongs to the subtitle layout, not to the sentence.
  if (ctx.sentenceTranslation) {
    ctx.sentenceTranslation = ctx.sentenceTranslation.replace(/^[-–—]\s*/, '').trim();
  }
  // La segunda línea que el usuario ya vio en pantalla llega como
  // `contextGloss` cuando no es un gloss léxico (una frase entera de Netflix).
  // Es mejor traducción de la frase que dejar el campo vacío o inventar.
  // Phrase saves only: on a WORD card a non-lexical contextGloss is the AI's
  // long contextual definition (its own `ai-definition` lane) — letting it
  //Posit as the sentence translation polluted the translation field.
  if (phraseSave && !ctx.sentenceTranslation && !isLexicalGloss(request.contextGloss)) {
    ctx.sentenceTranslation = usable(request.contextGloss);
  }
  // (The visible-sentence fallback into `bilingual` for phrase saves in
  // models without a translation field runs AFTER the enrichment chain
  // below — see there.)

  // Multi-source enrichment chain — same one the popover uses on hover.
  // Save-time we always run it (regardless of `enrichOnSave`) because
  // the user has already committed to a card; the extra 2-3 s spent
  // hitting Forvo / Cambridge / Reverso etc. is well worth the
  // collocations / synonyms / native audio / image we get back.
  try {
    const vipSettings = await getVipSettings();
    const neededBuckets = neededBucketsForRequest(mapping, request);
    const enriched = await runEnrichment(request.token, {
      sourceLang: lang,
      targetLang,
      sentence: request.sentence,
      // R4A Bloque 2/5: identidad de ocurrencia y decisión contextual del
      // hover viajan al guardado. `nativeHint` solo es evidencia si su
      // procedencia explícita es `native-track` (nunca MT ni desconocida).
      target: request.target,
      decision: request.decision,
      nativeHint: request.nativeHint,
      nativeHintKind: request.nativeHintKind,
      vip: vipSettings,
      purpose: 'card',
      // R4B: only the buckets the mapped model needs; a real captured frame
      // rules out web-image searches; hover→save shares the text cache.
      neededBuckets,
      hasFrame: Boolean(request.frame?.trim()),
    });
    const e = enriched.entry;
    const states = enriched.fieldStates;
    const closedField = (state?: string) => state === 'rejected' || state === 'pending';
    // D4: a rejected translation/bilingual field closes EVERY word-gloss
    // fallback (local dictionary prefill, bundle, chain). A rejected sense
    // must never reappear through the other bucket. R4B: a validated AI
    // analysis is authoritative and is never overridden by a dictionary
    // contradiction.
    const meaningClosed = !aiAuthority && (closedField(states?.translation) || closedField(states?.bilingual));
    if (meaningClosed) {
      ctx.translation = '';
      ctx.bilingual = '';
    }
    if (e) {
      // Patch ctx fields with the richer Standard/VIP chain. The bundled
      // dictionary paints fast but can be lexically weak, so enrichment / MT
      // candidates are allowed to replace the bundled bilingual gloss.
      if (!meaningClosed && !aiGlossAuthority && !ctx.translation && isLexicalGloss(e.translation)) {
        ctx.translation = usable(e.translation);
      }
      if (!meaningClosed && !aiGlossAuthority && !ctx.bilingual && isLexicalGloss(e.bilingual)) {
        ctx.bilingual = usable(e.bilingual);
      }
      // Fase 3 (auditoría 2026-12-18): the shared `ResolvedSense` is the
      // single source of truth for the meaning fields. Its context-selected
      // definition wins over the raw bundled prefill; when the sense degraded
      // (every candidate contradicted the scene) the contradictory prefill is
      // CLEARED instead of published. Examples come from the sense-gated
      // enrichment list rather than the raw bundled examples.
      const resolvedSense = enriched.vip?.sense;
      if (resolvedSense) {
        // Un campo rechazado por incompatibilidad no recupera el prefill
        // local; un campo missing (sin datos) puede conservar un fallback
        // compatible ya resuelto por el diccionario local. R4B: an AI
        // definition keeps its authority over the chain's definition.
        ctx.monolingual = authoritativeAiDefinition
          ? authoritativeAiDefinition
          : (closedField(states?.monolingual)
            ? ''
            : usable(resolvedSense.contextualDefinition ?? (states?.monolingual === 'missing' ? ctx.monolingual : '')));
        ctx.examples = closedField(states?.examples)
          ? []
          : (e.examples ?? [])
            .map((example) => usable(example))
            .filter(Boolean)
            .slice(0, 8);
      } else {
        if (authoritativeAiDefinition) ctx.monolingual = authoritativeAiDefinition;
        else if (closedField(states?.monolingual)) ctx.monolingual = '';
        else if (!ctx.monolingual && usable(e.monolingual)) ctx.monolingual = usable(e.monolingual);
        if (closedField(states?.examples)) ctx.examples = [];
        else if (e.examples && e.examples.length > 0) {
          const seen = new Set<string>();
          ctx.examples = [...ctx.examples, ...e.examples]
            .filter((ex) => {
              const key = ex.trim().toLowerCase();
              if (!key || seen.has(key)) return false;
              seen.add(key);
              return true;
            })
            .slice(0, 8);
        }
      }
      if (!ctx.phonetic && usable(e.phonetic)) ctx.phonetic = usable(e.phonetic);
      if (closedField(states?.synonyms)) ctx.synonyms = [];
      else if (e.synonyms) ctx.synonyms = e.synonyms;
      if (closedField(states?.antonyms)) ctx.antonyms = [];
      else if (e.antonyms) ctx.antonyms = e.antonyms;
      if (closedField(states?.collocations)) ctx.collocations = [];
      else if (e.collocations) ctx.collocations = e.collocations;
      // Audio: prefer human recordings (everything but Google TTS), and keep
      // EVERY candidate so a dead host falls through to the next one at
      // download time instead of emptying the field.
      if (e.audio && e.audio.length > 0) {
        const seenAudio = new Set<string>();
        ctx.wordAudioUrls = e.audio
          .filter((a) => a.source !== 'googleTtsFallback')
          .concat(e.audio.filter((a) => a.source === 'googleTtsFallback'))
          .map((a) => a.url)
          .filter((url): url is string => Boolean(url))
          .filter((url) => (seenAudio.has(url) ? false : (seenAudio.add(url), true)));
      }
    }
    if (enriched.vip) {
      const sourceDefinitions = enriched.vip.definitions ?? [];
      const sourceTranslations = enriched.vip.translations ?? [];
      // With a resolved sense, the definition field was already decided by
      // `sense.contextualDefinition` (or deliberately left empty on honest
      // degradation). Re-filling it from the raw ranked list would resurrect a
      // definition the sense layer rejected.
      if (!enriched.vip.sense && !authoritativeAiDefinition && !closedField(states?.monolingual)
        && !ctx.monolingual && sourceDefinitions.length > 0) {
        ctx.monolingual = usable(sourceDefinitions[0].text);
      }
      // Dedup defensively: vip.translations publishes one row per GLOSS and
      // captures the highest-tier source per gloss, but a payload produced
      // before that fix (or by any other writer) can repeat a gloss — and the
      // join below has no way to tell a duplicate apart (`correr - correr -
      // ...` on the Anki card was a real reported artifact).
      const senseCompat = enriched.vip.sense?.compatibleTranslations ?? [];
      const lexicalTranslations = Array.from(
        new Map(
          (sourceTranslations.length > 0
            ? sourceTranslations.map((t) => t.text)
            : senseCompat)
            .map((text) => usable(text))
            .filter((text) => isLexicalGloss(text))
            .map((text) => [text.toLowerCase(), text] as const),
        ).values(),
      );
      if (!meaningClosed && !aiGlossAuthority && !ctx.translation && lexicalTranslations.length > 0) {
        ctx.translation = lexicalTranslations[0];
      }
      if (!meaningClosed && (lexicalTranslations.length > 0 || aiGlossAuthority)) {
        // Sense fidelity: with a 'local-default' gloss the enrichment
        // chain's context-ranked winner HEADS the list and owns the sense
        // tag; with a 'contextual' gloss the save's own gloss heads it.
        // Absent source counts as local-default ONLY when a gloss arrived
        // without the popover's enrichment (legacy callers): the chain
        // winner still outranks a bare local gloss, because the chain
        // ranked it for THIS sentence.
        const localDefault = request.contextGlossSource !== 'contextual';
        // The shared ResolvedSense separates COMPATIBLE meanings from other
        // senses. The main meaning field publishes only the compatible ones
        // (when the sense layer found compatible glosses); incompatible
        // meanings stay in `sense.alternativeTranslations` as secondary info
        // and never leak into `bilingual` (R2 live: `llamada · anillo`).
        // Without a resolved sense (legacy callers/tests) behaviour is
        // unchanged.
        const sense = enriched.vip.sense;
        const senseMain = sense && sense.compatibleTranslations.length > 0
          ? sense.compatibleTranslations
          : null;
        const senseOrderedTranslations = senseMain ?? lexicalTranslations;
        const ctxGloss = isLexicalGloss(ctx.bilingual) ? usable(ctx.bilingual) : '';
        // A pre-joined gloss list arrives as ONE string ("llamada · anillo ·
        // llamar"): replaying it whole appended the same senses again, and the
        // Anki field ended up with `llamada · anillo · llamar · llamada ·
        // anillo · llamar` (live-verified 2026-12-17). Split it back into
        // single glosses before deduping.
        const ctxGlossPartsAll = ctxGloss ? ctxGloss.split(GLOSS_SEPARATOR).map((g) => g.trim()).filter(Boolean) : [];
        const altKeys = new Set((sense?.alternativeTranslations ?? []).map((g) => g.toLowerCase()));
        const ctxGlossParts = sense
          ? ctxGlossPartsAll.filter((g) => !altKeys.has(g.toLowerCase()))
          : ctxGlossPartsAll;
        const winner = senseOrderedTranslations[0] ?? '';
        // R4A Bloque 6: si TODAS las partes del gloss inicial fueron rechazadas
        // como alternativas (`ctxGlossParts` vacío), NO se cae al `ctxGloss`
        // original (reintroduciría la acepción rechazada). Solo callers
        // legados sin ResolvedSense pueden usar el fallback de ctxGloss.
        const primary = aiGlossAuthority
          ? authoritativeAiGloss
          : localDefault
            ? (winner || (ctxGloss ?? ''))
            : (ctxGlossParts[0] ?? (sense ? winner : (ctxGloss ?? winner)));
        if (!primary) {
          // Nothing to publish yet (e.g. a generic chain answer with no gloss).
        } else {
        // One row per target-language meaning, primary first: the key folds
        // case, accents and parenthetical labels, so "(verbo) correr" and
        // "correr" — the same sense listed twice — collapse into one row.
        const seenGloss = new Set<string>([glossDedupeKey(primary)]);
        const merged = [primary];
        for (const text of [
          ...senseOrderedTranslations,
          ...ctxGlossParts,
        ]) {
          const key = glossDedupeKey(text);
          if (!key || seenGloss.has(key)) continue;
          seenGloss.add(key);
          merged.push(text);
        }
        // R4B precision cap: 3 clean senses max; a single gloss when AI is
        // authoritative or the hover decision has high confidence.
        const highCertainty = aiGlossAuthority || request.decision?.confidence === 'high';
        ctx.bilingual = merged.slice(0, highCertainty ? 1 : 3).join(' · ');
        if (!phraseSave && (localDefault || aiGlossAuthority)) {
          tags = [...tags.filter((t) => !t.startsWith('kivara::sense::')), senseTag(primary)];
        }
        }
      }
      if (enriched.vip.frequencyEvidence?.length) {
        // One learner-facing band wins: spoken Longman > written Longman >
        // books-band. The three scales are not comparable (spoken top-1000
        // vs written top-1000 vs corpus-per-million bands), so averaging or
        // listing all three teaches nothing — a single band answers "how
        // common is this word". Verified 2026-09-09 corpus: every vip row
        // with Longman S1/W1 also carries books-band; Standard keeps
        // books-band alone and is unaffected.
        const winner = pickFrequencyWinner(enriched.vip.frequencyEvidence);
        if (winner) {
          ctx.frequency = formatFrequencyBand(winner.scale, winner.value);
        }
      }
      if (enriched.vip.etymology) ctx.etymology = enriched.vip.etymology;
      if (enriched.vip.mnemonic) ctx.mnemonic = enriched.vip.mnemonic;
      if (enriched.vip.imageUrl) ctx.imageUrl = enriched.vip.imageUrl;
      const firstVideo = enriched.vip.videoLinks?.[0];
      if (firstVideo) ctx.videoLink = firstVideo.url;
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'enrichment';
    warnings.push(t('capture.enrichmentPartial', { reason }));
  }
  // Frequency fallback: when the enrichment chain produced no band, the
  // local subtitle-frequency table (F5) still knows this lemma — the same
  // ranks the popover's FrequencyBadge shows. `peek` first (already loaded:
  // zero cost); otherwise load once here — the save is already paying for
  // the enrichment round-trips, and the list is then cached for the session.
  if (!ctx.frequency && !phraseSave) {
    try {
      const lemma = identityKeyValue || usable(request.token).toLowerCase();
      if (lemma && hasFrequencyList(lang)) {
        const ranks = frequency.peek(lang) ?? (await frequency.get(lang));
        const rank = ranks?.rankOf(lemma) ?? null;
        if (rank != null) ctx.frequency = formatRankBand(rank);
      }
    } catch {
      // Best-effort band: an empty frequency field beats a failed save.
    }
  }
  // Verificado en vivo (Netflix, 2026-12-15): en un modelo sin campo
  // `translation`/`translate` (Basic/QA), la traducción de la frase que el
  // usuario vio en pantalla no tenía destino y una tarjeta de frase nacía
  // con el campo de significado vacío (o con el gloss genérico de la primera
  // palabra). Para un save de FRASE el significado de la tarjeta ES esa frase
  // visible: gana `bilingual` por delante del gloss de palabra. Solo cuando
  // el modelo no mapea traducción de frase — con el modelo por defecto
  // (que sí la mapea) esto nunca se activa y nada se duplica.
  if (phraseSave && ctx.sentenceTranslation) {
    const hasSentenceTranslationField = Object.values(mapping.fieldSources ?? {})
      .some((s) => s === 'translation' || s === 'translate');
    if (!hasSentenceTranslationField) ctx.bilingual = ctx.sentenceTranslation;
  }

  // AI mnemonic / etymology overlay. The AI provider returns higher-
  // quality text when configured (proper grammar, native-language,
  // mnemonic-specific structure), so we let it fill the field when
  // the VIP scrape didn't. Whether AI also _overrides_ a Etymonline
  // hit is controlled by the user via `preferAiMnemonic` /
  // `preferAiEtymology` (default true: LLM wins for tone consistency).
  if (aiData) {
    const aiSettings = await getAiSettings();
    if (aiData.mnemonic && (!ctx.mnemonic || aiSettings.preferAiMnemonic !== false)) {
      ctx.mnemonic = aiData.mnemonic;
    }
    if (aiData.etymology && (!ctx.etymology || aiSettings.preferAiEtymology !== false)) {
      ctx.etymology = aiData.etymology;
    }
  }

  // AI image generation — DALL-E 3 only fires when:
  //   - The user has `enrichOnSave` AND `provider === 'openai'`
  //   - The user has explicitly opted into `enableDalleFallback`
  //     (paid, ~$0.04/card)
  //   - A note field is mapped to `image`
  //   - The chain didn't already provide a free image (Bing /
  //     Openverse / Pixabay / Wikimedia / DDG / Unsplash). DALL-E
  //     costs are only incurred when every free source missed.
  try {
    const imageMapped = Object.values(mapping.fieldSources ?? {}).some(
      (s) => s === 'image',
    );
    if (imageMapped && !ctx.imageUrl) {
      const aiSettings = await getAiSettings();
      if (
        aiSettings.enrichOnSave &&
        aiSettings.provider === 'openai' &&
        aiSettings.apiKey &&
        aiSettings.enableDalleFallback === true
      ) {
        const { generateAiImage } = await import('./ai-providers');
        const prompt = // kvl-i18n-exempt-dalle-prompt — model-facing, never UI copy.
          `Vocabulary mnemonic illustration for the English word "${request.token}". ` +
          `Context: ${request.sentence}. ` +
          `Style: clean, vivid, memorable, single subject, no text, no logos.`;
        const img = await generateAiImage(prompt, aiSettings);
        if (img.ok) ctx.imageUrl = img.url;
        else warnings.push(t('capture.dalleFailed', { reason: img.error }));
      }
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'image-gen';
    warnings.push(t('capture.aiImageFailed', { reason }));
  }

  // Fill the phonetic field on cards where the local dictionary stack
  // resolved a translation but didn't carry IPA. Best-effort, cached, and
  // never blocks the save longer than the augmenter's own timeout.
  if (!ctx.phonetic) {
    try {
      const augmented = await getMissingPhonetic(request.token, lang);
      if (augmented) ctx.phonetic = augmented;
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'phonetic-augment';
      warnings.push(t('capture.phoneticUnavailable', { reason }));
    }
  }

  const fieldMapping = Object.entries(mapping.fieldSources ?? {});
  const fields: Record<string, string> = {};

  if (fieldMapping.length === 0) {
    // No explicit mapping yet → fall back to common defaults to keep the card useful.
    fields.Front = escField(request.token);
    fields.Back = [escField(request.sentence), escField(ctx.translation)]
      .filter(Boolean)
      .join('<br><br>');
  } else {
    for (const [field, source] of fieldMapping) {
      fields[field] = resolveField(field, source, ctx);
    }
  }

  // Frame + image fields. The user's note model can map any field to:
  //   - `frame` (the live video frame captured at save-time), or
  //   - `image` (a hero image fetched by the multi-source enrichment
  //              chain — Unsplash / Pixabay / Wikimedia / DDG).
  // The two paths are independent: the user can have BOTH a frame and
  // an image field on the same model. We also implement a graceful
  // fallback: when a `frame` field is mapped but the live capture
  // failed (e.g. the user saved from a screen with no `<video>`), we
  // fall back to the VIP image so the card still has a picture.
  //
  // Single-upload rule: every file goes through storeMediaFile EXACTLY
  // once and `addNote` receives only field references ([sound:] /
  // <img> tags) — the `picture[]`/`audio[]` arrays stay empty. Passing
  // both would upload the same blob twice (once via storeMediaFile, once
  // via addNote's inline media).
  const frameField = fieldMapping.find(([, s]) => s === 'frame')?.[0];
  const imageField = fieldMapping.find(([, s]) => s === 'image')?.[0];

  if (request.frame && frameField) {
    const filename = safeFilename(request.token, 'jpg');
    try {
      const data = dataUrlToBase64(request.frame);
      await ankiConnect.storeMediaFile(filename, data, mapping.ankiUrl, mapping.apiKey);
      fields[frameField] = fields[frameField]
        ? `${fields[frameField]}<img src="${filename}">`
        : `<img src="${filename}">`;
      storedMedia.frame = true;
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'frame';
      warnings.push(t('capture.frameStoreFailed', { reason }));
    }
  }

  // Image field: download the URL chosen by the orchestrator and
  // attach it. Same flow handles the fallback: if `frame` was
  // mapped but no frame got captured, AND the image URL is
  // available, attach it to the frame field too.
  const imageTargets: string[] = [];
  if (imageField) imageTargets.push(imageField);
  if (
    frameField
    && !request.frame
    && !imageTargets.includes(frameField)
    && (imageTargets.length > 0 || shouldUseWebImageFallback({
      token: request.token,
      pos: request.pos,
      surface: request.surface,
    }))
  ) {
    imageTargets.push(frameField);
  }
  if (imageTargets.length > 0 && ctx.imageUrl) {
    const stored = await attachMedia(
      mapping,
      [ctx.imageUrl],
      'image',
      `${request.token}_img`,
      (filename) => {
        for (const target of imageTargets) {
          fields[target] = fields[target]
            ? `${fields[target]}<img src="${filename}">`
            : `<img src="${filename}">`;
        }
      },
    );
    if (!stored) warnings.push(t('capture.vipImageFailed'));
  }

  // Point 6: say WHY the picture is missing. A DRM-protected video cannot be
  // drawn to a canvas, so `request.frame` never arrives; without this line the
  // card came out pictureless with no explanation and the user had no way to
  // know it was the video, not the extension. Silence when no image field is
  // mapped at all — there was nothing to fill.
  if ((frameField || imageField) && !request.frame && !ctx.imageUrl) {
    warnings.push(t('capture.frameProtected'));
  }

  // Audio — three flavours:
  //   sentence-audio (preferred for the cue's full audio, sourced from the
  //                   live tab-capture buffer),
  //   word-audio    (TTS of the headword, generated on the fly),
  //   tabCapture/tts (legacy aliases — same behaviour, kept for backward
  //                   compatibility with saved mappings).
  // We attach sentence audio first (it's the higher-quality source) and TTS
  // as a fallback / separate field when present. Audio fields are written
  // explicitly as [sound:...] after storeMediaFile for maximum template
  // compatibility; the AnkiConnect `audio[]` array is intentionally left
  // empty for these new sources (single-upload rule — see frame section).
  const sentenceAudioField =
    fieldMapping.find(([, s]) => s === 'sentence-audio')?.[0] ??
    fieldMapping.find(([, s]) => s === 'tabCapture')?.[0];
  const wordAudioField =
    fieldMapping.find(([, s]) => s === 'word-audio')?.[0] ??
    fieldMapping.find(([, s]) => s === 'tts')?.[0];
  let sentenceAudioAttached = false;
  // 1) Sentence audio: prefer the live tab-capture slice — EXCEPT on retry
  // (fromRetry), where the ring buffer no longer holds the cue's audio and
  // re-slicing would capture whatever plays NOW instead of the phrase.
  // Retries reuse the clip the first attempt resolved and stored on the
  // pending row (options.carriedAudio); when the first attempt never
  // resolved one, fall through to the deterministic TTS fallback below —
  // and warn visibly so the user knows the card carries TTS, not the cue.
  // Clip the FIRST attempt resolved from the live buffer. Stashed here
  // (while the ring buffer still covers the cue) and written onto the
  // pending row if addNote fails — re-calling resolveAudio in the catch
  // would slice audio that plays MINUTES later, not the phrase.
  let firstAttemptClip: { dataUrl: string; mime: string } | null = null;
  if (sentenceAudioField && !options.fromRetry) {
    const resolved = await resolveAudio(request, capture);
    if (resolved) {
      firstAttemptClip = resolved;
      const filename = safeFilename(request.token, extForMime(resolved.mime));
      try {
        await ankiConnect.storeMediaFile(
          filename,
          dataUrlToBase64(resolved.dataUrl),
          mapping.ankiUrl,
          mapping.apiKey,
        );
        fields[sentenceAudioField] = withSound(fields[sentenceAudioField], filename);
        sentenceAudioAttached = true;
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'audio';
        warnings.push(t('capture.audioStoreFailed', { reason }));
      }
    } else {
      const status = await getAudioCaptureStatus();
      if (!status.active) {
        warnings.push(t('capture.audioInactive'));
      }
    }
    // If we couldn't grab tab audio, fall through and let TTS synthesise the
    // sentence — Anki will still play it on review.
    if (!sentenceAudioAttached) {
      try {
        const tts = await generateTtsAudio(request.sentence);
        if (tts.ok) {
          const filename = safeFilename(`${request.token}_sentence`, extForMime(tts.mime));
          const data = dataUrlToBase64(tts.dataUrl);
          await ankiConnect.storeMediaFile(filename, data, mapping.ankiUrl, mapping.apiKey);
          fields[sentenceAudioField] = withSound(fields[sentenceAudioField], filename);
          sentenceAudioAttached = true;
        } else {
          warnings.push(t('capture.ttsNoResponse', { reason: tts.error }));
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'tts';
        warnings.push(t('capture.ttsNoResponse', { reason }));
      }
    }
  } else if (sentenceAudioField && options.fromRetry) {
    // Three sources for the retry's clip, best first:
    //  1. carriedAudio — the first attempt resolved it from the ring buffer
    //     and stashed it on the pending row.
    //  2. request.audio — the CONTENT SCRIPT supplied the clip itself, so it
    //     rides along with the stored request. Skipping this (previous bug)
    //     dropped the human clip and fell back to TTS with a false warning.
    //  3. neither → deterministic TTS fallback, announced visibly.
    const carried =
      options.carriedAudio ??
      (request.audio
        ? {
            dataUrl: request.audio,
            mime: /data:([^;]+)/.exec(request.audio)?.[1] ?? 'audio/webm',
          }
        : null);
    if (carried) {
      try {
        const filename = safeFilename(request.token, extForMime(carried.mime));
        await ankiConnect.storeMediaFile(
          filename,
          dataUrlToBase64(carried.dataUrl),
          mapping.ankiUrl,
          mapping.apiKey,
        );
        fields[sentenceAudioField] = withSound(fields[sentenceAudioField], filename);
        sentenceAudioAttached = true;
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'audio';
        warnings.push(t('capture.carriedAudioStoreFailed', { reason }));
      }
    } else {
      warnings.push(t('capture.retryTts'));
      try {
        const tts = await generateTtsAudio(request.sentence);
        if (tts.ok) {
          const filename = safeFilename(`${request.token}_sentence`, extForMime(tts.mime));
          const data = dataUrlToBase64(tts.dataUrl);
          await ankiConnect.storeMediaFile(filename, data, mapping.ankiUrl, mapping.apiKey);
          fields[sentenceAudioField] = withSound(fields[sentenceAudioField], filename);
          sentenceAudioAttached = true;
        } else {
          warnings.push(t('capture.ttsNoResponse', { reason: tts.error }));
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'tts';
        warnings.push(t('capture.ttsNoResponse', { reason }));
      }
    }
  }
  if (sentenceAudioAttached) storedMedia.audio = true;

  // 2) Word audio: prefer the multi-source enrichment URLs (Forvo /
  //    Cambridge MP3 / Oxford MP3 / Wikimedia / Google TTS fallback),
  //    tried in order, over the synthesised TTS path. Real human
  //    pronunciation always wins for vocabulary cards.
  if (wordAudioField) {
    const headword = ctx.request.token;
    let attached = false;
    if (ctx.wordAudioUrls.length > 0) {
      // Bounded fetch through the guarded path: the URLs come out of
      // scraped pages, so they get the same public-https gate, per-hop
      // redirect validation, timeout and size cap as anything else we
      // download inside the service worker. The extension comes from the
      // content-type (then the URL), so a Wikimedia `.ogg` no longer lands
      // in Anki as `…​.mp3`. attachMedia walks every candidate: a dead host
      // (404 from the free-dictionary API, live-verified) falls through to
      // the next recording instead of emptying the field.
      const stored = await attachMedia(
        mapping,
        ctx.wordAudioUrls,
        'audio',
        headword,
        (filename) => {
          fields[wordAudioField] = withSound(fields[wordAudioField], filename);
          attached = true;
        },
      );
      if (!stored) {
        // Every enrichment URL failed to download: the usual reason is the
        // host permission for those sources, so the notice points at Site
        // access (prototype wording, both locales).
        warnings.push(t('app.noWordAudioAccess'));
      }
    }
    if (!attached) {
      // Fall back to TTS synthesis when the enrichment chain didn't
      // ship a usable URL or the download failed.
      try {
        const tts = await generateTtsAudio(headword);
        if (tts.ok) {
          const filename = safeFilename(headword, extForMime(tts.mime));
          const data = dataUrlToBase64(tts.dataUrl);
          await ankiConnect.storeMediaFile(filename, data, mapping.ankiUrl, mapping.apiKey);
          fields[wordAudioField] = withSound(fields[wordAudioField], filename);
          storedMedia.audio = true;
        } else {
          warnings.push(t('app.noWordAudio'));
        }
      } catch (err) {
        // No source and no synthesis: nothing to play. The user-facing line
        // says what to turn on; the raw reason stays in the worker log.
        console.warn('[Kivara Lingo] word audio failed:', err);
        warnings.push(t('app.noWordAudio'));
      }
    }
    if (attached) storedMedia.audio = true;
  }

  // Legacy `tts` source path: only fire when the user mapped a field to the
  // legacy alias *without* also mapping `sentence-audio`, otherwise we'd
  // double-attach audio.
  const legacyTtsField = fieldMapping.find(([, s]) => s === 'tts')?.[0];
  if (legacyTtsField && legacyTtsField !== wordAudioField && !sentenceAudioAttached) {
    const ttsText = fields[legacyTtsField] || request.sentence;
    if (ttsText) {
      try {
        const tts = await generateTtsAudio(ttsText);
        if (tts.ok) {
          const filename = safeFilename(request.token, extForMime(tts.mime));
          const data = dataUrlToBase64(tts.dataUrl);
          await ankiConnect.storeMediaFile(filename, data, mapping.ankiUrl, mapping.apiKey);
          fields[legacyTtsField] = withSound(fields[legacyTtsField], filename);
          storedMedia.audio = true;
        } else {
          warnings.push(t('capture.ttsNoResponse', { reason: tts.error }));
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'tts';
        warnings.push(t('capture.ttsNoResponse', { reason }));
      }
    }
  }

  // A mapped meaning field that resolves empty is visible, never silent.
  // Only word-gloss sources count (a `manual` field is empty by design),
  // and the check mirrors resolveField: `bilingual` falls back to
  // `translation`, while a legacy `dictionary` field named for the
  // sentence translation carries the SENTENCE, not the word gloss — so
  // it does not count as this card's meaning. The warning fires only
  // when NO mapped gloss field received the word's meaning.
  const meaningFields = fieldMapping
    .filter(([field, source]) =>
      source === 'bilingual'
      || (source === 'dictionary'
        && /biling/.test(field.toLowerCase())
        && !/translation|traducci/i.test(field.toLowerCase())))
    .map(([field]) => field);
  if (meaningFields.length > 0
    && meaningFields.every((field) => !String(fields[field] ?? '').trim())) {
    warnings.push(t('capture.meaningMissing'));
  }

  // D3: the sense tag is ALWAYS derived from the final published primary
  // gloss (never an earlier intent that lost reconciliation). No valid gloss
  // → no stale kivara::sense:: tag.
  if (!phraseSave) {
    const withoutSense = tags.filter((tag) => !tag.startsWith('kivara::sense::'));
    const publishedGloss = publishedPrimaryGloss(fields, mapping, ctx);
    tags = publishedGloss
      ? [...withoutSense, senseTag(publishedGloss)]
      : withoutSense;
  }

  const retryRequest: CreateCardRequest = { ...request, lang, language: lang, kind, deck };
  const notePayload = {
    deckName: deck,
    modelName: mapping.modelName,
    fields,
    tags,
    // Single-upload rule: media already lives on the Anki side via
    // storeMediaFile + [sound:]/<img> field references above. Passing
    // picture[]/audio[] here would re-upload every blob.
    // The background decides: an explicit create may duplicate on purpose.
    options: { allowDuplicate: request.forceNewSense === true, duplicateScope: 'deck' as const },
  };
  try {
    let noteId: number | undefined;
    try {
      noteId = await ankiConnect.addNote(notePayload, mapping.ankiUrl, mapping.apiKey);
    } catch (err) {
      // A brand-new Anki may be missing BOTH the model and the deck. Each
      // failure is one-time and self-healing: create the missing piece and
      // retry, and if THAT attempt fails for the other piece, rescue it too
      // (max once each) before the final retry. The path only runs on
      // failure, so an existing deck/model costs zero extra calls.
      let failure: unknown = err;
      let rescuedDeck = false;
      let rescuedModel = false;
      // At most two rescues (deck + model) plus the final note attempt.
      for (let round = 0; round < 3; round += 1) {
        const message = failure instanceof Error ? failure.message : String(failure);
        try {
          if (/deck .+ was not found/i.test(message) && !rescuedDeck) {
            rescuedDeck = true;
            await ankiConnect.createDeck(deck, mapping.ankiUrl, mapping.apiKey);
          } else if (
            /model .+ was not found/i.test(message)
            && (mapping.modelName ?? '') === KIVARA_MODEL_NAME
            && !rescuedModel
          ) {
            rescuedModel = true;
            const ensured = await ensureKivaraModel(mapping.ankiUrl, mapping.apiKey, mapping.frontStyle);
            if (!ensured.ok) break;
          } else {
            break;
          }
        } catch {
          // A failed creation cannot be rescued further: surface the ORIGINAL
          // addNote error, which is what the caller needs to see.
          break;
        }
        try {
          noteId = await ankiConnect.addNote(notePayload, mapping.ankiUrl, mapping.apiKey);
          // Success — the note id is set; leave the outer catch.
          break;
        } catch (retryErr) {
          failure = retryErr;
        }
      }
      if (noteId == null) throw err;
    }
    const createdNoteId: number = noteId;
    // Record success in dedup ledger (per-deck — see pre-check above).
    try {
      await getDB().saved_notes.put({
        token: request.token,
        language: lang,
        sentence: request.sentence,
        deckName: deck,
        ankiNoteId: createdNoteId,
        cardId: request.cardId,
        createdAt: Date.now(),
      });
    } catch {
      // best-effort — ignore IndexedDB errors
    }
    // If this success resolves a pending retry row, drop the row's stored
    // audio with it (the delete below handles the row itself).
    const out: CreateCardResponse = { ok: true, noteId: createdNoteId, warnings };
    await registryOutcome(out, { ...storedMedia });
    return out;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'addNote failed';
    // Queue for retry by the alarm — but NOT when this call already IS a
    // retry: createCardFromRequest would otherwise add a second row on
    // every failed attempt (row N fails → retry creates row N+1 → both
    // retry → exponential row growth). The retry loop updates the
    // existing row in place instead (see retryPendingNotes).
    // Permanent errors (bad API key, Anki validation, HTTP 4xx/5xx) are
    // never queued: retrying them burns the alarm budget for nothing.
    // Only transport-level failures (NETWORK / TIMEOUT — Anki closed,
    // sleeping, unreachable) earn a queue slot.
    const retryable =
      err instanceof AnkiConnectError &&
      (err.code === 'NETWORK' || err.code === 'TIMEOUT');
    if (!options.fromRetry && retryable) {
      // Stash the resolved live-audio clip on the pending row when we have
      // one: the retry runs minutes later when the ring buffer no longer
      // holds the cue. Without this the retry would either re-slice live
      // audio (wrong phrase) or fall back to TTS silently. resolveAudio was
      // already called above for the sentence-audio field — re-resolve it
      // cheaply here is wrong (buffer may have moved); instead we capture
      // the clip the FIRST attempt resolved by re-running resolveAudio
      // against the CURRENT buffer only when the failure happened at
      // addNote time (media already uploaded, buffer still warm). If that
      // fails, resolvedAudio stays null and the retry warns visibly.
      // Carry the clip the first attempt actually resolved. No re-slice:
      // resolveAudio would read the CURRENT buffer (wrong phrase by now).
      // Skip when the caller supplied the clip on the request itself —
      // request.audio already rides along, storing it twice wastes space.
      const resolvedAudio =
        !request.audio && firstAttemptClip ? firstAttemptClip : null;
      try {
        await getDB().pending_notes.add({
          request: retryRequest,
          retries: 0,
          lastError: message,
          createdAt: Date.now(),
          nextAttemptAt: Date.now() + 60_000,
          resolvedAudio,
        });
      } catch {
        // ignore
      }
    }
    const out: CreateCardResponse = {
      ok: false,
      error: message,
      // Classified HERE, where the original error object exists: the panel
      // translates the code instead of re-guessing provider wording. The
      // transport code is the precise answer — the message may have been
      // rewritten or may name "AnkiConnect" itself, which the text patterns
      // cannot read as a transport failure.
      errorCode: classifyCardError(
        message,
        err instanceof AnkiConnectError ? err.code : undefined,
      ),
      warnings,
      queued: retryable,
    };
    await registryOutcome(out);
    return out;
  }
}

/** Drain the pending queue. Called by `chrome.alarms`.
 *
 * Hard cap: a row that fails MAX_RETRIES times is dropped with its last
 * error preserved in the console — otherwise a permanently-dead Anki
 * (wrong URL forever, revoked key) retries once a minute forever and the
 * queue grows without bound. Transport-only retry (the queue only ever
 * holds NETWORK/TIMEOUT rows — see createCardFromRequest).
 */
const MAX_RETRIES = 10;

/**
 * One pass at a time.
 *
 * The alarm fires every minute; with a slow Anki or a queued backlog a single
 * pass can run longer than that — media extraction, DB writes, an HTTP
 * round trip per note. Without this flag the NEXT alarm would start a second
 * pass over the SAME rows while the first was still running, and two passes
 * creating the same card is exactly the duplicate the queue exists to avoid.
 * The backoff already reschedules a row for later, so skipping a pass is free.
 */
let retryInFlight = false;

export async function retryPendingNotes(
  mapping: AnkiMapping,
  capture: CaptureSettings = DEFAULT_CAPTURE,
): Promise<{ retried: number; succeeded: number }> {
  if (retryInFlight) {
    console.info('[Kivara Lingo] retry pass already in flight, skipping this alarm');
    return { retried: 0, succeeded: 0 };
  }
  retryInFlight = true;
  try {
    return await drainPendingNotes(mapping, capture);
  } finally {
    retryInFlight = false;
  }
}

async function drainPendingNotes(
  mapping: AnkiMapping,
  capture: CaptureSettings,
): Promise<{ retried: number; succeeded: number }> {
  const db = getDB();
  const now = Date.now();
  let retried = 0;
  let succeeded = 0;
  let rows: PendingNoteRow[] = [];
  try {
    rows = await db.pending_notes.where('nextAttemptAt').belowOrEqual(now).toArray();
  } catch {
    return { retried: 0, succeeded: 0 };
  }
  for (const row of rows) {
    if (!row.id) continue;
    // Dead row: too many attempts. Drop it so the queue can't grow
    // forever against a permanently-dead Anki endpoint.
    if (row.retries >= MAX_RETRIES) {
      try {
        await db.pending_notes.delete(row.id);
        if (row.request?.cardId) {
          const card = await cardRegistry.get(row.request.cardId);
          if (card) {
            await cardRegistry.patch(row.request.cardId, markFailed(card, row.lastError ?? 'max retries'));
          }
        }
        console.warn('[Kivara Lingo] dropping pending note after max retries', {
          token: row.request?.token,
          lastError: row.lastError,
        });
      } catch {
        // ignore
      }
      continue;
    }
    retried += 1;
    // Apply the panel's quick-edit: the registry row was patched while this
    // row waited, but the Dexie request still holds the pre-edit text. The
    // same merge `retryCard` does — sentence verbatim, personal note as the
    // contextual gloss the rebuild reads for the bilingual field.
    let retryRequest = row.request;
    let registryKey: string | undefined;
    if (row.request?.cardId) {
      try {
        const card = await cardRegistry.get(row.request.cardId);
        if (card) {
          registryKey = card.identityKey;
          retryRequest = {
            ...row.request,
            sentence: card.sentence || row.request.sentence,
            ...(card.note !== undefined ? { contextGloss: card.note } : {}),
          };
        }
      } catch {
        // No readable registry: replay the queued request verbatim.
      }
    }
    // Skip the live-audio re-extraction on retry: resolveAudio slices the
    // CURRENT ring-buffer window, but the cue's audio played minutes ago —
    // re-slicing now captures whatever is playing instead of the phrase.
    // The pending row carries the first attempt's resolved clip forward
    // (resolvedAudio); without it we fall back to deterministic TTS with
    // a visible warning (see the fromRetry branch in the audio section).
    const result = await createCardFromRequest(retryRequest, mapping, capture, {
      fromRetry: true,
      retryRowId: row.id,
      carriedAudio: row.resolvedAudio ?? null,
    });
    if (result.ok) {
      try {
        await db.pending_notes.delete(row.id);
        succeeded += 1;
      } catch {
        // ignore
      }
      // A drained retry that CREATED the note must paint the word saved on
      // the page (bloque 4): broadcast CARD_SAVED to every tab, the same
      // shape as DICT_PACKS_CHANGED. A reused note emits nothing (this
      // request did not create it) and a phrase-level scene owns no lemma.
      if (!result.reused && row.request?.cardId) {
        try {
          const phrase = retryRequest.phraseLevel ?? isPhraseLevelSave(retryRequest.token ?? '');
          if (!phrase) {
            const tabs = await chrome.tabs.query({});
            await Promise.all(tabs.map(async (tab) => {
              if (tab.id == null) return;
              try {
                await chrome.tabs.sendMessage(tab.id, {
                  type: 'CARD_SAVED',
                  token: retryRequest.token,
                  noteId: result.noteId,
                  // The registry row's lemma wins; the queued request's own
                  // key next; the surface lowercased last (same fallback
                  // findExistingByWord uses).
                  identityKey: registryKey
                    || (retryRequest.identityKey ?? '').trim().toLowerCase()
                    || (retryRequest.token ?? '').trim().toLowerCase(),
                });
              } catch {
                // No content script on this tab — fine.
              }
            }));
          }
        } catch {
          // SW tearing down: painting is best-effort, the note exists.
        }
      }
    } else {
      const nextRetries = row.retries + 1;
      const backoffMs = Math.min(60_000 * 30, 60_000 * Math.pow(2, nextRetries));
      try {
        await db.pending_notes.update(row.id, {
          retries: nextRetries,
          lastError: result.error ?? 'unknown',
          nextAttemptAt: Date.now() + backoffMs,
        });
      } catch {
        // ignore
      }
    }
  }
  return { retried, succeeded };
}
