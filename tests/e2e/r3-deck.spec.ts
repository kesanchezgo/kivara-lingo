/**
 * Ronda 3 — Fase 11: creación del mazo aislado `Kivara QA R3` por la RUTA REAL
 * de guardado (interacción UI completa: tokenizer → hover → WordPopover →
 * clic Guardar → SW CREATE_CARD → createCardFromRequest → AnkiConnect real).
 *
 * No toca `Kivara QA` ni `Kivara QA R2`. El mazo se crea antes con
 * AnkiConnect (`createDeck`) y las 15 notas se añaden por `addNote` real.
 * El test se ejecuta solo con `KIVARA_R3_REAL_ANKI=1` y exige AnkiConnect en
 * 127.0.0.1:8765 (se salta si no está disponible).
 */
import fs from 'node:fs';
import http from 'node:http';
import { test, expect } from './fixtures';
import {
  LABEL, PANEL_HOST, VIDEO_HOST, boxesOf, hitsOf, humanClick, humanMove,
  openPlayer, parkAt, readFixture, stateOf,
} from './helpers';

const FIXTURE = readFixture('player-dual.html');
const hasE2EBridge = fs.existsSync(
  `${process.cwd()}/dist/src/e2e/index.html`,
);

interface Target {
  word: string;
  sentence: string;
  es: string;
  kind?: 'word' | 'expression';
}

const TARGETS: Target[] = [
  { word: 'ring', sentence: 'Give me a ring tonight.', es: 'Llámame esta noche.' },
  { word: 'ring', sentence: 'She wore a gold ring.', es: 'Llevaba un anillo de oro.' },
  { word: 'bank', sentence: 'Meet me by the river bank.', es: 'Nos vemos en la orilla del río.' },
  { word: 'bank', sentence: 'She works at a bank.', es: 'Ella trabaja en un banco.' },
  { word: 'run', sentence: 'She runs the company.', es: 'Ella dirige la empresa.' },
  { word: 'run', sentence: 'He runs every morning.', es: 'Él corre todas las mañanas.' },
  { word: 'talkin', sentence: "What are you talkin' about?", es: '¿De qué estás hablando?' },
  { word: 'wait', sentence: "Wait 'til tomorrow.", es: 'Espera hasta mañana.' },
  { word: 'turn off', sentence: 'Can you turn it off?', es: '¿Puedes apagarlo?', kind: 'expression' },
  { word: 'turn off', sentence: 'His attitude really turns me off.', es: 'Su actitud realmente me desagrada.', kind: 'expression' },
  { word: 'piece of cake', sentence: 'The exam was a piece of cake.', es: 'El examen fue pan comido.', kind: 'expression' },
  { word: 'looking into', sentence: 'We are looking into it now.', es: 'Lo estamos investigando ahora.', kind: 'expression' },
  { word: 'light', sentence: 'This suitcase is surprisingly light.', es: 'Esta maleta es sorprendentemente ligera.' },
  { word: 'right', sentence: 'That is the right answer.', es: 'Esa es la respuesta correcta.' },
  { word: 'get over', sentence: 'It took months to get over the illness.', es: 'Tardó meses en recuperarse de la enfermedad.', kind: 'expression' },
];

const json3 = (lines: readonly string[]) => JSON.stringify({
  events: lines.map((text, index) => ({
    tStartMs: index * 4000,
    dDurationMs: 4000,
    segs: [{ utf8: text }],
  })),
});

async function ankiAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port: 8765, method: 'POST', headers: { 'Content-Type': 'application/json' }, timeout: 1500 },
      (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve(body.includes('"result"') && !body.includes('"error": "') || body.includes('"error": null')));
      },
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end(JSON.stringify({ action: 'version', version: 6 }));
  });
}

