/**
 * Mide sobre la pestaña de watch YA abierta (la del bootstrap): ¿tiene la app
 * cues ahora que la sincronización recuerda las URLs del playgraph?
 *
 *   KIVARA_QA_DIR=%TEMP%/kivara-qa node qa/netflix/cues-check.mjs
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const listNow = async () => (await (await fetch('http://127.0.0.1:9222/json/list')).json());
const pagina = async () => {
  for (let i = 0; i < 30; i += 1) {
    const t = (await listNow()).find((x) => x.type === 'page' && /netflix\.com\/watch/.test(x.url || ''));
    if (t?.webSocketDebuggerUrl) return t;
    await sleep(1000);
  }
  return null;
};
const page = await pagina();
if (!page) { console.log('no hay pestaña de watch'); process.exit(0); }
console.log('página:', page.url.slice(0, 48));

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id); pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  }
});
await new Promise((r) => ws.addEventListener('open', r));
const send = (m, p) => new Promise((res, rej) => {
  const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method: m, params: p }));
});
await send('Runtime.enable');
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, timeout: 10000 });
  return r.exceptionDetails ? 'ERR ' + String(r.exceptionDetails.exception?.description ?? '').slice(0, 140) : r.result.value;
};
/**
 * OJO con las copias: el perfil de QA puede tener DOS extensiones nuestras
 * cargadas (producción, con raíz CERRADA, y `dist-open`, con raíz abierta), y
 * `getElementById` devuelve la primera del documento — que puede ser la cerrada.
 * Se leen TODOS los hosts y se informa del que tiene raíz abierta (el nuestro).
 */
const hosts = () => `(() => {
  const leer = (sel) => [...document.querySelectorAll(sel)].filter((el) => el.shadowRoot);
  const vHosts = leer('#kivara-lingo-video-host');
  const pHosts = leer('#kivara-lingo-host');
  const v = document.querySelector('video');
  return JSON.stringify({
    t: v ? Math.round(v.currentTime) : null,
    pausado: v?.paused ?? null,
    copiasAbiertas: vHosts.length,
    barra: vHosts.some((el) => !!el.shadowRoot.querySelector('[data-kvl-player-bar]')),
    tokens: Math.max(0, ...vHosts.map((el) => el.shadowRoot.querySelectorAll('[data-tok-idx]').length)),
    placa: vHosts.map((el) => (el.shadowRoot.querySelector('[data-kivara-caption-box]')?.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 46)).find((txt) => txt) ?? '',
    cues: Math.max(0, ...pHosts.map((el) => el.shadowRoot.querySelectorAll('[data-kvl-cue]').length), 0),
    nativa: (document.querySelector('.player-timedtext')?.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 34),
  });
})()`;
const estado = async () => JSON.parse(await ev(hosts()));

console.log('pista EN:', await ev(`(() => {
  const vp = window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
  const sid = vp?.getAllPlayerSessionIds?.()[0];
  const s = sid ? vp.getVideoPlayerBySessionId(sid) : null;
  const en = (s?.getTimedTextTrackList?.() ?? []).find((x) => /^en/i.test(x.bcp47 ?? ''));
  if (!en) return 'sin pista en';
  s.setTimedTextTrack?.(en);
  return en.bcp47;
})()`));

// Adelanta por su API hasta que la placa (o la tapa nativa) tenga texto.
const saltar = (ms) => ev(`(() => {
  const vp = window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
  const sid = vp?.getAllPlayerSessionIds?.()[0];
  const s = sid ? vp.getVideoPlayerBySessionId(sid) : null;
  if (!s) return 'sin api';
  s.seek?.(Math.max(0, (s.getCurrentTime?.() ?? 0) + ${ms}));
  return 'salto';
})()`);

for (let i = 0; i < 16; i += 1) {
  await ev("(() => { const v = document.querySelector('video'); if (v && v.paused) v.play().catch(() => {}); return 1 })()");
  await sleep(i % 2 === 0 ? 6000 : 9000);
  const d = await estado();
  console.log(`+${i}:`, JSON.stringify(d));
  if (d.cues > 0) break;
  if (i % 3 === 2) console.log('   ', await saltar(150_000));
}
const fin = await estado();
console.log('--- VEREDICTO ---');
console.log(JSON.stringify({ cues: fin.cues, tokens: fin.tokens, placa: fin.placa, nativa: fin.nativa, barra: fin.barra }));
ws.close();
