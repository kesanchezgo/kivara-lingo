/**
 * PR #168 — real-mouse contracts for the owned player bar.
 *
 * The audit reproduced these in Chromium with `document.elementFromPoint`:
 * the progress track answered `<video>`, so a click paused instead of seeking;
 * and a bar that had auto-hidden still answered `pointer-events: auto` on its
 * row, swallowing invisible clicks. Both are measured here with real mouse
 * input through Playwright, never with synthetic events.
 */
import { expect, test } from './fixtures';
import {
  boxesOf, findById, hitsOf, inClosedRoot, LABEL, parkAt, paused, readFixture, time, VIDEO_HOST, VIDEO_REACT_ROOT_ID,
  type CdpNode,
} from './helpers';

const TTML = `<?xml version="1.0" encoding="utf-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xml:lang="en"><body><div>
<p begin="0s" end="9s">RUN is hard work</p>
</div></body></tt>`;

/**
 * The bar's auto-hide is a ~3 s timer, and the assertions about it used a fixed
 * `waitForTimeout(3_400)` — 400 ms of slack. A loaded runner eats that: on a
 * green tree this file produced "the bar hid itself again" on `main` (and twice
 * in the branch runs of #180), always at this wait and never at the assertion
 * itself. Poll for the state the test is about instead of guessing the clock;
 * the poll is what the 3 400 ms was standing in for.
 */
async function waitForBarHidden(page: import('@playwright/test').Page): Promise<void> {
  await expect
    .poll(async () => (await boxesOf(page, VIDEO_HOST)).bar, { timeout: 20_000 })
    .toBeNull();
}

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

/** The published seek surface, plus the hit test answered inside the root. */
async function seekProbe(page: import('@playwright/test').Page) {
  const boxes = await boxesOf(page, VIDEO_HOST);
  expect(boxes.seek, 'the hit map publishes the seek surface').toBeTruthy();
  expect(boxes.seekHit, 'the hit map publishes the seek hit test').toBeTruthy();
  return { seek: boxes.seek!, hit: boxes.seekHit! };
}

/** Count the clicks that reach the `<video>`: in Netflix, a click there pauses. */
async function countVideoClicks(page: import('@playwright/test').Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as Window & { __kvlVideoClicks?: number };
    w.__kvlVideoClicks = 0;
    document.querySelector('video')!.addEventListener('click', () => {
      w.__kvlVideoClicks = (w.__kvlVideoClicks ?? 0) + 1;
    });
  });
}

async function videoClicks(page: import('@playwright/test').Page): Promise<number> {
  return page.evaluate(() => (window as Window & { __kvlVideoClicks?: number }).__kvlVideoClicks ?? 0);
}

/**
 * Whether the HOST page's own hit test at this point reaches our overlay.
 *
 * A closed root retargets the answer to the host element, so this is `true`
 * whenever ANY of our shadow chrome owns the pixel, visible or not — the
 * "invisible row swallows the click" defect in one boolean.
 */
async function pageReachesOurHost(
  page: import('@playwright/test').Page, x: number, y: number,
): Promise<boolean> {
  return page.evaluate(({ px, py }) => {
    const host = document.getElementById('kivara-lingo-video-host');
    const el = document.elementFromPoint(px, py);
    return !!el && !!host && (el === host || host.contains(el));
  }, { px: x, py: y });
}

test('a real mouse click on the progress track seeks instead of pausing', async ({ context }) => {
  test.setTimeout(120_000);
  const page = await openNetflix(context);
  try {
    await page.waitForTimeout(800);
    const { seek, hit } = await seekProbe(page);
    expect(seek.width, 'the track is wider than the 20px hit surface is tall').toBeGreaterThan(20);

    // Answered from INSIDE the closed root (the page's own elementFromPoint
    // retargets to the host and cannot tell our chrome from the video). This
    // is the audit's measurement: the pointer must reach the seek surface.
    expect(hit.tag, 'the track is not the video element').not.toBe('VIDEO');
    expect(hit.own, 'the click lands inside our overlay').toBe(true);
    expect(hit.inSeek, 'it lands on the seek surface').toBe(true);
    // The page-level view agrees: the pixel belongs to our host.
    expect(await pageReachesOurHost(page, hit.x, hit.y), 'the page sees our host at the track').toBe(true);

    await countVideoClicks(page);
    const before = await page.evaluate(() => {
      const v = document.querySelector('video')!;
      return { t: v.currentTime, paused: v.paused };
    });

    // A real click at the published point on the track.
    await page.mouse.move(hit.x, hit.y);
    await page.waitForTimeout(120);
    await page.mouse.down();
    await page.waitForTimeout(80);
    await page.mouse.up();
    await page.waitForTimeout(600);

    const after = await page.evaluate(() => {
      const v = document.querySelector('video')!;
      return { t: v.currentTime, paused: v.paused };
    });
    // The adapter seek moved the playhead forward; the click did not pause.
    expect(after.t, 'the playhead moved forward').toBeGreaterThan(before.t + 0.3);
    expect(after.paused, 'a seek click never pauses').toBe(before.paused);
    // The decisive part: the gesture never leaked through to the video, which
    // is the element whose click handler pauses Netflix playback.
    expect(await videoClicks(page), 'the seek click never reached the video').toBe(0);
  } finally {
    await page.close();
  }
});

