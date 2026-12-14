/**
 * Guardar termina: con el vídeo sano y con la fuente atascada
 * (docs/PLATFORM-INTEGRATION.md, §7 punto 7 y §8).
 *
 *   KIVARA_QA_DIR=%TEMP%/kivara-qa node qa/netflix/save-stall.mjs
 *
 * Requiere el Chrome de QA con CDP en 9222 (README), `dist-open` instalado,
 * AnkiConnect en 8765 y el mazo «Kivara QA». Sobre la pestaña de /watch:
 *
 *   A) guardado normal → la nota llega a Anki (regresión del camino bueno);
 *   B) guardado con el stream ATASCADO a propósito (red cortada + playhead
 *      fuera de lo cargado, que es lo que deja `play()` pendiente) → tiene que
 *      COMPLETARSE dentro del presupuesto, no colgarse: es el caso que dejaba
 *      la tarjeta en «Guardando…» sin llegar nunca a Anki;
 *   C) «Deshacer» de ESA fila en el panel → la nota desaparece;
 *   D) si su control de bandera está montado, y si nuestra barra lleva el chip.
 *
 * Imprime los números por stdout (tiempos incluidos) y al final BORRA las notas
 * que haya creado él: nunca toca las del dueño.
 */
import { chromium } from '@playwright/test';

const QA_DECK = 'Kivara QA';
const anki = async (action, params = {}) => (await fetch('http://127.0.0.1:8765', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ action, version: 6, params }),
})).json();
const idsInDeck = async () => (await anki('findNotes', { query: `deck:"${QA_DECK}"` })).result ?? [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const base = await idsInDeck();
console.log('notas del mazo antes:', base.length);

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const bcdp = await browser.newBrowserCDPSession();
console.log('extensión cargada:', JSON.stringify(await bcdp.send('Extensions.loadUnpacked', { path: process.env.KIVARA_QA_DIR + '/dist-open' }).catch((e) => ({ error: String(e).slice(0, 80) }))));
// El service worker tiene que releer el build nuevo.
await sleep(1500);

const ctx = browser.contexts()[0];
const page = ctx.pages().find((p) => !p.url().startsWith('chrome')) ?? (await ctx.newPage());

/**
 * El aviso de hogar de Netflix («Este dispositivo no forma parte del Hogar») es
 * un MODAL VISUAL: el vídeo reproduce igual sin él (medido; es lo que dice
 * `src/content/netflix-unlock.ts`). El producto lo oculta con un ajuste apagado
 * por defecto; para MEDIR lo neutralizo aquí, en la sonda, sin tocar el ajuste
 * del perfil ni el producto.
 */
const ocultarAvisoDeHogar = () => page.evaluate(() => {
  if (document.getElementById('kvl-qa-hogar')) return;
  const s = document.createElement('style');
  s.id = 'kvl-qa-hogar';
  s.textContent = '.nf-modal.interstitial-full-screen,[data-uia="nf-modal-background"],[data-uia$="WATCH_TEMPORARILY"]{display:none !important}';
  document.documentElement.appendChild(s);
}).catch(() => {});

await page.goto('https://www.netflix.com/browse', { waitUntil: 'commit', timeout: 90_000 }).catch(() => {});
await page.waitForTimeout(12_000);
await ocultarAvisoDeHogar();
await page.evaluate(() => document.querySelector('[data-uia^="profile-selector+tile-"]')?.click()).catch(() => {});
await page.waitForTimeout(9_000);
await ocultarAvisoDeHogar();
console.log('browse:', await page.evaluate(() => ({ url: location.pathname, texto: document.body.innerText.replace(/\s+/g, ' ').slice(0, 50) })));

const play = await page.evaluate(() => {
  const b = [...document.querySelectorAll('[data-uia="play-video-button"]')]
    .map((x) => { const r = x.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), vis: r.width > 0 }; })
    .find((x) => x.vis);
  return b ?? null;
});
console.log('botón play:', JSON.stringify(play));
if (play) await page.mouse.click(play.x, play.y);
await page.waitForTimeout(12_000);
const w = ctx.pages().find((p) => p.url().includes('/watch/')) ?? page;
await w.evaluate(() => {
  if (document.getElementById('kvl-qa-hogar')) return;
  const s = document.createElement('style');
  s.id = 'kvl-qa-hogar';
  s.textContent = '.nf-modal.interstitial-full-screen,[data-uia="nf-modal-background"],[data-uia$="WATCH_TEMPORARILY"]{display:none !important}';
  document.documentElement.appendChild(s);
}).catch(() => {});
await w.waitForFunction(() => !!document.querySelector('video'), { timeout: 45_000 }).catch(() => {});

