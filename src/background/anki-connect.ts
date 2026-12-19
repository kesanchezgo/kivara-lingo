import { t } from '../shared/i18n/sw';
import { isLoopbackAnkiUrl } from '../shared/anki-host';
/// <reference types="chrome" />

const DEFAULT_URL = 'http://127.0.0.1:8765';
const DEFAULT_VERSION = 6;
const DEFAULT_TIMEOUT_MS = 4000;

export type AnkiErrorCode = 'NETWORK' | 'CORS' | 'TIMEOUT' | 'HTTP' | 'ANKI' | 'API_KEY' | 'LOOPBACK_REFUSED';

export class AnkiConnectError extends Error {
  constructor(message: string, public readonly code?: AnkiErrorCode) {
    super(message);
    this.name = 'AnkiConnectError';
  }
}

/**
 * Normalize the user-entered URL. AnkiConnect listens on
 * `http://127.0.0.1:8765` by default; we accept several common shapes
 * (`localhost`, missing port, missing scheme, trailing slash) so that
 * the user never sees "sin conexión" because of a tiny typo.
 *
 * SCOPE, on purpose: the manifest's host_permissions only cover localhost
 * (`http://127.0.0.1/*`, `http://localhost/*`) — any local PORT is allowed, an
 * Anki on another machine is not, and its fetch would hit CORS from the
 * service worker. A remote Anki needs `optional_host_permissions` plus
 * `chrome.permissions.request()`; see IMPLEMENTATION.md §11.0.
 */
function normalizeUrl(raw?: string): string {
  let url = (raw ?? '').trim();
  if (!url) return DEFAULT_URL;
  if (!/^https?:\/\//i.test(url)) url = 'http://' + url;
  // Strip trailing slash so fetch() doesn't 404 on the root handler.
  url = url.replace(/\/+$/, '');
  // Add the default port when missing on a localhost-style URL. `[::1]`
  // counts here: `URL.hostname` keeps the brackets, and the review's #10
  // was that a user typing `[::1]` got accepted (isLoopbackAnkiUrl passes)
  // but the fetch 404'd because the port was never defaulted. The regex
  // includes the bracketed form so the same default applies.
  if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(url)) {
    if (!/:\d+$/.test(url)) url = url + ':8765';
  }
  return url;
}

/**
 * Pair (127.0.0.1, localhost). When the user-entered URL only covers
 * one we'll automatically try the other on a network failure — useful
 * when AnkiConnect binds only to `localhost` (or vice versa).
 */
function fallbackUrls(url: string): string[] {
  const out = [url];
  if (url.includes('127.0.0.1')) {
    out.push(url.replace('127.0.0.1', 'localhost'));
  } else if (url.includes('localhost')) {
    out.push(url.replace('localhost', '127.0.0.1'));
  }
  return out;
}

interface InvokeOptions {
  url?: string;
  apiKey?: string;
  timeoutMs?: number;
  /** Media-heavy calls (addNote with audio+picture) need a longer budget
   * than the 4 s default — a slow Anki that created the note but answered
   * late used to read as TIMEOUT, and the localhost fallback then created
   * the SAME note a second time. Callers carrying media pass a higher
   * timeout instead of risking a duplicate. */
  /**
   * Whether the request may be retried against the other spelling of the same
   * Anki (127.0.0.1 ↔ localhost).
   *
   * Read-only actions can: a `deckNames` that times out means nothing
   * happened, and retrying costs a fraction of a second. An action that
   * CREATES something cannot: `addNote` timing out after Anki already stored
   * the note means a retry creates the duplicate the user then sees as
   * "card already added" — a false report of a failure for a card that is
   * actually in the collection. Those actions set this false, so a TIMEOUT or
   * a connection failure is thrown rather than replayed.
   */
  allowFallbackRetry?: boolean;
}

