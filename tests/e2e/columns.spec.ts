/**
 * Columns on the right, end to end (#33, #38) — no streaming account needed.
 *
 * The fixture is served at a YouTube origin so the real content script mounts;
 * the page carries the `.html5-video-player` wrapper the YouTube rule targets.
 * Everything asserted here is page DOM: the reservation `<style>` lives on
 * `document.documentElement` (outside the closed shadow root), so Playwright
 * can read it even though the rail itself cannot be clicked into.
 *
 * Three facts, in order:
 *  1. opening the transcript (Alt+T — the product's own shortcut) injects the
 *     rule with the rail's width;
 *  2. YouTube is nudged with a synthetic `resize`, which is the only reason its
 *     inline-sized <video> re-measures instead of staying cropped;
 *  3. closing it removes the rule AND nudges again, so the player gets its
 *     width back.
 *
 * The unit suite (`tests/unit/columns-layout.test.ts`) owns the width math and
 * the per-platform selectors; this spec is the wiring proof.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from './fixtures';

const here = path.dirname(fileURLToPath(import.meta.url));
const PLAYER_FIXTURE = fs.readFileSync(path.join(here, 'fixtures', 'player.html'), 'utf8');

/** RAIL_WIDTH_PX / STUDY_COLUMN_WIDTH_PX in src/content/ui/columns-css.ts (PR #170: both 420). */
const RAIL_WIDTH_PX = 420;

test('the rail reserves its column on YouTube and nudges the player both ways', async ({ context }) => {
  const page = await context.newPage();
  try {
    // Count every resize the page receives, from document start, so the App's
    // dispatch is visible even though the video itself never resizes.
    await page.addInitScript(() => {
      const w = window as Window & { __kivaraResizes?: number };
      w.__kivaraResizes = 0;
      window.addEventListener('resize', () => {
        w.__kivaraResizes = (w.__kivaraResizes ?? 0) + 1;
      });
    });

    await page.route('*://*.youtube.com/**', async (route) => {
      const url = route.request().url();
      if (url.endsWith('cues.vtt')) {
        await route.fulfill({
          status: 200,
          contentType: 'text/vtt',
          body: 'WEBVTT\n\n00:00:00.000 --> 00:00:09.000\nHello, this is a test cue with several words.\n',
        });
        return;
      }
      // The watch page's player box, which the YouTube rule shrinks. The
      // replacements anchor on newline-free substrings so a CRLF checkout of
      // the fixture still matches.
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: PLAYER_FIXTURE.replace(
          '<div id="stage">',
          '<div class="html5-video-player" id="movie_player"><div id="stage">',
        ).replace('</body>', '</div>\n</body>'),
      });
    });

    await page.goto('https://www.youtube.com/watch?v=kivara-columns');
    await page.bringToFront();

    // Mount proof: the video host exists only after App mounted. And the host
    // is inserted by ShadowHost BEFORE App's effects run, so waiting for the
    // host alone let Alt+T race the keydown listener: the stylesheet App
    // injects on mount is the marker that the effects are in.
    await expect
      .poll(() => page.evaluate(() => document.querySelectorAll('#kivara-lingo-video-host').length), {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);
    // PR #174: the motion sheet no longer exists — the resize is instant. The
    // mount marker is any Kivara stylesheet (the cleanup sheet lands with the
    // same mount effects the keydown listener belongs to).
    await expect
      .poll(() => page.evaluate(() => document.querySelectorAll('style[id^="kivara-"]').length), { timeout: 20_000 })
      .toBeGreaterThan(0);

    const columnsStyle = page.locator('#kivara-columns-youtube');
    await expect(columnsStyle).toHaveCount(0);

    // Open the transcript with the product's default shortcut.
    await page.keyboard.press('Alt+T');

    await expect(columnsStyle).toHaveCount(1);
    const css = (await columnsStyle.textContent()) ?? '';
    expect(css).toContain(`width: calc(100% - ${RAIL_WIDTH_PX}px) !important;`);
    expect(css).toContain(`max-width: calc(100vw - ${RAIL_WIDTH_PX}px) !important;`);
    // PR #176: the fullscreen rule lands on the fullscreen element's DIRECT
    // children (the UA stylesheet owns the element itself).
    expect(css).toContain(':fullscreen > *:not(#kivara-lingo-host):not(style):not(script)');
    // Max's app root is what #33 was about: it must never appear in this rule.
    expect(css).not.toContain('#root');
    await expect(page.locator('html')).toHaveAttribute('data-kvl-columns', '1');

    // The synthetic resize: at least one, dispatched by the apply path.
    const afterOpen = await page.evaluate(
      () => (window as Window & { __kivaraResizes?: number }).__kivaraResizes ?? 0,
    );
    expect(afterOpen).toBeGreaterThan(0);

    // Closing the rail restores the player: rule gone, another nudge sent.
    await page.keyboard.press('Alt+T');
    await expect(columnsStyle).toHaveCount(0);
    await expect(page.locator('html')).not.toHaveAttribute('data-kvl-columns', '1');
    await expect
      .poll(
        () => page.evaluate(() => (window as Window & { __kivaraResizes?: number }).__kivaraResizes ?? 0),
        { timeout: 5_000 },
      )
      .toBeGreaterThan(afterOpen);
  } finally {
    await page.close();
  }
});

