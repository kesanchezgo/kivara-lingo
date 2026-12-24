import { expect, test, type Page } from './fixtures';
import {
  boxesOf, hitsOf, inClosedRoot, LABEL, openPlayer as openFixture, readFixture, VIDEO_HOST, VIDEO_REACT_ROOT_ID,
} from './helpers';

const TTML = `<?xml version="1.0" encoding="utf-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xml:lang="en"><body><div>
<p begin="0s" end="9s">RUN is hard work</p>
</div></body></tt>`;

const CUES_VTT = `WEBVTT

00:00:00.000 --> 00:00:03.000
Hello, this is a test cue.

00:00:03.000 --> 00:00:06.000
The rat ships frames and audio.

00:00:06.000 --> 00:00:09.000
Every crumb gets gnawed.
`;

async function openNetflix(context: import('@playwright/test').BrowserContext): Promise<Page> {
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
  await expect.poll(async () => (await boxesOf(page, VIDEO_HOST)).plate ?? null, { timeout: 10_000 }).not.toBeNull();
  // The machine-translation fallback reserves a blank second row until the
  // provider answers or the hang guard releases it; that unrelated height
  // change must settle before measuring stability across chrome toggles.
  await expect
    .poll(
      () => inClosedRoot(page, VIDEO_REACT_ROOT_ID, function () {
        return this.querySelector('[data-kivara-dual-pending]') === null;
      }),
      { timeout: 12_000, message: 'the reserved translation row settled' },
    )
    .toBe(true);
  return page;
}

async function plateRect(page: Page): Promise<{ top: number; bottom: number }> {
  const box = (await boxesOf(page, VIDEO_HOST)).plate;
  if (!box) throw new Error('caption plate not published');
  return { top: box.y, bottom: box.y + box.height };
}

async function waitBarHidden(page: Page): Promise<void> {
  await page.evaluate(() => {
    const video = document.querySelector('video')!;
    video.currentTime = 0;
    void video.play().catch(() => {});
  });
  await page.mouse.move(5, 5);
  await expect.poll(async () => (await boxesOf(page, VIDEO_HOST)).bar, { timeout: 8_000 }).toBeNull();
}

async function wakeBar(page: Page): Promise<void> {
  await page.mouse.move(400, 300);
  await page.mouse.move(420, 320);
  await expect.poll(async () => (await boxesOf(page, VIDEO_HOST)).bar, { timeout: 5_000 }).not.toBeNull();
}

async function expectStableAcrossControls(page: Page, label: string): Promise<void> {
  await waitBarHidden(page);
  const rest = await plateRect(page);
  await wakeBar(page);
  const awake = await plateRect(page);
  {
    const boxes = await boxesOf(page, VIDEO_HOST);
    if (boxes.bar && boxes.plate) {
      expect(boxes.bar.y - (boxes.plate.y + boxes.plate.height), `${label}: plate clear above tray`)
        .toBeGreaterThanOrEqual(10);
    }
  }
  expect(Math.abs(awake.top - rest.top), `${label}: top <= 1px`).toBeLessThanOrEqual(1);
  expect(Math.abs(awake.bottom - rest.bottom), `${label}: bottom <= 1px`).toBeLessThanOrEqual(1);
}

