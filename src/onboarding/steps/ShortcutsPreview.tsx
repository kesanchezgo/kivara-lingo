/* Shortcuts preview on the demo step (F8; mock view, repo registry). */
import React, { useState } from 'react';
import { Keyboard, ChevronDown } from '../../ui/icons';
import { t } from '../../shared/i18n';
import { SHORTCUT_DEFS, parseCombo } from '../../shared/shortcuts';
import { useShortcuts } from '../../app/hooks/useShortcuts';
import { ShortcutEditor } from '../../app/components/ShortcutEditor';
import { Button, FOCUS, Kbd, surface, ui } from '../../ui/primitives/settings-primitives';


export function ShortcutsPreview() {
  const [customize, setCustomize] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const { map } = useShortcuts();
  // Daily-use shortcuts on screen, per the mock; the rest behind one click.
  // The set is the catalogue's own `essential` flag (data/shortcuts.ts), not a
  // second hard-coded list that could drift from it.
  const essential = SHORTCUT_DEFS.filter((s) => s.essential);
  const rest = SHORTCUT_DEFS.length - essential.length;

  return (
    <div className="space-y-3 pt-4">
      <div className="flex items-center gap-2 px-1">
        <Keyboard size={15} className="text-zinc-400" />
        <p className="kvl-display text-[15px] font-semibold text-zinc-900 dark:text-white flex-1">
          {t('onb.shortcutsTitle')}
        </p>
        <Button variant="soft" size="sm" onClick={() => setCustomize((v) => !v)} className="duration-150">
          {customize ? t('onb.viewDefaults') : t('onb.customize')}
        </Button>
      </div>

      <div className={`${surface.group} overflow-hidden`}>
        {!customize ? (
          <>
            <div id="kivara-onb-shortcuts" className="divide-y divide-black/[0.06] dark:divide-white/[0.065]">
              {(showAll ? SHORTCUT_DEFS : essential).map((s) => {
                const combo = map[s.id] ?? s.defaultCombo;
                const keys = combo ? parseCombo(combo) : [];
                return (
                  <div key={s.id} className="flex items-center justify-between gap-2 px-4 h-10">
                    <span className="text-[13px] text-zinc-700 dark:text-zinc-300 truncate">{s.label}</span>
                    <span className="flex items-center gap-0.5 shrink-0">
                      {keys.length === 0
                        ? <span className="text-[12px] text-zinc-400 italic">—</span>
                        : keys.map((k, i) => (
                          <React.Fragment key={`${k}-${i}`}>
                            {i > 0 && <span className="text-zinc-400 dark:text-zinc-600 text-[12px] mx-0.5">+</span>}
                            <Kbd>{k}</Kbd>
                          </React.Fragment>
                        ))}
                    </span>
                  </div>
                );
              })}
            </div>
            {rest > 0 && (
              <button
                type="button"
                onClick={() => setShowAll((v) => !v)}
                aria-expanded={showAll}
                aria-controls="kivara-onb-shortcuts"
                className={`w-full flex items-center justify-center gap-1.5 h-10 border-t border-black/[0.06] dark:border-white/[0.065] text-[12px] font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 ${ui.rowHover} ${FOCUS}`}
              >
                {showAll ? t('onb.shortcutsLess') : t('onb.shortcutsMore', { n: rest })}
                <ChevronDown size={14} className={`transition-transform duration-200 ${showAll ? 'rotate-180' : ''}`} />
              </button>
            )}
          </>
        ) : (
          <div className="px-2 py-1.5">
            <ShortcutEditor compact />
          </div>
        )}
      </div>
    </div>
  );
}
