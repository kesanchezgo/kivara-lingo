import { toast } from 'sonner';
import { CheckCircle2, SlidersHorizontal, Undo2, X, AlertTriangle } from '../../ui/icons';
import { t } from '../../shared/i18n';
import { openCardEditor } from './card-editor-event';

/**
 * Card-queue notices shared by the overlay and the recent-cards list: same
 * copy, same "Adjust" and same "Undo" in both. The adjust action opens the
 * panel on the Cards tab and unfolds that card's inline editor.
 */

/** The subset of a recent card this notice needs to render. */
export interface ToastCard {
  id: string;
  /** Registry id of the card (`id` may be the Anki note id for Undo). */
  cardId?: string;
  text: string;
  deck: string;
}

const SURFACE = 'bg-white dark:bg-[#14141b] ring-1 ring-black/[0.08] dark:ring-white/[0.10] rounded-2xl shadow-[0_20px_48px_-10px_rgba(0,0,0,.38)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,.06),0_22px_52px_-10px_rgba(0,0,0,.85)]';

/**
 * A neutral notice with an OPTIONAL action and NO undo. Used for a reused
 * note: it was not created by this save, so there is nothing to delete. The
 * action (when present) is "Add this scene" via the existing context flow.
 */
export function showNoticeToast(
  title: string,
  action?: { label: string; onClick: () => void },
  secondary?: { label: string; onClick: () => void },
  toastId?: string,
): void {
  toast.custom((id) => (
    <div className={`kvl-ui w-[340px] ${SURFACE} pl-3.5 pr-2.5 py-2.5`}>
      <div className="flex items-center gap-2.5">
        <div className="w-8 h-8 rounded-full bg-indigo-500/[0.12] dark:bg-indigo-400/[0.15] ring-1 ring-inset ring-indigo-500/20 text-indigo-600 dark:text-indigo-300 flex items-center justify-center shrink-0">
          <CheckCircle2 size={16} className="sl-animate-badge-pop" />
        </div>
        <div className="kvl-control-text flex-1 min-w-0 text-[13px] font-semibold text-zinc-900 dark:text-white leading-[18px]">
          {title}
        </div>
        {action && (
          <button
            type="button"
            onClick={() => { toast.dismiss(id); action.onClick(); }}
            className="kvl-control-text h-7 px-2.5 inline-flex items-center gap-1 rounded-full text-[11.5px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-500/[0.10] dark:bg-indigo-400/[0.15] ring-1 ring-inset ring-indigo-500/[0.18] dark:ring-indigo-400/[0.24] hover:bg-indigo-500/[0.16] dark:hover:bg-indigo-400/[0.22] kvl-press shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
          >
            {action.label}
          </button>
        )}
        <button
          type="button"
          onClick={() => toast.dismiss(id)}
          aria-label={t('common.close')}
          title={t('common.close')}
          className="w-7 h-7 inline-flex items-center justify-center rounded-full text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-black/[0.06] dark:hover:bg-white/[0.08] transition-colors shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
        >
          <X size={13} />
        </button>
      </div>
      {secondary && (
        <div className="flex justify-end pt-2 pr-1">
          <button
            type="button"
            onClick={() => { toast.dismiss(id); secondary.onClick(); }}
            className="h-6 px-2 rounded-full text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-black/[0.05] dark:hover:bg-white/[0.06] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
          >
            {secondary.label}
          </button>
        </div>
      )}
    </div>
  ), { duration: action || secondary ? 8000 : 5000, ...(toastId ? { id: toastId } : {}) });
}

/**
 * "Card saved" with Adjust and Undo (5 s, like the mail client's "Undo send").
 * `notes`: what is missing (frame, sentence audio or word audio); the card is
 * saved anyway, so the notice explains instead of blocking.
 *
 * `onUndo` is optional: a card whose note id is unknown has nothing to delete,
 * so the Undo action does not render at all.
 */
/** Stable id for a "card saved" notice, so Undo can close it by name. */
export function savedToastId(card: ToastCard): string {
  return `kivara-saved-${card.id}`;
}

export function showSavedToast(
  card: ToastCard,
  onUndo?: (card: ToastCard) => void,
  notes: string[] = [],
) {
  // One number feeds BOTH the auto-dismiss and the countdown bar, so the bar
  // can never finish before (or after) the toast leaves.
  const duration = notes.length ? 7000 : 5000;
  toast.custom((id) => (
    <div className={`group/toast relative overflow-hidden kvl-ui w-[min(372px,calc(100vw-24px))] ${SURFACE} pl-3.5 pr-2.5 py-2.5`}>
      <div className="flex items-center gap-2.5">
        <div className="w-8 h-8 rounded-full bg-emerald-500/[0.12] dark:bg-emerald-400/[0.15] ring-1 ring-inset ring-emerald-500/20 text-emerald-600 dark:text-emerald-300 flex items-center justify-center shrink-0">
          <CheckCircle2 size={16} className="sl-animate-badge-pop" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="kvl-control-text text-[13px] font-semibold text-zinc-900 dark:text-white leading-[18px]">{t('app.cardSaved')}</div>
          <div className="text-[12px] text-zinc-500 dark:text-zinc-400 leading-4 truncate">
            <span className="font-medium text-indigo-600 dark:text-indigo-300">{card.text}</span>
            <span className="text-zinc-400 dark:text-zinc-500"> → </span>
            {card.deck}
          </div>
        </div>
        <button
          type="button"
          onClick={() => { toast.dismiss(id); openCardEditor(card.cardId ?? card.id); }}
          title={t('recent.editTitle')}
          className="kvl-control-text h-7 px-2.5 inline-flex items-center gap-1 rounded-full text-[11.5px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-500/[0.10] dark:bg-indigo-400/[0.15] ring-1 ring-inset ring-indigo-500/[0.18] dark:ring-indigo-400/[0.24] hover:bg-indigo-500/[0.16] dark:hover:bg-indigo-400/[0.22] kvl-press shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
        >
          <SlidersHorizontal size={12.5} /> {t('recent.edit')}
        </button>
        {onUndo && (
          <button
            type="button"
            onClick={() => onUndo(card)}
            className="kvl-control-text h-7 px-2.5 inline-flex items-center gap-1 rounded-full text-[11.5px] font-semibold text-zinc-700 dark:text-zinc-200 bg-black/[0.05] dark:bg-white/[0.07] ring-1 ring-inset ring-black/[0.07] dark:ring-white/[0.09] hover:bg-black/[0.08] dark:hover:bg-white/[0.11] kvl-press shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
          >
            <Undo2 size={12.5} /> {t('recent.undo')}
          </button>
        )}
        <button
          type="button"
          onClick={() => toast.dismiss(id)}
          aria-label={t('common.close')}
          title={t('common.close')}
          className="w-7 h-7 inline-flex items-center justify-center rounded-full text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-black/[0.06] dark:hover:bg-white/[0.08] transition-colors shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
        >
          <X size={13} />
        </button>
      </div>
      {notes.map((note) => (
        <p key={note} className="mt-1.5 ml-11 mr-2 text-[12px] leading-4 font-normal text-amber-700 dark:text-amber-400/90 flex items-start gap-1">
          <AlertTriangle size={12} className="shrink-0 mt-[2px]" />
          <span>{note}</span>
        </p>
      ))}
      <span
        aria-hidden="true"
        style={{ animationDuration: `${duration}ms` }}
        className="kvl-toast-bar pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-indigo-500/35 dark:bg-indigo-400/40"
      />
    </div>
  ), { duration, id: savedToastId(card) });
}
