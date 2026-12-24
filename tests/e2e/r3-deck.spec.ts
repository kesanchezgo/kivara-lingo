/**
 * R4A Bloque 0 — prueba E2E real de Anki REESCRITA sin borrado destructivo.
 *
 * Cambios respecto a R3:
 *  - Nunca borra notas por nombre de mazo. Cada corrida usa un runId y un mazo
 *    únicos `KivaraQA-<runId>`; si el mazo ya tuviera notas, aborta.
 *  - Registra EXCLUSIVAMENTE los noteIds creados por esta corrida (diff de
 *    findNotes antes/después de cada guardado) en un manifiesto fuera de Anki.
 *  - No limpia automáticamente al terminar: los artefactos QA quedan; la
 *    limpieza opcional es `tests/e2e/anki-qa-cleanup.ts` (preview por defecto).
 *  - Verifica cada tarjeta con notesInfo (palabra, oración, cloze, glosa,
 *    definición, etiqueta de sentido), no solo el toast.
 *  - Una reutilización/`same-sense` sin creación nueva es un FALLO, nunca PASS.
 *
 * Opt-in: KIVARA_R3_REAL_ANKI=1 (nombre histórico) + build KIVARA_E2E=1 +
 * AnkiConnect en 127.0.0.1:8765. No se ejecutó contra la colección real en
 * esta ronda sin autorización explícita.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test, expect } from './fixtures';
import {
  LABEL, PANEL_HOST, VIDEO_HOST, boxesOf, hitsOf, humanClick, humanMove,
  openPlayer, parkAt, readFixture, stateOf,
} from './helpers';
import {
  createQaRunManifest, deckNameForRun, diffCreatedNoteIds, fetchDeckNoteIds,
  makeRunId, type AnkiTransport, type QaRunManifest,
} from '../helpers/anki-qa-safety';

const FIXTURE = readFixture('player-dual.html');
const hasE2EBridge = fs.existsSync(`${process.cwd()}/dist/src/e2e/index.html`);
const ANKI_URL = process.env.KIVARA_ANKI_URL || 'http://127.0.0.1:8765';

interface Target {
  /** Cómo se localiza el token en la UI. */
  word: string;
  sentence: string;
  es: string;
  kind?: 'word' | 'expression';
  /** 1-based occurrence among matching token texts (for repeated surfaces). */
  nth?: number;
  /** Campo `word` esperado en la nota (unidad léxica canónica). */
  expectedWord: string;
  /** Glosa principal esperada (subcadena en bilingual). */
  meaning: string;
  /** Definición esperada (regex sobre monolingual). */
  definition: RegExp;
  /** Subcadena esperada del campo cloze (HTML tal como lo guarda AnkiConnect). */
  cloze: string;
  /** Etiqueta de sentido exacta (`kivara::sense::<x>`). */
  senseTag: string;
  /** Variantes válidas de la etiqueta (p. ej. género correcto/correcta). */
  senseTagAny?: string[];
  /** Este sentido ya fue creado antes en el mazo (dedup por sentido): se espera forcedMatch. */
  expectReuse?: boolean;
}

