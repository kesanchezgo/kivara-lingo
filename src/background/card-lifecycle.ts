/**
 * Card lifecycle commands: retry one, retry all, dismiss (docs/REDESIGN-V2.md
 * §4.6, H10).
 *
 * The engine queue (`pending_notes` in Dexie) still owns the retry timing; the
 * registry mirrors it. A card is linked to its pending row through
 * `request.cardId`, which the CREATE_CARD handler stamps on every request.
 */

import type {
  AnkiDeleteNoteResponse,
  AnkiMapping,
  CaptureSettings,
  CardDismissResponse,
  CardRetryAllResponse,
  CardRetryResponse,
  CreateCardRequest,
  MediaInfo,
} from '../shared/types';
import { t } from '../shared/i18n/sw';
import { beginRetry, isPending, mediaFromSource, registryRowFromRequest, type RecentCard } from '../shared/cards';
import { buildIdentityNoteQuery } from '../shared/anki-search';
import { getDB } from '../shared/db';
import { profileLangOf, removeAnkiWord } from '../shared/study/wordStatus';
import { ankiConnect } from './anki-connect';
import { cardRegistry } from './card-registry';
import { createCardFromRequest, retryPendingNotes } from './capture-orchestrator';
import { deleteNote } from './card-actions';

function mappingForCard(mapping: AnkiMapping, card: RecentCard): AnkiMapping {
  return {
    ...mapping,
    deckName: card.deck || mapping.decks?.[card.lang] || mapping.deckName,
  };
}

function mediaForCard(card: RecentCard): MediaInfo | undefined {
  return mediaFromSource(card.source);
}

async function findPendingRow(
  cardId: string,
): Promise<{ id?: number; request: CreateCardRequest; retries: number; resolvedAudio?: { dataUrl: string; mime: string } | null } | undefined> {
  try {
    const rows = await getDB().pending_notes.toArray();
    return rows.find((row) => row.request?.cardId === cardId);
  } catch {
    return undefined;
  }
}

/** Retry one card immediately, ignoring its scheduled wait. */
export async function retryCard(
  id: string,
  mapping: AnkiMapping,
  capture: CaptureSettings,
): Promise<CardRetryResponse> {
  const card = await cardRegistry.get(id);
  if (!card) return { ok: false, error: 'unknown card' };
  if (card.status === 'saved') return { ok: true, noteId: card.noteId };

  await cardRegistry.patch(id, beginRetry(card));
  const effective = mappingForCard(mapping, card);
  const row = await findPendingRow(id);

  if (row?.id != null) {
    // The registry row carries the panel's quick-edit (note/sentence patched
    // while queued); the Dexie row still holds the pre-edit request. Apply
    // the edit here — the note/sense field reads `contextGloss` on rebuild,
    // the same field `updateCardDetails` writes for a saved row.
    const request: CreateCardRequest = {
      ...row.request,
      cardId: id,
      sentence: card.sentence || row.request.sentence,
      ...(card.note !== undefined ? { contextGloss: card.note } : {}),
      deck: row.request.deck || card.deck,
      lang: row.request.lang ?? card.lang,
      language: row.request.lang ?? card.lang,
    };
    const result = await createCardFromRequest(request, effective, capture, {
      fromRetry: true,
      retryRowId: row.id,
      carriedAudio: row.resolvedAudio ?? null,
    });
    try {
      if (result.ok) {
        await getDB().pending_notes.delete(row.id);
      } else {
        const retries = row.retries + 1;
        await getDB().pending_notes.update(row.id, {
          retries,
          lastError: result.error ?? 'unknown',
          nextAttemptAt: Date.now() + Math.min(30 * 60_000, 60_000 * 2 ** retries),
        });
      }
    } catch {
      // best-effort: the registry already reflects the outcome
    }
    return {
      ok: result.ok,
      noteId: result.noteId,
      error: result.error,
      warnings: result.warnings,
      reused: result.reused,
    };
  }

  // No queued row (permanent failure): the registry only holds flags, never
  // the blobs (H4), so the original frame and cue clip are gone for good.
  // Rebuild the minimal request, record that the media could not be carried,
  // and let the idempotency check decide whether the note already exists.
  const request: CreateCardRequest = {
    token: card.word,
    sentence: card.sentence,
    cardId: id,
    kind: card.kind,
    lang: card.lang,
    language: card.lang,
    deck: card.deck,
    media: mediaForCard(card),
    ...registryRowFromRequest(card),
  };
  const mediaLost = card.media?.frame === true || card.media?.audio === true;
  const result = await createCardFromRequest(request, effective, capture, { fromRetry: true });
  if (!result.ok && result.queued) {
    // A manual retry that failed on transport still belongs to the alarm:
    // create the row the first attempt never had, so it is not stuck until
    // the user presses Retry again.
    try {
      await getDB().pending_notes.add({
        request,
        retries: 1,
        lastError: result.error ?? 'unknown',
        createdAt: Date.now(),
        nextAttemptAt: Date.now() + 60_000,
        resolvedAudio: null,
      });
    } catch {
      // best-effort
    }
  }
  return {
    ok: result.ok,
    noteId: result.noteId,
    error: result.error,
    warnings: result.warnings,
    reused: result.reused,
    // The retry saved a card, but not the one the first attempt intended: the
    // caller must be able to tell the user instead of letting the row lie.
    // The first attempt's media matters ONLY if THIS retry created the note;
    // a reused note was never missing anything from this save.
    mediaLost: result.ok && !result.reused && mediaLost ? true : undefined,
  };
}