test('dragging the progress track scrubs and releases cleanly', async ({ context }) => {
  test.setTimeout(120_000);
  const page = await openNetflix(context);
  try {
    await page.waitForTimeout(800);
    const { seek, hit } = await seekProbe(page);
    const y = hit.y;
    const startX = seek.x + seek.width * 0.2;
    const endX = seek.x + seek.width * 0.8;

    await page.mouse.move(startX, y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) {
      await page.mouse.move(startX + ((endX - startX) * i) / 10, y);
      await page.waitForTimeout(30);
    }
    await page.mouse.up();
    await page.waitForTimeout(700);

    const t = await page.evaluate(() => document.querySelector('video')!.currentTime);
    expect(t, 'the drag committed a forward seek').toBeGreaterThan(0.3);

    // The global listeners are gone: a later move must not keep seeking.
    const settled = await page.evaluate(() => document.querySelector('video')!.currentTime);
    await page.mouse.move(seek.x + seek.width * 0.1, y);
    await page.waitForTimeout(400);
    const after = await page.evaluate(() => document.querySelector('video')!.currentTime);
    expect(Math.abs(after - settled), 'no drag leaks past mouseup').toBeLessThan(1.2);
  } finally {
    await page.close();
  }
});

test('an auto-hidden bar yields every click to the video', async ({ context }) => {
  test.setTimeout(120_000);
  const page = await openNetflix(context);
  try {
    // Play so the 3 s auto-hide timer runs.
    await page.evaluate(() => document.querySelector('video')!.play());
    await waitForBarHidden(page);

    // The bar is hidden: it publishes no box, no seek surface and none of its
    // controls, so the suite can never click an invisible layer.
    const boxes = await boxesOf(page, VIDEO_HOST);
    expect(boxes.bar, 'a hidden bar publishes no box').toBeNull();
    expect(boxes.seek, 'a hidden bar publishes no seek surface').toBeNull();
    expect(boxes.seekHit, 'a hidden bar publishes no seek hit test').toBeNull();
    const labels = (await hitsOf(page, VIDEO_HOST)).map((h) => h.label);
    expect(labels).not.toContain(LABEL.ownBarLoop);
    expect(labels).not.toContain('Audio y subtítulos');

    // The hit test INSIDE the root at the control row: with the bar hidden
    // nothing of ours may answer, so the pointer must fall through to the
    // page. `own` is what separates "yields" from "swallows".
    const rowHit = boxes.rowHit;
    expect(rowHit, 'the row still publishes its hit test').toBeTruthy();
    expect(rowHit!.own, 'the hidden row does not swallow the click').toBe(false);
    expect(rowHit!.inBar, 'the hit does not belong to the bar').toBe(false);

    // The page-level view agrees.
    expect(
      await pageReachesOurHost(page, rowHit!.x, rowHit!.y),
      'the page reaches past the hidden bar',
    ).toBe(false);

    // And the decisive, real-gesture proof: a click there reaches the VIDEO.
    // Re-hiding first is what makes the gesture honest — the pointer has to
    // travel to the point, and that travel legitimately wakes the bar.
    await page.mouse.move(rowHit!.x, rowHit!.y);
    await waitForBarHidden(page);
    await countVideoClicks(page);
    await page.mouse.down();
    await page.waitForTimeout(60);
    await page.mouse.up();
    await page.waitForTimeout(300);
    expect(await videoClicks(page), 'the click reached the video, not our chrome').toBe(1);
  } finally {
    await page.close();
  }
});