const estado = () => w.evaluate(() => {
  const v = document.querySelector('video');
  // TODOS los hosts con raíz abierta: el perfil puede tener otra copia nuestra
  // (de producción, raíz cerrada) y `getElementById` devuelve la primera.
  const raices = [...document.querySelectorAll('#kivara-lingo-video-host')].map((el) => el.shadowRoot).filter(Boolean);
  const plate = raices.map((sr) => sr.querySelector('[data-kivara-caption-box]')).find(Boolean);
  const barra = raices.map((sr) => sr.querySelector('[data-kvl-player-bar]')).find(Boolean);
  const chips = [...(barra?.querySelectorAll('button') ?? [])].map((b) => (b.getAttribute('aria-label') || '').trim()).filter(Boolean);
  return {
    url: location.pathname,
    listo: v ? v.readyState : null,
    t: v ? Math.round(v.currentTime * 10) / 10 : null,
    pausado: v?.paused ?? null,
    placa: (plate?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60),
    tokens: raices.reduce((n, sr) => n + sr.querySelectorAll('[data-tok-idx]').length, 0),
    chips,
  };
});
console.log('watch:', await estado());

// Subtítulos: si la placa está vacía, se los pedimos a su propio reproductor.
let st = await estado();
if (!st.placa) {
  const puesto = await w.evaluate(() => {
    const vp = window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
    const sid = vp?.getAllPlayerSessionIds?.()[0];
    const s = sid ? vp.getVideoPlayerBySessionId(sid) : null;
    if (!s) return 'sin sesión de reproductor';
    const tracks = s.getTimedTextTrackList?.() ?? [];
    const en = tracks.find((t) => /^en/i.test(t.bcp47 ?? '')) ?? tracks[0];
    if (!en) return 'sin pistas de texto';
    s.setTimedTextTrack?.(en);
    return 'puesta: ' + en.bcp47;
  });
  console.log('subtítulos:', puesto);
  await w.waitForTimeout(6000);
  st = await estado();
  console.log('watch tras subtítulos:', st);
}

const panel = async (abrir) => {
  await w.evaluate((abrir) => {
    const raices = [...document.querySelectorAll('#kivara-lingo-video-host')].map((el) => el.shadowRoot).filter(Boolean);
    const botones = raices.flatMap((sr) => [...sr.querySelectorAll('[data-kvl-player-bar] button')]);
    const b = botones.find((x) => /panel/i.test(x.getAttribute('aria-label') || ''));
    if (b && (b.getAttribute('aria-pressed') === 'true') !== abrir) b.click();
    return 1;
  }, abrir);
  await w.waitForTimeout(2500);
};

