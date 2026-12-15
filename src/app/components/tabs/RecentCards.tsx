import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertCircle, Camera, Check, ChevronDown, Clock, Eye, FilmSlate, History, Loader2, RefreshCw, SlidersHorizontal, Undo2, Volume2, X,
} from '../../../ui/icons';
import { sendMessage } from 'webext-bridge/content-script';
import { t } from '../../../shared/i18n';
import type {
  AnkiBrowseResponse,
  AnkiDeleteNoteResponse,
  CardDismissResponse,
  CardNoteFieldsResponse,
  CardRetryAllResponse,
  CardRetryResponse,
  CardUpdateDetailsResponse,
} from '../../../shared/types';
import { MAX_CARD_RETRIES, hasAudio, hasFrame, isPending, type CardStatus, type RecentCard } from '../../../shared/cards';
import { useRecentCards } from './recent-cards-store';
import { CARD_ERROR_LABEL_KEYS, classifyCardError } from '../../../shared/card-errors';
import { CARD_SAVED_EVENT, CARD_UNDONE_EVENT } from '../../../content/ui/save-actions';
import {
  OPEN_CARD_EDITOR_EVENT,
  clearCardEditorRequest,
  currentCardEditorRequest,
} from '../../../content/ui/card-editor-event';
import { scrollInsidePanel } from './scroll-inside-panel';
import { originLabel, tagsOf } from '../../../shared/study/cardTags';
import {
  Badge, Button, Collapse, Field, FilterChips, IconButton, IconMedallion, SectionLabel, ui, FOCUS,
} from '../../../ui/primitives/settings-primitives';
import { inputCls } from '../../../ui/primitives/controls';

/**
 * Recent cards + retry queue (docs/REDESIGN-V2.md §3 H10, §7 F4).
 *
 * The service worker is the SINGLE writer of `kvl:cards.recent`: it publishes
 * the last 50 cards (no media) and every state transition. This component only
 * reads the key, subscribes with `onChanged`, and sends commands
 * (ANKI_DELETE_NOTE, ANKI_BROWSE, CARD_RETRY, CARD_RETRY_ALL, CARD_DISMISS).
 */
// The read half lives in `recent-cards-store.ts`: the popup needs it without
// the transport this component sends commands through (see that file's header).
export { RECENT_CARDS_KEY, isPending, useRecentCards } from './recent-cards-store';

/** Newest-first page size; "Show all" reveals the rest. */
const PAGE = 5;

/** A card with the optional context count some builds attach to the registry
 * entry. The engine does not write it today; the row supports it when present. */
type RecentRowCard = RecentCard & { contexts?: number };

const TILE: Record<CardStatus, string> = {
  saved: 'bg-emerald-500/[0.08] dark:bg-emerald-400/[0.1] text-emerald-600 dark:text-emerald-300',
  sending: 'bg-indigo-500/[0.08] dark:bg-indigo-400/[0.12] text-indigo-600 dark:text-indigo-300',
  queued: 'bg-amber-500/[0.1] dark:bg-amber-400/[0.1] text-amber-600 dark:text-amber-300',
  failed: 'bg-rose-500/[0.08] dark:bg-rose-400/[0.1] text-rose-600 dark:text-rose-300',
};

function StatusTile({ status }: { status: CardStatus }) {
  return (
    <span aria-hidden="true" className={`w-7.5 h-7.5 rounded-full shrink-0 inline-flex items-center justify-center ${TILE[status]} ${status === 'saved' ? 'kvl-check-pop' : ''}`}>
      {status === 'saved' && <Check size={14} weight="bold" />}
      {status === 'sending' && <Loader2 size={14} className="animate-spin" />}
      {status === 'queued' && <Clock size={14} weight="bold" />}
      {status === 'failed' && <AlertCircle size={14} weight="bold" />}
    </span>
  );
}

/** "5 minutes ago" without pulling date-fns into the panel. */
function relativeAgo(at: number, now: number): string {
  const diffMs = now - at;
  if (diffMs < 45_000) return t('recent.justNow');
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const minutes = Math.round(diffMs / 60_000);
  if (minutes < 60) return rtf.format(-minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 24) return rtf.format(-hours, 'hour');
  return rtf.format(-Math.round(hours / 24), 'day');
}

