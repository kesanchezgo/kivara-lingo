/**
 * Switching the rail's tab and coming back keeps BOTH lists where they were.
 *
 * Measured with the owner: «cuando cambio de pestañas en la transcripción y
 * regreso a frases se scrollea desde el inicio». The rail used to render ONE
 * panel at a time, so the other view's scroller was destroyed and rebuilt — and
 * its scroll offset died with it. The prototype keeps both panels mounted and
 * hides one, which is what this asserts: a long transcript, scrolled in each
 * view, survives a round trip through the other tab.
 *
 * The fixture carries 90 cues so both lists really overflow: a two-line fixture
 * would pass this test by accident.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from './fixtures';
import {
  LABEL, PANEL_HOST, VIDEO_HOST, armBar, clickInRoot, inClosedRoot, openPlayer,
  readFixture, waitForHits, waitForLine, waitForState,
} from './helpers';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = readFixture('player-dual.html');

/** 90 cues, each with its own vocabulary so the words list is long too. */
const N = 90;
const WORDS = [
  'alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet',
  'kilo', 'lima', 'mike', 'november', 'oscar', 'papa', 'quebec', 'romeo', 'sierra', 'tango',
];
const LINES = Array.from({ length: N }, (_, i) => (
  `The ${WORDS[i % WORDS.length]} number ${i + 1} crosses the quiet harbour tonight`
));
const json3 = (lines: readonly string[]) => JSON.stringify({
  events: lines.map((text, index) => ({
    tStartMs: index * 2000, dDurationMs: 2000, segs: [{ utf8: text }],
  })),
});

/** The rail's React root inside the panel host. */
const RAIL_ROOT = 'kivara-lingo-react-root';
const RAIL_TAB = { words: 'Palabras', lines: 'Frases' } as const;

/** Open the rail and wait until it has painted its lines. */
async function openRail(context: import('@playwright/test').BrowserContext) {
  const page = await openPlayer(context, { fixture: FIXTURE, timedtext: () => json3(LINES) });
  await page.evaluate(() => document.fonts.ready);
  await waitForLine(page, LINES[0]);
  // The bar's own button opens it: its `aria-label` is the toolbar's name too,
  // so the rail toggle is the match with no text.
  await armBar(page);
  await clickInRoot(page, VIDEO_HOST, LABEL.railToggle, (hit) => hit.text === '');
  await waitForState(page, PANEL_HOST, (state) => state.rows.length >= 3, 'the rail painted its lines');
  return page;
}

/** The panel's scroller: where it is on screen, and whether it overflows. */
async function scrollerOf(page: import('@playwright/test').Page, view: 'words' | 'lines') {
  // `fn` is SERIALISED: nothing it needs may be closed over, so the view name
  // travels as its argument.
  return inClosedRoot(page, RAIL_ROOT, function (this: ParentNode, which: string) {
    const panel = this.querySelector(`#kivara-rail-body-${which}`);
    const scroller = panel?.querySelector(`[data-kvl-${which}-scroll]`) as HTMLElement | null;
    if (!scroller) return null;
    const rect = scroller.getBoundingClientRect();
    return {
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2),
      top: Math.round(scroller.scrollTop),
      overflows: scroller.scrollHeight > scroller.clientHeight,
    };
  }, view as string);
}

/** Scroll one view's list the way a hand does: a wheel FIRST (that is the
 *  gesture that turns the rail's «follow the playhead» off — without it the
 *  list re-centres itself on the active line and the offset is not ours to
 *  keep), then the offset itself. Returns the offset that stuck. */
async function scrollPanel(page: import('@playwright/test').Page, view: 'words' | 'lines', top: number) {
  return inClosedRoot(page, RAIL_ROOT, function (this: ParentNode, arg: [string, number]) {
    const which = arg[0];
    const panel = this.querySelector(`#kivara-rail-body-${which}`);
    const scroller = panel?.querySelector(`[data-kvl-${which}-scroll]`) as HTMLElement | null;
    if (!scroller) return -1;
    if (scroller.scrollHeight <= scroller.clientHeight) return -2;
    scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: arg[1] }));
    scroller.scrollTop = Math.min(arg[1], scroller.scrollHeight - scroller.clientHeight);
    return Math.round(scroller.scrollTop);
  }, [view, top] as [string, number]);
}