const TARGETS: Target[] = [
  { word: 'ring', sentence: 'Give me a ring tonight.', es: 'Llámame esta noche.', expectedWord: 'ring', meaning: 'llamada', definition: /phone call/i, cloze: 'Give me a <b>ring</b> tonight.', senseTag: 'llamada' },
  { word: 'ring', sentence: 'She wore a gold ring.', es: 'Llevaba un anillo de oro.', expectedWord: 'ring', meaning: 'anillo', definition: /circlet|jewel|ring|band/i, cloze: 'She wore a gold <b>ring</b>.', senseTag: 'anillo' },
  { word: 'bank', sentence: 'Meet me by the river bank.', es: 'Nos vemos en la orilla del río.', expectedWord: 'bank', meaning: 'orilla', definition: /river|lake|land alongside/i, cloze: 'Meet me by the river <b>bank</b>.', senseTag: 'orilla' },
  { word: 'bank', sentence: 'She works at a bank.', es: 'Ella trabaja en un banco.', expectedWord: 'bank', meaning: 'banco', definition: /financial institution|bank/i, cloze: 'She works at a <b>bank</b>.', senseTag: 'banco' },
  { word: 'runs', nth: 1, sentence: 'He runs a company and runs every morning.', es: 'Él dirige una empresa y corre todas las mañanas.', expectedWord: 'run', meaning: 'dirigir', definition: /manage|operate|control|direct|run/i, cloze: 'He <b>runs</b> a company and runs every morning.', senseTag: 'dirigir' },
  { word: 'runs', nth: 2, sentence: 'He runs a company and runs every morning.', es: 'Él dirige una empresa y corre todas las mañanas.', expectedWord: 'run', meaning: 'correr', definition: /move quickly|on foot|fast pace|travel|run/i, cloze: 'He runs a company and <b>runs</b> every morning.', senseTag: 'correr' },
  { word: 'run', sentence: 'She runs the company.', es: 'Ella dirige la empresa.', expectedWord: 'run', meaning: 'dirigir', definition: /manage|control|direct/i, cloze: 'She <b>runs</b> the company.', senseTag: 'dirigir', expectReuse: true },
  { word: 'run', sentence: 'He runs every morning.', es: 'Él corre todas las mañanas.', expectedWord: 'run', meaning: 'correr', definition: /move quickly|on foot|fast pace|travel|run/i, cloze: 'He <b>runs</b> every morning.', senseTag: 'correr', expectReuse: true },
  { word: 'talkin', sentence: "What are you talkin' about?", es: '¿De qué estás hablando?', expectedWord: 'talk', meaning: 'hablar', definition: /speak|conversation|talk/i, cloze: 'What are you <b>talkin&#39;</b> about?', senseTag: 'hablar' },
  { word: 'wait', sentence: "Wait 'til tomorrow.", es: 'Espera hasta mañana.', expectedWord: 'wait', meaning: 'esperar', definition: /delay|wait/i, cloze: '<b>Wait</b> &#39;til tomorrow.', senseTag: 'esperar' },
  { word: 'turn off', sentence: 'Can you turn it off?', es: '¿Puedes apagarlo?', kind: 'expression', expectedWord: 'turn off', meaning: 'apagar', definition: /switch off|turn off|device/i, cloze: 'Can you <b>turn</b> it <b>off</b>?', senseTag: 'apagar' },
  { word: 'turn off', sentence: 'His attitude really turns me off.', es: 'Su actitud realmente me desagrada.', kind: 'expression', expectedWord: 'turn off', meaning: 'desagradar', definition: /repel|disgust|annoy/i, cloze: 'His attitude really <b>turns</b> me <b>off</b>.', senseTag: 'desagradar' },
  { word: 'piece of cake', sentence: 'The exam was a piece of cake.', es: 'El examen fue pan comido.', kind: 'expression', expectedWord: 'piece of cake', meaning: 'pan comido', definition: /easy/i, cloze: 'The exam was a <b>piece of cake</b>.', senseTag: 'pan-comido' },
  { word: 'looking into', sentence: 'We are looking into it now.', es: 'Lo estamos investigando ahora.', kind: 'expression', expectedWord: 'look into', meaning: 'investigar', definition: /investigat/i, cloze: 'We are <b>looking into</b> it now.', senseTag: 'investigar' },
  { word: 'light', sentence: 'This suitcase is surprisingly light.', es: 'Esta maleta es sorprendentemente ligera.', expectedWord: 'light', meaning: 'ligero', definition: /not heavy|light|weigh/i, cloze: 'This suitcase is surprisingly <b>light</b>.', senseTag: 'ligero' },
  { word: 'right', sentence: 'That is the right answer.', es: 'Esa es la respuesta correcta.', expectedWord: 'right', meaning: 'correct', definition: /correct|true|right/i, cloze: 'That is the <b>right</b> answer.', senseTag: 'correcta', senseTagAny: ['correcta', 'correcto'] },
  { word: 'get over', sentence: 'It took months to get over the illness.', es: 'Tardó meses en recuperarse de la enfermedad.', kind: 'expression', expectedWord: 'get over', meaning: 'superar', definition: /recover|overcome|get over/i, cloze: 'It took months to <b>get over</b> the illness.', senseTag: 'superar' },
  // R4A.1 Bloque F: 2ª ocurrencia real y dos sentidos del mismo lema en la MISMA oración.
  // R4A.1 Bloque F: contracción negativa (polaridad conservada, nunca "deberá").
  { word: "shouldn't", sentence: "You shouldn't worry about it.", es: 'No deberías preocuparte por eso.', expectedWord: "shouldn't", meaning: 'no deber', definition: /should|ought|deber/i, cloze: "You <b>shouldn&#39;t</b> worry about it.", senseTag: 'no-debería', senseTagAny: ['no-debería', 'no-deberías'] },
];