/**
 * PR #170: the rail and the docked panel are ONE slot of ONE width, so
 * alternating them must not move the edge nor resize the player.
 *
 * The two used to be 400 px and 440 px, and both animated their width, so a
 * `Transcripción ⇄ Panel Kivara` switch moved the edge by 40 px and could even
 * reserve nothing in between.
 */
test('alternating the rail and the docked panel moves the edge by 0 px', async ({ context }) => {
  const page = await context.newPage();
  try {
    await page.route('*://*.youtube.com/**', async (route) => {
      const url = route.request().url();
      if (url.endsWith('cues.vtt')) {
        await route.fulfill({
          status: 200,
          contentType: 'text/vtt',
          body: 'WEBVTT\n\n00:00:00.000 --> 00:00:09.000\nHello, this is a test cue with several words.\n',
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: PLAYER_FIXTURE.replace(
          '<div id="stage">',
          '<div class="html5-video-player" id="movie_player"><div id="stage">',
        ).replace('</body>', '</div>\n</body>'),
      });
    });

    await page.goto('https://www.youtube.com/watch?v=kivara-columns-swap');
    await page.bringToFront();
    await expect
      .poll(() => page.evaluate(() => !!document.getElementById('kivara-lingo-video-host')), { timeout: 20_000 })
      .toBe(true);
    // App's own effects (the keydown listener included) are in before the
    // shortcut goes out; the cleanup sheet is written by the same mount.
    await expect
      .poll(() => page.evaluate(() => document.querySelectorAll('style[id^="kivara-"]').length), { timeout: 20_000 })
      .toBeGreaterThan(0);

    const geometry = () => page.evaluate(() => {
      const player = document.querySelector<HTMLElement>('.html5-video-player');
      const video = document.querySelector('video');
      return {
        playerWidth: player ? Math.round(player.getBoundingClientRect().width) : null,
        videoWidth: video ? Math.round(video.getBoundingClientRect().width) : null,
        css: document.getElementById('kivara-columns-youtube')?.textContent ?? '',
      };
    });

    // Rail open.
    await page.keyboard.press('Alt+T');
    await expect(page.locator('#kivara-columns-youtube')).toHaveCount(1);
    await page.waitForTimeout(400);
    const rail = await geometry();
    expect(rail.css).toContain(`calc(100% - ${RAIL_WIDTH_PX}px)`);

    // Hand the slot to the docked panel (Alt+K), with no reload and no close.
    await page.keyboard.press('Alt+K');
    await expect
      .poll(async () => (await geometry()).playerWidth, { timeout: 5_000 })
      .toBe(rail.playerWidth);
    await page.waitForTimeout(400);
    const panel = await geometry();

    expect(panel.css, 'the reserve is the same rule').toContain(`calc(100% - ${RAIL_WIDTH_PX}px)`);
    expect(panel.playerWidth, 'the player keeps its width').toBe(rail.playerWidth);
    expect(panel.videoWidth, 'and so does the video').toBe(rail.videoWidth);
    expect(rail.playerWidth, 'and the reserve really is 420 px').toBeGreaterThan(0);
  } finally {
    await page.close();
  }
});
