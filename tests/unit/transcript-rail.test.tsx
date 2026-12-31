/**
 * Transcript rail: the click → seek wiring (F6 · docs/REDESIGN-V2.md §7).
 *
 * The rail lives inside the content script's CLOSED shadow root, which no
 * Playwright locator can enter, so this is where the interaction is asserted:
 * clicking a line (or pressing Enter on it) must call `onSeek` with that line's
 * index. The seek itself belongs to the PlaybackController and is covered by
 * `tests/unit/playback-controller.test.ts` and `tests/e2e/study-playback.spec.ts`.
 *
 * Rows are addressed as `[role="button"]`: their text is split into per-token
 * spans (the status marks), so `getByText` cannot match a whole line.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

// The rail warms cold lines through the same bridge the plate uses; the mock
// lets us resolve/withhold the TRANSLATE answer per test.
const sendMessage = vi.fn();
vi.mock('webext-bridge/content-script', () => ({
  sendMessage: (...args: unknown[]) => sendMessage(...args),
}));

import { TranscriptRail, alignNativeLines, type TranscriptRailProps } from '../../src/content/ui/TranscriptRail';
import { clearTranslationCache, rememberTranslation } from '../../src/content/ui/translation-cache';
import type { StudyBinding } from '../../src/content/ui/study';
import type { SubtitleCue } from '../../src/content/platform-adapters/types';

beforeEach(() => {
  sendMessage.mockReset();
  sendMessage.mockResolvedValue({});
  clearTranslationCache();
});
afterEach(cleanup);

const cues: SubtitleCue[] = [
  { id: 'a', start: 0, end: 3000, text: 'Hello there.', language: 'en' },
  { id: 'b', start: 3000, end: 6000, text: 'The rat ships frames.', language: 'en' },
  { id: 'c', start: 6000, end: 9000, text: 'Every crumb gets gnawed.', language: 'en' },
];

/** Same timings, a different language: the platform's full native track. */
const nativeCues = [
  { start: 0, end: 3000, text: 'Hola.' },
  { start: 3000, end: 6000, text: 'La rata envía fotogramas.' },
  { start: 6000, end: 9000, text: 'Cada migaja es roída.' },
];

const study: StudyBinding = {
  statusOf: () => 'new',
  detailOf: () => ({ status: 'new', source: 'estimated' } as never),
  setStatus: vi.fn(),
  inAnki: () => false,
  userStatusOf: () => undefined,
};

/** Only «rat» is new: exactly one i+1 line in the fixture. */
const oneNewStudy: StudyBinding = {
  ...study,
  statusOf: (key: string) => (key.toLowerCase() === 'rat' ? 'new' : 'known'),
};

function props(overrides: Partial<TranscriptRailProps> = {}): TranscriptRailProps {
  return {
    cues,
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
    ...overrides,
  };
}

/** The three line rows: `role="button"` inside each cue container. The jump
 *  title moved to the timestamp span (Block D2), so it is no longer the hook. */
function lineRows(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-kvl-cue] > [role="button"]'));
}