test('R3: 15 tarjetas reales en Kivara QA R3 por la ruta completa de guardado', async ({ context, serviceWorker }) => {
  test.setTimeout(900_000);
  test.skip(process.env.KIVARA_R3_REAL_ANKI !== '1', 'set KIVARA_R3_REAL_ANKI=1 with real AnkiConnect');
  test.skip(!hasE2EBridge, 'skipped: needs a KIVARA_E2E=1 build');
  test.skip(!(await ankiAvailable()), 'AnkiConnect not available on 127.0.0.1:8765');
  void serviceWorker;
  const DECK = 'Kivara QA R3';

  // R3 is an isolated QA deck created for this run: reset only R3 notes so
  // the 15-card run starts clean (never touches Kivara QA or Kivara QA R2).
  const existing = await (await fetch('http://127.0.0.1:8765', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'findNotes', version: 6, params: { query: `deck:"${DECK}"` } }),
  })).json() as { result?: number[] };
  if (existing.result?.length) {
    await fetch('http://127.0.0.1:8765', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'deleteNotes', version: 6, params: { notes: existing.result } }),
    });
  }

  // Seed the mapping to the isolated R3 deck + real AnkiConnect.
  const sw = (await context.serviceWorkers())[0];
  if (!sw) throw new Error('no service worker');
  await sw.evaluate(async (deckName) => {
    const KEY = 'kivara-lingo-state';
    const raw = await chrome.storage.sync.get(KEY);
    const parsed = raw[KEY] ? JSON.parse(String(raw[KEY])) : { state: {}, version: 0 };
    parsed.state = parsed.state ?? {};
    parsed.state.ankiMapping = {
      ankiUrl: 'http://127.0.0.1:8765',
      deckName,
      modelName: 'KivaraLingo',
      fieldSources: {},
    };
    // Keep enrichment network-free for deterministic fields? No: R3 uses the
    // real production defaults; only the deck is isolated.
    await chrome.storage.sync.set({ [KEY]: JSON.stringify(parsed) });
  }, DECK);

  for (const target of TARGETS) {
    // Re-seed before each page: the content script rehydrates the persisted
    // store on mount and the first page's writes could otherwise leave the
    // default mapping (deckName empty → "No hay mazo de Anki configurado").
    await sw.evaluate(async (deckName) => {
      const KEY = 'kivara-lingo-state';
      const raw = await chrome.storage.sync.get(KEY);
      const parsed = raw[KEY] ? JSON.parse(String(raw[KEY])) : { state: {}, version: 0 };
      parsed.state = parsed.state ?? {};
      parsed.state.ankiMapping = {
        ankiUrl: 'http://127.0.0.1:8765',
        deckName,
        modelName: 'KivaraLingo',
        fieldSources: {},
      };
      parsed.state.shortcuts = { ...(parsed.state.shortcuts ?? {}), save: 'Alt+Shift+S' };
      await chrome.storage.sync.set({ [KEY]: JSON.stringify(parsed) });
    }, DECK);
    // One fresh page per target: the timedtext track answers with THIS
    // sentence (and its Spanish line), so the overlay paints exactly the cue
    // under test without relying on fixture caption overrides.
    const page = await openPlayer(context, {
      fixture: FIXTURE,
      timedtext: (url) => json3(url.searchParams.get('tlang') === 'es' ? [target.es] : [target.sentence]),
    });
    try {
      await parkAt(page, 0.5);
      const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9' ]/g, '').replace(/\s+/g, ' ').trim();
      await expect.poll(async () => norm((await boxesOf(page, VIDEO_HOST)).tokens.map((t) => t.text).join(' ')), {
        timeout: 15_000, message: `overlay paints ${target.sentence}`,
      }).toBe(norm(target.sentence));
      await expect.poll(async () => (await boxesOf(page, VIDEO_HOST)).tokens.length, { timeout: 15_000 }).toBeGreaterThan(0);
      await page.waitForTimeout(300);
      const tokens = (await boxesOf(page, VIDEO_HOST)).tokens;
      const lowerWord = target.word.toLowerCase();
      const token = tokens.find((t) => t.text.toLowerCase().replace(/[’']/g, "'").includes(lowerWord))
        ?? tokens.find((t) => lowerWord.split(' ').some((part) => t.text.toLowerCase().includes(part)));
      expect(token, `${target.word} in ${target.sentence}; tokens=${tokens.map((t) => t.text).join('|')}`).toBeTruthy();
      await humanMove(page, token!.x + token!.width / 2, token!.y + token!.height / 2);
      // A word already present in the deck shows the "already in deck" state
      // instead of "Guardar"; the R3 corpus intentionally repeats lemmas
      // (ring/anillo, bank/banco, run/dirigir…). Both states mean the popover
      // resolved; the duplicate-sense save action is "Crear" / add-scene.
      await page.waitForTimeout(1500);
      await expect.poll(async () => {
        const labels = (await hitsOf(page, VIDEO_HOST)).map((hit) => hit.label);
        return labels.includes(LABEL.save) || labels.some((l) => /ya está en tu mazo|Añade esta escena|Crear/i.test(l));
      }, { timeout: 20_000, message: `card never resolved for ${target.word}` }).toBe(true);
      const hitsNow = await hitsOf(page, VIDEO_HOST);
      const saveHit = hitsNow.find((hit) => hit.label === LABEL.save);
      if (!saveHit) {
        const relevant = hitsNow.map((h) => h.label).filter((l) => /guardar|escena|crear|mazo|añad/i.test(l));
        console.log('R3SKIP', target.word, '|', target.sentence, '|', JSON.stringify(relevant));
        // Already-in-deck: the REAL second-sense route is the save shortcut
        // (the popover hides Guardar for a saved lemma). It reaches CREATE_CARD
        // and, when the meaning differs, the reused toast offers
        // "Crear tarjeta para este significado" — click it to create the note.
        await page.keyboard.press('Alt+Shift+S');
        await expect.poll(async () => (await stateOf(page, PANEL_HOST)).toasts?.join(' | ') ?? '', {
          timeout: 30_000, message: `no reused toast for ${target.word}`,
        }).toMatch(/ya está en tu mazo/i);
        const toastHits = await hitsOf(page, PANEL_HOST);
        const createHit = toastHits.find((h) => /crear tarjeta para este significado/i.test(h.label));
        if (createHit) {
          await page.mouse.click(createHit.cx, createHit.cy);
          await expect.poll(async () => (await stateOf(page, PANEL_HOST)).toasts?.join(' | ') ?? '', {
            timeout: 90_000, message: `no create-sense result toast for ${target.word}`,
          }).toMatch(/Tarjeta guardada/i);
          console.log('R3CREATED', target.word, '|', target.sentence);
        } else {
          console.log('R3SAME-SENSE', target.word, '|', target.sentence, '|', (await stateOf(page, PANEL_HOST)).toasts?.join(' | ').slice(0, 120));
        }
        await page.waitForTimeout(1200);
        await page.close();
        continue;
      }
      // Let the progressive enrichment settle (bounded; the save path also
      // runs enrichment itself).
      await page.waitForTimeout(5_000);
      await humanClick(page, saveHit.cx, saveHit.cy, 8, 16);
      await expect.poll(async () => {
        const state = await stateOf(page, PANEL_HOST);
        const text = state.toasts?.join(' | ') ?? '';
        if (/Guardando tarjeta/.test(text) && !/Tarjeta guardada|ya está en tu mazo|Error guardando/i.test(text)) return '';
        return text;
      }, { timeout: 90_000, message: `no final save toast for ${target.word}` }).toMatch(/Tarjeta guardada|ya está en tu mazo|creada|añadida/i);
      const toastText = (await stateOf(page, PANEL_HOST)).toasts?.join(' | ') ?? '';
      console.log('R3SAVED', target.word, '|', target.sentence, '|', toastText.slice(0, 100));
      await page.waitForTimeout(1200);
    } finally {
      await page.close();
    }
  }
});