const json3 = (lines: readonly string[]) => JSON.stringify({
  events: lines.map((text, index) => ({
    tStartMs: index * 4000,
    dDurationMs: 4000,
    segs: [{ utf8: text }],
  })),
});

function ankiTransport(): AnkiTransport {
  const u = new URL(ANKI_URL);
  return {
    request(action, params) {
      return new Promise((resolve, reject) => {
        const body = JSON.stringify({ action, version: 6, params });
        const req = http.request({
          hostname: u.hostname,
          port: Number(u.port || 80),
          path: u.pathname || '/',
          method: 'POST',
          agent: false,
          headers: { 'Content-Type': 'application/json' },
          timeout: 15_000,
        }, (res) => {
          let text = '';
          res.on('data', (c) => { text += c; });
          res.on('end', () => {
            try {
              const env = JSON.parse(text) as { result?: unknown; error?: unknown };
              if (env.error) reject(new Error(String(env.error)));
              else resolve(env.result);
            } catch (err) {
              reject(new Error(`AnkiConnect inválido: ${err instanceof Error ? err.message : String(err)}`));
            }
          });
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(new Error('timeout AnkiConnect')); });
        req.end(body);
      });
    },
  };
}

async function ankiAvailable(): Promise<boolean> {
  try {
    const tr = ankiTransport();
    return Number(await tr.request('version', {})) > 0;
  } catch {
    return false;
  }
}

function persistManifest(manifest: QaRunManifest): string {
  const dir = process.env.KIVARA_QA_MANIFEST_DIR
    || path.resolve(process.cwd(), 'test-results', 'anki-qa-runs');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${manifest.runId}.json`);
  fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return out;
}

/** Guard estático: el spec nunca debe contener una llamada destructiva. */
function assertNoDeleteInSpec(): void {
  const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
  // Build the forbidden names from pieces so this guard never matches its own
  // source/comments/message. Only real invocations/literals in code count.
  const forbidden = ['delete' + 'Notes', 'delete' + 'Decks'];
  const re = new RegExp(`\\b(?:${forbidden.join('|')})\\b`);
  const codeLines = source.split(/\r?\n/).filter((line) => {
    const trimmed = line.trim();
    return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*');
  });
  if (re.test(codeLines.join('\n'))) {
    throw new Error('r3-deck.spec.ts no puede ejecutar borrado destructivo');
  }
}

function changedTargetsGuard(reused: string[], targets: Target[]): boolean {
  const expected = targets.filter((t) => t.expectReuse).map((t) => `${t.word}#${t.nth ?? 1}`);
  return reused.length === expected.length && expected.every((e) => reused.includes(e));
}