const guardar = async (etiqueta) => {
  const t0 = Date.now();
  await w.evaluate(() => { const v = document.querySelector('video'); if (v && !v.paused) v.pause(); });
  await w.waitForTimeout(1200);
  /**
   * Tiene que haber LÍNEA antes de consultar: con el stream atascado el playhead
   * queda donde caiga (a veces en un silencio, sin cue) y sin palabras no hay
   * tarjeta que abrir. Se empuja el playhead en saltos cortos hasta que la placa
   * pinte (máx. 6 intentos). Con los subtítulos ya en memoria, el corte de red
   * no impide que se pinten.
   */
  let tokens = [];
  for (let intento = 0; intento < 6 && tokens.length === 0; intento += 1) {
    tokens = await w.evaluate(() => {
      const raices = [...document.querySelectorAll('#kivara-lingo-video-host')].map((el) => el.shadowRoot).filter(Boolean);
      return raices.flatMap((root) => [...root.querySelectorAll('[data-tok-idx]')]).map((t) => {
        const r = t.getBoundingClientRect();
        return { text: (t.textContent || '').trim(), x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      }).filter((t) => /^[A-Za-z]{5,}$/.test(t.text));
    });
    if (tokens.length) break;
    await w.evaluate(() => {
      const vp = window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
      const sid = vp?.getAllPlayerSessionIds?.()[0];
      const s = sid ? vp.getVideoPlayerBySessionId(sid) : null;
      const v = document.querySelector('video');
      if (s?.seek) s.seek(Math.max(0, (s.getCurrentTime?.() ?? 0) + 5000));
      else if (v) v.currentTime += 5;
    });
    await w.waitForTimeout(2500);
  }
  console.log(`  palabras en la placa: ${tokens.length}`);
  let palabra = null;
  let boton = null;
  for (const candidato of tokens.slice(0, 4)) {
    await w.mouse.move(candidato.x - 12, candidato.y - 12);
    await w.waitForTimeout(350);
    await w.mouse.move(candidato.x, candidato.y);
    await w.waitForTimeout(2200);
    const hits = await w.evaluate(() => {
      const conMarcas = [...document.querySelectorAll('#kivara-lingo-video-host')].map((el) => el.getAttribute('data-kivara-e2e-hits')).find(Boolean);
      try { return JSON.parse(conMarcas ?? '[]'); } catch { return []; }
    });
    const g = (hits ?? []).find((h) => /^Guardar$/.test(h.label));
    if (g) { palabra = candidato; boton = g; break; }
  }
  if (!boton) { console.log(`${etiqueta}: la tarjeta de palabra no se abrió`); return null; }
  const antes = await idsInDeck();
  await w.mouse.move(boton.x, boton.y);
  await w.mouse.click(boton.x, boton.y);
  let creadas = [];
  for (let i = 0; i < 20; i += 1) {
    await w.waitForTimeout(1000);
    creadas = (await idsInDeck()).filter((n) => !antes.includes(n));
    if (creadas.length) break;
  }
  const ms = Date.now() - t0;
  const filas = await w.evaluate(() => {
    const sr = document.getElementById('kivara-lingo-host')?.shadowRoot;
    return [...(sr?.querySelectorAll('[data-kvl-card], li') ?? [])].map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60)).filter(Boolean);
  });
  console.log(`${etiqueta}: «${palabra.text}» · notas nuevas: ${JSON.stringify(creadas)} · ${ms} ms · filas del panel: ${JSON.stringify(filas)}`);
  return { creadas, ms, palabra: palabra.text };
};

/**
 * Antes de medir: tiene que haber LÍNEA en pantalla. Al arrancar, la película
 * está pausada en los títulos y sin diálogo (0 palabras), así que se reproduce y
 * se adelanta por su propia API hasta que la placa pinte palabras — es el mismo
 * preámbulo que usa `cues-check.mjs`.
 */
for (let ronda = 0; ronda < 9; ronda += 1) {
  const st = await estado();
  console.log(`  buscando diálogo (ronda ${ronda + 1}):`, JSON.stringify({ t: st.t, tokens: st.tokens, placa: st.placa }));
  if (st.tokens > 0) break;
  await w.evaluate(() => { const v = document.querySelector('video'); if (v && v.paused) v.play().catch(() => {}); });
  await w.waitForTimeout(6000);
  const st2 = await estado();
  if (st2.tokens > 0) { console.log('  diálogo a la vista:', JSON.stringify({ t: st2.t, tokens: st2.tokens, placa: st2.placa })); break; }
  await w.evaluate(() => {
    const vp = window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
    const sid = vp?.getAllPlayerSessionIds?.()[0];
    const s = sid ? vp.getVideoPlayerBySessionId(sid) : null;
    const v = document.querySelector('video');
    if (s?.seek) s.seek(Math.max(0, (s.getCurrentTime?.() ?? 0) + 120_000));
    else if (v) v.currentTime += 120;
  });
  await w.waitForTimeout(4000);
}

/**
 * Guardia de entorno: si la app NO está montada en esta página (barra sin
 * chips), medir aquí es perder media hora. Se dice y se sale con código 2: el
 * fallo es del entorno de QA (página en el gate de perfil, sin reproductor o
 * extensión sin cargar), no del producto.
 */
