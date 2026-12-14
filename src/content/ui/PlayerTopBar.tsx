/**
 * PR #171 — the Kivara top bar for the owned Netflix player.
 *
 * Netflix's own top chrome (the ← back arrow and the ⚑ flag) is hidden by the
 * owned bar's sheet, so the two things that live up there are re-rendered here
 * in the same glass language as the bottom tray: a way back, the title of what
 * is playing, and the three study badges. The listen-first witness chip rides
 * the same line and is the one piece that survives the chrome auto-hiding.
 *
 * It follows the bottom tray's visibility so the pair behaves like one piece of
 * chrome: resting pointer and no focus means both fade out together.
 */
import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, Ear, GraduationCap, Link2, SlidersHorizontal, Zap } from '../../ui/icons';
import { t } from '../../shared/i18n';
import { useKivaraStore } from '../../shared/use-kivara-store';
import { wakeNativeRow } from './cleanup-css';
import { resolvePlayerRoot } from './native-bar-slot';
import { backRule, bridgeSelector, platformMenu, topBarBridges } from './player-controls';
import { nativeClick, useStickyNativeControl } from './native-controls';
import type { MediaPlatform } from '../../shared/types';
import type { NativeControlId } from './player-controls';

export interface PlayerTopBarProps {
  /** Same flag the bottom tray reports: on screen and not capturing. */
  visible: boolean;
  capturing?: boolean;
  /** A native popup owns the pointer: our chrome steps out of its way. */
  popupOpen?: boolean;
  /** Joined multi-word expressions: the fourth witness chip, when there are. */
  expandedMWEs?: ReadonlySet<string>;
  onRejoinAll?: () => void;
  /** Main title: the series on a series, the title on a film. */
  title?: string | null;
  /** The detail line: `T1 E8 · Chapter Eight`. */
  subtitle?: string | null;
  /**
   * The join state, which App owns (the overlay shows the same set). Everything
   * else the badges need — listen-first, the mode — lives in the store, so the
   * two hosts read one source of truth instead of a copy.
   */
  /**
   * The Kivara side panel is the only study surface on screen: there is no
   * player chrome left for the listen-first witness to belong to.
   */
  panelOnly?: boolean;
  /**
   * La plataforma del adaptador: decide a dónde lleva «volver» y qué menú del
   * sitio se ofrece como chip de opciones (tabla `player-controls`). Antes
   * estaba fijo a Netflix.
   */
  platform?: MediaPlatform;
}

const NATIVE_BACK = '[data-uia="control-nav-back"]';
/** How long the site gets to react before we fall back to history. */
const BACK_FALLBACK_MS = 180;

const NO_MWES: ReadonlySet<string> = new Set();

/**
 * El espejo de los menús del sitio (fuentes, ajustes, acciones, episodios) sólo
 * entra en el bundle cuando se abre, como los otros popovers del reproductor
 * (§8: el contenido de un menú no viaja en el entry).
 */
const PlatformMenuPopover = lazy(() =>
  import('./PlatformMenuPopover').then((m) => ({ default: m.PlatformMenuPopover })));

const CHIP =
  'pointer-events-auto kvl-control-text kvl-cinema-pill kvl-pop-down-end kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 h-8 text-zinc-200 hover:text-white text-[11.5px] font-medium px-3 rounded-full flex items-center gap-1.5 shrink-0';

/** One witness chip. The four modes wear the same skin: same height, same
 *  ring, same ink — so the skin is stated once and the call sites say only what
 *  differs (label, icon, what it turns off). */
function Chip({ label, name, title, icon, onClick, pressed, witness = false, menuTrigger = false }: {
  label: string;
  /** The accessible name (it can differ from the visible label). */
  name: string;
  title: string;
  icon: React.ReactNode;
  onClick: () => void;
  pressed?: boolean;
  /** The listen witness keeps its own hook (the E2E map reads it). */
  witness?: boolean;
  /**
   * Este chip ABRE un menú espejo: se marca para que el cierre «al pulsar
   * fuera» no lo cierre antes de que él mismo lo alterne.
   */
  menuTrigger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      {...(pressed === undefined ? {} : { 'aria-pressed': pressed })}
      aria-label={name}
      title={title}
      {...(witness ? { 'data-kvl-listen-witness': '' } : {})}
      {...(menuTrigger ? { 'data-kvl-platform-menu-trigger': '' } : {})}
      className={CHIP}
    >
      {/* Every chip's icon wears the same indigo, so the call sites say only
          which glyph and how big. */}
      <span className="text-indigo-300">{icon}</span>
      <span>{label}</span>
    </button>
  );
}

/**
 * Un chip para un control del sitio que vive arriba. Se pinta SÓLO mientras el
 * nodo nativo exista (presencia pegajosa, igual que los botones de la barra de
 * abajo): en un reproductor que no lo monta, no hay botón.
 */