test('moving the mouse brings the bar back and it accepts clicks again', async ({ context }) => {
  test.setTimeout(120_000);
  const page = await openNetflix(context);
  try {
    await page.evaluate(() => document.querySelector('video')!.play());
    // The bar must be hidden before the move proves the move brings it back.
    await waitForBarHidden(page);
    await page.mouse.move(300, 250);
    await page.mouse.move(340, 270);
    await page.waitForTimeout(400);

    const boxes = await boxesOf(page, VIDEO_HOST);
    expect(boxes.bar, 'the bar republishes its box').not.toBeNull();
    const labels = (await hitsOf(page, VIDEO_HOST)).map((h) => h.label);
    expect(labels).toContain(LABEL.ownBarLoop);
  } finally {
    await page.close();
  }
});

/** The progress fill's width, as the closed root rendered it (`style.width`). */
async function progressPct(page: import('@playwright/test').Page): Promise<number> {
  return inClosedRoot(page, VIDEO_REACT_ROOT_ID, function (this: ParentNode) {
    const el = this.querySelector<HTMLElement>('[data-kvl-seek-progress]');
    const parsed = el ? Number.parseFloat(el.style.width) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : -1;
  });
}

test('a committed drag holds the indicator at the new point until the seek lands', async ({ context }) => {
  test.setTimeout(120_000);
  const page = await openNetflix(context);
  try {
    // A paused playhead, so the "old" time cannot drift on its own.
    await parkAt(page, 1);
    const boxes = await boxesOf(page, VIDEO_HOST);
    const seek = boxes.seek!;
    const y = boxes.seekHit!.y;
    const startX = seek.x + seek.width * 0.2;
    const endX = seek.x + seek.width * 0.8;

    await page.mouse.move(startX, y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) {
      await page.mouse.move(startX + ((endX - startX) * i) / 10, y);
      await page.waitForTimeout(20);
    }
    await page.mouse.up();

    // Sample the fill across the seek's whole async landing window (the fixture
    // delays it 300 ms, like the real bridge): it must NEVER fall back toward
    // where the video still was — the "marks, returns, then repaints" defect.
    let lowest = 100;
    for (let i = 0; i < 14; i++) {
      lowest = Math.min(lowest, await progressPct(page));
      await page.waitForTimeout(40);
    }
    expect(lowest, 'the indicator never snaps back to the old position').toBeGreaterThan(60);

    // And the media really did arrive at the requested point (80%, far past
    // the 20% it started from).
    await expect.poll(() => time(page), { timeout: 3_000 }).toBeGreaterThan(4);
  } finally {
    await page.close();
  }
});

/**
 * Reads the seek surfaces inside the closed root WITHOUT racing the gesture.
 *
 * `inClosedRoot` pays a full `DOM.getDocument {pierce}` per call — ~1 s over
 * our tree on this fixture. Paying it here, before any mouse input, leaves the
 * input queue empty for the gesture; the per-read `Runtime.callFunctionOn` is
 * then a few milliseconds. (A long in-page poll with `awaitPromise` instead
 * stalled Playwright's input and the drag never left its first sample.)
 */
async function seekSurfaceProbe(page: import('@playwright/test').Page) {
  const client = await page.context().newCDPSession(page);
  const { root } = (await client.send('DOM.getDocument', { depth: -1, pierce: true })) as { root: CdpNode };
  const target = findById(root, VIDEO_REACT_ROOT_ID);
  if (!target) throw new Error(`#${VIDEO_REACT_ROOT_ID} not found, even with shadow piercing`);
  const { object } = (await client.send('DOM.resolveNode', { backendNodeId: target.backendNodeId })) as {
    object: { objectId?: string };
  };
  if (!object.objectId) throw new Error('could not resolve the react root');
  return {
    /** The fill's width, the elapsed reading and the MEDIA clock, read
     *  together in one round trip. The function travels as a STRING: it must
     *  not close over anything from the spec. */
    read: async () => {
      const response = (await client.send('Runtime.callFunctionOn', {
        objectId: object.objectId,
        functionDeclaration: `function () {
          const video = document.querySelector('video') || document.getElementById('player');
          const fill = this.querySelector('[data-kvl-seek-progress]');
          const clock = this.querySelector('[data-kvl-time="elapsed"]');
          const progress = fill ? Number.parseFloat(fill.style.width) : NaN;
          // The readout is mm:ss (the fixture clip is minutes long, not hours).
          const parts = (clock ? clock.textContent : '').split(':').map((p) => Number.parseInt(p, 10));
          const elapsed = parts.length >= 2 ? parts[parts.length - 2] * 60 + parts[parts.length - 1] : NaN;
          return { progress, elapsed, ct: video ? video.currentTime : NaN };
        }`,
        returnByValue: true,
      })) as { result: { value?: { progress: number; elapsed: number; ct: number } } };
      return response.result.value ?? { progress: Number.NaN, elapsed: Number.NaN, ct: Number.NaN };
    },
    detach: () => client.detach().catch(() => {}),
  };
}

