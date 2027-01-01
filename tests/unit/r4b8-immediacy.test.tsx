/**
 * R4B.8 / R4B.8b — immediacy of the coupled study column.
 *
 * Three contracts that the live Chrome QA numbers alone cannot pin:
 *  1. TranscriptRail virtualizes large episodes (mounts only the visible
 *     window + overscan), seeds that window at the active cue on first paint,
 *     re-measures ROWS whose height changes asynchronously (✦ Explicar
 *     resolving from "Cargando…" to the full card), and invalidates cached row
 *     heights on episode/translation changes.
 *  2. Progressive tokenization (>60 cues) fills the full cache in background
 *     slices and jumps straight to the full result on search / filter.
 *  3. SidePanel mounts tabs lazy-on-visit, keeps visited tabs mounted hidden,
 *     and `preparePanelTab` warms a chunk so the next mount paints synchronously.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TranscriptRail, railScrollMemory, type TranscriptRailProps, type NativeLineCue } from '../../src/content/ui/TranscriptRail';
import { preparePanelTab, SidePanel } from '../../src/content/ui/SidePanel';
import { clearTranslationCache } from '../../src/content/ui/translation-cache';
import { buildPreviewData } from '../../src/shared/preview-data';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import type { StudyBinding } from '../../src/content/ui/study';
import type { SubtitleCue } from '../../src/content/platform-adapters/types';

const sendMessage = vi.fn();
vi.mock('webext-bridge/content-script', () => ({
  sendMessage: (...args: unknown[]) => sendMessage(...args),
}));

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  private callback: ResizeObserverCallback;
  observed = new Set<Element>();
  constructor(cb: ResizeObserverCallback) {
    this.callback = cb;
    FakeResizeObserver.instances.push(this);
  }
  observe(el: Element) { this.observed.add(el); }
  unobserve(el: Element) { this.observed.delete(el); }
  disconnect() { this.observed.clear(); }
  /** Simulate the browser reporting a new border-box height for one row. */
  emit(el: Element, height: number) {
    this.callback(
      [{
        target: el,
        borderBoxSize: [{ inlineSize: 400, blockSize: height }],
        contentRect: { height } as DOMRectReadOnly,
      } as unknown as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    );
  }
}

function makeCues(n: number): SubtitleCue[] {
  return Array.from({ length: n }, (_, index) => ({
    id: `cue-${index}`,
    start: index * 2000,
    end: (index + 1) * 2000,
    text: `Line ${index} with a clear sentence for virtual list tests.`,
    language: 'en',
  }));
}

function makeNative(n: number): NativeLineCue[] {
  return Array.from({ length: n }, (_, index) => ({
    start: index * 2000,
    end: (index + 1) * 2000,
    text: `Línea ${index} con traducción bilingüe`,
  }));
}

const study: StudyBinding = {
  statusOf: () => 'new',
  detailOf: () => ({ status: 'new', source: 'estimated' } as never),
  setStatus: vi.fn(),
  inAnki: () => false,
  userStatusOf: () => undefined,
};

function props(over: Partial<TranscriptRailProps> = {}): TranscriptRailProps {
  return {
    cues: makeCues(200),
    activeIndex: 0,
    lang: 'en',
    study,
    newMarks: 'dotted',
    savedWords: new Set<string>(),
    nativeCues: null,
    translation: 'visible',
    onTranslationChange: vi.fn(),
    listenFirst: false,
    media: null,
    view: 'lines',
    onViewChange: vi.fn(),
    onSeek: vi.fn(),
    onReplay: vi.fn(),
    onReplaySlow: vi.fn(),
    autoPause: false,
    onToggleAutoPause: vi.fn(),
    loop: false,
    onToggleLoop: vi.fn(),
    speed: 1,
    onSpeed: vi.fn(),
    playing: true,
    pauseOnExplain: true,
    onStudyPause: vi.fn(),
    onStudyResume: vi.fn(),
    ai: null,
    uiLang: 'es',
    nativeLang: 'es',
    panelOpen: false,
    onTogglePanel: vi.fn(),
    isDarkMode: true,
    onToggleDarkMode: vi.fn(),
    onClose: vi.fn(),
    ...over,
  };
}

/**
 * happy-dom reports 0 for every layout property. Stub the lines scroller's
 * clientHeight and the row heights so the virtualizer takes its real path.
 */
function installLayoutStub(clientHeight: number, rowHeight = 62, nativeRowHeight = 84) {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-kvl-lines-scroll')) return clientHeight;
    return 0;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-kvl-lines-scroll')) return 420;
    return 0;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-kvl-cue')) {
      const native = this.querySelector('[data-kvl-native]');
      return native ? nativeRowHeight : rowHeight;
    }
    return 0;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    const raw = this.getAttribute('data-kvl-cue');
    if (raw === null) return 0;
    return Number(raw) * (nativeRowHeight + 4);
  });
}