test.describe('R4A.1 Bloque C — subtítulos estables (≤1 px)', () => {
  test('Netflix owned bar: visibility, translation modes, listenFirst, reading and rail', async ({ context }) => {
    test.setTimeout(180_000);
    const page = await openNetflix(context);
    try {
      await page.setViewportSize({ width: 1280, height: 760 });
      await page.addStyleTag({ content: '#stage,.watch-video{width:100vw !important;height:100vh !important;max-height:100vh}' });

      await expectStableAcrossControls(page, 'learning/visible');

      // Translation modes (Alt+B cycles visible → blur → hidden).
      for (const mode of ['blur', 'hidden', 'visible']) {
        await page.keyboard.press('Alt+B');
        await page.waitForTimeout(350);
        await expectStableAcrossControls(page, `learning/translation-${mode}`);
      }

      // Listen-first and reading mode keep the same presentation anchor.
      await page.keyboard.press('Alt+H');
      await page.waitForTimeout(350);
      await expectStableAcrossControls(page, 'listenFirst');
      await page.keyboard.press('Alt+H');

      // Rail open changes real stage geometry but must leave a stable bottom.
      await page.keyboard.press('Alt+T');
      await page.waitForTimeout(700);
      await expectStableAcrossControls(page, 'railOpen');
    } finally {
      await page.close();
    }
  });

  test('AutoPause holds the exact ended cue (no disappearance, ≤1px) and replaySlow keeps it', async ({ context }) => {
    test.setTimeout(120_000);
    const page = await openFixture(context, { fixture: readFixture('player-seekable.html'), vtt: CUES_VTT });
    try {
      await expect.poll(async () => (await boxesOf(page, VIDEO_HOST)).plate ?? null, { timeout: 10_000 }).not.toBeNull();
      await page.keyboard.press('Alt+Q');
      await expect.poll(
        () => page.evaluate(() => document.querySelector('video')!.paused),
        { timeout: 15_000 },
      ).toBe(true);

      const boxesAtPause = await boxesOf(page, VIDEO_HOST);
      expect(boxesAtPause.plate, 'caption plate remains visible after AutoPause').toBeTruthy();
      const pausedTokens = boxesAtPause.tokens.map((t) => t.text).join(' ');
      expect(pausedTokens, 'ended cue text held').toMatch(/Hello/i);
      expect(pausedTokens, 'ended cue text held').toMatch(/test cue/i);
      const atPause = await plateRect(page);
      await page.waitForTimeout(700);
      const afterPause = await plateRect(page);
      expect(Math.abs(afterPause.top - atPause.top), 'AutoPause top stable').toBeLessThanOrEqual(1);
      expect(Math.abs(afterPause.bottom - atPause.bottom), 'AutoPause bottom stable').toBeLessThanOrEqual(1);
      expect((await boxesOf(page, VIDEO_HOST)).plate, 'caption still present after waiting').toBeTruthy();

      // replaySlow re-plays the same cue and holds it again at its end.
      await page.keyboard.press('Alt+Shift+R');
      await expect.poll(
        () => page.evaluate(() => {
          const v = document.querySelector('video')!;
          return !v.paused && v.playbackRate < 1;
        }),
        { timeout: 8_000 },
      ).toBe(true);
      await expect.poll(
        () => page.evaluate(() => document.querySelector('video')!.paused),
        { timeout: 15_000 },
      ).toBe(true);
      const boxesAfterSlow = await boxesOf(page, VIDEO_HOST);
      expect(boxesAfterSlow.plate, 'caption plate remains visible after replaySlow').toBeTruthy();
      const slowTokens = boxesAfterSlow.tokens.map((t) => t.text).join(' ');
      expect(slowTokens).toMatch(/Hello/i);
      expect(slowTokens).toMatch(/test cue/i);
      const atSlowPause = await plateRect(page);
      expect(Math.abs(atSlowPause.top - atPause.top), 'replaySlow top stable').toBeLessThanOrEqual(1);
      expect(Math.abs(atSlowPause.bottom - atPause.bottom), 'replaySlow bottom stable').toBeLessThanOrEqual(1);
    } finally {
      await page.close();
    }
  });

  test('YouTube native bar: caption stays stable while chrome/floating bar toggles', async ({ context }) => {
    test.setTimeout(120_000);
    const page = await openFixture(context, { fixture: readFixture('player-seekable.html'), vtt: CUES_VTT });
    try {
      await expect.poll(async () => (await boxesOf(page, VIDEO_HOST)).plate ?? null, { timeout: 10_000 }).not.toBeNull();
      const before = await plateRect(page);
      await page.mouse.move(5, 5);
      await page.waitForTimeout(700);
      const afterAway = await plateRect(page);
      await page.mouse.move(400, 300);
      await page.waitForTimeout(400);
      const afterMove = await plateRect(page);
      expect(Math.abs(afterAway.top - before.top), 'youtube top stable').toBeLessThanOrEqual(1);
      expect(Math.abs(afterAway.bottom - before.bottom), 'youtube bottom stable').toBeLessThanOrEqual(1);
      expect(Math.abs(afterMove.top - before.top), 'youtube top stable after pointer').toBeLessThanOrEqual(1);
      expect(Math.abs(afterMove.bottom - before.bottom), 'youtube bottom stable after pointer').toBeLessThanOrEqual(1);

      // Reading mode (badge toggle) keeps the same anchor.
      await wakeBar(page);
      const modeHit = (await hitsOf(page, VIDEO_HOST)).find((h) => h.label.startsWith('Kivara Lingo · Aprendizaje'));
      expect(modeHit, 'learning-mode badge is published').toBeTruthy();
      await page.mouse.click(modeHit!.cx, modeHit!.cy);
      await expect.poll(async () => (await hitsOf(page, VIDEO_HOST)).some((h) => h.label.startsWith('Kivara Lingo · Lectura')), { timeout: 5_000 }).toBe(true);
      const readingAway = await (async () => {
        await page.mouse.move(5, 5);
        await page.waitForTimeout(700);
        return plateRect(page);
      })();
      expect(Math.abs(readingAway.top - before.top), 'youtube reading top stable').toBeLessThanOrEqual(1);
      expect(Math.abs(readingAway.bottom - before.bottom), 'youtube reading bottom stable').toBeLessThanOrEqual(1);
    } finally {
      await page.close();
    }
  });
});