async function invokeOnce<T = unknown>(
  action: string,
  params: Record<string, unknown>,
  url: string,
  apiKey: string | undefined,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  const body = JSON.stringify({
    action,
    version: DEFAULT_VERSION,
    params,
    ...(apiKey ? { key: apiKey } : {}),
  });

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: controller.signal,
    });
  } catch (err: unknown) {
    clearTimeout(timeout);
    const reason = err instanceof Error ? err.message : String(err);
    const aborted = err instanceof DOMException && err.name === 'AbortError';
    if (aborted) {
      throw new AnkiConnectError(
        t('anki.timeout', { ms: timeoutMs }),
        'TIMEOUT',
      );
    }
    // Distinguish CORS-style failures from outright "host unreachable".
    // Chrome reports both as "Failed to fetch" — the most actionable
    // tip is the same in both cases (open Anki, install AnkiConnect,
    // check the URL).
    throw new AnkiConnectError(
      t('anki.network', { reason }),
      'NETWORK',
    );
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    throw new AnkiConnectError(t('anki.http', { status: response.status }), 'HTTP');
  }

  const res = await response.json().catch((parseErr: unknown) => {
    // A response with a non-JSON body (plain-text 200, a captive portal
    // intercepting, an empty-body tunnel) — this is NOT a transient
    // network failure to retry. The audit's finding was: on this path
    // the error class was UNKNOWN, so `invoke()`'s retry filter dropped
    // it into the "always retry" branch and `addNote` (a write) fell
    // through to the fallback URL, creating a second note via a channel
    // it should not even have tried.
    throw new AnkiConnectError(
      t('anki.unreadable', {
        reason: parseErr instanceof Error ? parseErr.message : String(parseErr),
        url,
      }),
      'HTTP',
    );
  });
  const json = res as { result: T; error: string | null };
  if (json.error) {
    const msg = json.error;
    if (/api ?key|valid key/i.test(msg)) {
      throw new AnkiConnectError(
        t('anki.apiKeyRequired'),
        'API_KEY',
      );
    }
    throw new AnkiConnectError(msg, 'ANKI');
  }
  return json.result;
}