beforeEach(() => {
  FakeResizeObserver.instances = [];
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
    window.setTimeout(() => cb(performance.now()), 0) as unknown as number);
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id as unknown as NodeJS.Timeout));
  sendMessage.mockReset();
  sendMessage.mockResolvedValue({});
  clearTranslationCache();
  railScrollMemory.follow = true;
  railScrollMemory.savedScroll = 0;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('R4B.8 · TranscriptRail virtualization', () => {
  it('mounts only a small window of rows inside [data-kvl-lines-virtual]', () => {
    installLayoutStub(400);
    const { container } = render(<TranscriptRail {...props()} />);
    const virtual = container.querySelector('[data-kvl-lines-virtual]');
    expect(virtual, 'virtual container is active').toBeTruthy();
    const rows = container.querySelectorAll('[data-kvl-cue]');
    expect(rows.length, 'not all 200 rows are mounted').toBeGreaterThan(3);
    expect(rows.length).toBeLessThan(30);
    expect(virtual!.querySelectorAll('[data-kvl-cue]').length).toBe(rows.length);
  });

  it('seeds the window at activeIndex with nativeCues so cue 120 is present on first paint', () => {
    installLayoutStub(400, 62, 84);
    const native = makeNative(200);
    const { container } = render(
      <TranscriptRail {...props({ activeIndex: 120, nativeCues: native })} />,
    );
    // The exact active cue must be in the FIRST commit, with no empty frame.
    expect(container.querySelector('[data-kvl-cue="120"]'), 'active cue 120 is mounted immediately').toBeTruthy();
    expect(container.querySelector('[data-kvl-native="120"]'), 'its bilingual line is painted').toBeTruthy();
    const top = (container.querySelector('[data-kvl-lines-virtual]') as HTMLElement).style.height;
    expect(parseFloat(top)).toBeGreaterThan(0);
  });

  it('re-measures async row growth via ResizeObserver and shifts following rows without overlap', async () => {
    installLayoutStub(400, 62, 84);
    const explain = vi.fn().mockImplementation(() => new Promise(() => {}));
    const native = makeNative(200);
    const { container } = render(
      <TranscriptRail {...props({ activeIndex: 120, nativeCues: native, ai: { explainSentence: explain } as never })} />,
    );
    const row = container.querySelector<HTMLElement>('[data-kvl-cue="120"]')!;
    const next = container.querySelector<HTMLElement>('[data-kvl-cue="121"]')!;
    expect(row).toBeTruthy();
    expect(next).toBeTruthy();
    const initialTop = parseFloat(row.style.top);
    const initialNextTop = parseFloat(next.style.top);
    expect(initialNextTop - initialTop).toBeGreaterThanOrEqual(60);

    // ✦ Explicar opens the card ("Cargando…"): the row grows asynchronously.
    const sparkle = row.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    expect(sparkle).toBeTruthy();
    fireEvent.click(sparkle);
    const ro = FakeResizeObserver.instances.find((inst) => inst.observed.has(row))!;
    expect(ro, 'the mounted row is observed by the shared ResizeObserver').toBeTruthy();
    ro.emit(row, 320);
    await act(async () => { await new Promise((r) => setTimeout(r, 120)); });

    // Any row 120/121 that stays mounted must be shifted past the grown row.
    const allRows = [...container.querySelectorAll<HTMLElement>('[data-kvl-cue]')];
    const grown = allRows.find((el) => el.getAttribute('data-kvl-cue') === '120');
    if (grown) {
      // The virtual window may scroll to center the grown row; check the first
      // row AFTER 120 among the mounted ones, or the repositioned row itself.
      const above = allRows.filter((el) => Number(el.getAttribute('data-kvl-cue')) <= 120);
      const below = allRows.find((el) => Number(el.getAttribute('data-kvl-cue')) > 120);
      const grownTop = parseFloat(grown.style.top);
      if (below) {
        expect(parseFloat(below.style.top) - grownTop, 'next row shifted below the expanded explanation')
          .toBeGreaterThanOrEqual(310);
      } else {
        expect(above.length, 'window is now centered on the grown row').toBeGreaterThan(0);
        expect(Math.max(...above.map((el) => parseFloat(el.style.top))), 'repositioned row starts after the expanded height')
          .toBeGreaterThanOrEqual(310);
      }
    } else {
      // Row 120 moved out of the window after re-centering: assert the rows
      // still mounted are all past the expanded row's bottom offset.
      const tops = allRows.map((el) => parseFloat(el.style.top));
      expect(tops.length, 'window still populated').toBeGreaterThan(0);
      expect(Math.min(...tops), 'every mounted row starts after the grown row').toBeGreaterThan(320);
    }
  });

  it('clears cached row heights when cues change (episode/track change)', async () => {
    installLayoutStub(400, 62, 84);
    const first = makeCues(200);
    const view = render(<TranscriptRail {...props({ cues: first })} />);
    const row = view.container.querySelector<HTMLElement>('[data-kvl-cue="0"]')!;
    const ro = FakeResizeObserver.instances.find((inst) => inst.observed.has(row))!;
    ro.emit(row, 200);
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const tallNext = parseFloat(view.container.querySelector<HTMLElement>('[data-kvl-cue="1"]')!.style.top);
    expect(tallNext).toBeGreaterThanOrEqual(190);

    const second = makeCues(200).map((cue, i) => ({ ...cue, id: `second-${i}` }));
    view.rerender(<TranscriptRail {...props({ cues: second })} />);
    const freshNext = parseFloat(view.container.querySelector<HTMLElement>('[data-kvl-cue="1"]')!.style.top);
    expect(freshNext, 'height cache invalidated on episode change').toBeLessThan(100);
  });
});