test('R4A.1: 18 tarjetas reales en mazo QA único, sin borrado y verificadas por notesInfo', async ({ context, serviceWorker }) => {
  test.setTimeout(900_000);
  test.skip(process.env.KIVARA_R3_REAL_ANKI !== '1', 'set KIVARA_R3_REAL_ANKI=1 with real AnkiConnect');
  test.skip(!hasE2EBridge, 'skipped: needs a KIVARA_E2E=1 build');
  test.skip(!(await ankiAvailable()), 'AnkiConnect not available on 127.0.0.1:8765');
  void serviceWorker;

  const runId = makeRunId();
  const DECK = deckNameForRun(runId);
  const transport = ankiTransport();
  assertNoDeleteInSpec();
  await transport.request('createDeck', { deck: DECK });
  const initial = await fetchDeckNoteIds(transport, DECK);
  expect(initial, `el mazo único ${DECK} debe nacer vacío; nunca se borra nada`).toEqual([]);
  const created: number[] = [];
  const reusedExpected: string[] = [];
  const writeManifest = () => persistManifest(createQaRunManifest(runId, created));

  const sw = (await context.serviceWorkers())[0];
  if (!sw) throw new Error('no service worker');
  const seedMapping = async (deckName: string) => {
    await sw.evaluate(async ({ name, ankiUrl }: { name: string; ankiUrl: string }) => {
      const KEY = 'kivara-lingo-state';
      const raw = await chrome.storage.sync.get(KEY);
      const parsed = raw[KEY] ? JSON.parse(String(raw[KEY])) : { state: {}, version: 0 };
      parsed.state = parsed.state ?? {};
      parsed.state.ankiMapping = {
        ankiUrl,
        deckName: name,
        modelName: 'KivaraLingo',
        fieldSources: {},
      };
      parsed.state.shortcuts = { ...(parsed.state.shortcuts ?? {}), save: 'Alt+Shift+S' };
      await chrome.storage.sync.set({ [KEY]: JSON.stringify(parsed) });
    }, { name: deckName, ankiUrl: ANKI_URL });
  };
  await seedMapping(DECK);

  for (const target of TARGETS) {
    await seedMapping(DECK);
    const before = await fetchDeckNoteIds(transport, DECK);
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
      const exactMatches = tokens.filter((t) => (
        t.text.toLowerCase().replace(/[’']/g, "'").includes(lowerWord)
      ));
      const fallbackMatches = tokens.filter((t) => (
        lowerWord.split(' ').some((part) => t.text.toLowerCase().includes(part))
      ));
      const pool = exactMatches.length > 0 ? exactMatches : fallbackMatches;
      const token = pool[(target.nth ?? 1) - 1] ?? pool[0];
      expect(token, `${target.word}#${target.nth ?? 1} in ${target.sentence}`).toBeTruthy();
      await humanMove(page, token!.x + token!.width / 2, token!.y + token!.height / 2);
      await page.waitForTimeout(1500);
      await expect.poll(async () => {
        const labels = (await hitsOf(page, VIDEO_HOST)).map((hit) => hit.label);
        return labels.includes(LABEL.save) || labels.some((l) => /ya está en tu mazo|Añade esta escena|Crear/i.test(l));
      }, { timeout: 20_000, message: `card never resolved for ${target.word}` }).toBe(true);
      const hitsNow = await hitsOf(page, VIDEO_HOST);
      // R4A.1 Bloque E/F: si el lema ya está en Anki, el popover ofrece la ruta
      // explícita «Guardar otra acepción» (forceNewSense). Se prioriza esa
      // ruta sobre el «Guardar» normal para crear una tarjeta de sentido nuevo.
      const saveOtherHit = hitsNow.find((h) => /Guardar otra acepción/i.test(h.label));
      const saveHit = saveOtherHit ?? hitsNow.find((hit) => hit.label === LABEL.save) ?? hitsNow.find((h) => /Guardar/i.test(h.label));
      if (!saveHit) {
        // Segunda acepción del mismo lema: ruta real de guardado + "Crear
        // tarjeta para este significado". Debe CREAR una nota nueva; una
        // reutilización/same-sense se considera fallo, no PASS silencioso.
        await page.keyboard.press('Alt+Shift+S');
        await expect.poll(async () => (await stateOf(page, PANEL_HOST)).toasts?.join(' | ') ?? '', {
          timeout: 30_000, message: `no reused toast for ${target.word}`,
        }).toMatch(/ya está en tu mazo/i);
        const toastHits = await hitsOf(page, PANEL_HOST);
        const createHit = toastHits.find((h) => /crear tarjeta para este significado/i.test(h.label));
        expect(createHit, `se esperaba crear una acepción nueva para ${target.word} (${target.sentence})`).toBeTruthy();
        await page.mouse.click(createHit!.cx, createHit!.cy);
        await expect.poll(async () => (await stateOf(page, PANEL_HOST)).toasts?.join(' | ') ?? '', {
          timeout: 90_000, message: `no create-sense result for ${target.word}`,
        }).toMatch(/Tarjeta guardada/i);
      } else {
        await page.waitForTimeout(5_000);
        await humanClick(page, saveHit.cx, saveHit.cy, 8, 16);
        await expect.poll(async () => {
          const state = await stateOf(page, PANEL_HOST);
          const text = state.toasts?.join(' | ') ?? '';
          if (/Guardando tarjeta/.test(text) && !/Tarjeta guardada|ya está en tu mazo|Error guardando/i.test(text)) return '';
          return text;
        }, { timeout: 90_000, message: `no final save toast for ${target.word}` })
          .toMatch(/Tarjeta guardada|ya está en tu mazo|Ya tienes «/i);
        const afterToast = (await stateOf(page, PANEL_HOST)).toasts?.join(' | ') ?? '';
        if (target.expectReuse) {
          // Dedup por sentido: el lema+sentido ya existe en el mazo; la UI
          // debe informar el match forzado sin crear una nota duplicada.
          expect(afterToast, `${target.word}: aviso forcedMatch`).toMatch(/Ya tienes «/i);
          expect(afterToast, `${target.word}: glosa existente`).toMatch(new RegExp(target.meaning, 'i'));
          const afterReuse = await fetchDeckNoteIds(transport, DECK);
          expect(afterReuse, `${target.word}: la reutilización por sentido no crea nota`).toEqual(before);
          reusedExpected.push(`${target.word}#${target.nth ?? 1}`);
          console.log('R4AREUSED', runId, target.word, '|', target.sentence, '|', target.meaning);
          await page.waitForTimeout(300);
          continue;
        }
        if (!/Tarjeta guardada/i.test(afterToast)) {
          // Reuse notice: the real path to create the new sense is its
          // explicit «Crear tarjeta para este significado» action.
          const createHit = (await hitsOf(page, PANEL_HOST))
            .find((h) => /crear tarjeta para este significado/i.test(h.label));
          expect(createHit, `se esperaba acción de crear nueva acepción para ${target.word} (${target.sentence})`).toBeTruthy();
          await page.mouse.click(createHit!.cx, createHit!.cy);
          await expect.poll(async () => {
            const state = await stateOf(page, PANEL_HOST);
            const text = state.toasts?.join(' | ') ?? '';
            if (/Guardando tarjeta/.test(text) && !/Tarjeta guardada|Error guardando/i.test(text)) return '';
            return text;
          }, { timeout: 90_000, message: `no final create-sense toast for ${target.word}` }).toMatch(/Tarjeta guardada/i);
        }
      }

      // Verificación real en Anki: exactamente una nota nueva de ESTA corrida.
      const after = await fetchDeckNoteIds(transport, DECK);
      const newIds = diffCreatedNoteIds(before, after);
      expect(newIds, `debía crearse exactamente 1 nota nueva para ${target.word} / ${target.sentence}; antes=${before.length} después=${after.length}`).toHaveLength(1);
      const noteId = newIds[0]!;
      // Persist ownership IMMEDIATELY after verifying exactly one new note,
      // before any field/tag assertion can fail.
      created.push(noteId);
      writeManifest();
      const infos = await transport.request('notesInfo', { notes: [noteId] }) as any[];
      const info = infos?.[0];
      expect(info, `notesInfo vacío para ${noteId}`).toBeTruthy();
      const f = info.fields ?? {};
      const field = (name: string) => String(f[name]?.value ?? '');
      expect(field('word')).toBe(target.expectedWord.replace(/'/g, '&#39;'));
      expect(field('sentence')).toBe(target.sentence.replace(/'/g, '&#39;'));
      expect(field('cloze')).toBe(target.cloze);
      expect(field('bilingual')).toMatch(new RegExp(target.meaning, 'i'));
      expect(field('monolingual')).toMatch(target.definition);
      expect(field('monolingual').trim().length).toBeGreaterThan(0);
      if (target.senseTagAny) {
        expect(target.senseTagAny.some((tag) => info.tags.includes(`kivara::sense::${tag}`)),
          `sense tag esperada una de ${target.senseTagAny.join('/')}`).toBe(true);
      } else {
        expect(info.tags).toContain(`kivara::sense::${target.senseTag}`);
      }
      console.log('R4ACREATED', runId, noteId, target.expectedWord, '|', target.sentence);
      await page.waitForTimeout(500);
    } finally {
      await page.close();
    }
  }
  const expectedNew = TARGETS.filter((t) => !t.expectReuse).length;
  expect(changedTargetsGuard(reusedExpected, TARGETS)).toBe(true);
  expect(created).toHaveLength(expectedNew);
  expect(created.length + reusedExpected.length).toBe(TARGETS.length);
  writeManifest();
  const finalNotes = await fetchDeckNoteIds(transport, DECK);
  expect(finalNotes.length, 'las notas preexistentes/artefactos no se borran').toBe(created.length);
});
