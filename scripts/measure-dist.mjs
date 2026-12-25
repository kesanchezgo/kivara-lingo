// Throwaway measurement helper: replicates tests/unit/dist-artifacts.test.ts
// closure logic against the CURRENT dist/ (no build).
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const DIST = path.join(process.cwd(), 'dist');
const CONTENT_SCRIPT_BASELINE_BYTES = 1_280_500;
const SERVICE_WORKER_BASELINE_BYTES = 420_000;
const CONTENT_SCRIPT_GROWTH_BUDGET_BYTES = 250 * 1024;
const SERVICE_WORKER_GROWTH_BUDGET_BYTES = 52 * 1024;
const DICTIONARY_CHUNK_MIN_BYTES = 1024 * 1024;

const relBytes = (rel) => statSync(path.join(DIST, rel)).size;
const relText = (rel) => readFileSync(path.join(DIST, rel), 'utf8');

function loaderTarget(loaderRel) {
  const text = relText(loaderRel);
  const raw =
    text.match(/chrome\.runtime\.getURL\("([^"]+)"\)/)?.[1] ??
    text.match(/import\s+'([^']+)'/)?.[1];
  if (!raw) throw new Error(`${loaderRel}: no chunk target found`);
  const clean = raw.replace(/^\.\//, '');
  return clean.startsWith('assets/') || clean.startsWith('src/') ? clean : `assets/${clean}`;
}
function chunkImports(chunkRel) {
  const text = relText(chunkRel);
  return [...text.matchAll(/(?:from|import)\s*"\.\/([^"]+)"/g)]
    .map((m) => `assets/${m[1]}`)
    .filter((rel) => rel.endsWith('.js'));
}
function chunkClosure(entryRel) {
  const seen = new Set();
  const stack = [entryRel];
  while (stack.length > 0) {
    const rel = stack.pop();
    if (seen.has(rel)) continue;
    seen.add(rel);
    for (const imported of chunkImports(rel)) stack.push(imported);
  }
  return seen;
}
const sumChunks = (chunks) => { let t = 0; for (const rel of chunks) t += relBytes(rel); return t; };
const kib = (b) => `${(b / 1024).toFixed(1)} KB`;

const manifest = JSON.parse(readFileSync(path.join(DIST, 'manifest.json'), 'utf8'));
const contentLoader = manifest.content_scripts?.[0]?.js?.[0];
const swLoader = manifest.background?.service_worker;
const contentChunks = chunkClosure(loaderTarget(contentLoader));
const swChunks = chunkClosure(loaderTarget(swLoader));
const dictionaryChunks = [...contentChunks].filter(
  (rel) => /(^|\/)yomitan-[A-Za-z0-9_-]+\.js$/.test(rel) || relBytes(rel) > DICTIONARY_CHUNK_MIN_BYTES,
);

const contentPayload = [...contentChunks].filter((r) => !dictionaryChunks.includes(r));
const swPayload = [...swChunks].filter((r) => !dictionaryChunks.includes(r));

const cBudget = CONTENT_SCRIPT_BASELINE_BYTES + CONTENT_SCRIPT_GROWTH_BUDGET_BYTES;
const sBudget = SERVICE_WORKER_BASELINE_BYTES + SERVICE_WORKER_GROWTH_BUDGET_BYTES;
const cMeasured = sumChunks(contentPayload);
const sMeasured = sumChunks(swPayload);

console.log('CONTENT  measured', cMeasured, kib(cMeasured), 'budget', cBudget, kib(cBudget), cMeasured - cBudget > 0 ? `OVER ${kib(cMeasured - cBudget)}` : `under ${kib(cBudget - cMeasured)}`);
console.log('SW       measured', sMeasured, kib(sMeasured), 'budget', sBudget, kib(sBudget), sMeasured - sBudget > 0 ? `OVER ${kib(sMeasured - sBudget)}` : `under ${kib(sBudget - sMeasured)}`);
console.log('DICT chunks:', dictionaryChunks.map((r) => `${path.basename(r)} (${kib(relBytes(r))})`).join(', ') || 'none');
console.log('CONTENT closure:', [...contentChunks].sort().join('\n  '));
console.log('SW closure:', [...swChunks].sort().join('\n  '));

const fontDir = path.join(DIST, 'src/assets/fonts');
const fonts = existsSync(fontDir) ? readdirSync(fontDir).filter((n) => n.endsWith('.woff2')).sort() : [];
const fontTotal = fonts.reduce((s, n) => s + statSync(path.join(fontDir, n)).size, 0);
console.log('FONTS    measured', fontTotal, kib(fontTotal), 'budget', 110 * 1024, kib(110 * 1024), fontTotal - 110 * 1024 > 0 ? 'OVER' : 'under');