function fmtCountdown(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.ceil(seconds / 60)} min`;
}

/**
 * Legacy fallback: rows written before `errorCode` existed carry only the raw
 * provider sentence. Classify it with the SAME function the worker uses, then
 * read the SAME label table — one source of truth, so an old row and a new one
 * name a failure identically. New rows never reach this.
 */
function shortError(error?: string): string {
  if (!error) return '';
  return t(CARD_ERROR_LABEL_KEYS[classifyCardError(error)]);
}

/** What a saved card is missing (old cards without a media record count as
 * complete). */
function missingMedia(card: RecentCard): string {
  if (!card.media) return '';
  const noWord = card.media.word === false;
  const audio = !card.media.audio && noWord
    ? t('recent.mAudioAll')
    : !card.media.audio
      ? t('recent.mAudio')
      : noWord ? t('recent.mWord') : '';
  const items = [!card.media.frame && t('recent.mFrame'), audio].filter(Boolean);
  return items.length ? t('recent.missing', { items: items.join(t('recent.missingJoin')) }) : '';
}

/** Same clock for the whole list: 1 s countdowns, 30 s otherwise. */
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

function RecentRow({
  card,
  now,
  emphasize,
  showLang,
  editing,
  onStartEdit,
  onCloseEdit,
  onSaved,
  onChanged,
  rowRef,
}: {
  card: RecentRowCard;
  now: number;
  emphasize: boolean;
  showLang: boolean;
  editing: boolean;
  onStartEdit: () => void;
  onCloseEdit: () => void;
  onSaved: (id: string, patch: Partial<RecentCard>) => void;
  onChanged: () => void;
  rowRef?: (el: HTMLLIElement | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [draftNote, setDraftNote] = useState('');
  const [draftSentence, setDraftSentence] = useState(card.sentence);
  const reusedToast = useRef(false);
  const editBtnRef = useRef<HTMLButtonElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);
  // The panel lives in the content script; the video host only exists with a
  // mounted player. In Options/popup the same editor is reachable, so the
  // button explains instead of dispatching into the void.
  const canRecapture = typeof document !== 'undefined'
    && !!document.getElementById('kivara-lingo-video-host');

  // A fresh draft every time the editor opens: the note starts from the
  // personal note, or from the sense the card was saved with. For a SAVED
  // row the draft then upgrades to what the note actually holds in Anki
  // (CARD_NOTE_FIELDS) — the registry row is a snapshot, and opening on it
  // would overwrite a hand edit in Anki with the stale value on save. A
  // failed read (Anki closed, note gone) keeps the snapshot: editing never
  // blocks on the network.
  useEffect(() => {
    if (!editing) return;
    setDraftNote(card.note ?? card.contextGloss ?? '');
    setDraftSentence(card.sentence);
    const id = window.setTimeout(() => noteInputRef.current?.focus(), 40);
    if (card.status === 'saved' && card.noteId != null) {
      let alive = true;
      void (async () => {
        try {
          const res = (await sendMessage(
            'CARD_NOTE_FIELDS', { cardId: card.id }, 'background',
          )) as CardNoteFieldsResponse;
          // The editor may have closed (or switched rows) while Anki
          // answered: only a still-open editor for THIS card takes the read.
          if (!alive || !res?.ok) return;
          if (res.note !== undefined) setDraftNote(res.note);
          if (res.sentence) setDraftSentence(res.sentence);
        } catch {
          // Snapshot baseline already set above.
        }
      })();
      return () => { alive = false; window.clearTimeout(id); };
    }
    return () => window.clearTimeout(id);
  }, [editing, card.id, card.note, card.sentence, card.contextGloss, card.status, card.noteId]);
  const run = useCallback(async (
    action: () => Promise<boolean>,
    success: string | (() => string),
    failure: string,
  ) => {
    setBusy(true);
    try {
      if (await action()) {
        // The success line can be resolved AFTER the action ran (a retry that
        // reused an existing note says "already", not "sent").
        toast.success(typeof success === 'function' ? success() : success);
        onChanged();
      } else {
        toast.error(failure);
      }
    } finally {
      setBusy(false);
    }
  }, [onChanged]);

  const seeInAnki = () => run(async () => {
    if (card.noteId == null) return false;
    const res = (await sendMessage('ANKI_BROWSE', { noteId: card.noteId }, 'background')) as AnkiBrowseResponse;
    return !!res?.ok;
  }, t('wp.openedInAnki'), t('wp.openInAnkiFailed'));

  const undo = () => run(async () => {
    if (card.noteId == null) return false;
    const res = (await sendMessage(
      'ANKI_DELETE_NOTE',
      { noteId: card.noteId, origin: 'undo', cardId: card.id },
      'background',
    )) as AnkiDeleteNoteResponse;
    // Same seam the saved-notice undo uses: the overlay unpaints the lemma —
    // except when ANOTHER note of the lemma survives (stillInDeck): the word
    // is still saved, so the mark stays.
    if (res?.ok && !res.stillInDeck) {
      window.dispatchEvent(
        new CustomEvent(CARD_UNDONE_EVENT, {
          detail: { token: card.word, identityKey: card.identityKey },
        }),
      );
    }
    return !!res?.ok;
  }, t('queue.undone'), t('queue.undoFailed'));

  const retry = () => run(async () => {
    const res = (await sendMessage('CARD_RETRY', { id: card.id }, 'background')) as CardRetryResponse;
    // A permanent failure left no pending row to restore the blobs from: the
    // retry saved the card, but without the scene/original audio. Say so.
    if (res?.mediaLost) toast.warning(t('recent.mediaLost'));
    // The retry REUSED an existing note: nothing was sent — say "already".
    // A reused note was NEVER sent: the success line resolves to "already".
    reusedToast.current = !!res?.ok && !!res.reused;
    // A retry that CREATED the note paints the word saved on the page (the
    // overlay listens for CARD_SAVED_EVENT, mirror of the undo seam below).
    // A reused note emits nothing — this request did not create it — and a
    // phrase-level scene owns no vocabulary to paint.
    if (res?.ok && !res.reused && !card.phraseLevel) {
      window.dispatchEvent(
        new CustomEvent(CARD_SAVED_EVENT, {
          detail: { token: card.word, identityKey: card.identityKey, noteId: res.noteId },
        }),
      );
    }
    if (!res?.ok) toast.error(t('queue.willRetry'), { description: res?.error });
    return !!res?.ok;
  }, () => (reusedToast.current ? t('queue.alreadyInDeck') : t('queue.autoSentOne')), t('recent.failed'));

  const dismiss = () => run(async () => {
    const res = (await sendMessage('CARD_DISMISS', { id: card.id }, 'background')) as CardDismissResponse;
    return !!res?.ok;
  }, t('queue.discarded'), t('queue.undoFailed'));

  // ── Inline editor: note/sense + context sentence ────────────────────────
  const noteFieldId = `recent-note-${card.id}`;
  const sentenceFieldId = `recent-sentence-${card.id}`;
  const cleanDraftNote = draftNote.trim();
  const cleanDraftSentence = draftSentence.trim();
  // The draft starts from the personal note or the saved sense; comparing
  // against that same baseline keeps "save" disabled until something moved.
  const initialNote = (card.note ?? card.contextGloss ?? '').trim();
  const isDirty = cleanDraftNote !== initialNote || cleanDraftSentence !== card.sentence.trim();
  const canSaveEdit = cleanDraftSentence.length > 0 && isDirty;

  const closeAndReturnFocus = () => {
    onCloseEdit();
    requestAnimationFrame(() => editBtnRef.current?.focus());
  };

  const saveEdit = () => {
    if (!cleanDraftSentence) return;
    if (!isDirty) { closeAndReturnFocus(); return; }
    void run(async () => {
      // The worker owns the write: a saved row patches the mapped Anki
      // fields; a pending one only updates the registry so the row keeps
      // the edit. The row echoes the change locally either way.
      const res = (await sendMessage('CARD_UPDATE_DETAILS', {
        cardId: card.id,
        noteId: card.noteId,
        note: cleanDraftNote,
        sentence: cleanDraftSentence,
      }, 'background')) as CardUpdateDetailsResponse;
      if (res?.ok) {
        onSaved(card.id, { note: cleanDraftNote || undefined, sentence: cleanDraftSentence });
      }
      return !!res?.ok;
    }, t('recent.updatedToast'), t('recent.failed'));
    closeAndReturnFocus();
  };

  const nCtx = card.contexts ?? 0;
  const origin = [
    originLabel(card.source) ?? card.deck,
    nCtx ? (nCtx === 1 ? t('recent.moreContextsOne') : t('recent.moreContexts', { n: nCtx })) : '',
  ].filter(Boolean).join(' · ');
  // Every CreateCardKind has a label: a `cloze` card used to show none, and
  // adding a kind meant hunting this condition. `recent.kind.*` is the one
  // template family the dead-key scan allows, and a test walks the whole
  // union so a new kind without copy fails CI.
  const kindLabel = t(`recent.kind.${card.kind}`);
  // The CODE wins: it is what the worker classified at the failure, and the
  // dictionary owns the sentence. `shortError` remains for rows written before
  // codes existed (and for a row whose code has no label, which cannot happen
  // without failing the label test).
  const errLabel = card.errorCode
    ? t(CARD_ERROR_LABEL_KEYS[card.errorCode])
    : card.error ? shortError(card.error) : '';
  const meta =
    card.status === 'saved'
      ? `${origin} · ${relativeAgo(card.savedAt ?? card.createdAt, now)}`
      : card.status === 'sending'
        ? t('recent.sending')
        : card.status === 'queued'
          ? `${t('recent.retryIn', { time: fmtCountdown((card.nextRetryAt ?? now) - now) })} · ${t('recent.attempt', { n: card.attempts, max: MAX_CARD_RETRIES })}`
          : `${t('recent.failed')} · ${errLabel}`;
  // Next to the kind, not at the end of the details (where "Undo" would clip
  // it): the gap is always visible.
  const missing = missingMedia(card);
  const undoHidden = emphasize || busy
    ? ''
    : 'opacity-0 group-hover/r:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100';

  return (
    <li ref={rowRef} data-recent-card={card.id} className={`group/r pl-3.5 pr-2 ${now - card.createdAt < 1600 ? 'kvl-row-enter' : ''}`}>
      <div className="flex items-center gap-3 min-h-[52px] py-2">
        <StatusTile status={busy && card.status === 'saved' ? 'sending' : card.status} />
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span
              className="text-[13px] leading-[18px] font-medium text-zinc-800 dark:text-zinc-100 truncate shrink-0 max-w-[60%]"
              title={card.word}
            >
              {card.word}
            </span>
            {kindLabel && (
              <span className="text-[11px] font-medium text-zinc-400 dark:text-zinc-500 shrink-0">
                {kindLabel}
              </span>
            )}
            {missing && (
              <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400/90 truncate min-w-0" title={missing}>
                · {missing}
              </span>
            )}
            {showLang && (
              <Badge className="!h-4 !px-1 uppercase tracking-wide self-center" title={t(`lang.${card.lang}`)}>
                {card.lang}
              </Badge>
            )}
          </div>
          {card.note && !editing && (
            <div
              className="text-[11.5px] leading-4 text-fuchsia-700 dark:text-fuchsia-300/90 truncate mt-0.5"
              title={card.note}
            >
              {card.note}
            </div>
          )}
          <div
            className={`text-[12px] leading-4 truncate tabular-nums ${card.status === 'failed'
              ? 'text-rose-600 dark:text-rose-400'
              : card.status === 'queued'
                ? 'text-amber-700 dark:text-amber-400/90'
                : 'text-zinc-500 dark:text-zinc-400'}`}
            title={card.error || undefined}
            data-card-tags={tagsOf(card).join(' ')}
          >
            {meta}
          </div>
        </div>
        <IconButton
          ref={editBtnRef}
          size="sm"
          aria-label={t('recent.edit')}
          title={t('recent.editTitle')}
          aria-expanded={editing}
          active={editing}
          className={editing || emphasize ? '' : 'opacity-0 group-hover/r:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'}
          onClick={() => (editing ? closeAndReturnFocus() : onStartEdit())}
        >
          <SlidersHorizontal size={13.5} />
        </IconButton>
        {card.status === 'saved' && (
          <span className="flex items-center gap-0.5 shrink-0">
            <span className="flex items-center gap-1 text-zinc-400 dark:text-zinc-500">
              {hasFrame(card) && (
                <span role="img" aria-label={t('recent.mFrame')} title={t('recent.mFrame')}>
                  <FilmSlate size={13} />
                </span>
              )}
              {hasAudio(card) && (
                <span role="img" aria-label={t('recent.mAudioAll')} title={t('recent.mAudioAll')}>
                  <Volume2 size={13} />
                </span>
              )}
            </span>
            <IconButton
              size="sm"
              aria-label={t('wp.seeInAnki')}
              title={t('wp.seeInAnki')}
              disabled={busy}
              onClick={() => void seeInAnki()}
            >
              <Eye size={13} />
            </IconButton>
            <Button
              size="sm"
              variant="ghost"
              icon={<Undo2 size={14} />}
              disabled={busy}
              onClick={() => void undo()}
              title={t('recent.undoTitle')}
              className={undoHidden}
            >
              {t('recent.undo')}
            </Button>
          </span>
        )}
        {(card.status === 'queued' || card.status === 'failed') && (
          <span className="flex items-center gap-0.5 shrink-0">
            <IconButton
              aria-label={t('recent.retry')}
              title={t('recent.retry')}
              disabled={busy}
              onClick={() => void retry()}
            >
              <RefreshCw size={14} />
            </IconButton>
            <IconButton
              aria-label={t('recent.discard')}
              title={t('recent.discard')}
              disabled={busy}
              onClick={() => void dismiss()}
            >
              <X size={14} />
            </IconButton>
          </span>
        )}
      </div>

      <Collapse open={editing}>
        <div
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              closeAndReturnFocus();
            }
          }}
          className="mb-2.5 ml-10 rounded-2xl bg-black/[0.03] dark:bg-white/[0.035] p-3 ring-1 ring-inset ring-black/[0.06] dark:ring-white/[0.07] space-y-2.5"
        >
          <Field label={t('recent.noteLabel')} htmlFor={noteFieldId}>
            <input
              ref={noteInputRef}
              id={noteFieldId}
              type="text"
              value={draftNote}
              onChange={(e) => setDraftNote(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveEdit(); } }}
              placeholder={t('recent.notePlaceholder')}
              className={inputCls}
            />
          </Field>
          <Field label={t('recent.sentenceLabel')} htmlFor={sentenceFieldId}>
            <input
              id={sentenceFieldId}
              type="text"
              value={draftSentence}
              onChange={(e) => setDraftSentence(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveEdit(); } }}
              className={inputCls}
            />
          </Field>
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <Button
              size="sm"
              variant="ghost"
              type="button"
              icon={<Camera size={13} />}
              disabled={busy}
              aria-disabled={!canRecapture}
              title={canRecapture ? t('recent.recaptureBtn') : t('recent.recaptureNoVideo')}
              onClick={() => {
                if (!canRecapture) {
                  toast.message(t('recent.recaptureNoVideo'), { duration: 2200 });
                  return;
                }
                window.dispatchEvent(
                  new CustomEvent('kivara-recapture-card', { detail: { cardId: card.id } }),
                );
              }}
            >
              {t('recent.recaptureBtn')}
            </Button>
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant="ghost" type="button" disabled={busy} onClick={closeAndReturnFocus}>
                {t('recent.cancelEdit')}
              </Button>
              <Button size="sm" variant="primary" type="button" disabled={!canSaveEdit || busy} onClick={saveEdit}>
                {t('recent.saveChanges')}
              </Button>
            </div>
          </div>
        </div>
      </Collapse>
    </li>
  );
}

export function RecentCards({ onChanged }: { onChanged?: () => void } = {}) {
  const stored = useRecentCards();
  const [filter, setFilter] = useState<'all' | 'queue'>('all');
  const [expanded, setExpanded] = useState(false);
  const [busyAll, setBusyAll] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  /**
   * Local echo of a quick edit until the SW's storage event lands. The worker
   * still owns `kvl:cards.recent`; this only keeps the row honest in the
   * render that follows the save.
   */
  const [edited, setEdited] = useState<Record<string, Partial<RecentCard>>>({});
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const cards = stored.map((card) => (
    edited[card.id] ? { ...card, ...edited[card.id] } : card
  ));
  const pending = cards.filter(isPending);
  const hasQueued = pending.some((card) => card.status === 'queued');
  const now = useNow(hasQueued ? 1000 : 30_000);

  // "Adjust" on the saved toast: unfold the list and that row's editor, then
  // bring it into view inside the panel's scroller (never the host page).
  // The slot covers the click that happened while this tab was still closed.
  useEffect(() => {
    const apply = (cardId: string) => {
      setExpanded(true);
      setFilter('all');
      setEditingId(cardId);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        scrollInsidePanel(rowRefs.current.get(cardId) ?? null, 'center');
      }));
    };
    const pendingRequest = currentCardEditorRequest();
    if (pendingRequest) {
      apply(pendingRequest.cardId);
      clearCardEditorRequest(pendingRequest);
    }
    const onOpenEditor = (event: Event) => {
      const cardId = (event as CustomEvent<{ cardId?: string }>).detail?.cardId;
      const request = currentCardEditorRequest();
      if (!cardId || !request || request.cardId !== cardId) return;
      apply(cardId);
      clearCardEditorRequest(request);
    };
    window.addEventListener(OPEN_CARD_EDITOR_EVENT, onOpenEditor);
    return () => window.removeEventListener(OPEN_CARD_EDITOR_EVENT, onOpenEditor);
  }, []);

  // No pending cards → there is no filter to show: back to "All".
  useEffect(() => {
    if (!pending.length && filter === 'queue') setFilter('all');
  }, [pending.length, filter]);

  const onSaved = (id: string, patch: Partial<RecentCard>) => {
    setEdited((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  };

  const retryAll = async () => {
    setBusyAll(true);
    try {
      const res = (await sendMessage('CARD_RETRY_ALL', {}, 'background')) as CardRetryAllResponse;
      const sent = res?.succeeded ?? 0;
      if (sent > 0) toast.success(sent === 1 ? t('queue.autoSentOne') : t('queue.autoSentMany', { n: sent }));
      onChanged?.();
    } finally {
      setBusyAll(false);
    }
  };

  // Pending first (the only thing that asks for attention), then sent.
  const ordered = filter === 'queue' ? pending : [...pending, ...cards.filter((card) => !isPending(card))];
  const visible = expanded ? ordered : ordered.slice(0, PAGE);
  // "Undo" always visible on the latest saved card (10 min); older ones on hover.
  const latestSavedId = cards.find((card) => card.status === 'saved')?.id;
  const multiLang = new Set(cards.map((card) => card.lang)).size > 1;
  const fresh = (card: RecentCard) => card.id === latestSavedId
    || (card.status === 'saved' && now - (card.savedAt ?? card.createdAt) < 10 * 60_000);

  return (
    <section>
      <SectionLabel
        hint={t('recent.hint')}
        right={pending.length > 0
          ? (
            <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
              <span className="w-1.5 h-1.5 rounded-full bg-current" />
              {t('recent.queuedCount', { n: pending.length })}
            </span>
          )
          : cards.length > 0 ? <span className="tabular-nums">{cards.length}</span> : null}
      >
        {t('recent.title')}
      </SectionLabel>
      <div className={ui.card}>
        {cards.length === 0 ? (
          <div className="kvl-list-fade py-7 px-6 text-center flex flex-col items-center gap-2.5">
            <IconMedallion><History size={16} /></IconMedallion>
            <div className="space-y-1 max-w-[260px]">
              <p className="text-[13px] font-medium text-zinc-800 dark:text-zinc-100">{t('recent.emptyTitle')}</p>
              <p className="text-[12px] leading-[17px] text-zinc-500 dark:text-zinc-400">{t('recent.emptyBody')}</p>
            </div>
          </div>
        ) : (
          <>
            {pending.length > 0 && (
              <div className="kvl-toolbar-swap flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-zinc-900/[0.06] dark:border-white/[0.06]">
                {/* Filters the list: chips, like the transcript (the segmented
                    control is reserved for choosing values). */}
                <FilterChips
                  ariaLabel={t('recent.title')}
                  options={[
                    { v: 'all', l: t('recent.filterAll'), count: cards.length },
                    { v: 'queue', l: t('recent.filterQueue'), count: pending.length, icon: <Clock size={12} weight="bold" className="text-amber-600 dark:text-amber-400" /> },
                  ]}
                  value={filter}
                  onChange={setFilter}
                />
                <Button size="sm" variant="soft" icon={<RefreshCw size={14} />} disabled={busyAll} onClick={() => void retryAll()}>
                  {t('recent.retryAll')}
                </Button>
              </div>
            )}
            <ul className="divide-y divide-zinc-900/[0.06] dark:divide-white/[0.06]">
              {visible.map((card) => (
                <RecentRow
                  key={card.id}
                  card={card}
                  now={now}
                  emphasize={fresh(card)}
                  showLang={multiLang}
                  editing={editingId === card.id}
                  onStartEdit={() => setEditingId(card.id)}
                  onCloseEdit={() => setEditingId(null)}
                  onSaved={onSaved}
                  onChanged={() => onChanged?.()}
                  rowRef={(el) => {
                    if (el) rowRefs.current.set(card.id, el);
                    else rowRefs.current.delete(card.id);
                  }}
                />
              ))}
            </ul>
            {ordered.length > PAGE && (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                aria-expanded={expanded}
                className={`w-full flex items-center justify-center gap-1.5 h-10 border-t border-zinc-900/[0.06] dark:border-white/[0.06] text-[12px] font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 ${ui.rowHover} ${FOCUS}`}
              >
                {expanded ? t('recent.showLess') : t('recent.showAll', { n: ordered.length })}
                <ChevronDown size={14} className={`transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`} />
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