test('a committed drag moves the clock reading with the indicator, not just the fill', async ({ context }) => {
  test.setTimeout(120_000);
  const page = await openNetflix(context);
  let probe: Awaited<ReturnType<typeof seekSurfaceProbe>> | null = null;
  try {
    // A paused playhead, so the "old" reading cannot drift on its own.
    await parkAt(page, 1);
    const clip = await page.evaluate(
      () => (window as Window & { __kivaraClipDuration?: number }).__kivaraClipDuration ?? 0,
    );
    expect(clip, 'the fixture published the clip duration').toBeGreaterThan(2);
    const boxes = await boxesOf(page, VIDEO_HOST);
    const seek = boxes.seek!;
    const y = boxes.seekHit!.y;
    const startX = seek.x + seek.width * 0.2;
    const endX = seek.x + seek.width * 0.8;

    // The pierce is paid here, before any mouse input: doing it after the
    // gesture leaves the input queue empty for the drag itself.
    probe = await seekSurfaceProbe(page);

    await page.mouse.move(startX, y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) {
      await page.mouse.move(startX + ((endX - startX) * i) / 10, y);
      await page.waitForTimeout(20);
    }
    await page.mouse.up();

    // Right after the drop the fill is pinned at the request while the media
    // clock still sits where the video was (the fixture lands 300 ms late, like
    // the real bridge). 8 tiny reads ride that whole window.
    const samples: { progress: number; elapsed: number; ct: number }[] = [];
    for (let i = 0; i < 8; i++) {
      samples.push(await probe.read());
      await page.waitForTimeout(10);
    }

    const forward = samples.filter((s) => s.progress > 60);
    expect(forward.length, 'the fill reached the requested point').toBeGreaterThan(0);
    // The samples taken BEFORE the media arrived are the ones that matter: a
    // thumb at 80 % with the OLD clock (`0:01`) is the defect. The clock must
    // read the request instead — the prototype's numbers never disagree with
    // its thumb, ours must not either.
    const inFlight = samples.filter((s) => s.progress > 60 && s.ct < clip * 0.5);
    expect(inFlight.length, 'the drop was observed while the seek was in flight').toBeGreaterThan(0);
    const derailed = inFlight.filter((s) => Math.abs(s.elapsed - clip * (s.progress / 100)) > 1);
    expect(
      derailed.map((s) => `prog=${s.progress.toFixed(1)} clock=${s.elapsed}s media=${s.ct.toFixed(2)}s`),
      'the clock follows the request while the thumb is ahead of the media',
    ).toEqual([]);

    // And the media really did arrive at the requested point.
    await expect.poll(() => time(page), { timeout: 3_000 }).toBeGreaterThan(clip * 0.5);
  } finally {
    await probe?.detach();
    await page.close();
  }
});

test('a real click on the video stage toggles play/pause', async ({ context }) => {
  test.setTimeout(120_000);
  const page = await openNetflix(context);
  try {
    await page.evaluate(() => document.querySelector('video')!.play());
    const rect = await page.evaluate(() => {
      const r = document.querySelector('video')!.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    // Clear of the caption plate (centre-bottom) and the tray (bottom): the
    // stage proper, where the page's own hit test answers the `<video>`.
    const x = Math.round(rect.x + rect.w * 0.5);
    const y = Math.round(rect.y + rect.h * 0.28);
    expect(
      await page.evaluate(({ px, py }) => document.elementFromPoint(px, py)?.tagName, { px: x, py: y }),
      'the probe point is the stage itself',
    ).toBe('VIDEO');

    expect(await paused(page), 'the clip is playing before the click').toBe(false);
    await page.mouse.click(x, y);
    await expect.poll(() => paused(page), { timeout: 3_000 }).toBe(true);
    await page.mouse.click(x, y);
    await expect.poll(() => paused(page), { timeout: 3_000 }).toBe(false);
  } finally {
    await page.close();
  }
});
