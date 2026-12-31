/**
 * A real click on the site's <video> while one of our player menus is open
 * dismisses ONLY the menu and consumes the gesture: the video must neither
 * play nor pause on that first click. The next click controls playback.
 */
import { expect, test } from './fixtures';
import { armBar, hitsOf, paused, readFixture, VIDEO_HOST } from './helpers';

test('clicking the video with a menu open dismisses the menu without toggling playback', async ({ context }) => {
  test.setTimeout(120_000);
  const page = await context.newPage();
  await page.route('*://*.netflix.com/**', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: readFixture('player-netflix-blocked.html'),
  }));
  await page.goto('https://www.netflix.com/watch/80077375');
  await page.waitForFunction(() => (window as Window & { __kivaraFixtureReady?: unknown }).__kivaraFixtureReady === true, undefined, { timeout: 40_000 });
  await expect.poll(() => page.evaluate(() => !!document.getElementById('kivara-lingo-video-host')), { timeout: 15_000 }).toBe(true);
  try {
    await armBar(page);
    // Open the speed popover from our bar.
    const hits = await hitsOf(page, VIDEO_HOST);
    const speed = hits.find((h) => h.label.includes('1×'))!;
    expect(speed, 'speed pill found').toBeTruthy();
    await page.mouse.click(speed.cx, speed.cy);
    await expect.poll(async () => (await hitsOf(page, VIDEO_HOST)).some((h) => h.label === '1×Normal'), { timeout: 5_000 }).toBe(true);
    const wasPaused = await paused(page);

    // Click the site's <video> directly (outside our closed shadow root).
    const box = await page.locator('video').boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await expect.poll(async () => !(await hitsOf(page, VIDEO_HOST)).some((h) => h.label === '1×Normal'), { timeout: 5_000 }).toBe(true);
    const siteClicks = await page.evaluate(() => (window as Window & { __kivaraSiteStageClicks?: number }).__kivaraSiteStageClicks ?? 0);
    expect(siteClicks, 'site stage handler did not see the dismiss click').toBe(0);
    expect(await paused(page), 'the dismiss click did not toggle playback').toBe(wasPaused);
  } finally {
    await page.close();
  }
});

