#!/usr/bin/env node
/**
 * Fase 10 — auditoría de multimedia REAL de las notas de Anki.
 *
 * Read-only sobre AnkiConnect (no modifica notas ni medios):
 *  1. Lee las notas del mazo (por defecto `Kivara QA`) con `notesInfo`.
 *  2. Extrae las referencias multimedia de `picture`, `word audio` y
 *     `sentence audio` (`<img src="…">` y `[sound:…]`).
 *  3. Descarga cada archivo con `retrieveMediaFile` y valida que EXISTE, que
 *     NO está vacío y que su firma mágica corresponde al tipo declarado
 *     (JPEG/PNG/WebP para imagen; ID3/MP3-frame/RIFF-WAV/OggS/WebM para audio).
 *  4. Distingue imagen de escena (`kivara_*_img_*` / frame capturado) de
 *     imagen de diccionario si el nombre no lleva la marca `_img_`.
 *  5. Escribe `docs/reports/anki-media-audit.json`.
 *
 * Uso: `node scripts/audit-anki-media.mjs [--deck "Kivara QA"] [--url http://127.0.0.1:8765]`
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const args = process.argv.slice(2);
const deck = args.includes('--deck') ? args[args.indexOf('--deck') + 1] : 'Kivara QA';
const url = args.includes('--url') ? args[args.indexOf('--url') + 1] : 'http://127.0.0.1:8765';

async function invoke(action, params = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, version: 6, params }),
  });
  const envelope = await res.json();
  if (envelope.error) throw new Error(`${action}: ${envelope.error}`);
  return envelope.result;
}

function sniff(bytes) {
  if (bytes.length < 4) return 'too-short';
  const hex = Buffer.from(bytes.slice(0, 12)).toString('hex');
  if (hex.startsWith('ffd8ff')) return 'jpeg';
  if (hex.startsWith('89504e47')) return 'png';
  if (hex.startsWith('52494646') && hex.slice(16, 24) === '57454250') return 'webp';
  if (hex.startsWith('494433')) return 'mp3-id3';
  if (hex.startsWith('fffb') || hex.startsWith('fff3') || hex.startsWith('fff2')) return 'mp3-frame';
  if (hex.startsWith('4f676753')) return 'ogg';
  if (hex.startsWith('1a45dfa3')) return 'webm';
  if (hex.startsWith('52494646') && hex.slice(16, 24) === '57415645') return 'wav';
  if (hex.startsWith('664c6143')) return 'flac';
  return `unknown:${hex.slice(0, 16)}`;
}

function classify(kind, bytes) {
  const sniffed = sniff(bytes);
  const ok = kind === 'image'
    ? ['jpeg', 'png', 'webp'].includes(sniffed)
    : ['mp3-id3', 'mp3-frame', 'ogg', 'webm', 'wav', 'flac'].includes(sniffed);
  return { sniffed, ok };
}

function refsOf(fields) {
  const refs = [];
  const picture = fields.picture?.value ?? '';
  for (const match of picture.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)) {
    refs.push({ field: 'picture', kind: 'image', filename: match[1], origin: /kivara_.*_img_/i.test(match[1]) ? 'enrichment-image' : 'other' });
  }
  for (const field of ['word audio', 'sentence audio']) {
    const value = fields[field]?.value ?? '';
    for (const match of value.matchAll(/\[sound:([^\]]+)\]/g)) {
      refs.push({ field, kind: 'audio', filename: match[1], origin: field === 'word audio' ? 'word-audio' : 'sentence-audio' });
    }
  }
  return refs;
}

const notes = await invoke('findNotes', { query: `deck:"${deck}"` });
const infos = notes.length ? await invoke('notesInfo', { notes }) : [];
const rows = [];
for (const info of infos) {
  const fields = info.fields ?? {};
  const row = {
    noteId: info.noteId,
    word: fields.word?.value ?? '',
    modelName: info.modelName,
    media: [],
  };
  for (const ref of refsOf(fields)) {
    let exists = false;
    let bytes = 0;
    let sniffed = null;
    let ok = false;
    let error = null;
    try {
      const b64 = await invoke('retrieveMediaFile', { filename: ref.filename });
      if (b64) {
        const buffer = Buffer.from(b64, 'base64');
        exists = true;
        bytes = buffer.length;
        const verdict = classify(ref.kind, buffer);
        sniffed = verdict.sniffed;
        ok = buffer.length > 100 && verdict.ok;
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    row.media.push({ ...ref, exists, bytes, sniffed, ok, ...(error ? { error } : {}) });
  }
  rows.push(row);
}

const summary = {
  deck,
  notes: rows.length,
  imagesReferenced: rows.reduce((n, r) => n + r.media.filter((m) => m.kind === 'image').length, 0),
  imagesValid: rows.reduce((n, r) => n + r.media.filter((m) => m.kind === 'image' && m.ok).length, 0),
  wordAudioReferenced: rows.reduce((n, r) => n + r.media.filter((m) => m.field === 'word audio').length, 0),
  wordAudioValid: rows.reduce((n, r) => n + r.media.filter((m) => m.field === 'word audio' && m.ok).length, 0),
  sentenceAudioReferenced: rows.reduce((n, r) => n + r.media.filter((m) => m.field === 'sentence audio').length, 0),
  sentenceAudioValid: rows.reduce((n, r) => n + r.media.filter((m) => m.field === 'sentence audio' && m.ok).length, 0),
  notesWithoutImage: rows.filter((r) => !r.media.some((m) => m.kind === 'image')).map((r) => r.word),
  notesWithoutWordAudio: rows.filter((r) => !r.media.some((m) => m.field === 'word audio')).map((r) => r.word),
  notesWithoutSentenceAudio: rows.filter((r) => !r.media.some((m) => m.field === 'sentence audio')).map((r) => r.word),
};
const report = {
  generatedAt: new Date().toISOString(),
  source: 'AnkiConnect retrieveMediaFile (read-only)',
  summary,
  notes: rows,
};
const target = resolve(ROOT, 'docs/reports/anki-media-audit.json');
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(summary, null, 2));
console.log(`wrote ${target}`);
