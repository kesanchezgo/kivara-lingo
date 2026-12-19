/**
 * Fase 11 — gesto REAL de guardado desde la interfaz para una expresión
 * phrasal en gerundio ("looking into"), no una llamada directa al orquestador.
 *
 * Recorrido: subtítulo real en el fixture → tokenizer (MWE "looking into" →
 * "look into") → hover sobre la expresión → WordPopover resuelto → clic real en
 * «Guardar» (humanMove + clic) → SW CREATE_CARD → fake AnkiConnect local que
 * responde las acciones reales → nota almacenada con `addNote`. Se comprueba
 * que la nota creada lleva la expresión, la oración y el gloss de «look into»
 * (investigar), no el de «look» (mirar).
 */
import fs from 'node:fs';
import http from 'node:http';
import type { Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from './fixtures';
import {
  LABEL, PANEL_HOST, VIDEO_HOST, boxesOf, hitsOf, humanClick, humanMove,
  openPlayer, parkAt, readFixture, stateOf, waitForLine,
} from './helpers';

const FIXTURE = readFixture('player-dual.html');
const hasE2EBridge = fs.existsSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../dist/src/e2e/index.html'));

const EN = ['We are looking into it now.'];
const ES = ['Lo estamos investigando ahora.'];

const json3 = (lines: readonly string[]) => JSON.stringify({
  events: lines.map((text, index) => ({
    tStartMs: index * 4000,
    dDurationMs: 4000,
    segs: [{ utf8: text }],
  })),
});

interface AnkiLog {
  actions: string[];
  addedNotes: Array<{ fields: Record<string, string>; tags?: string[] }>;
}

function startFakeAnki(port: number, log: AnkiLog): Promise<Server> {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      let action = '';
      let params: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(body) as { action?: string; params?: Record<string, unknown> };
        action = parsed.action ?? '';
        params = parsed.params ?? {};
      } catch { /* ignore */ }
      log.actions.push(action);
      let result: unknown = null;
      if (action === 'version') result = 6;
      else if (action === 'deckNames') result = ['Default', 'Kivara QA'];
      else if (action === 'modelNames') result = ['KivaraLingo'];
      else if (action === 'modelFieldNames') {
        result = [
          'word', 'phonetic', 'sentence', 'cloze', 'translation', 'bilingual',
          'monolingual', 'picture', 'sentence audio', 'word audio', 'source',
          'frequency', 'synonyms', 'antonyms', 'collocations', 'examples',
          'etymology', 'mnemonic',
        ];
      } else if (action === 'modelTemplates') {
        result = { 'Card 1': { Front: '{{word}}', Back: '{{FrontSide}}<hr>{{bilingual}}' } };
      } else if (action === 'modelStyling') result = { css: '.card { text-align: center; }' };
      else if (action === 'findNotes' || action === 'findCards') result = [];
      else if (action === 'canAddNotes') result = [true];
      else if (action === 'addNote') {
        const note = (params.note as { fields?: Record<string, string>; tags?: string[] }) ?? {};
        log.addedNotes.push({ fields: note.fields ?? {}, tags: note.tags });
        result = Date.now();
      } else if (action === 'createDeck') result = 1;
      else if (action === 'addTags' || action === 'storeMediaFile' || action === 'updateNoteFields') result = null;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end(JSON.stringify({ result, error: null }));
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

async function seedAnki(context: import('@playwright/test').BrowserContext, port: number) {
  const sw = (await context.serviceWorkers())[0];
  if (!sw) return;
  await sw.evaluate(async (p) => {
    const KEY = 'kivara-lingo-state';
    const raw = await chrome.storage.sync.get(KEY);
    const parsed = raw[KEY] ? JSON.parse(String(raw[KEY])) : { state: {}, version: 0 };
    parsed.state = parsed.state ?? {};
    parsed.state.ankiMapping = {
      ankiUrl: `http://127.0.0.1:${p}`,
      deckName: 'Kivara QA',
      modelName: 'KivaraLingo',
      fieldSources: {},
    };
    await chrome.storage.sync.set({ [KEY]: JSON.stringify(parsed) });
  }, port);
}

test('saving "looking into" from the real UI stores the phrasal note in Anki', async ({ context, serviceWorker }) => {
  test.setTimeout(180_000);
  test.skip(!hasE2EBridge, 'skipped: needs a KIVARA_E2E=1 build');
  void serviceWorker;
  const log: AnkiLog = { actions: [], addedNotes: [] };
  const PORT = 18769;
  const server = await startFakeAnki(PORT, log);
  try {
    await seedAnki(context, PORT);
    const page = await openPlayer(context, {
      fixture: FIXTURE,
      timedtext: (url) => json3(url.searchParams.get('tlang') === 'es' ? ES : EN),
    });
    try {
      await parkAt(page, 0);
      await waitForLine(page, 'We are looking into it now');
      // The tokenizer must recognise the multi-word expression as ONE token
      // (or the verb token linked to "look into"); either way the box map
      // exposes it.
      await expect.poll(async () => (await boxesOf(page, VIDEO_HOST)).tokens.length, { timeout: 10_000 })
        .toBeGreaterThan(0);
      await page.waitForTimeout(400);
      const tokens = (await boxesOf(page, VIDEO_HOST)).tokens;
      const target = tokens.find((t) => /looking into/i.test(t.text))
        ?? tokens.find((t) => /looking/i.test(t.text))
        ?? tokens.find((t) => /into/i.test(t.text));
      expect(target, `tokens: ${tokens.map((t) => t.text).join(' · ')}`).toBeTruthy();
      await humanMove(page, target!.x + target!.width / 2, target!.y + target!.height / 2);
      await expect.poll(async () => (await hitsOf(page, VIDEO_HOST)).some((hit) => hit.label === LABEL.save), {
        timeout: 15_000, message: 'the word card opened with its save action',
      }).toBe(true);
      // Wait for the progressive enrichment to settle before clicking.
      await page.waitForTimeout(2_500);
      const save = (await hitsOf(page, VIDEO_HOST)).find((hit) => hit.label === LABEL.save)!;
      await humanClick(page, save.cx, save.cy, 8, 16);

      await expect.poll(() => log.addedNotes.length, {
        timeout: 30_000,
        message: `no addNote reached Anki; actions: ${log.actions.join(',')} | toast: ${JSON.stringify((await stateOf(page, PANEL_HOST)).toasts ?? [])}`,
      }).toBeGreaterThan(0);
      const note = log.addedNotes[0]!;
      const fields = note.fields;
      expect(fields.word?.toLowerCase()).toMatch(/look/);
      expect(fields.sentence).toContain('looking into');
      const meaning = `${fields.bilingual ?? ''} ${fields.translation ?? ''}`.toLowerCase();
      expect(meaning).toMatch(/investig|indag/);
      expect(meaning).not.toMatch(/\bmirar\b/);
    } finally {
      await page.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
