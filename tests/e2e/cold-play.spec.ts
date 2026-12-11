/**
 * The owner's cold-play bug.
 *
 * After F5 (or a first navigation) the watch page sits in Cadmium's
 * autoplay-blocked state: `.watch-video--autoplay-blocked` with a
 * `[data-uia="player-blocked-play"]` button, the video paused. Cadmium ignores
 * an external `play()` there and reverts the FIRST start out of that state with
 * a single `pause` from `syncWithVideoElement` — the "avanza y se pausa solo"
 * the owner reported, which they work around by pressing play again.
 *
 * The revert is NOT a fixed delay (measured 0.86–0.97 s after the click on the
 * real page, later in some traces), so the fixture drives it off the MEDIA
 * CLOCK: after the first cold start, once the playhead has played past a
 * threshold, the fixture pauses once. A fixed-timer recovery therefore fires
 * while the video is still playing and the revert lands afterwards, unopposed —
 * this spec only passes if the controller reacts to the `pause` EVENT.
 *
 * The contract the mock fixes (`VideoPlayer.tsx`: play is a pure local state
 * flip): ONE press of our play button ends up PLAYING, and it must not pause
 * itself afterwards.
 */
import { expect, test } from './fixtures';
import { armBar, hitOf, paused, readFixture, time, VIDEO_HOST } from './helpers';

async function openNetflixColdBlocked(
  context: import('@playwright/test').BrowserContext,
): Promise<import('@playwright/test').Page> {
  const page = await context.newPage();
  await page.route('*://*.nflxvideo.net/**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/xml',
    headers: { 'access-control-allow-origin': '*' },
    body: '<?xml version="1.0" encoding="utf-8"?><tt xmlns="http://www.w3.org/ns/ttml" xml:lang="en"><body><div><p begin="0s" end="9s">RUN is hard work</p></div></body></tt>',
  }));
  await page.route('*://*.netflix.com/**', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: readFixture('player-netflix-blocked.html'),
  }));
  await page.goto('https://www.netflix.com/watch/80077375');
  await page.bringToFront();
  await page.waitForFunction(
    () => (window as Window & { __kivaraFixtureReady?: unknown }).__kivaraFixtureReady === true,
    undefined,
    { timeout: 40_000 },
  );
  await expect.poll(
    () => page.evaluate(() => !!document.getElementById('kivara-lingo-video-host')),
    { timeout: 15_000 },
  ).toBe(true);
  return page;
}

test('a cold play from the autoplay-blocked state ends up playing and does not pause itself', async ({ context }) => {
  test.setTimeout(120_000);
  const page = await openNetflixColdBlocked(context);
  try {
    // The cold state is really the one under test: layer up, video parked.
    expect(
      await page.evaluate(() => document.querySelectorAll('.watch-video--autoplay-blocked').length),
      'the platform really is in its autoplay-blocked state',
    ).toBe(1);
    expect(await page.evaluate(() => !!document.querySelector('[data-uia="player-blocked-play"]'))).toBe(true);
    expect(await paused(page), 'the video starts paused, waiting on the platform button').toBe(true);

    await armBar(page);
    const play = await hitOf(page, VIDEO_HOST, 'Reproducir');
    const before = await time(page);

    await page.mouse.click(play.cx, play.cy);

    // The path taken must be the delegated one: the platform's own button is
    // pressed, and its cold revert really fires once.
    await expect.poll(
      () => page.evaluate(() => (window as Window & { __kvlPlatformPlays?: number }).__kvlPlatformPlays ?? 0),
      { timeout: 5_000 },
    ).toBeGreaterThanOrEqual(1);
    await expect.poll(
      () => page.evaluate(() => (window as Window & { __kvlReverts?: number }).__kvlReverts ?? 0),
      { timeout: 8_000 },
    ).toBe(1);

    // The revert is LATER than the old fixed 1.5 s timer: with a timer-based
    // recovery the timer would have fired while the video was still playing and
    // this revert would have parked it. This proves the recovery is event-based.
    const sinceStart = await page.evaluate(() => {
      const w = window as Window & { __kvlStartAt?: number; __kvlRevertAt?: number };
      return (w.__kvlRevertAt ?? 0) - (w.__kvlStartAt ?? 0);
    });
    expect(sinceStart, 'the modelled revert lands after a 1.5 s fixed timer would').toBeGreaterThan(1_500);

    // ONE press: after the revert the recovery re-requests playback, so the
    // video ends up playing on its own.
    await expect.poll(() => paused(page), { timeout: 8_000 }).toBe(false);
    await expect.poll(() => time(page), { timeout: 5_000 }).toBeGreaterThan(before + 0.3);

    // And it keeps playing: no self-pause after the press (well past the
    // revert, so a phantom second one would show up here).
    await page.waitForTimeout(2_500);
    expect(await paused(page), 'the video did not pause itself after starting').toBe(false);
    await expect.poll(() => time(page), { timeout: 3_000 }).toBeGreaterThan(before + 1);
  } finally {
    await page.close();
  }
});
