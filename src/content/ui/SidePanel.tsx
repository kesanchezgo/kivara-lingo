import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Subtitles, LayoutGrid, SlidersHorizontal, X, ExternalLink, Moon, Sun, GripVertical, GraduationCap,
  AlignLeft,
} from '../../ui/icons';
import { BrandGlyph } from '../../ui/BrandGlyph';
import { defaultPopupPosition as popupPosition } from './default-popup-position';
import { takeSwitchFocus } from './column-switch-focus';
import { t } from '../../shared/i18n';
import { comboOf, withCombo } from './combo-hints';
import type { PanelPosition } from '../../shared/store';
import { useKivaraStore } from '../../shared/use-kivara-store';
import type { AnkiMapping, SubtitleStyles } from '../../shared/types';
import { consumeOpenSettingsSection, settingsSectionFromHash, VALID_SETTINGS_SECTIONS } from '../../shared/open-settings-section';
import { VocabTab } from '../../app/components/tabs/VocabTab';
import { VOCAB_TAB_ENABLED } from '../../app/components/tabs/vocab-flag';
import { useRecentCards, isPending } from '../../app/components/tabs/RecentCards';
import { OPEN_CARDS_EVENT } from './save-actions';
import { SegPill, segTrack, FOCUS } from '../../ui/primitives/settings-primitives';
import type { CardPreviewData } from '../../app/components/tabs/CardPreview';
import type { EpisodeCue } from './EpisodeWords';

/**
 * Subtitles, Cards and Preferences are 174 KB of UI nobody needs at page load:
 * each is its own chunk, imported the first time the tab is VISITED (§8).
 * The loader keeps the loaded component in a module map so a chunk prefetched
 * on hover/idle paints synchronously on the first click — no Suspense blank
 * frame while the already-downloaded module resolves.
 *
 * `VocabTab` stays EAGER on purpose: it is the module that imports the bundled
 * dictionary (`content/nlp/dictionary`), and making it lazy moves the >1 MB
 * dictionary out of the content-script graph, which shifts the worker's
 * baseline and renames the deterministic dictionary chunk. See §8 in
 * docs/REDESIGN-V2.md.
 */
type LazyTabKey = 'subtitles' | 'cards' | 'settings';
type TabComponents = {
  subtitles: typeof import('../../app/components/tabs/SubtitlesTab').SubtitlesTab;
  cards: typeof import('../../app/components/tabs/CardsTab').CardsTab;
  settings: typeof import('../../app/components/tabs/SettingsTab').SettingsTab;
};
const loadedPanelTabs: Partial<{ [K in LazyTabKey]: TabComponents[K] }> = {};
const loadingPanelTabs: Partial<Record<LazyTabKey, Promise<void>>> = {};

/** Warm one lazy tab chunk (idle / pointerenter on the panel button). */
export function preparePanelTab(tab: PanelTab): Promise<void> {
  if (tab === 'vocab') return Promise.resolve();
  if (loadedPanelTabs[tab]) return Promise.resolve();
  const pending = loadingPanelTabs[tab];
  if (pending) return pending;
  const load = async () => {
    if (tab === 'subtitles') {
      loadedPanelTabs.subtitles = (await import('../../app/components/tabs/SubtitlesTab')).SubtitlesTab;
    } else if (tab === 'cards') {
      loadedPanelTabs.cards = (await import('../../app/components/tabs/CardsTab')).CardsTab;
    } else {
      loadedPanelTabs.settings = (await import('../../app/components/tabs/SettingsTab')).SettingsTab;
    }
  };
  const promise = load()
    .catch(() => { /* a failed chunk leaves the tab empty, same as Suspense */ })
    .then(() => { delete loadingPanelTabs[tab]; });
  loadingPanelTabs[tab] = promise;
  return promise;
}

function usePreparedPanelTab<K extends LazyTabKey>(tab: K): TabComponents[K] | null {
  const [Component, setComponent] = useState<TabComponents[K] | null>(
    () => loadedPanelTabs[tab] ?? null,
  );
  useEffect(() => {
    if (Component) return;
    let alive = true;
    void preparePanelTab(tab).then(() => {
      if (!alive) return;
      const loaded = loadedPanelTabs[tab];
      if (loaded) setComponent(() => loaded as TabComponents[K]);
    });
    return () => { alive = false; };
  }, [tab, Component]);
  return Component;
}