describe('TranscriptRail', () => {
  it('seeks to the clicked line', () => {
    const onSeek = vi.fn();
    const { container } = render(<TranscriptRail {...props({ onSeek })} />);
    const rows = lineRows(container);
    expect(rows).toHaveLength(3);
    fireEvent.click(rows[1]);
    expect(onSeek).toHaveBeenCalledWith(1);
  });

  it('seeks with Enter on a focused line', () => {
    const onSeek = vi.fn();
    const { container } = render(<TranscriptRail {...props({ onSeek })} />);
    fireEvent.keyDown(lineRows(container)[2], { key: 'Enter' });
    expect(onSeek).toHaveBeenCalledWith(2);
  });

  it('filters to the single line with one new word', () => {
    const { container } = render(<TranscriptRail {...props({ study: oneNewStudy })} />);
    const oneNew = screen
      .getAllByRole('radio')
      .find((option) => /palabra nueva|new word/i.test(option.textContent ?? ''));
    expect(oneNew).toBeTruthy();
    fireEvent.click(oneNew!);
    const rows = lineRows(container);
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('rat');
  });

  /**
   * The 900-line measurement (issue #39).
   *
   * What is measured: `statusOf` is called once per non-punctuation token by
   * `markOf` inside a row. After the 900-row first render, opening search —
   * a state change that does not touch any row prop — must not call it again.
   * `before` is the count including the parent's `oneNewLines` pass. Without
   * `memo` on the row, the same click reconciles all 900 rows and the count
   * jumps by thousands. The second layer (`content-visibility: auto`) is
   * asserted on the row node so a refactor cannot drop it silently.
   */
  it('does not reconcile 900 rows when an unrelated rail state changes', () => {
    const statusOf = vi.fn(() => 'known' as const);
    const many: SubtitleCue[] = Array.from({ length: 900 }, (_, index) => ({
      id: `cue-${index}`,
      start: index * 1000,
      end: (index + 1) * 1000,
      text: 'The rat ships frames.',
      language: 'en',
    }));
    const { container } = render(
      <TranscriptRail {...props({ cues: many, study: { ...study, statusOf } })} />,
    );
    expect(container.querySelectorAll('[data-kvl-cue]')).toHaveLength(900);
    expect(container.querySelector('[data-kvl-cue]')?.className).toContain(
      '[content-visibility:auto]',
    );

    const before = statusOf.mock.calls.length;
    const search = screen
      .getAllByRole('button')
      .find((button) => /buscar|search/i.test(button.getAttribute('title') ?? ''));
    expect(search).toBeTruthy();
    fireEvent.click(search!);
    expect(statusOf.mock.calls.length).toBe(before);
  }, 20_000);

  it('shows the native line under each sentence', () => {
    const { container } = render(<TranscriptRail {...props({ nativeCues })} />);
    const lines = container.querySelectorAll('[data-kvl-native]');
    expect(lines).toHaveLength(3);
    expect(lines[1].textContent).toBe('La rata envía fotogramas.');
  });

  it('shows nothing when the platform has no native track', () => {
    const { container } = render(<TranscriptRail {...props()} />);
    expect(container.querySelectorAll('[data-kvl-native]')).toHaveLength(0);
  });

  it('blurs and hides the native line with the shared translation state', () => {
    const { container, rerender } = render(
      <TranscriptRail {...props({ nativeCues, translation: 'blur' })} />,
    );
    const blurred = container.querySelector('[data-kvl-native]');
    expect(blurred?.className).toContain('blur-[3px]');

    rerender(<TranscriptRail {...props({ nativeCues, translation: 'hidden' })} />);
    expect(container.querySelectorAll('[data-kvl-native]')).toHaveLength(0);
  });

  it('cycles visible → blurred → hidden from the header switch', () => {
    const onTranslationChange = vi.fn();
    const { container, rerender } = render(
      <TranscriptRail {...props({ onTranslationChange })} />,
    );
    fireEvent.click(screen.getByTitle('Difuminar traducción'));
    expect(onTranslationChange).toHaveBeenLastCalledWith('blur');

    rerender(
      <TranscriptRail {...props({ translation: 'blur', onTranslationChange })} />,
    );
    fireEvent.click(screen.getByTitle('Ocultar traducción'));
    expect(onTranslationChange).toHaveBeenLastCalledWith('hidden');

    rerender(
      <TranscriptRail {...props({ translation: 'hidden', onTranslationChange })} />,
    );
    fireEvent.click(screen.getByTitle('Mostrar traducción'));
    expect(onTranslationChange).toHaveBeenLastCalledWith('visible');
    expect(container.querySelectorAll('[data-kvl-native]')).toHaveLength(0);
  });

  it('searches the native line as well as the source text', () => {
    const { container } = render(<TranscriptRail {...props({ nativeCues })} />);
    fireEvent.click(screen.getByTitle('Buscar en la transcripción'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'fotogramas' } });
    const rows = lineRows(container);
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('rat');
    expect(container.querySelector('[data-kvl-native]')?.textContent).toContain('fotogramas');
  });

  it('blurs future lines while Listen-first sounds and reveals them on pause', () => {
    const { container, rerender } = render(
      <TranscriptRail
        {...props({ nativeCues, listenFirst: true, playing: true, activeIndex: 0 })}
      />,
    );
    const lines = Array.from(container.querySelectorAll<HTMLElement>('[data-kvl-native]'));
    expect(lines[0].className).toContain('blur-[3px]');
    expect(lines[1].className).toContain('blur-[3px]');

    rerender(
      <TranscriptRail
        {...props({ nativeCues, listenFirst: true, playing: false, activeIndex: 0 })}
      />,
    );
    expect(container.querySelector<HTMLElement>('[data-kvl-native]')?.className).not.toContain(
      'blur-[3px]',
    );
  });

  it('saves the only new word through the overlay capture callback', () => {
    const onSaveWord = vi.fn();
    render(<TranscriptRail {...props({ study: oneNewStudy, onSaveWord, nativeCues })} />);
    const save = screen.getByTitle(/Guardar «rat» en Anki/);
    fireEvent.click(save);
    // Bloque 4: the «+» button also carries the episode index and the
    // visible native line of that cue (index 1 in this fixture).
    expect(onSaveWord).toHaveBeenCalledWith(
      'rat', 'The rat ships frames.', 1, undefined, 'La rata envía fotogramas.',
      undefined, undefined,
      expect.objectContaining({
        sentence: 'The rat ships frames.', surface: 'rat', lookupKey: 'rat',
        startOffset: 4, endOffset: 7, occurrenceIndex: 1,
      }),
    );
  });

  it('carries the shortcut combos in the tooltips', () => {
    const { container } = render(<TranscriptRail {...props()} />);
    expect(container.querySelector('[title*="Alt+R"]')).toBeTruthy();
    expect(container.querySelector('[title*="Alt+Shift+R"]')).toBeTruthy(); // hold = slow replay
    expect(container.querySelector('[title*="Alt+Q"]')).toBeTruthy();
    expect(container.querySelector('[title*="Alt+L"]')).toBeTruthy();
  });

  it('names the user combo in the «Repetir frase» accessible name', () => {
    render(<TranscriptRail {...props()} />);
    const replay = screen.getByLabelText(/Repetir frase \(Alt\+R\)/);
    expect(replay.getAttribute('title')).toContain('Alt+Shift+R');
  });

  it('always toggles the panel from the header — never steals focus', () => {
    const onTogglePanel = vi.fn();
    const { rerender } = render(
      <TranscriptRail {...props({ panelOpen: true, onTogglePanel })} />,
    );
    fireEvent.click(screen.getByTitle(/Cerrar panel/));
    expect(onTogglePanel).toHaveBeenCalledTimes(1);
    rerender(<TranscriptRail {...props({ panelOpen: false, onTogglePanel })} />);
    fireEvent.click(screen.getByTitle(/Abrir panel|Ir al panel|Panel/));
    expect(onTogglePanel).toHaveBeenCalledTimes(2);
  });


  it('aligns native lines by maximum overlap', () => {
    expect(alignNativeLines(cues, nativeCues)).toEqual([
      'Hola.',
      'La rata envía fotogramas.',
      'Cada migaja es roída.',
    ]);
  });

  /**
   * Medido en Netflix (2026-12-14): la pista nativa (español) agrupa varias
   * frases en UNA cue de dos líneas («- ¿Qué pasa? / - Que quiero hablar
   * contigo.») mientras la fuente inglesa trae dos cues separados. Alinear por
   * solapamiento máximo devolvía la MISMA nativa en las dos filas: el rail la
   * repetía debajo de cada frase.
   *
   * Regla: si una nativa cubre varias filas y trae tantas líneas como filas,
   * se reparten (una por fila); si no coinciden, se muestra SÓLO en la fila de
   * mayor solapamiento — nunca repetida.
   */
  it('reparte las líneas de una nativa que cubre varias filas', () => {
    const twoRows: SubtitleCue[] = [
      { id: 'a', start: 0, end: 2000, text: "What's going on ?", language: 'en' },
      { id: 'b', start: 2000, end: 4000, text: 'I just want to talk. Come here a minute.', language: 'en' },
    ];
    const oneNative = [
      { start: 0, end: 4000, text: '- ¿Qué pasa?\n- Que quiero hablar contigo.' },
    ];
    expect(alignNativeLines(twoRows, oneNative)).toEqual([
      '- ¿Qué pasa?',
      '- Que quiero hablar contigo.',
    ]);
  });

  it('si hay menos líneas que filas, reparte por frases (2 líneas para 3 filas)', () => {
    const threeRows: SubtitleCue[] = [
      { id: 'a', start: 0, end: 1000, text: 'you escaped from.', language: 'en' },
      { id: 'b', start: 1000, end: 2000, text: "It's my first day.", language: 'en' },
      { id: 'c', start: 2000, end: 4000, text: 'You gonna wish me luck?', language: 'en' },
    ];
    const oneNative = [
      { start: 0, end: 4000, text: '- del asilo del que escapó.\n- Es mi primer día. ¿Me desea suerte?' },
    ];
    // «- del asilo del que escapó.» es una frase (fila 1); la segunda línea
    // trae dos frases para las filas 2 y 3. Antes las dos líneas salían
    // repetidas bajo las tres filas.
    expect(alignNativeLines(threeRows, oneNative)).toEqual([
      '- del asilo del que escapó.',
      '- Es mi primer día.',
      '¿Me desea suerte?',
    ]);
  });

  it('más líneas que filas: la nativa no se repite, se queda en la fila de mayor solapamiento', () => {
    const oneRow: SubtitleCue[] = [
      { id: 'a', start: 0, end: 2000, text: 'What\'s going on ?', language: 'en' },
      { id: 'b', start: 2000, end: 6000, text: 'I just want to talk. Come here a minute.', language: 'en' },
    ];
    const threeLines = [
      { start: 0, end: 6000, text: 'Uno.\nDos.\nTres.' },
    ];
    expect(alignNativeLines(oneRow, threeLines)).toEqual([
      null,
      'Uno.\nDos.\nTres.',
    ]);
  });

  it('una nativa de una sola línea que cubre varias filas tampoco se repite', () => {
    const twoRows: SubtitleCue[] = [
      { id: 'a', start: 0, end: 1500, text: 'First half.', language: 'en' },
      { id: 'b', start: 1500, end: 3000, text: 'Second half.', language: 'en' },
    ];
    // Empate de solapamiento (1500 ms cada una): se queda en la primera fila,
    // que es la primera que la nativa cubre.
    expect(alignNativeLines(twoRows, [{ start: 0, end: 3000, text: 'Mitad y mitad.' }])).toEqual([
      'Mitad y mitad.',
      null,
    ]);
  });

  it('una nativa con varias líneas para una sola fila se queda entera (no se toca)', () => {
    const oneRow: SubtitleCue[] = [
      { id: 'a', start: 0, end: 3000, text: 'What\'s going on ? I just want to talk.', language: 'en' },
    ];
    expect(alignNativeLines(oneRow, [{ start: 0, end: 3000, text: '- ¿Qué pasa?\n- Que quiero hablar contigo.' }])).toEqual([
      '- ¿Qué pasa?\n- Que quiero hablar contigo.',
    ]);
  });

  /**
   * El caso inverso (la fuente agrupa dos frases en una fila y la nativa trae
   * dos cues separados): dos nativas cubren la MISMA fila. Antes ganaba la de
   * mayor solapamiento; al reescribir el reparto, la última del recorrido
   * pisaba a la primera. Debe ganar la que más solapa, como antes.
   */
  it('si dos nativas cubren la misma fila, gana la de mayor solapamiento', () => {
    const oneRow: SubtitleCue[] = [
      { id: 'a', start: 0, end: 4000, text: 'What\'s going on ? I just want to talk.', language: 'en' },
    ];
    const twoNatives = [
      { start: 0, end: 1000, text: 'Primera (corta).' },
      { start: 1000, end: 4000, text: 'Segunda (larga).' },
    ];
    expect(alignNativeLines(oneRow, twoNatives)).toEqual(['Segunda (larga).']);
    // Y con la de mayor solapamiento PRIMERO: la corta no debe pisarla.
    const invertidas = [
      { start: 1000, end: 4000, text: 'Segunda (larga).' },
      { start: 0, end: 1000, text: 'Primera (corta).' },
    ];
    expect(alignNativeLines(oneRow, invertidas)).toEqual(['Segunda (larga).']);
  });

  /**
   * The owner's bug: with the translation preference on but NO platform
   * translated track, the gloss was missing — the rail only read `nativeCues`,
   * never the per-line MT cache the plate writes. These pin the fix: the rail
   * reads the SHARED cache during render (so a warm line paints in the row's
   * first commit, like the mock's `Cue.native`), in the SAME per-member-line
   * unit the plate reads, and requests cold lines through the same cache.
   */
  it('paints the translation of a long two-line cue from the shared cache in the first commit', () => {
    const line1 = 'These days, Nicola';
    const line2 = "won't give up travel.";
    // ONE unit per cue — the prototype's `Cue.native` is a single string, and it
    // is the very text the plate reads (the cache key collapses the wrap).
    rememberTranslation(`${line1} ${line2}`, 'en', 'es', {
      ok: true,
      translatedText: 'Estos días, Nicola no renuncia a viajar.',
    } as never);
    const longCue: SubtitleCue[] = [
      { id: 'x', start: 0, end: 3000, text: `${line1}\n${line2}`, language: 'en' },
    ];
    const { container } = render(<TranscriptRail {...props({ cues: longCue })} />);
    const gloss = container.querySelector('[data-kvl-native]');
    expect(gloss?.textContent).toBe('Estos días, Nicola no renuncia a viajar.');
    // Warm: nothing left to fetch.
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('reads the SAME cue unit the plate does — a stale per-line key no longer answers the row', () => {
    const longCue: SubtitleCue[] = [
      { id: 'x', start: 0, end: 3000, text: 'First long half\nSecond long half', language: 'en' },
    ];
    // The per-member-line keys an older build wrote are not what either surface
    // reads any more: the row stays empty instead of painting half a sentence
    // under the other half of the cue.
    rememberTranslation('First long half', 'en', 'es', {
      ok: true,
      translatedText: 'primera',
    } as never);
    const { container } = render(<TranscriptRail {...props({ cues: longCue })} />);
    expect(container.querySelector('[data-kvl-native]')).toBeNull();
  });

  it('warms a cold cue ONCE (not per caption line) and paints it when the answer lands', async () => {
    const resolvers: Array<(value: unknown) => void> = [];
    sendMessage.mockImplementation(() => new Promise((resolve) => { resolvers.push(resolve); }));
    const longCue: SubtitleCue[] = [
      { id: 'x', start: 0, end: 3000, text: 'First half\nSecond half', language: 'en' },
    ];
    const { container } = render(<TranscriptRail {...props({ cues: longCue })} />);
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect((sendMessage.mock.calls.map((call) => (call[1] as { text: string }).text))).toEqual([
      'First half Second half',
    ]);
    // No premature gloss while the answer is in flight.
    expect(container.querySelector('[data-kvl-native]')).toBeNull();

    await act(async () => {
      resolvers[0]?.({ ok: true, translatedText: 'Primera y segunda' });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(container.querySelector('[data-kvl-native]')?.textContent).toBe('Primera y segunda'),
    );
  });

  it('does not warm MT per cue when hasPlatformNative is true', () => {
    render(<TranscriptRail {...props({ hasPlatformNative: true })} />);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('does not request MT when the platform ships a translated track', () => {
    render(<TranscriptRail {...props({ nativeCues })} />);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('reveals the ACTIVE line only on hold-to-peek while the translation is hidden', () => {
    rememberTranslation('Hello there.', 'en', 'es', { ok: true, translatedText: 'Hola allí.' } as never);
    const { container, rerender } = render(
      <TranscriptRail {...props({ translation: 'hidden' })} />,
    );
    expect(container.querySelectorAll('[data-kvl-native]')).toHaveLength(0);

    rerender(<TranscriptRail {...props({ translation: 'hidden', peekActive: true })} />);
    const gloss = container.querySelectorAll('[data-kvl-native]');
    expect(gloss).toHaveLength(1);
    expect(gloss[0].textContent).toBe('Hola allí.');
  });
});
