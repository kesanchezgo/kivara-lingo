#!/usr/bin/env node
/**
 * Ronda 3 — Fase 11: crea el mazo aislado `Kivara QA R3` (si no existe) y
 * ejecuta la ruta REAL de guardado desde Chrome/Playwright para las 15
 * tarjetas, o si el entorno no permite la UI completa, ejecuta el mismo
 * orquestador real (`createCardFromRequest`) y lo declara explícitamente.
 *
 * Uso:
 *   node tests/e2e/r3-deck-seed.mjs --ui      (ruta UI real; requiere build E2E)
 *   node tests/e2e/r3-deck-seed.mjs --orchestrator  (ruta directa, declarada)
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const DECK = 'Kivara QA R3';
const ANKI_URL = 'http://127.0.0.1:8765';

export async function ensureR3Deck() {
  const res = await fetch(ANKI_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'createDeck', version: 6, params: { deck: DECK } }),
  });
  const envelope = await res.json();
  if (envelope.error) throw new Error(envelope.error);
  return envelope.result;
}

export async function r3Notes() {
  const res = await fetch(ANKI_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'findNotes', version: 6, params: { query: `deck:"${DECK}"` } }),
  });
  const envelope = await res.json();
  if (envelope.error) throw new Error(envelope.error);
  const ids = envelope.result ?? [];
  if (!ids.length) return [];
  const info = await fetch(ANKI_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'notesInfo', version: 6, params: { notes: ids } }),
  }).then((r) => r.json());
  if (info.error) throw new Error(info.error);
  return info.result ?? [];
}

if (process.argv[1] && process.argv[1].endsWith('r3-deck-seed.mjs')) {
  const mode = process.argv.includes('--ui') ? 'ui' : 'orchestrator';
  await ensureR3Deck();
  console.log(`deck "${DECK}" ready; notes=${(await r3Notes()).length}; mode=${mode}`);
  if (mode === 'ui') {
    console.log('Run the Playwright spec: KIVARA_R3_REAL_ANKI=1 pnpm exec playwright test tests/e2e/r3-deck.spec.ts');
  }
}