function SubtitlesTabBody(props: React.ComponentProps<TabComponents['subtitles']>) {
  const Tab = usePreparedPanelTab('subtitles');
  return Tab ? <Tab {...props} /> : null;
}

function CardsTabBody(props: React.ComponentProps<TabComponents['cards']>) {
  const Tab = usePreparedPanelTab('cards');
  return Tab ? <Tab {...props} /> : null;
}

function SettingsTabBody(props: React.ComponentProps<TabComponents['settings']>) {
  const Tab = usePreparedPanelTab('settings');
  return Tab ? <Tab {...props} /> : null;
}

/**
 * Side panel. The layout is the prototype's (16px header, segmented tab bar,
 * all tabs kept mounted); the drag, the clamp, the persisted position and the
 * deep link are the repo's.
 *
 * Tabs: Subtitles · Vocabulary · Cards · Preferences. Vocabulary lands in F5:
 * the word-status store, the level estimator and the check are real, so the
 * tab is enabled and only the episode coverage waits for F6 (it needs the full
 * subtitle track).
 */

interface SidePanelProps {
  isPopupMode: boolean;
  /** Floating-mode toggle. Optional: a host with nothing to float (Options)
   * omits it and the button is not rendered. */
  togglePopupMode?: () => void;
  /** ✕ button handler. Optional for the same reason. */
  onClose?: () => void;
  isDarkMode: boolean;
  toggleDarkMode: () => void;
  styles: SubtitleStyles;
  setStyles: (styles: SubtitleStyles) => void;
  mapping: AnkiMapping;
  setMapping: (mapping: AnkiMapping | ((prev: AnkiMapping) => AnkiMapping)) => void;
  mockData: CardPreviewData;
  /** Full subtitle track of the current episode; hosts without a player
   * (Options) omit it and the Vocabulary tab hides its episode group. */
  episode?: { cues: readonly EpisodeCue[]; lang: string } | null;
  /** Open the transcript rail's Words view (only the content host can). */
  onOpenEpisodeWords?: () => void;
  /** The rail is docked beside the panel: hand focus to it. */
  onShowTranscript?: () => void;
  /** Width reserved by an open transcript rail (floating panel positioning). */
  reserveRight?: () => number;
  controlledTab?: PanelTab;
  /** Initial tab for standalone hosts (Options) that have no controlled tab. */
  defaultTab?: PanelTab;
  onTabChange?: (tab: PanelTab) => void;
  /** Language of the playing subtitles; the Cards tab badges its deck row. */
  episodeLang?: string;
}

type PanelTab = 'subtitles' | 'vocab' | 'cards' | 'settings';

const POPUP_WIDTH = 440;
const POPUP_HEIGHT = 640;
const POPUP_PADDING = 8;

const HEAD_BTN = 'w-7.5 h-7.5 inline-flex items-center justify-center rounded-full text-zinc-500 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white hover:bg-black/[0.06] dark:hover:bg-white/[0.08] kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45';

/** Default position with no stored one: top-right, inside the viewport. */
function defaultPopupPosition(reserveRight = 0): PanelPosition {
  return popupPosition(reserveRight);
}
/** Keep the panel inside the visible viewport with a small margin. */
function clampPosition(pos: PanelPosition): PanelPosition {
  if (typeof window === 'undefined') return pos;
  const maxLeft = Math.max(0, window.innerWidth - POPUP_WIDTH - POPUP_PADDING);
  const maxTop = Math.max(0, window.innerHeight - POPUP_HEIGHT - POPUP_PADDING);
  return {
    top: Math.min(Math.max(POPUP_PADDING, pos.top), maxTop),
    left: Math.min(Math.max(POPUP_PADDING, pos.left), maxLeft),
  };
}