function TopBridgeChip({ platform, id, labelKey, resetKey }: {
  platform?: MediaPlatform;
  id: NativeControlId;
  labelKey: string;
  resetKey: string;
}) {
  const selector = bridgeSelector(platform, id);
  const present = useStickyNativeControl(selector, resetKey);
  if (!present) return null;
  return (
    <Chip
      label={t(labelKey)}
      name={t(labelKey)}
      title={t(labelKey)}
      icon={<SlidersHorizontal size={13} />}
      onClick={() => nativeClick(selector, () => wakeNativeRow(resolvePlayerRoot(platform ?? 'generic', document.querySelector<HTMLVideoElement>('video')), null))}
    />
  );
}

export function PlayerTopBar({
  visible, capturing = false, popupOpen = false, title, subtitle, panelOnly = false,
  expandedMWEs = NO_MWES, onRejoinAll, platform,
}: PlayerTopBarProps) {
  // One flag for "the user can touch this bar". The ROOT stays
  // `pointer-events-none` on purpose: it spans the whole top band, and the
  // empty middle of that band must let clicks through to the video (the
  // native chrome it replaces was clickable there — a full-band blocker
  // swallowed the picture).
  const interactive = visible && !capturing && !popupOpen;
  const capsulePointer = capturing || popupOpen
    ? 'pointer-events-none'
    : interactive
      ? 'pointer-events-auto'
      : 'pointer-events-none focus-within:pointer-events-auto';
  const listenFirst = useKivaraStore((state) => state.study.listenFirst);
  const condenseSilences = useKivaraStore((state) => state.study.condenseSilences);
  const setStudy = useKivaraStore((state) => state.setStudy);
  const mode = useKivaraStore((state) => state.mode);
  const setMode = useKivaraStore((state) => state.setMode);
  const reading = mode === 'reading';
  const backTimer = useRef<number | null>(null);
  // El chip de opciones: el menú del SITIO (en mapple, sus acciones de
  // visionado: volver a detalles, siguiente episodio, favorito, ver juntos,
  // comentario, cambiar servidor e info) dibujado con nuestras clases.
  const actionsMenu = platformMenu(platform, 'actions');
  /**
   * Los controles del SITIO que viven arriba (hoy: la bandera de Netflix), por
   * tabla y sólo mientras existan en la página: si el reproductor no los monta
   * —la vista minimizada de Netflix, medida— no se pinta un botón muerto.
   */
  const topBridges = topBarBridges(platform);
  const [menuOpen, setMenuOpen] = useState(false);
  const topBridgeResetKey = `${window.location.pathname}#${(typeof document !== 'undefined' && document.querySelector('video')?.currentSrc) || ''}`;
  useEffect(() => {
    // Cualquier motivo por el que nuestra chrome se retira (captura, popup
    // nativo, chrome en reposo) cierra también este menú.
    if (!(visible && !capturing && !popupOpen)) setMenuOpen(false);
  }, [visible, capturing, popupOpen]);

  useEffect(() => () => {
    if (backTimer.current !== null) window.clearTimeout(backTimer.current);
  }, []);

  /**
   * Go back the way the site would: wake its row, click its OWN control when
   * the platform declares one (the native node is the one that knows the site's
   * history state), and only if the URL has not moved after 180 ms take over —
   * first with `history.back()`, and then with the platform's own destination
   * (`BACK_RULES`, la ficha del título en mapple) cuando el historial no lleva a
   * ninguna parte (el usuario abrió la URL del reproductor directamente).
   */
  const goBack = useCallback(() => {
    const before = window.location.href;
    const rule = backRule(platform);
    wakeNativeRow(resolvePlayerRoot(platform ?? 'generic', document.querySelector<HTMLVideoElement>('video')), null);
    for (const selector of rule.selectors ?? [NATIVE_BACK]) {
      const node = document.querySelector<HTMLElement>(selector);
      if (node) {
        node.click();
        break;
      }
    }
    if (backTimer.current !== null) window.clearTimeout(backTimer.current);
    backTimer.current = window.setTimeout(() => {
      backTimer.current = null;
      if (window.location.href !== before) return;
      const target = rule.href?.(new URL(window.location.href)) ?? null;
      if (window.history.length > 1 && document.referrer.startsWith(window.location.origin)) {
        window.history.back();
        return;
      }
      if (target) window.location.assign(target);
      else window.history.back();
    }, BACK_FALLBACK_MS);
  }, [platform]);

  const shown = visible && !capturing;
  /**
   * The witness: while listen-first hides the line, the mode must never look
   * like a broken player. This text chip stays on the top line even when the
   * rest of the chrome auto-hides, so the user always has one click back to
   * subtitles. It stands down in Reading (no cards to listen for), during a
   * clean capture, under a native popup, and when the panel is the only
   * surface left.
   */
  const witness = listenFirst && !reading && !panelOnly && !capturing && !popupOpen;
  const keepWitnessVisible = shown || witness;
  const turnOffListenTitle = t('player.modeTurnOffTitle', { mode: t('player.modeListenChip') });

  return (
    <div
      data-kvl-player-top=""
      data-chrome=""
      data-kvl-top-hidden={shown ? undefined : ''}
      className={`kvl-ui absolute top-0 inset-x-0 z-20 px-6 pb-12 transition-opacity duration-300 pointer-events-none focus-within:opacity-100 ${
        keepWitnessVisible ? 'opacity-100' : 'opacity-0'
      }`}
      // The prototype paints its band only while it is showing what is playing
      // (`showHeaderMeta && visible`); the same top fade as the bottom bar.
      style={shown
        ? { background: 'linear-gradient(to bottom, rgba(4,4,7,0.80) 0%, rgba(4,4,7,0.32) 56%, rgba(4,4,7,0) 100%)' }
        : undefined}
    >
      {/* The prototype's own row height (`h-[54px]`, PlayerTopBar.tsx:53): the
          band's padding alone left the arrow and the title at y = 0. */}
      <div className="h-[54px] flex items-center justify-between gap-6">
      {/* ── Left: back + what is playing ───────────────────────────────── */}
      <div className={`flex min-w-0 items-center gap-2 transition-opacity duration-300 ${shown ? 'opacity-100' : 'opacity-0'} focus-within:opacity-100`}>
        <div className={`flex min-w-0 items-center gap-2.5 ${capsulePointer}`}>
          <button
            type="button"
            onClick={goBack}
            data-kvl-top-back=""
            aria-label={t('player.back')}
            title={t('player.back')}
            className="w-7 h-7 -ml-1 rounded-lg flex items-center justify-center text-white/80 hover:text-white hover:bg-white/[0.08] kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
          >
            <ChevronLeft size={18} />
          </button>
          {title && (
            <span className="flex-1 min-w-0 flex items-baseline gap-2.5">
              <span className="kvl-display font-semibold text-white text-[15px] truncate">{title}</span>
              {/* No separator of our own: the detail line already carries the
                  prototype's own `T1 E8 · Chapter Eight` (its `epSubtitle`), and
                  a second dot printed `Show · T1 E8 · Chapter Eight`. */}
              {subtitle && (
                <span className="flex-1 min-w-0 text-[13px] font-normal text-white/65 truncate">{subtitle}</span>
              )}
            </span>
          )}
        </div>
      </div>

      {/* ── Right: the listen-first witness + the study badges ─────────── */}
      <div className={`flex items-center gap-1.5 shrink-0 ${capsulePointer}`}>
        {/* `interactive`, not just the mode flags: the inner wrapper claims
            `pointer-events-auto` unconditionally, so with the bar faded out (or
            while a native popup / capture owns the pointer) an INVISIBLE row
            kept swallowing clicks meant for the video and Netflix's own menus.
            The witness below keeps its own gate (`witness`) untouched. */}
        {/* The prototype's own order: the listening witness first, then the
            mode it is a witness FOR, then the two that quieten the plate. */}
        {witness && (
          <Chip
              label={t('player.modeListenChip')}
              name={turnOffListenTitle}
              title={turnOffListenTitle}
              icon={<Ear size={13} />}
              onClick={() => setStudy((prev) => ({ ...prev, listenFirst: false }))}
              pressed
              witness
            />
        )}
        {interactive && (reading || condenseSilences || (expandedMWEs.size > 0 && !reading)) && (
          <div className="pointer-events-auto flex items-center gap-1.5">
            {reading && (
              <Chip
                label={t('set.readingMode')}
                name={t('set.readingMode')}
                title={t('player.modeTurnOffTitle', { mode: t('set.readingMode') })}
                icon={<GraduationCap size={13.5} />}
                onClick={() => setMode('learning')}
                pressed
              />
            )}
            {condenseSilences && (
              <Chip
                label={t('condense.short')}
                name={t('condense.title')}
                title={t('player.modeTurnOffTitle', { mode: t('condense.short') })}
                icon={<Zap size={13} />}
                onClick={() => setStudy((prev) => ({ ...prev, condenseSilences: false }))}
                pressed
              />
            )}
            {expandedMWEs.size > 0 && !reading && onRejoinAll && (
              <Chip
                label={t('ovl.joinMwe')}
                name={t('ovl.joinMwe')}
                title={t('overlay.rejoinAllTitle')}
                icon={<Link2 size={14} />}
                onClick={onRejoinAll}
              />
            )}
          </div>
        )}

        {topBridges.map((bridge) => (
          <TopBridgeChip
            key={bridge.id}
            platform={platform}
            id={bridge.id}
            labelKey={bridge.labelKey}
            resetKey={topBridgeResetKey}
          />
        ))}

        {/* Las acciones del sitio, en su propio chip y a la derecha del todo:
            es donde el reproductor las tiene (su «Watch options»), y así el
            menú cuelga del chip sin tapar los badges de estudio. */}
        {actionsMenu && interactive && (
          <div className="relative pointer-events-auto">
            <Chip
              label={t('player.watchOptions')}
              name={t('player.watchOptions')}
              title={t('player.watchOptions')}
              icon={<SlidersHorizontal size={13} />}
              onClick={() => setMenuOpen((open) => !open)}
              pressed={menuOpen}
              menuTrigger
            />
            <Suspense fallback={null}>
              <PlatformMenuPopover
                open={menuOpen}
                kind="actions"
                platform={platform}
                onClose={() => setMenuOpen(false)}
                placement="below"
              />
            </Suspense>
          </div>
        )}
      </div>
      </div>
    </div>
  );
}