/** Retry every pending card now (manual "Retry all"). */
export async function retryAllCards(
  mapping: AnkiMapping,
  capture: CaptureSettings,
): Promise<CardRetryAllResponse> {
  const pending = (await cardRegistry.list()).filter(isPending);
  let retried = 0;
  let succeeded = 0;
  for (const card of pending) {
    retried += 1;
    const result = await retryCard(card.id, mapping, capture);
    if (result.ok) succeeded += 1;
  }
  // Legacy rows written before F4 carry no cardId: the engine drain still
  // owns them, and it is idempotent for cards already in the registry.
  await retryPendingNotes(mapping, capture);
  return { ok: succeeded === retried, retried, succeeded };
}

/**
 * Dismiss a pending/failed card: drop it from the registry and cancel its
 * queued row. A card dismissed while `sending` stays out because the registry
 * patch below no-ops after the record is gone.
 */
export async function dismissCard(id: string): Promise<CardDismissResponse> {
  await cardRegistry.remove(id);
  try {
    const rows = await getDB().pending_notes.toArray();
    const own = rows.filter((row) => row.request?.cardId === id);
    for (const row of own) {
      if (row.id != null) await getDB().pending_notes.delete(row.id);
    }
  } catch {
    // No queue readable: the registry removal is still the user's intent.
  }
  return { ok: true };
}

/**
 * Undo: delete the note in Anki, drop the registry row, and remove the word
 * from the F5 interval cache (`removeAnkiWord`) so it flips back to
 * «new/estimate» at once — the next refresh would remove it anyway, but a
 * deleted card must not read as «learning» until then. The registry row is
 * the only place that knows which language the card was saved for, so it is
 * read BEFORE the removal discards it. A note deleted by hand (`gone`) is
 * the same user goal and takes the same path.
 *
 * The note must be ours before anything is deleted (issue #39): a registry
 * row proves this installation saved it, and the `kivara-lingo` / `kivara::…`
 * tag proves it for cards saved before the registry existed. An id that is
 * neither is refused with an error and never reaches `deleteNotes`.
 */
export async function undoDeleteNote(
  noteId: number,
  mapping: AnkiMapping,
  options: { origin?: 'undo'; cardId?: string } = {},
): Promise<AnkiDeleteNoteResponse> {
  // STRICT, ALWAYS (not opt-in): only a saved registry row proves the note
  // was created — not reused, not merely tagged — by this installation. The
  // row must own the noteId, and the noteId must be fresh relative to the
  // row: Anki note ids are creation timestamps, so a noteId far older than
  // the row means the note existed long before this save claimed it.
  const known = await cardRegistry.findByNoteId(noteId);
  const row = known
    ?? (options.cardId ? await cardRegistry.get(options.cardId) : undefined);
  if (!row || row.noteId !== noteId || row.status !== 'saved') {
    return { ok: false, error: t('cards.undoNotCreated') };
  }
  if (options.cardId && row.id !== options.cardId) {
    return { ok: false, error: t('cards.undoNotCreated') };
  }
  if (noteId < row.createdAt - 5 * 60_000) {
    return { ok: false, error: t('cards.undoNotCreated') };
  }
  const result = await deleteNote(noteId, mapping);
  if (result.ok) {
    await cardRegistry.removeByNoteId(noteId);
    // The saved-state caches are keyed by LEMMA, not surface: the row that
    // saved "running" stored "run". Clearing the raw word would leave the
    // word painted as saved forever.
    const key = row.identityKey || row.word;
    // A lemma can own SEVERAL notes (distinct meanings). Another live note
    // keeps the word "saved": leave the interval cache alone and tell the
    // caller, so the UI does not unpaint a word the deck still teaches.
    try {
      const wordField = Object.entries(mapping.fieldSources ?? {}).find(
        ([, s]) => s === 'selection',
      )?.[0] ?? 'Front';
      const query = buildIdentityNoteQuery({
        deckName: row.deck || mapping.deckName,
        fieldName: wordField,
        identityKey: key,
      });
      const remaining = query
        ? await ankiConnect.findNotes(query, mapping.ankiUrl, mapping.apiKey)
        : [];
      if (remaining.length > 0) {
        return { ...result, stillInDeck: true };
      }
    } catch {
      // The probe must never turn a completed undo into a failure: when Anki
      // is unreadable, clearing the cache is the safe default.
    }
    removeAnkiWord(profileLangOf(row.lang), key);
  }
  return result;
}