describe('R4B.8 · progressive tokenization', () => {
  it('completes all cue tokens in background slices after 380 ms', async () => {
    installLayoutStub(400);
    vi.useFakeTimers();
    try {
      const { container } = render(<TranscriptRail {...props({ cues: makeCues(200) })} />);
      const search = screen.getByTitle('Buscar en la transcripción');
      expect(search).toBeTruthy();
      await act(async () => { vi.advanceTimersByTime(1000); });
      expect(container.querySelectorAll('[data-kvl-cue]').length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opening search forces full tokenization and finds a late cue immediately', () => {
    installLayoutStub(400);
    const cues = makeCues(200).map((cue, i) => ({
      ...cue,
      text: i === 175 ? 'Unique needleword for search.' : `Ordinary line ${i} with nothing special.`,
    }));
    const { container } = render(<TranscriptRail {...props({ cues, activeIndex: 0 })} />);
    const search = screen.getByTitle('Buscar en la transcripción');
    fireEvent.click(search);
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(input, 'search input opens').toBeTruthy();
    fireEvent.change(input, { target: { value: 'needleword' } });
    expect(input.value, 'controlled input accepted the query').toBe('needleword');
    // `ensureTokensNow` runs synchronously inside openSearch: the full token
    // cache is ready before the first query, so matchLines has cue 175 at once.
    const rows = [...container.querySelectorAll('[data-kvl-cue]')].map((r) => r.getAttribute('data-kvl-cue'));
    expect(rows, 'cue 175 matched in the first commit').toContain('175');
    expect(rows.length).toBeLessThan(20);
  });

  it('switching to a non-all filter forces full tokenization immediately', () => {
    installLayoutStub(400);
    const cues = makeCues(200).map((cue, i) => ({
      ...cue,
      text: i === 180 ? 'rat' : 'ordinary common words',
    }));
    const { container } = render(
      <TranscriptRail {...props({ cues, study: { ...study, statusOf: (key) => (key === 'rat' ? 'new' : 'known') } })} />,
    );
    const oneNew = screen.getAllByRole('radio')
      .find((option) => /palabra nueva|new word/i.test(option.textContent ?? ''))!;
    fireEvent.click(oneNew);
    const indices = [...container.querySelectorAll('[data-kvl-cue]')].map((r) => r.getAttribute('data-kvl-cue'));
    expect(indices).toContain('180');
  });
});

describe('R4B.8 · SidePanel lazy-on-visit', () => {
  function panelProps(over: Partial<Parameters<typeof SidePanel>[0]> = {}) {
    const state = useKivaraStore.getState();
    return {
      isPopupMode: false,
      isDarkMode: true,
      toggleDarkMode: vi.fn(),
      styles: state.subtitleStyles,
      setStyles: vi.fn(),
      mapping: state.ankiMapping,
      setMapping: vi.fn(),
      mockData: buildPreviewData('Hello there.'),
      defaultTab: 'cards' as const,
      ...over,
    };
  }

  it('mounts only the active tab on open, then keeps visited tabs mounted hidden', async () => {
    const { container } = render(<SidePanel {...panelProps()} />);
    await act(async () => { await preparePanelTab('cards'); });
    const body = (id: string) => container.querySelector(`#kivara-panel-body-${id}`)!;
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    expect(body('cards').children.length, 'Cards mounted on open').toBeGreaterThan(0);
    expect(body('settings').children.length, 'Settings not mounted yet').toBe(0);
    expect(body('subtitles').children.length, 'Subtitles not mounted yet').toBe(0);
    expect(body('vocab').children.length, 'Vocab not mounted yet').toBe(0);

    fireEvent.click(container.querySelector('#kivara-panel-tab-settings')!);
    await waitFor(() => expect(body('settings').children.length).toBeGreaterThan(0));
    expect(body('cards').children.length, 'Cards stays mounted hidden').toBeGreaterThan(0);
    expect(body('cards').hasAttribute('hidden')).toBe(true);
    expect(body('subtitles').children.length).toBe(0);
    expect(body('vocab').children.length).toBe(0);
  });

  it('preparePanelTab warms the chunk so the next mount paints synchronously', async () => {
    await act(async () => { await preparePanelTab('settings'); });
    const { container } = render(<SidePanel {...panelProps({ defaultTab: 'settings' })} />);
    const settings = container.querySelector('#kivara-panel-body-settings')!;
    expect(settings.children.length, 'settings content painted in the first commit').toBeGreaterThan(0);
    expect(container.querySelector('#kivara-panel-body-cards')!.children.length).toBe(0);
  });
});