function readHash(): string | undefined {
  // A `#t=30s` on YouTube/streaming is navigation state, NOT a request to
  // open Ajustes. Only our own extension pages may deep-link, and only with
  // a section SettingsTab really renders.
  const fromHash = typeof window !== 'undefined'
    ? settingsSectionFromHash(window.location.hash)
    : undefined;
  // Belt-and-braces: only sections SettingsTab can actually render.
  return fromHash && VALID_SETTINGS_SECTIONS.has(fromHash) ? fromHash : undefined;
}

/**
 * Deep link, read ONCE before the tab content renders: the hash (reload-safe)
 * synchronously, then the session slot the OPEN_SETTINGS handler writes.
 *
 * `nonce` is one counter per resolution: a SECOND deep link while Settings is
 * already mounted delivers the same section again, so the section alone cannot
 * tell React that anything happened — the counter makes it an event.
 */
function useDeepLinkSection(): { pending: boolean; section: string | undefined; nonce: number } {
  const [resolved, setResolved] = useState(() => {
    const hash = readHash();
    return { pending: !hash, section: hash || undefined, nonce: hash ? 1 : 0 };
  });
  const deliver = useCallback((section: string | undefined) => {
    setResolved((prev) => ({ pending: false, section, nonce: prev.nonce + 1 }));
  }, []);
  useEffect(() => {
    if (!resolved.pending) return;
    let alive = true;
    void (async () => {
      const section = await consumeOpenSettingsSection();
      if (alive) deliver(section);
    })();
    return () => { alive = false; };
  }, [resolved.pending, deliver]);
  useEffect(() => {
    const onHashChange = () => {
      void (async () => { deliver(await consumeOpenSettingsSection()); })();
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [deliver]);
  return resolved;
}

export function SidePanel({
  isPopupMode,
  togglePopupMode,
  onClose,
  isDarkMode,
  toggleDarkMode,
  styles,
  setStyles,
  mapping,
  setMapping,
  mockData,
  episode,
  onOpenEpisodeWords,
  onShowTranscript,
  reserveRight,
  controlledTab,
  defaultTab = 'cards',
  onTabChange,
  episodeLang,
}: SidePanelProps) {
  const deepLink = useDeepLinkSection();
  const toRailRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!takeSwitchFocus('panel')) return;
    requestAnimationFrame(() => toRailRef.current?.focus());
  }, []);
  const shortcuts = useKivaraStore((state) => state.shortcuts);
  const [internalTab, setInternalTab] = useState<PanelTab>(defaultTab);
  const activeTab = controlledTab ?? internalTab;
  const setActiveTab = useCallback((tab: PanelTab) => { setInternalTab(tab); onTabChange?.(tab); }, [onTabChange]);
  // Lazy-on-visit: only tabs the user has actually entered mount. Once
  // mounted they stay mounted (hidden) for the lifetime of this panel, so
  // Settings/Cards local state survives tab switches exactly as before.
  const visitedTabs = useRef<Set<PanelTab>>(new Set([activeTab]));
  visitedTabs.current.add(activeTab);

  // A deep link must not land on Cards: that tab never mounts SettingsTab, so
  // the accordion the user was sent to expand would be unreachable. The nonce
  // is a dependency too — a second request for the SAME section while the user
  // has switched away must still bring them back.
  useEffect(() => {
    if (deepLink.pending) return;
    if (deepLink.section) setActiveTab('settings');
  }, [deepLink.pending, deepLink.section, deepLink.nonce, setActiveTab]);

  // The save-error notice's "View queue" lands here (App opens the panel and
  // fires the event): Cards is the tab that owns the retry queue.
  useEffect(() => {
    const onOpenCards = () => setActiveTab('cards');
    window.addEventListener(OPEN_CARDS_EVENT, onOpenCards);
    return () => window.removeEventListener(OPEN_CARDS_EVENT, onOpenCards);
  }, [setActiveTab]);

  const tabs: Array<{ id: PanelTab; label: string; icon: typeof Subtitles }> = [
    { id: 'subtitles', label: t('panel.tabSubtitles'), icon: Subtitles },
    ...(VOCAB_TAB_ENABLED
      ? [{ id: 'vocab' as PanelTab, label: t('panel.tabVocab'), icon: GraduationCap }]
      : []),
    { id: 'cards', label: t('panel.tabCards'), icon: LayoutGrid },
    { id: 'settings', label: t('panel.tabSettings'), icon: SlidersHorizontal },
  ];
  const tabIndex = tabs.findIndex((tab) => tab.id === activeTab);
  const pendingCards = useRecentCards().filter(isPending).length;
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  /* ── Drag + persisted position ───────────────────────────────────────── */
  const persistedPosition = useKivaraStore((s) => s.panelPosition);
  const setPersistedPosition = useKivaraStore((s) => s.setPanelPosition);
  const reserveRightRef = useRef(reserveRight);
  reserveRightRef.current = reserveRight;
  const [position, setPosition] = useState<PanelPosition>(() =>
    clampPosition(persistedPosition ?? defaultPopupPosition(reserveRightRef.current?.() ?? 0)),
  );
  const positionRef = useRef<PanelPosition>(position);
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef<{
    moved: boolean; startX: number; startY: number; originLeft: number; originTop: number;
  } | null>(null);

  const RESIZE_DEBOUNCE_MS = 500;
  const resizeTimerRef = useRef<number | null>(null);
  const setPersistedPositionDebounced = useCallback((next: PanelPosition) => {
    if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
    resizeTimerRef.current = window.setTimeout(() => {
      resizeTimerRef.current = null;
      setPersistedPosition(next);
    }, RESIZE_DEBOUNCE_MS);
  }, [setPersistedPosition]);

  // Re-clamp on resize so the panel can never end up off-screen — and persist
  // the clamped value (debounced: `resize` fires dozens of times per second and
  // sync allows 120 writes per minute).
  useEffect(() => {
    if (!isPopupMode) return;
    const flushResize = () => {
      const next = clampPosition(positionRef.current);
      positionRef.current = next;
      setPosition(next);
      setPersistedPositionDebounced(next);
    };
    const onResize = () => {
      if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
      resizeTimerRef.current = window.setTimeout(flushResize, RESIZE_DEBOUNCE_MS);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
    };
  }, [isPopupMode, setPersistedPositionDebounced]);

  // Persisted → local on (re)entering popup mode, clamped for the CURRENT
  // viewport and mirrored into the ref so later writes read the right base.
  useEffect(() => {
    if (!isPopupMode) return;
    const clamped = clampPosition(persistedPosition ?? defaultPopupPosition(reserveRightRef.current?.() ?? 0));
    positionRef.current = clamped;
    setPosition(clamped);
  }, [isPopupMode, persistedPosition]);

  const handleDragStart = useCallback((e: React.MouseEvent<HTMLElement>) => {
    if (!isPopupMode || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    dragRef.current = {
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      originLeft: positionRef.current.left,
      originTop: positionRef.current.top,
    };
    setIsDragging(true);
  }, [isPopupMode]);

  useEffect(() => {
    if (!isDragging) return;
    const onMove = (e: MouseEvent) => {
      const start = dragRef.current;
      if (!start) return;
      const next = clampPosition({
        left: start.originLeft + (e.clientX - start.startX),
        top: start.originTop + (e.clientY - start.startY),
      });
      start.moved = true;
      positionRef.current = next;
      setPosition(next);
    };
    const onUp = () => {
      setIsDragging(false);
      const start = dragRef.current;
      dragRef.current = null;
      // Persist only on a real move: a plain click on the handle used to write
      // the position anyway, and the next clamp "snapped" the panel back.
      if (start?.moved) setPersistedPosition(positionRef.current);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    return () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
  }, [isDragging, setPersistedPosition]);

  const popupStyle: React.CSSProperties | undefined = isPopupMode
    ? {
      top: position.top,
      left: position.left,
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
      maxHeight: `calc(100vh - ${POPUP_PADDING * 2}px)`,
      transition: isDragging ? 'none' : 'box-shadow 150ms ease',
      boxShadow: isDragging
        ? '0 25px 50px -12px rgba(0,0,0,0.5)'
        : '0 20px 25px -5px rgba(0,0,0,0.3), 0 10px 10px -5px rgba(0,0,0,0.15)',
    }
    : undefined;

  const close = onClose ?? (isPopupMode ? togglePopupMode : undefined);

  const selectTab = (id: PanelTab) => setActiveTab(id);
  /**
   * Cross-tab jumps inside the panel: switch AND move the keyboard with it.
   * The tabpanel that owned the focus goes `hidden` on the switch, so without
   * this the focus fell to <body> and Tab restarted at the top of the page.
   */
  const selectTabAndFocus = (id: PanelTab) => {
    setActiveTab(id);
    requestAnimationFrame(() => tabRefs.current[id]?.focus());
  };

  return (
    <div
      role={isPopupMode ? 'dialog' : 'complementary'}
      aria-label={t('panel.title')}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !close) return;
        e.stopPropagation();
        close();
      }}
      className={`kvl-ui flex flex-col text-zinc-900 dark:text-zinc-100 shadow-2xl overflow-hidden ${
        isDarkMode ? 'dark' : 'light'
      } ${
        isPopupMode
          ? 'rounded-2xl fixed z-50 bg-[#f5f6f9] dark:bg-[#111117] ring-1 ring-black/[0.09] dark:ring-white/[0.10]'
          : 'w-full h-full rounded-none bg-[#f5f6f9] dark:bg-[#0c0c10] border-l border-black/[0.07] dark:border-white/[0.065] shadow-none'
      } ${isPopupMode ? 'kvl-card-pop' : ''} ${isDragging ? 'select-none' : ''}`}
      style={popupStyle}
    >
      {/* Header — drag handle in floating mode */}
      <div
        className={`flex items-center justify-between h-[54px] shrink-0 px-4 ${
          isPopupMode ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : ''
        }`}
        onMouseDown={handleDragStart}
      >
        <div className="flex-1 flex items-center gap-2.5 min-w-0">
          {isPopupMode && (
            <span title={t('panel.dragHint')} className="inline-flex items-center shrink-0 -ml-1">
              <GripVertical size={14} className="text-zinc-400 dark:text-zinc-500" aria-hidden="true" />
            </span>
          )}
          <div className="w-7.5 h-7.5 rounded-full bg-gradient-to-b from-indigo-500 to-indigo-600 shadow-[inset_0_1px_0_rgba(255,255,255,.26),0_4px_12px_-3px_rgba(79,70,229,.5)] flex items-center justify-center shrink-0">
            <BrandGlyph size={14} className="text-white" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="kvl-display text-[14.5px] leading-5 font-semibold text-zinc-900 dark:text-white whitespace-nowrap">
              Kivara <span className="text-indigo-600 dark:text-indigo-400">Lingo</span>
            </div>
            <div className="text-[11.5px] leading-tight text-zinc-500 dark:text-zinc-400 truncate mt-0.5">{t('panel.subtitle')}</div>
          </div>
        </div>
        <div className="flex items-center gap-0.5 -mr-1 shrink-0">
          {togglePopupMode && (
            <button
              type="button"
              onClick={togglePopupMode}
              className={HEAD_BTN}
              title={isPopupMode ? t('panel.dockToSide') : t('panel.openFloating')}
              aria-label={isPopupMode ? t('panel.dockToSide') : t('panel.openFloating')}
            >
              {isPopupMode ? <LayoutGrid size={16} /> : <ExternalLink size={16} />}
            </button>
          )}
          {!isPopupMode && onShowTranscript && (
            <button
              type="button"
              onClick={onShowTranscript}
              className={HEAD_BTN}
              data-kvl-panel-to-rail=""
              ref={toRailRef}
              title={withCombo(t('panel.toTranscript'), comboOf(shortcuts, 'rail'))}
              aria-label={withCombo(t('panel.toTranscript'), comboOf(shortcuts, 'rail'))}
            >
              <AlignLeft size={16} />
            </button>
          )}
          <button
            type="button"
            onClick={toggleDarkMode}
            className={HEAD_BTN}
            title={isDarkMode ? t('panel.lightMode') : t('panel.darkMode')}
            aria-label={isDarkMode ? t('panel.lightMode') : t('panel.darkMode')}
          >
            <span key={isDarkMode ? 'sun' : 'moon'} className="kvl-icon-spin inline-flex items-center justify-center">
              {isDarkMode ? <Sun size={16} /> : <Moon size={16} />}
            </span>
          </button>
          {close && (
            <button
              type="button"
              onClick={close}
              className={HEAD_BTN}
              title={withCombo(t('panel.closeTitle'), comboOf(shortcuts, 'panel'))}
              aria-label={t('panel.closeTitle')}
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div role="tablist" aria-label={t('a11y.panelTabs')} className="@container px-4 pb-3 shrink-0">
        <div className={`relative ${segTrack}`}>
          <SegPill index={tabIndex} count={tabs.length} />
          {tabs.map((tab) => (
            <button
              key={tab.id}
              ref={(el) => { tabRefs.current[tab.id] = el; }}
              role="tab"
              type="button"
              id={`kivara-panel-tab-${tab.id}`}
              aria-label={tab.label}
              aria-selected={activeTab === tab.id}
              aria-controls={`kivara-panel-body-${tab.id}`}
              tabIndex={activeTab === tab.id ? 0 : -1}
              onClick={() => selectTab(tab.id)}
              onKeyDown={(e) => {
                const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
                if (dir === 0) return;
                e.preventDefault();
                const nextId = tabs[(tabIndex + dir + tabs.length) % tabs.length].id;
                selectTab(nextId);
                requestAnimationFrame(() => tabRefs.current[nextId]?.focus());
              }}
              className={`kvl-control-text kvl-press relative z-10 flex-1 min-w-0 flex items-center justify-center gap-1 px-1 h-7.5 rounded-full text-[11.5px] font-semibold whitespace-nowrap overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45 ${
                activeTab === tab.id
                  ? 'text-zinc-950 dark:text-white'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              <tab.icon
                size={13.5}
                weight={activeTab === tab.id ? 'fill' : 'regular'}
                aria-hidden="true"
                className={`shrink-0 transition-colors duration-150 @max-[412px]:hidden ${activeTab === tab.id ? 'text-indigo-600 dark:text-indigo-400' : ''}`}
              />
              <span className="truncate">{tab.label}</span>
              {tab.id === 'cards' && pendingCards > 0 && (
                <span className="shrink-0 -ml-0.5 inline-flex items-center" title={t('recent.queuedCount', { n: pendingCards })}>
                  <span className="sr-only">{t('recent.queuedCount', { n: pendingCards })}</span>
                  <span className="sl-animate-badge-pop w-1.5 h-1.5 rounded-full bg-amber-500 dark:bg-amber-400" aria-hidden="true" />
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Tab content — lazy-on-visit: the active tab mounts on open and any
          other tab mounts the first time the user enters it, then stays
          mounted (hidden) so Settings/Cards keep their local state. */}
      {tabs.map((tab) => (
        <div
          key={tab.id}
          id={`kivara-panel-body-${tab.id}`}
          role="tabpanel"
          aria-labelledby={`kivara-panel-tab-${tab.id}`}
          hidden={activeTab !== tab.id}
          tabIndex={0}
          className={`kvl-view-enter flex-1 min-h-0 overflow-hidden ${FOCUS} border-t border-black/[0.06] dark:border-white/[0.065] bg-inherit`}
        >
          {visitedTabs.current.has(tab.id) && tab.id === 'subtitles' && (
            <SubtitlesTabBody styles={styles} setStyles={setStyles} onOpenVocab={() => selectTabAndFocus('vocab')} />
          )}
          {visitedTabs.current.has(tab.id) && tab.id === 'cards' && (
            <CardsTabBody
              mapping={mapping}
              setMapping={setMapping}
              mockData={mockData}
              episodeLang={episodeLang}
              onOpenVocab={() => selectTabAndFocus('vocab')}
            />
          )}
          {visitedTabs.current.has(tab.id) && tab.id === 'settings' && (
            <SettingsTabBody
              initialSection={deepLink.section}
              initialNonce={deepLink.nonce}
              onOpenTab={(target) => selectTabAndFocus(target === 'vocab' ? 'vocab' : target)}
            />
          )}
          {visitedTabs.current.has(tab.id) && tab.id === 'vocab' && (
            <VocabTab
              onOpenCards={() => selectTabAndFocus('cards')}
              episode={episode}
              onOpenEpisodeWords={onOpenEpisodeWords}
            />
          )}
        </div>
      ))}
    </div>
  );
}