/** The offset one view's panel holds right now. */
async function scrollOf(page: import('@playwright/test').Page, view: 'words' | 'lines') {
  return inClosedRoot(page, RAIL_ROOT, function (this: ParentNode, which: string) {
    const panel = this.querySelector(`#kivara-rail-body-${which}`);
    return Math.round(panel?.querySelector(`[data-kvl-${which}-scroll]`)?.scrollTop ?? -1);
  }, view as string);
}

/** Is that panel the visible one? (The other stays mounted but `hidden`.) */
async function shown(page: import('@playwright/test').Page, view: 'words' | 'lines') {
  return inClosedRoot(page, RAIL_ROOT, function (this: ParentNode, which: string) {
    const panel = this.querySelector(`#kivara-rail-body-${which}`);
    return !!panel && !panel.hasAttribute('hidden');
  }, view as string);
}

const wordsPainted = (hits: { text: string }[]) => hits.some((hit) => hit.text.startsWith('alpha'));

test('both rail views stay mounted, one at a time', async ({ context }) => {
  test.setTimeout(120_000);
  const page = await openRail(context);
  try {
    expect(await shown(page, 'lines'), 'the rail opens on its lines').toBe(true);
    expect(await shown(page, 'words'), 'and the words panel is mounted but hidden').toBe(false);
    await clickInRoot(page, PANEL_HOST, RAIL_TAB.words);
    await waitForHits(page, PANEL_HOST, wordsPainted, 'the words view listed the episode vocabulary');
    expect(await shown(page, 'words')).toBe(true);
    expect(await shown(page, 'lines'), 'the lines panel is still mounted').toBe(false);
  } finally {
    await page.close();
  }
});

test('a scrolled line list comes back where it was', async ({ context }) => {
  test.setTimeout(120_000);
  const page = await openRail(context);
  try {
    const listScroll = await scrollPanel(page, 'lines', 260);
    expect(listScroll, 'the lines list really moved').toBeGreaterThan(0);

    await clickInRoot(page, PANEL_HOST, RAIL_TAB.words);
    await waitForHits(page, PANEL_HOST, wordsPainted, 'the words view painted');
    await clickInRoot(page, PANEL_HOST, RAIL_TAB.lines);
    await page.waitForTimeout(300);

    expect(await scrollOf(page, 'lines'), 'the lines list kept its offset').toBeCloseTo(listScroll, 0);
  } finally {
    await page.close();
  }
});

test('a scrolled words list comes back where it was', async ({ context }) => {
  test.setTimeout(120_000);
  const page = await openRail(context);
  try {
    await clickInRoot(page, PANEL_HOST, RAIL_TAB.words);
    await waitForHits(page, PANEL_HOST, wordsPainted, 'the words view listed the episode vocabulary');
    const wordsScroll = await scrollPanel(page, 'words', 300);
    expect(wordsScroll, 'the words list really moved').toBeGreaterThan(0);

    await clickInRoot(page, PANEL_HOST, RAIL_TAB.lines);
    await page.waitForTimeout(300);
    // Chromium CLAMPS a hidden scroller to 0 the moment it is `display: none`,
    // which is exactly why the list has to remember where it was: this is the
    // measurement the owner saw as «vuelve al inicio».
    expect(await scrollOf(page, 'words'), 'hidden means clamped, not kept').toBe(0);

    await clickInRoot(page, PANEL_HOST, RAIL_TAB.words);
    await page.waitForTimeout(300);
    expect(await scrollOf(page, 'words'), 'and the list puts it back').toBeCloseTo(wordsScroll, 0);
  } finally {
    await page.close();
  }
});

test('a list the user left at the TOP stays at the top', async ({ context }) => {
  test.setTimeout(120_000);
  const page = await openRail(context);
  try {
    await clickInRoot(page, PANEL_HOST, RAIL_TAB.words);
    await waitForHits(page, PANEL_HOST, wordsPainted, 'the words view listed the episode vocabulary');
    // Down and then all the way back up: the LAST position is the one the view
    // owes the user. Restoring the remembered 300 here would be the same jump
    // in the opposite direction.
    expect(await scrollPanel(page, 'words', 300), 'the list moved down').toBeGreaterThan(0);
    expect(await scrollPanel(page, 'words', 0), 'and back to the top').toBe(0);

    await clickInRoot(page, PANEL_HOST, RAIL_TAB.lines);
    await page.waitForTimeout(300);
    await clickInRoot(page, PANEL_HOST, RAIL_TAB.words);
    await page.waitForTimeout(300);

    expect(await scrollOf(page, 'words'), 'still where the user left it').toBe(0);
  } finally {
    await page.close();
  }
});
