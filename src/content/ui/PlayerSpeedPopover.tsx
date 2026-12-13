/**
 * The speed popover: the prototype's precision selector (0.5×–1.5×).
 *
 * Ported from `.mock/src/app/components/player/PlayerSpeedPopover.tsx`: one
 * clean pill opens this list, the current rate wears the indigo row, `1×` is
 * labelled «Normal», and the shortcut hint rides the header. Escape closes it
 * without reaching the page (the capture listener runs first).
 */
import { useEffect } from 'react';
import { Check, Timer } from '../../ui/icons';
import { t } from '../../shared/i18n';
import { fmtSpeed, PLAYBACK_SPEEDS } from '../platform-adapters/playback';

export function PlayerSpeedPopover({ open, onClose, speed, onSpeed, shortcutHint }: {
  open: boolean;
  onClose: () => void;
  speed: number;
  onSpeed: (value: number) => void;
  shortcutHint?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-label={t('rail.speed')}
      data-kvl-speed-popover=""
      onClick={(event) => event.stopPropagation()}
      className="kvl-ui dark kvl-obsidian-popover kvl-pop-up-center absolute bottom-full left-1/2 -translate-x-1/2 mb-3 w-[184px] rounded-2xl p-1.5 text-zinc-100 z-[40]"
    >
      <div className="flex items-center justify-between gap-2 px-2.5 pt-1.5 pb-2 border-b border-white/[0.07]">
        <span className="kvl-control-text flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          <Timer size={12} className="text-indigo-400" />
          <span>{t('rail.speed')}</span>
        </span>
        {shortcutHint && <span className="kvl-num text-[10.5px] text-zinc-500">{shortcutHint}</span>}
      </div>
      <div className="pt-1 space-y-0.5">
        {PLAYBACK_SPEEDS.map((value) => {
          const active = speed === value;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => { onSpeed(value); onClose(); }}
              className={`w-full h-8 px-2.5 rounded-xl flex items-center justify-between gap-2 text-left kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45 ${
                active
                  ? 'bg-indigo-500/[0.18] text-white ring-1 ring-inset ring-indigo-400/35'
                  : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2">
                <span className="w-3.5 h-3.5 flex items-center justify-center">
                  {active && <Check size={12} weight="bold" className="text-indigo-400" />}
                </span>
                <span className={`kvl-num text-[12.5px] ${active ? 'font-semibold text-white' : 'font-medium'}`}>
                  {fmtSpeed(value)}
                </span>
              </span>
              {value === 1 && <span className="text-[11px] text-zinc-400">{t('player.speedNormal')}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