async function invoke<T = unknown>(
  action: string,
  params: Record<string, unknown> = {},
  opts: InvokeOptions = {},
): Promise<T> {
  // Loopback is enforced HERE, not only at rule-refresh time. A remote URL
  // saved into `ankiUrl` (older build, hand-edited flag, migration gone
  // wrong) used to be caught by `refreshAnkiOriginRules` — which just left
  // the DNR rule in place — and then this code fetched it anyway, which is
  // what PRIVACY.md explicitly says must not happen. All callers pass
  // through here, so this is where the contract holds.
  //
  // NORMALIZATION FIRST, VALIDATION SECOND. `isLoopbackAnkiUrl` calls
  // `new URL(raw)`, which does NOT accept the forms the UI tolerates
  // (e.g. "127.0.0.1:8765" with no scheme). Reviewing this commit, the
  // check had been placed BEFORE `normalizeUrl`, so a legitimate
  // loopback URL with no scheme was rejected by the guard that exists
  // to accept loopbacks, and routed to LOOPBACK_REFUSED. There is no
  // way to accidentally validate a URL the user typed AFTER we
  // normalize it — the loopback rule applies to what we FETCH.
  const primary = normalizeUrl(opts.url);
  if (opts.url != null && opts.url !== '' && !isLoopbackAnkiUrl(primary)) {
    throw new AnkiConnectError(t('anki.loopbackRefused'), 'LOOPBACK_REFUSED');
  }
  const urls = fallbackUrls(primary);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let lastErr: unknown = null;
  for (const url of urls) {
    try {
      return await invokeOnce<T>(action, params, url, opts.apiKey, timeoutMs);
    } catch (err) {
      lastErr = err;
      // AllowFallbackRetry:false means "this call has a SIDE EFFECT that
      // may already have landed" — a write action. On a single attempt
      // that may have completed, a SECOND call to the fallback URL is a
      // duplicate write, not a retry: the audit caught this as "addNote
      // creates the note twice, second run reports 'duplicate' as the"
      // error". Throw immediately — do not let the fallback URL run.
      //
      // The previous filter listed only TIMEOUT/NETWORK/CORS: an
      // AnkiConnectError with OTHER codes (and, in the audit's example,
      // a skin of HTML that parsed into a SyntaxError) fell through to
      // the retry below and the second request went out. Every failure
      // of a write must stop here.
      if (opts.allowFallbackRetry === false) {
        throw err;
      }
      if (
        err instanceof AnkiConnectError &&
        (err.code === 'HTTP' || err.code === 'ANKI' || err.code === 'API_KEY')
      ) {
        throw err;
      }
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new AnkiConnectError(t('anki.unknown'), 'NETWORK');
}

export interface AnkiNote {
  deckName: string;
  modelName: string;
  fields: Record<string, string>;
  tags?: string[];
  audio?: AnkiMedia[];
  picture?: AnkiMedia[];
  options?: {
    allowDuplicate?: boolean;
    duplicateScope?: 'deck' | 'collection';
    duplicateScopeOptions?: {
      deckName?: string;
      checkChildren?: boolean;
      checkAllModels?: boolean;
    };
  };
}

export interface AnkiMedia {
  filename: string;
  data: string; // base64
  fields: string[];
}

export interface AnkiPingOk { ok: true; version: number; }
export interface AnkiPingErr { ok: false; error: string; code?: AnkiErrorCode; }
export type AnkiPingResult = AnkiPingOk | AnkiPingErr;

/** Subset of AnkiConnect's `cardsInfo` response the extension reads. */
export interface AnkiCardInfo {
  cardId: number;
  noteId: number;
  deckName: string;
  modelName: string;
  fields: Record<string, { value: string; order: number }>;
  /** Current interval in days. */
  interval: number;
  factor: number;
  reps: number;
  lapses: number;
  queue: number;
  due: number;
}

/**
 * Subset of a `notesInfo` record the extension reads: the note id, its fields
 * (the headword lives here), its tags and the ids of its cards. `cards` is the
 * join key that maps a note to the maturity/seen predicates' card-id answers.
 * `noteId` is null when Anki no longer has the note (AnkiConnect answers the
 * request anyway), and `tags` is what identifies a note this extension wrote.
 */
export interface AnkiNoteInfo {
  noteId: number | null;
  fields: Record<string, { value: string }>;
  tags?: string[];
  cards?: number[];
}

export const ankiConnect = {
  async ping(url?: string, apiKey?: string): Promise<AnkiPingResult> {
    try {
      const version = await invoke<number>('version', {}, { url, apiKey, timeoutMs: 2000 });
      return { ok: true, version };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Error desconocido';
      const code = err instanceof AnkiConnectError ? err.code : undefined;
      return { ok: false, error: message, code };
    }
  },

  async deckNames(url?: string, apiKey?: string): Promise<string[]> {
    return invoke<string[]>('deckNames', {}, { url, apiKey });
  },

  async modelNames(url?: string, apiKey?: string): Promise<string[]> {
    return invoke<string[]>('modelNames', {}, { url, apiKey });
  },

  async modelFieldNames(modelName: string, url?: string, apiKey?: string): Promise<string[]> {
    return invoke<string[]>('modelFieldNames', { modelName }, { url, apiKey });
  },

  /**
   * Append a field to an existing model (non-destructive migration: existing
   * notes are preserved). AnkiConnect v6 action `modelFieldAdd` with
   * `{ modelName, fieldName }` — the index is optional and omitted so the
   * field lands at the end in the order the migration adds them.
   */
  async modelFieldAdd(
    modelName: string,
    fieldName: string,
    url?: string,
    apiKey?: string,
  ): Promise<null> {
    return invoke<null>(
      'modelFieldAdd',
      { modelName, fieldName },
      { url, apiKey, allowFallbackRetry: false },
    );
  },

  async addNote(note: AnkiNote, url?: string, apiKey?: string): Promise<number> {
    // Media travels as [sound:]/<img> field references after storeMediaFile
    // (single-upload rule — note.audio/picture are always empty now), so the
    // old `hasMedia` gate on those arrays never fires. Detect media from the
    // FIELD TEXT instead: a note carrying audio or an image routinely exceeds
    // the 4 s default on a cold Anki, and a slow-but-created note reads as
    // TIMEOUT — then the 127.0.0.1↔localhost fallback creates it a SECOND
    // time. 15 s keeps the duplicate path shut in practice.
    const fieldText = Object.values(note.fields ?? {}).join(' ');
    const hasMedia = /\[sound:|\<img/i.test(fieldText);
    return invoke<number>('addNote', { note }, {
      url,
      apiKey,
      timeoutMs: hasMedia ? 15000 : undefined,
      // A note that was stored and answered late must NOT be replayed on the
      // fallback URL: that is how a user gets a duplicate card reported as an
      // error.
      allowFallbackRetry: false,
    });
  },

  /**
   * Patch one or more fields on an existing note in-place. Used by the
   * `recapture_frame` hotkey so the user can replace a bad auto-captured
   * frame without having to re-save the whole card.
   *
   * Note: AnkiConnect's `updateNoteFields` action takes the same shape as
   * `addNote` but only the `id` + `fields` are honoured.
   */
  async updateNoteFields(
    noteId: number,
    fields: Record<string, string>,
    url?: string,
    apiKey?: string,
  ): Promise<null> {
    return invoke<null>(
      'updateNoteFields',
      { note: { id: noteId, fields } },
      { url, apiKey, allowFallbackRetry: false },
    );
  },

  async storeMediaFile(
    filename: string,
    dataBase64: string,
    url?: string,
    apiKey?: string,
  ): Promise<string> {
    return invoke<string>('storeMediaFile', { filename, data: dataBase64 }, { url, apiKey, allowFallbackRetry: false });
  },

  async createDeck(deck: string, url?: string, apiKey?: string): Promise<number> {
    return invoke<number>('createDeck', { deck }, { url, apiKey, allowFallbackRetry: false });
  },

  /** Install a note model (ANKI_ENSURE_MODEL). The definition shape mirrors
   * the add-on's `createModel` action: modelName, inOrderFields,
   * cardTemplates, css, isCloze. */
  async createModel(
    model: {
      modelName: string;
      inOrderFields: string[];
      cardTemplates: Array<{ Name: string; Front: string; Back: string }>;
      css?: string;
      isCloze?: boolean;
    },
    url?: string,
    apiKey?: string,
  ): Promise<string | null> {
    return invoke<string | null>('createModel', { ...model, isCloze: model.isCloze ?? false }, { url, apiKey, allowFallbackRetry: false });
  },

  /**
   * Read a model's card templates (repair check in ensureKivaraModel).
   * REAL AnkiConnect v6 shape: an OBJECT keyed by template name —
   * `{ "Card 1": { Front, Back } }` — NOT an array. (Verified against the
   * live add-on; an array-typed client here throws on `.find`.)
   */
  async modelTemplates(
    modelName: string,
    url?: string,
    apiKey?: string,
  ): Promise<Record<string, { Front: string; Back: string }>> {
    return invoke<Record<string, { Front: string; Back: string }>>(
      'modelTemplates', { modelName }, { url, apiKey, allowFallbackRetry: false },
    );
  },

  /**
   * Replace a model's card templates (the nested-`<img>` repair).
   * REAL v6 param shape: `{ model: { name, templates: Record<name, tpl> } }`
   * — the key is `templates` and the value an OBJECT keyed by template
   * name, NOT a `cardTemplates` array (that is `createModel`'s shape).
   */
  async updateModelTemplates(
    modelName: string,
    templates: Record<string, { Front: string; Back: string }>,
    url?: string,
    apiKey?: string,
  ): Promise<null> {
    return invoke<null>(
      'updateModelTemplates', { model: { name: modelName, templates } },
      { url, apiKey, allowFallbackRetry: false },
    );
  },

  /** Replace a model's CSS (rides along with the template repair). */
  /**
   * Read a model's stylesheet (styling-repair check in ensureKivaraModel).
   * REAL AnkiConnect v6 shape: `{ css: string }`.
   */
  async modelStyling(
    modelName: string,
    url?: string,
    apiKey?: string,
  ): Promise<{ css: string } | null> {
    return invoke<{ css: string } | null>(
      'modelStyling', { modelName }, { url, apiKey, allowFallbackRetry: false },
    );
  },

  async updateModelStyling(
    modelName: string,
    css: string,
    url?: string,
    apiKey?: string,
  ): Promise<null> {
    return invoke<null>(
      'updateModelStyling', { model: { name: modelName, css } },
      { url, apiKey, allowFallbackRetry: false },
    );
  },

  /**
   * Find note IDs matching a query. Used to check which words the user
   * already has in their deck so the overlay can mark them as "saved" from
   * the start (green highlight + check icon) without the user needing to
   * hover each one.
   */
  async findNotes(query: string, url?: string, apiKey?: string): Promise<number[]> {
    return invoke<number[]>('findNotes', { query }, { url, apiKey });
  },

  /**
   * Get the content of specific notes by ID. Used alongside `findNotes` to
   * extract the saved word values and, for the F5 snapshot, the note's card
   * ids. `notesInfo` takes note ids only: no `render` is ever requested, so no
   * card template is rendered by Anki.
   */
  async notesInfo(notes: number[], url?: string, apiKey?: string): Promise<AnkiNoteInfo[]> {
    return invoke<AnkiNoteInfo[]>('notesInfo', { notes }, { url, apiKey });
  },

  /**
   * Delete notes by id (Undo). Idempotent on Anki's side: a note that no
   * longer exists is not an error there, so the caller can treat the undo as
   * complete. A write — never replayed on the loopback fallback.
   */
  async deleteNotes(notes: number[], url?: string, apiKey?: string): Promise<null> {
    return invoke<null>('deleteNotes', { notes }, { url, apiKey, allowFallbackRetry: false });
  },

  /** Add tags to existing notes without touching their fields. */
  /** AnkiConnect takes `tags` as ONE space-separated string; an array is
   * rejected by the add-on (and silently ignored by some builds). */
  async addTags(tags: string[], notes: number[], url?: string, apiKey?: string): Promise<null> {
    return invoke<null>(
      'addTags',
      { tags: tags.join(' '), notes },
      { url, apiKey, allowFallbackRetry: false },
    );
  },

  /**
   * Open Anki's own browser on a search. Returns the matching note ids on
   * recent AnkiConnect versions; the UI only needs the side effect.
   */
  async guiBrowse(query: string, url?: string, apiKey?: string): Promise<number[]> {
    return invoke<number[]>('guiBrowse', { query }, { url, apiKey, allowFallbackRetry: false });
  },

  /** Find card ids matching a query (read-only). */
  async findCards(query: string, url?: string, apiKey?: string): Promise<number[]> {
    return invoke<number[]>('findCards', { query }, { url, apiKey });
  },

  /** Card scheduling data (interval/reps/lapses) plus the note fields. */
  async cardsInfo(cards: number[], url?: string, apiKey?: string): Promise<AnkiCardInfo[]> {
    return invoke<AnkiCardInfo[]>('cardsInfo', { cards }, { url, apiKey });
  },
};

/** Strip the `data:...;base64,` prefix from a data URL. */
export function dataUrlToBase64(dataUrl: string): string {
  const idx = dataUrl.indexOf(',');
  return idx === -1 ? dataUrl : dataUrl.slice(idx + 1);
}
