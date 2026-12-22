/**
 * R4A Bloque 1 — baseline v4 sobre datos YA REGISTRADOS (sin ejecutar el
 * resolver ni modificar benchmarks/corpus históricos).
 *
 * Lee los JSON existentes de R3 (`docs/reports/r3-mode-*.json` y
 * `r3-corpus-r3-*.json`) y los evalúa con la metodología v4 versionada +
 * overlay de anotaciones. Los campos que el probe histórico no registró
 * (offsets/occurrence reales, spans de cloze, polaridad) quedan como
 * `not_evaluable`, nunca se inventan.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  applyV4Overlay, evaluateCaseV4, summarizeV4, validateCorpusV4,
  type V4Case, type V4Observation, type V4Overlay,
} from '../tests/helpers/evaluator-v4';

const ROOT = process.cwd();
const OUT = path.join(ROOT, 'docs', 'reports', 'r4a-v4-baseline-recorded.json');

function loadJson(rel: string): any {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

const overlay = loadJson('tests/golden/r4a-v4-annotations.json') as V4Overlay;
const corpora: Record<string, V4Case[]> = {
  v1: applyV4Overlay(loadJson('tests/golden/subtitles-corpus.json').cases, overlay),
  r3: applyV4Overlay(loadJson('tests/golden/independent-corpus-r3.json').cases, overlay),
};
const rawCorpora: Record<string, V4Case[]> = {
  v1: loadJson('tests/golden/subtitles-corpus.json').cases,
  r3: loadJson('tests/golden/independent-corpus-r3.json').cases,
};

function observationFromRecordedRow(row: any): V4Observation {
  const en = row.enrichment ?? {};
  const sense = en.vip?.sense ?? null;
  const lex = row.lexical ?? {};
  const key = String(lex.key ?? '');
  const lexicalUnit = row.resolvedToken ?? undefined;
  const mweDetected = lex.kind === 'mwe' || lex.mweKind === 'phrasal' || /\s/.test(key);
  return {
    id: row.id,
    surface: lex.text ?? undefined,
    lemma: sense?.lemma ?? undefined,
    lookupKey: lex.key ?? undefined,
    lexicalUnit,
    pos: lex.gotPos ?? undefined,
    senseId: sense?.senseId ?? null,
    mainGloss: en.bilingual ?? undefined,
    translation: en.translation ?? '',
    definition: en.monolingual ?? '',
    alternativeTranslations: sense?.alternativeTranslations ?? [],
    mweDetected,
    latencyMs: row.latencyMs ?? null,
    // No registrados por el probe histórico → se omiten (not_evaluable):
    // startOffset/endOffset/occurrenceIndex/spans/clozeSpans/polarity.
  };
}

const modes: Array<{ key: string; corpus: 'v1' | 'r3'; file: string }> = [
  { key: 'v1-local', corpus: 'v1', file: 'docs/reports/r3-mode-local-all.json' },
  { key: 'v1-bundled', corpus: 'v1', file: 'docs/reports/r3-mode-bundled-all.json' },
  { key: 'v1-bundled-wordnet', corpus: 'v1', file: 'docs/reports/r3-mode-bundled-wordnet-all.json' },
  { key: 'v1-bundled-yomitan', corpus: 'v1', file: 'docs/reports/r3-mode-bundled-yomitan-all.json' },
  { key: 'v1-standard', corpus: 'v1', file: 'docs/reports/r3-mode-standard-all.json' },
  { key: 'v1-vip', corpus: 'v1', file: 'docs/reports/r3-mode-vip-all.json' },
  { key: 'r3-bundled', corpus: 'r3', file: 'docs/reports/r3-corpus-r3-bundled.json' },
  { key: 'r3-standard', corpus: 'r3', file: 'docs/reports/r3-corpus-r3-standard.json' },
];

const modeResults: Record<string, any> = {};
const sourceFiles: Array<{ file: string; generatedAt: string | null; mode: string | null; evaluated: number }> = [];

for (const { key, corpus, file } of modes) {
  const abs = path.join(ROOT, file);
  if (!fs.existsSync(abs)) continue;
  const data = loadJson(file);
  const caseById = new Map(corpora[corpus].map((c) => [c.id, c]));
  const results = (data.rows ?? []).map((row: any) => {
    const c = caseById.get(row.id);
    if (!c) throw new Error(`caso ${row.id} no está en corpus ${corpus}`);
    return evaluateCaseV4(c, observationFromRecordedRow(row));
  });
  modeResults[key] = {
    source: file,
    summary: summarizeV4(results),
    results,
  };
  sourceFiles.push({ file, generatedAt: data.generatedAt ?? null, mode: data.mode ?? null, evaluated: results.length });
}

const report = {
  version: 'v4.0-r4a-baseline-recorded',
  generatedAt: new Date().toISOString(),
  note: 'Baseline v4 calculada SOLO sobre salidas ya registradas en R3; no se ejecutó el resolver. offsets/occurrence/cloze/polaridad no registrados quedan not_evaluable. Corpus originales intactos; overlay v4 separado.',
  overlay: 'tests/golden/r4a-v4-annotations.json',
  sources: sourceFiles,
  corpusIntegrity: {
    v1: validateCorpusV4(rawCorpora.v1),
    r3: validateCorpusV4(rawCorpora.r3),
  },
  modes: modeResults,
};

fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n', 'utf8');
for (const [key, val] of Object.entries(modeResults)) {
  const s = val.summary;
  console.log(key, JSON.stringify({
    translation: s.translation,
    definition: s.definition,
    jointCorrect: `${s.jointCorrect}/${s.jointEvaluable}`,
    mwe: s.mwe,
    lemma: `${s.structural.lemmaPass}/${s.structural.lemmaEvaluable}`,
    offsets: `${s.structural.offsetsPass}/${s.structural.offsetsEvaluable}`,
    polarity: `${s.structural.polarityPass}/${s.structural.polarityEvaluable}`,
  }));
}
console.log('WROTE', path.relative(ROOT, OUT));
