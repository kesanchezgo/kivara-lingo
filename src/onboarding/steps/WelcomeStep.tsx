/* Welcome — first step of the wizard (F8; mock view, repo i18n). */
import { Subtitles, LayoutGrid, Sparkles, BookText, Rocket } from '../../ui/icons';
import { BrandGlyph } from '../../ui/BrandGlyph';
import { t } from '../../shared/i18n';
import { richText } from '../../shared/i18n/rich';
import { useKivaraStore } from '../../shared/use-kivara-store';
import { resolveCardTheme } from '../../shared/card-theme';
import { surface } from '../../ui/primitives/settings-primitives';
import cinemaScene from '../../assets/player-scene-cinema.png';

export function WelcomeStep({ steps }: { steps: number }) {
  // The preview bubble is the word card: it follows the same auto/dark/light
  // choice as the real one instead of always painting the dark palette.
  const subtitleStyles = useKivaraStore((s) => s.subtitleStyles);
  const isDarkMode = useKivaraStore((s) => s.isDarkMode);
  const themeChoice = subtitleStyles.cardTheme ?? 'auto';
  const cardThemeClass = resolveCardTheme(themeChoice, isDarkMode);
  const features = [
    { icon: <Subtitles size={16} />, title: t('onb.interactiveSubs'), desc: t('onb.interactiveSubsDesc') },
    { icon: <LayoutGrid size={16} />, title: t('onb.instantCards'), desc: t('onb.saveDirectDesc') },
    { icon: <Sparkles size={16} />, title: t('onb.optionalAi'), desc: t('onb.enrichDesc') },
  ];

  return (
    <section className="kvl-stagger max-w-xl mx-auto pt-2 sm:pt-5 space-y-7">
      {/* Brand + headline */}
      <header className="flex flex-col items-center text-center">
        <div className="relative mb-5">
          <div aria-hidden className="absolute inset-0 -m-2.5 rounded-full bg-indigo-500/20 blur-xl" />
          <div className="relative w-12 h-12 rounded-full bg-gradient-to-b from-indigo-500 to-indigo-600 flex items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,.28),0_10px_26px_-6px_rgba(79,70,229,.55)]">
            <BrandGlyph size={22} className="text-white" />
          </div>
        </div>
        <p className="kvl-control-text inline-flex items-center gap-1.5 text-[12px] font-semibold text-zinc-600 dark:text-zinc-400 mb-3">
          <Rocket size={12} className="text-indigo-600 dark:text-indigo-400" /> {t('onb.setupMeta', { n: steps })}
        </p>
        <h2 className="kvl-display text-[30px] sm:text-[34px] leading-[1.1] font-bold text-zinc-900 dark:text-white">
          {t('onb.welcomePrefix')}{' '}
          <span className="bg-gradient-to-r from-indigo-600 to-violet-500 dark:from-indigo-300 dark:to-violet-300 bg-clip-text text-transparent">Kivara Lingo</span>
        </h2>
        <p className="mt-3 text-[14px] leading-relaxed text-zinc-600 dark:text-zinc-400 max-w-md">
          {t('onb.heroDesc')}
        </p>
      </header>

      {/* Product preview: cinema frame + subtitle + word bubble */}
      <figure className="space-y-2">
        <div className="relative aspect-[16/7.4] rounded-2xl overflow-hidden ring-1 ring-black/[0.08] dark:ring-white/[0.085] shadow-[0_24px_52px_-20px_rgba(0,0,0,.6)] bg-black">
          <img src={cinemaScene} alt="" aria-hidden="true" className="absolute inset-0 w-full h-full object-cover opacity-88" />
          <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/15 to-black/25" />
          <div className="absolute inset-x-0 bottom-[13%] flex flex-col items-center gap-1">
            <div className="relative">
              <div data-new-marks="dotted" className="rounded-xl bg-[#09090d]/72 ring-1 ring-white/[0.085] px-4 pt-2 pb-2.5 text-[17px] sm:text-[19px] font-semibold text-white tracking-[-0.01em] shadow-[0_12px_30px_-8px_rgba(0,0,0,0.7)]">
                <span>I</span>{' '}
                <span className="relative inline-block px-1.5 rounded-md bg-white/[0.14] ring-1 ring-inset ring-white/[0.22] text-white">don&apos;t
                  {/* Bubble */}
                  <span className={`block ${cardThemeClass} absolute left-1/2 bottom-full mb-3 -translate-x-1/2 w-48 rounded-2xl bg-white dark:bg-[#14141b] ring-1 ring-black/[0.08] dark:ring-white/[0.10] shadow-[0_18px_42px_-8px_rgba(0,0,0,.8)] p-3 text-left text-[13px] font-normal tracking-normal sl-animate-badge-pop`} style={{ animationDelay: '420ms' }}>
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="kvl-display text-[14.5px] font-bold text-zinc-900 dark:text-white">don&apos;t</span>
                      <span className="font-mono text-[11px] text-zinc-400">/doʊnt/</span>
                    </span>
                    <span className="block text-[12px] font-medium text-zinc-600 dark:text-zinc-300 mt-1">{t('onb.presentGloss')}</span>
                    <span className="block mt-2 h-px bg-zinc-900/[0.06] dark:bg-white/[0.06]" />
                    <span className="mt-2 flex gap-1">
                      <span className="h-1.5 w-16 rounded-full bg-zinc-200 dark:bg-zinc-700" />
                      <span className="h-1.5 w-8 rounded-full bg-zinc-200 dark:bg-zinc-700" />
                    </span>
                    <span aria-hidden className="absolute left-1/2 -bottom-1 -translate-x-1/2 w-2.5 h-2.5 rotate-45 bg-white dark:bg-[#14141b] border-r border-b border-black/[0.08] dark:border-white/[0.10]" />
                  </span>
                </span>{' '}
                {/* Same marks as the overlay: learning (solid) and new expression (dotted bracket) */}
                <span className="kvl-tok" data-ws="learning">travel</span>{' '}
                <span className="kvl-tok" data-ws="new" data-expr="">these days</span>
              </div>
            </div>
          </div>
        </div>
        <figcaption className="text-center text-[12px] text-zinc-500 dark:text-zinc-400">{t('onb.previewCaption')}</figcaption>
      </figure>

      {/* Benefits: same grouped list as the panel */}
      <div className={`${surface.group} divide-y divide-black/[0.06] dark:divide-white/[0.065]`}>
        {features.map((f) => (
          <div key={f.title} className="flex items-start gap-3 px-4 py-3.5">
            <div className="w-8 h-8 rounded-full bg-indigo-500/[0.10] dark:bg-indigo-400/[0.14] ring-1 ring-inset ring-indigo-500/[0.16] dark:ring-indigo-400/[0.22] text-indigo-600 dark:text-indigo-300 flex items-center justify-center shrink-0">
              {f.icon}
            </div>
            <div className="min-w-0">
              <p className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100 leading-[18px]">{f.title}</p>
              <p className="text-[12px] leading-[17px] text-zinc-600 dark:text-zinc-400 mt-0.5">{f.desc}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Anki requirement: discreet note */}
      <p className="text-center text-[12px] leading-[18px] text-zinc-500 dark:text-zinc-400 px-4">
        <BookText size={14} className="inline-block align-[-2px] mr-1.5 text-zinc-400" />
        <span>
          <span className="font-medium text-zinc-700 dark:text-zinc-300">{t('onb.noAnkiTitle')}</span>{' '}
          {richText(t('onb.getAnki'), {
            site: <a className="text-indigo-600 dark:text-indigo-300 hover:underline font-medium" href="https://apps.ankiweb.net" target="_blank" rel="noreferrer">apps.ankiweb.net</a>,
            addon: <span className="font-medium text-zinc-700 dark:text-zinc-300">AnkiConnect</span>,
            code: <span className="font-mono text-[11px] bg-zinc-900/[0.05] dark:bg-white/[0.06] px-1.5 py-0.5 rounded-md text-zinc-600 dark:text-zinc-300">2055492159</span>,
          })}
        </span>
      </p>
    </section>
  );
}
