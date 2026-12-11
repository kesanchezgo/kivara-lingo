/**
 * Los menús del reproductor no pueden tapar la barra ni dejarla muerta.
 *
 * El dueño lo vio así: «cuando cambio de subtítulos o audio se bugea todo»,
 * «cuando pongo play no funciona bien», «audio y subtítulos se corta y no está
 * completo». Las tres cosas se reproducen en un reproductor de tamaño real
 * (aquí 1000 px de ancho, no los 640 del fixture), y las tres tenían la misma
 * raíz: el menú se pintaba SIN z-index debajo de unos botones con caja propia,
 * así que el clic sobre una fila caía en el botón de debajo (el de play), y su
 * altura estaba capada por debajo de su propio contenido.
 *
 * El spec se queda: es la red que impide que un menú vuelva a tapar la barra.
 */
import { expect, test } from './fixtures';
import { clickInRoot, hitsOf, inClosedRoot, readFixture, VIDEO_HOST, VIDEO_REACT_ROOT_ID } from './helpers';

const TTML = `<?xml version="1.0" encoding="utf-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xml:lang="en"><body><div>
<p begin="0s" end="9s">RUN is hard work</p>
</div></body></tt>`;

/** A player the size of a real one, so the menus get their real room. */
async function openWide(context: import('@playwright/test').BrowserContext) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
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
  await page.addStyleTag({ content: '.watch-video { width: 1000px !important; height: 562px !important; }' });
  await expect.poll(
    () => page.evaluate(() => !!document.getElementById('kivara-lingo-video-host')),
    { timeout: 15_000 },
  ).toBe(true);
  await page.waitForTimeout(600);
  return page;
}

const labels = async (page: import('@playwright/test').Page) =>
  (await hitsOf(page, VIDEO_HOST)).map((hit) => hit.label);

async function openMenu(page: import('@playwright/test').Page, label: string, marker: string): Promise<void> {
  await page.mouse.move(400, 300);
  await expect.poll(async () => (await labels(page)).includes(label), { timeout: 10_000 }).toBe(true);
  // El mapa de impactos se lee DOS veces: despertar la barra mueve el menú que
  // ancla, y el primer mapa puede ser un fotograma anterior a la fila.
  let hit = (await hitsOf(page, VIDEO_HOST)).find((entry) => entry.label === label)!;
  await page.waitForTimeout(250);
  hit = (await hitsOf(page, VIDEO_HOST)).find((entry) => entry.label === label) ?? hit;
  await page.mouse.click(hit.cx, hit.cy);
  // Y se espera al MENÚ, no a un tiempo fijo.
  await expect.poll(
    () => inClosedRoot(page, VIDEO_REACT_ROOT_ID, function (this: ParentNode, sel: string) {
      return !!this.querySelector(sel);
    }, marker),
    { timeout: 10_000, message: `the ${marker} menu opened` },
  ).toBe(true);
  await page.waitForTimeout(300);
}

/**
 * Every row of a menu, with the part of it that is REALLY on screen: a row the
 * container clips (or one a sibling paints over) has `visible < height`.
 */
const rowsOf = function (this: ParentNode, selector: string) {
  const pop = this.querySelector(selector) as HTMLElement | null;
  if (!pop) return null;
  const scroll = pop.querySelector('ul, .grid') as HTMLElement | null;
  const clip = scroll ? scroll.getBoundingClientRect() : null;
  const popRect = pop.getBoundingClientRect();
  return {
    rows: Array.from(pop.querySelectorAll('button')).length,
    box: { pop: [Math.round(popRect.top), Math.round(popRect.bottom), Math.round(popRect.height)],
      maxH: getComputedStyle(pop).maxHeight,
      footMaxH: getComputedStyle(pop.lastElementChild as Element).maxHeight,
      footH: Math.round((pop.lastElementChild as HTMLElement).getBoundingClientRect().height),
      gridCls: String(scroll?.className ?? '').slice(0, 90),
      footCls: String((pop.lastElementChild as HTMLElement)?.className ?? '').slice(0, 60),
      gridKids: scroll ? Array.from(scroll.children).map((c) => Math.round(c.getBoundingClientRect().height)) : null,
      scroll: clip ? [Math.round(clip.top), Math.round(clip.bottom), Math.round(clip.height), scroll!.scrollHeight] : null },
    firstRowBox: (() => { const r = pop.querySelector('ul button, .grid button')?.getBoundingClientRect(); return r ? [Math.round(r.top), Math.round(r.bottom)] : null; })(),
    scroll: clip ? [Math.round(clip.top), Math.round(clip.bottom)] : null,
    outsideBand: Array.from(pop.querySelectorAll('ul button, .grid button'))
      .filter((button) => {
        const r = button.getBoundingClientRect();
        return clip ? (r.top < clip.top - 1 || r.bottom > clip.bottom + 1) : true;
      })
      .map((button) => (button.textContent ?? '').trim().slice(0, 16)),
    rowsInsideBand: Array.from(pop.querySelectorAll('ul button, .grid button'))
      .filter((button) => {
        const r = button.getBoundingClientRect();
        return clip ? (r.top >= clip.top - 1 && r.bottom <= clip.bottom + 1) : false;
      }).length,
    clipped: Array.from(pop.querySelectorAll('ul button, .grid button'))
      .filter((button) => {
        const r = button.getBoundingClientRect();
        return !clip || r.top < clip.top - 1 || r.bottom > clip.bottom + 1;
      })
      .map((button) => (button.textContent ?? '').trim().slice(0, 14)),
    covered: (() => {
      const doc = (this as unknown as { ownerDocument?: Document }).ownerDocument;
      const ownAt = (el: Element | null) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const hit = doc?.elementFromPoint?.(r.left + r.width / 2, r.top + r.height / 2) ?? null;
        const pe = doc?.elementFromPoint?.(r.left + 12, r.top + r.height / 2) ?? null;
        return {
          tag: hit?.tagName ?? null,
          row: !!hit && (hit === el || el.contains(hit) || hit.contains(el)),
          left: !!pe && (pe === el || el.contains(pe)),
          text: (el.textContent ?? '').trim().slice(0, 18),
        };
      };
      return {
        firstRow: ownAt(pop.querySelector('ul button, .grid button')),
        firstButton: ownAt(pop.querySelector('button')),
      };
    })(),
  };
};