const arranque = await estado();
if (!arranque.chips.length) {
  console.log('ENTORNO: la app no está montada en esta página (barra sin chips):', JSON.stringify({ url: arranque.url, t: arranque.t, listo: arranque.listo }));
  console.log('No mido en este estado; vuelve a lanzar con la página en el reproductor.');
  process.exitCode = 2;
} else {
console.log('--- A) GUARDADO NORMAL ---');
const normal = await guardar('A');

let atascado = null;
if (normal?.creadas?.length) {
  console.log('--- B) GUARDADO CON EL STREAM ATASCADO (red offline) ---');
  const cdp = await ctx.newCDPSession(w);
  await cdp.send('Network.enable').catch(() => {});
  /**
   * ORDEN IMPORTANTE: primero se deja una LÍNEA en pantalla (con red, que es
   * cuando el `seek` del reproductor puede avanzar), y SÓLO DESPUÉS se corta la
   * red. Al revés no hay palabras que consultar: sin red su `seek` tampoco
   * mueve el playhead y la placa no cambia de línea.
   */
  await w.evaluate(() => { const v = document.querySelector('video'); if (v && v.paused) v.play().catch(() => {}); });
  for (let intento = 0; intento < 6; intento += 1) {
    const conLinea = await estado();
    if (conLinea.tokens > 0) break;
    await w.evaluate(() => {
      const vp = window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
      const sid = vp?.getAllPlayerSessionIds?.()[0];
      const s = sid ? v.getVideoPlayerBySessionId?.(sid) ?? (vp.getVideoPlayerBySessionId(sid)) : null;
      const v = document.querySelector('video');
      if (s?.seek) s.seek(Math.max(0, (s.getCurrentTime?.() ?? 0) + 5000));
      else if (v) v.currentTime += 5;
    });
    await w.waitForTimeout(2500);
  }
  console.log('línea antes de cortar la red:', JSON.stringify(await estado()));
  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }).catch((e) => console.log('offline no aplicado:', String(e).slice(0, 60)));
  // Con la red cortada el vídeo se queda sin datos: su `play()` no puede
  // arrancar. Ése es justo el caso que colgaba el guardado.
  await w.evaluate(() => { const v = document.querySelector('video'); if (v) v.pause(); });
  await w.waitForTimeout(4000);
  console.log('estado con la red cortada:', JSON.stringify(await estado()));
  atascado = await guardar('B');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => {});
  console.log('red restaurada');
}

console.log('--- C) «DESHACER» DE ESA FILA EN EL PANEL ---');
const creada = atascado?.creadas?.[0] ?? normal?.creadas?.[0] ?? null;
const palabraDeLaFila = atascado?.palabra ?? normal?.palabra ?? null;
if (creada && palabraDeLaFila) {
  await panel(true);
  await w.evaluate(() => {
    const host = document.getElementById('kivara-lingo-host')?.shadowRoot;
    const tab = [...(host?.querySelectorAll('[role="tab"]') ?? [])].find((t) => /tarjeta/i.test(t.textContent || ''));
    tab?.click();
  });
  await w.waitForTimeout(3000);
  const objetivo = await w.evaluate((palabra) => {
    const host = document.getElementById('kivara-lingo-host')?.shadowRoot;
    const filas = [...(host?.querySelectorAll('[data-kvl-card], li') ?? [])]
      .filter((el) => (el.textContent || '').toLowerCase().includes(palabra.toLowerCase()));
    const fila = filas[filas.length - 1];
    if (!fila) return { fila: null, filas: (host?.textContent || '').replace(/\s+/g, ' ').slice(0, 120) };
    const btn = [...fila.querySelectorAll('button')].find((b) => /deshacer/i.test((b.textContent || '') + (b.getAttribute('title') || '') + (b.getAttribute('aria-label') || '')));
    if (!btn) return { fila: (fila.textContent || '').replace(/\s+/g, ' ').slice(0, 60), boton: null };
    const r = btn.getBoundingClientRect();
    return { fila: (fila.textContent || '').replace(/\s+/g, ' ').slice(0, 60), boton: { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } };
  }, palabraDeLaFila);
  console.log('fila de mi palabra:', JSON.stringify(objetivo));
  if (objetivo?.boton) {
    await w.mouse.click(objetivo.boton.x, objetivo.boton.y);
    await w.waitForTimeout(5000);
    const ahora = await idsInDeck();
    console.log('tras «Deshacer» · mi nota sigue?', ahora.includes(creada), '· mazo:', ahora.length);
  }
} else {
  console.log('sin nota propia para probar el «Deshacer» del panel');
}

console.log('--- D) LA BANDERA DE NETFLIX EN NUESTRA BARRA ---');
const chips = (await estado()).chips;
console.log('chips de nuestra barra:', JSON.stringify(chips));
console.log('¿bandera presente?', chips.some((c) => /problema|informar|flag|report/i.test(c)));

const mias = [...(normal?.creadas ?? []), ...(atascado?.creadas ?? [])];
const quedan = (await idsInDeck()).filter((n) => mias.includes(n));
if (quedan.length) {
  await anki('deleteNotes', { notes: quedan });
  console.log('limpieza de mis notas:', JSON.stringify(quedan));
}
console.log('mazo al final:', (await idsInDeck()).length);
}
await browser.close().catch(() => {});
