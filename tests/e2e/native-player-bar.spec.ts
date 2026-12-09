/**
 * Netflix uses the Kivara-owned player bar from the prototype: a full-width
 * bottom chrome layer delegated to the real Netflix playback bridge. The
 * native control row stays in the DOM but is hidden, and no tiny inline slot
 * is injected into it.
 */
import { boxesOf, hitsOf, inClosedRoot, LABEL, readFixture, VIDEO_HOST } from './helpers';
import { expect, test } from './fixtures';

const VIDEO_ROOT = 'kivara-lingo-video-react-root';

const TTML = `<?xml version="1.0" encoding="utf-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xml:lang="en"><body><div>
<p begin="0s" end="9s">RUN is hard work</p>
</div></body></tt>`;

async function openNetflix(context: import('@playwright/test').BrowserContext): Promise<import('@playwright/test').Page> {
  const page = await context.newPage();
  await page.route('*://*.nflxvideo.net/**', (route) => route.fulfill({
    status: 200, contentType: 'application/xml',
    headers: { 'access-control-allow-origin': '*' }, body: TTML,
  }));
  await page.route('*://*.netflix.com/**', (route) => route.fulfill({
    status: 200, contentType: 'text/html', body: readFixture('player-netflix.html'),
  }));
  await page.goto('https://www.netflix.com/watch/80057281');
  await page.bringToFront();
  await page.waitForFunction(
    () => (window as Window & { __kivaraFixtureReady?: unknown }).__kivaraFixtureReady !== undefined,
    undefined, { timeout: 30_000 },
  );
  await expect.poll(
    () => page.evaluate(() => !!document.getElementById('kivara-lingo-video-host')),
    { timeout: 15_000 },
  ).toBe(true);
  return page;
}

test('Netflix mounts the owned mock-fidelity bar, not an inline slot', async ({ context }) => {
  test.setTimeout(120_000);
  const page = await openNetflix(context);

  await expect.poll(
    () => page.evaluate(() => !!document.getElementById('kivara-owned-bar-netflix')),
    { timeout: 10_000 },
  ).toBe(true);
  expect(await page.evaluate(() => !!document.getElementById('kivara-lingo-bar-slot'))).toBe(false);

  const labels = (await hitsOf(page, VIDEO_HOST)).map((hit) => hit.label);
  expect(labels).toContain(LABEL.ownBarLoop);
  // The prototype's speed control is ONE pill that names the rate it is on; the
  // seven-step ladder is behind it. The inline `0.75×/1×/1.25×` triple this
  // test used to look for was the app's own invention, not the prototype's.
  expect(labels, 'the pill names the rate it is on').toContain('1× · Velocidad');
  expect(labels, 'no inline quick triple in the bar').not.toContain('0.75×');
  expect(labels, 'no inline quick triple in the bar').not.toContain('1.25×');
  expect((await boxesOf(page)).bar).not.toBeNull();

  // Behind the pill, the prototype's own ladder — 0.5× to 1.5× — with 1×
  // labelled «Normal» and the current rate checked.
  const pill = (await hitsOf(page, VIDEO_HOST)).find((hit) => hit.label.startsWith('1×'))!;
  await page.mouse.click(pill.cx, pill.cy);
  await expect.poll(
    () => inClosedRoot(page, VIDEO_ROOT, function (this: ParentNode) {
      const pop = this.querySelector('[data-kvl-speed-popover]');
      if (!pop) return null;
      return Array.from(pop.querySelectorAll('[role="radio"]')).map((row) => ({
        speed: row.querySelector('.kvl-num')?.textContent?.trim() ?? '',
        checked: row.getAttribute('aria-checked') === 'true',
        normal: (row.textContent ?? '').includes('Normal'),
      }));
    }),
    { timeout: 8_000 },
  ).toEqual([
    { speed: '0.5×', checked: false, normal: false },
    { speed: '0.75×', checked: false, normal: false },
    { speed: '0.9×', checked: false, normal: false },
    { speed: '1×', checked: true, normal: true },
    { speed: '1.1×', checked: false, normal: false },
    { speed: '1.25×', checked: false, normal: false },
    { speed: '1.5×', checked: false, normal: false },
  ]);

  // …and picking a rate APPLIES it and closes the list, with the pill now
  // naming the new rate. This is the part the owner saw as «funciona mal».
  const row = await inClosedRoot(page, VIDEO_ROOT, function (this: ParentNode) {
    const rows = Array.from(this.querySelectorAll('[data-kvl-speed-popover] [role="radio"]'));
    const target = rows.find((r) => (r.querySelector('.kvl-num')?.textContent ?? '').trim() === '1.25×');
    const box = target?.getBoundingClientRect();
    return box ? { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) } : null;
  });
  expect(row, 'the 1.25× row is on screen').not.toBeNull();
  await page.mouse.click(row!.x, row!.y);
  await expect.poll(
    () => page.evaluate(() => document.querySelector('video')?.playbackRate),
    { timeout: 8_000 },
  ).toBeCloseTo(1.25, 3);
  await expect.poll(
    () => hitsOf(page, VIDEO_HOST).then((hits) => hits.map((hit) => hit.label)),
    { timeout: 8_000 },
  ).toContain('1.25× · Velocidad');
  expect(
    await inClosedRoot(page, VIDEO_ROOT, function (this: ParentNode) {
      return !!this.querySelector('[data-kvl-speed-popover]');
    }),
    'picking a rate closes the ladder',
  ).toBe(false);

  const loopHit = (await hitsOf(page, VIDEO_HOST)).find((hit) => hit.label === LABEL.ownBarLoop)!;
  await page.mouse.click(loopHit.cx, loopHit.cy);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.querySelector('video')?.paused)).toBe(false);

  // The owned bar does not depend on the site's auto-hide cycle.
  await page.waitForTimeout(400);
  expect((await hitsOf(page, VIDEO_HOST)).map((hit) => hit.label)).toContain(LABEL.ownBarLoop);
  await page.close();
});