test('an open menu keeps the bar clickable, and its rows are all reachable', async ({ context }) => {
  test.setTimeout(150_000);
  const page = await openWide(context);
  try {
    await openMenu(page, 'Audio y subtítulos', '[data-kvl-track-popover]');
    const menu = await inClosedRoot(page, VIDEO_REACT_ROOT_ID, rowsOf, '[data-kvl-track-popover]');
    expect(menu, 'the audio menu opened').not.toBeNull();
    // «se corta y no está completo»: la lista de AUDIO tiene que mostrarse
    // entera. Medido hoy: el contenedor pide 237 px y recibe 228 (9 px de
    // scroll en la séptima pista). Esta es la red que lo vigila.
    // Una fila cuenta como cortada si su CAJA se sale de la banda visible del
    // contenedor. (El `scrollHeight` incluye el rebose de la caja de línea, así
    // que no sirve como medida de «cortado».) El fixture trae siete pistas de
    // audio: la séptima tiene que estar entera.
    expect(menu!.rowsInsideBand, `every track row is inside the list band ${JSON.stringify(menu!.box)}`)
      .toBeGreaterThanOrEqual(7);

    // «se bugea todo»: con el menú abierto, los botones de la barra siguen
    // vivos. El de play es el que el dueño vio morir.
    const before = await page.evaluate(() => document.querySelector('video')?.paused);
    const play = (await hitsOf(page, VIDEO_HOST)).find((hit) => hit.label === 'Pausar' || hit.label === 'Reproducir')!;
    expect(play, 'the bar published its play button').toBeTruthy();
    await page.mouse.click(play.cx, play.cy);
    await expect.poll(
      () => page.evaluate(() => document.querySelector('video')?.paused),
      { timeout: 8_000 },
    ).toBe(!before);

    // Y el menú sigue ahí: pulsar play no lo ha cerrado ni lo ha dejado muerto.
    await expect.poll(async () => (await labels(page)).includes('Desactivados'), { timeout: 5_000 }).toBe(true);
  } finally {
    await page.close();
  }
});

test('the episodes menu is complete and does not cover the bar', async ({ context }) => {
  test.setTimeout(150_000);
  const page = await openWide(context);
  try {
    await openMenu(page, 'Episodios', '[data-kvl-episodes-popover]');
    // El grafo lo sirve el fixture: la lista es la de la temporada en curso.
    await expect.poll(
      () => inClosedRoot(page, VIDEO_REACT_ROOT_ID, function (this: ParentNode) {
        return !!this.querySelector('[data-kvl-episodes-popover]');
      }),
      { timeout: 10_000 },
    ).toBe(true);
    const menu = await inClosedRoot(page, VIDEO_REACT_ROOT_ID, rowsOf, '[data-kvl-episodes-popover]');
    expect(menu!.rows, 'the season lists its episodes').toBeGreaterThan(4);
    // Un clic real sobre una fila no puede quedarse en el aire: es la prueba
    // que sí vale desde fuera de un shadow root cerrado (`elementFromPoint`
    // retargetea al host y no dice nada de quién pinta encima).
    const first = await inClosedRoot(page, VIDEO_REACT_ROOT_ID, function (this: ParentNode) {
      const row = this.querySelector('[data-kvl-episodes-popover] ul button') as HTMLElement | null;
      if (!row) return null;
      const r = row.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    });
    expect(first, 'an episode row is on screen to click').not.toBeNull();
    const before = page.url();
    await page.mouse.click(first!.x, first!.y);
    // El menú navega a la ruta del episodio (`window.location.assign`): que la
    // URL cambie es la prueba de que el clic llegó a la fila y no se quedó en
    // un overlay.
    await expect.poll(() => page.url(), {
      timeout: 10_000, message: 'the click on an episode row opens that episode',
    }).not.toBe(before);
  } finally {
    await page.close();
  }
});
