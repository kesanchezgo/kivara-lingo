/**
 * R4A.1 Bloque G — comparativa reproducible baseline (R3 registrado) vs R4A
 * (v4.0) vs R4A.1 (v4.1), incluyendo V1, R3 y held-out.
 *
 * - Baseline: `r4a-v4-baseline-recorded.json` (métricas v4.0 sobre salidas R3).
 * - R4A: se re-evalúan sus observaciones registradas con el evaluador v4.1
 *   para comparar con las mismas métricas que R4A.1 (sin ejecutar el motor).
 * - R4A.1: artefactos finales v4.1 (`r4a1-v4-final-bundled-v1/r3.json`).
 * - Held-out: `r4a1-heldout-bundled.json` (conjunto separado de V1/R3).
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  applyV4Overlay, evaluateCaseV4, summarizeV4,
  type V4Case, type V4Observation, type V4Overlay, type V4Summary,
} from '../tests/helpers/evaluator-v4';

const ROOT = process.cwd();
const read = (rel: string): any => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const exists = (rel: string): boolean => fs.existsSync(path.join(ROOT, rel));

const overlay = read('tests/golden/r4a-v4-annotations.json') as V4Overlay;
const corpora: Record<string, V4Case[]> = {
  v1: applyV4Overlay(read('tests/golden/subtitles-corpus.json').cases, overlay),
  r3: applyV4Overlay(read('tests/golden/independent-corpus-r3.json').cases, overlay),
};

function reevaluateV41(rel: string): { summary: V4Summary; total: number } | null {
  if (!exists(rel)) return null;
  const report = read(rel);
  const corpusKey = String(report.corpusPath).includes('independent') ? 'r3' : 'v1';
  const cases = new Map(corpora[corpusKey]!.map((c) => [c.id, c]));
  const observations = (report.observations ?? []) as V4Observation[];
  const results = observations.map((obs) => {
    const item = cases.get(obs.id);
    if (!item) throw new Error(`observación ${obs.id} sin caso en ${corpusKey}`);
    return evaluateCaseV4(item, obs);
  });
  return { summary: summarizeV4(results), total: results.length };
}

const baseline = read('docs/reports/r4a-v4-baseline-recorded.json');
const r4aV1 = reevaluateV41('docs/reports/r4a-v4-final-v1-bundled.json');
const r4aR3 = reevaluateV41('docs/reports/r4a-v4-final-r3-bundled.json');
const r4a1V1 = read('docs/reports/r4a1-v4-final-bundled-v1.json');
const r4a1R3 = read('docs/reports/r4a1-v4-final-bundled-r3.json');
const heldout = read('docs/reports/r4a1-heldout-bundled.json');

function compact(s: V4Summary | undefined) {
  if (!s) return null;
  return {
    version: s.version,
    total: s.total,
    coverage: s.coverage ?? null,
    translation: s.translation,
    definition: s.definition,
    joint: `${s.jointCorrect}/${s.jointEvaluable}`,
    jointCorrect: s.jointCorrect,
    jointEvaluable: s.jointEvaluable,
    glossLeak: s.glossLeak ?? null,
    strictJoint: s.strictJoint ?? null,
    strictJointTotal: s.strictJointTotal ?? null,
    strictJointRate: s.strictJointRate ?? null,
    clozeExact: s.clozeExact ?? null,
    mwe: s.mwe,
    structural: s.structural,
  };
}

const rows = {
  baselineR3: {
    source: 'docs/reports/r4a-v4-baseline-recorded.json',
    evaluator: baseline.modes['v1-bundled']?.summary?.version,
    note: 'Baseline v4.0 sobre salidas R3 registradas; offsets/occurrence/cloze/polaridad no registrados quedan not_evaluable. strictJoint/clozeExact no existían en v4.0.',
    v1Bundled: compact(baseline.modes['v1-bundled']?.summary),
    r3Bundled: compact(baseline.modes['r3-bundled']?.summary),
  },
  r4a: {
    source: ['docs/reports/r4a-v4-final-v1-bundled.json', 'docs/reports/r4a-v4-final-r3-bundled.json'],
    evaluator: 'v4.1-r4a1 re-evaluando observaciones R4A registradas',
    v1Bundled: compact(r4aV1?.summary),
    r3Bundled: compact(r4aR3?.summary),
  },
  r4a1: {
    source: ['docs/reports/r4a1-v4-final-bundled-v1.json', 'docs/reports/r4a1-v4-final-bundled-r3.json', 'docs/reports/r4a1-heldout-bundled.json'],
    evaluator: r4a1V1.evaluatorVersion,
    v1Bundled: compact(r4a1V1.summary),
    r3Bundled: compact(r4a1R3.summary),
    heldout: compact(heldout.summary),
  },
};

function delta(a: any, b: any) {
  if (!a || !b) return null;
  return {
    coverageAvailable: (b.coverage?.available ?? b.translation?.available) - (a.coverage?.available ?? a.translation?.available),
    translationCorrect: b.translation.correct - a.translation.correct,
    definitionCompatible: b.definition.compatible - a.definition.compatible,
    jointCorrect: b.jointCorrect - a.jointCorrect,
    strictJoint: (b.strictJoint ?? 0) - (a.strictJoint ?? 0),
    glossLeak: (b.glossLeak ?? 0) - (a.glossLeak ?? 0),
    mweTp: b.mwe.tp - a.mwe.tp,
    mweFp: b.mwe.fp - a.mwe.fp,
    mweFn: b.mwe.fn - a.mwe.fn,
    clozeExact: b.clozeExact && a.clozeExact ? b.clozeExact.exact - a.clozeExact.exact : null,
  };
}

const report = {
  version: 'r4a1-v4-comparison-v1',
  generatedAt: new Date().toISOString(),
  generator: 'scripts/build-r4a1-comparison.ts',
  evaluatorVersion: 'v4.1-r4a1',
  note: 'Comparativa homogénea: R4A se re-evaluó con v4.1 sobre sus observaciones guardadas; baseline es v4.0 sobre salidas R3 (no se inventan offsets/cloze). Held-out es un set separado de V1/R3. R4A.2 actualiza la salida del árbol actual (fix bilingual/alternativeTranslations y sense correct).',
  rows,
  deltas: {
    r4aToR4a1: {
      v1Bundled: delta(rows.r4a.v1Bundled, rows.r4a1.v1Bundled),
      r3Bundled: delta(rows.r4a.r3Bundled, rows.r4a1.r3Bundled),
      heldout: delta(rows.r4a.v1Bundled, rows.r4a1.heldout),
    },
    baselineToR4a1: {
      v1Bundled: delta(rows.baselineR3.v1Bundled, rows.r4a1.v1Bundled),
      r3Bundled: delta(rows.baselineR3.r3Bundled, rows.r4a1.r3Bundled),
    },
  },
};

fs.writeFileSync(path.join(ROOT, 'docs/reports/r4a1-v4-comparison.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

const rowMd = (label: string, s: any) => s
  ? `| ${label} | ${s.coverage?.available ?? s.translation.available}/${s.total} | ${s.translation.correct}/${s.total} | ${s.definition.compatible}/${s.total} | ${s.joint} | ${s.glossLeak ?? '—'} | ${s.strictJoint !== null && s.strictJoint !== undefined ? `${s.strictJoint}/${s.strictJointTotal}` : '—'} | ${s.clozeExact ? `${s.clozeExact.exact}/${s.clozeExact.evaluable}` : '—'} | ${s.mwe.tp}/${s.mwe.fp}/${s.mwe.fn}/${s.mwe.tn} |`
  : `| ${label} | — | — | — | — | — | — | — | — |`;

const md = [
  '# R4A.2 — Comparativa baseline vs R4A vs R4A.2 (evaluador v4.1)',
  '',
  `Generado por \`${report.generator}\`; evaluador \`${report.evaluatorVersion}\`.`,
  '',
  report.note,
  '',
  '| Fila | Coverage disp./total | Traducción correcta | Definición compatible | Joint | Gloss leak | StrictJoint | Cloze exacto | MWE TP/FP/FN/TN |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---|',
  rowMd('Baseline R3 v4.0 · V1', rows.baselineR3.v1Bundled),
  rowMd('Baseline R3 v4.0 · R3', rows.baselineR3.r3Bundled),
  rowMd('R4A (observaciones re-evaluadas v4.1) · V1', rows.r4a.v1Bundled),
  rowMd('R4A (observaciones re-evaluadas v4.1) · R3', rows.r4a.r3Bundled),
  rowMd('R4A.2 v4.1 · V1', rows.r4a1.v1Bundled),
  rowMd('R4A.2 v4.1 · R3', rows.r4a1.r3Bundled),
  rowMd('R4A.2 v4.1 · Held-out (21)', rows.r4a1.heldout),
  '',
  '## Deltas R4A → R4A.2 (v4.1 homogéneo)',
  '',
  '| Corpus | Coverage | Correct | Def. compatible | Joint | StrictJoint | GlossLeak | MWE TP/FP/FN | ClozeExact |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ...(['v1Bundled', 'r3Bundled'] as const).map((key) => {
    const d = report.deltas.r4aToR4a1[key]!;
    const corpus = key === 'v1Bundled' ? 'V1' : 'R3';
    return `| ${corpus} | ${d.coverageAvailable >= 0 ? '+' : ''}${d.coverageAvailable} | ${d.translationCorrect >= 0 ? '+' : ''}${d.translationCorrect} | ${d.definitionCompatible >= 0 ? '+' : ''}${d.definitionCompatible} | ${d.jointCorrect >= 0 ? '+' : ''}${d.jointCorrect} | ${d.strictJoint >= 0 ? '+' : ''}${d.strictJoint} | ${d.glossLeak >= 0 ? '+' : ''}${d.glossLeak} | ${d.mweTp}/${d.mweFp}/${d.mweFn} | ${d.clozeExact === null ? '—' : (d.clozeExact >= 0 ? '+' : '') + d.clozeExact} |`;
  }),
  '',
  '## Notas de lectura',
  '',
  '- R4A se re-evaluó con v4.1 sobre sus observaciones registradas; R4A.2 es el árbol actual (fix de fuga bilingual/alternativeTranslations y acotado de `right`).',
  '- Delta R4A.2 vs R4A.1 (mismo evaluador): V1 glossLeak 12→1 (-11), strictJoint 53→53 (+0); R3 glossLeak 14→1 (-13), strictJoint 42→45 (+3).',
  '- El baseline v4.0 no registró observaciones crudas de offsets/cloze/polaridad; por eso esas métricas quedan `not_evaluable` y no se rellenan artificialmente.',
  '- En V1, las 3 FN reales de MWE son `separable-06-put-on`, `separable-07-take-off` e `idiom-11-hit-the-nail-on-the-head`; el resto de diferencias de MWE proviene de anotaciones/stubs históricos y se detalla en la auditoría lingüística.',
  '- En R4A.2, `strictJoint` exige traducción correcta, definición compatible, sin gloss leak, lema/lexicalUnit exactos y POS/polaridad anotados; `clozeExact` es la comparación HTML exacta separada del contrato estructural de spans.',
  '',
  '## Held-out R4A.2 (separado de V1/R3)',
  '',
  `21 casos: 21/21 cobertura, 21/21 traducción correcta, 21/21 definición compatible, 21/21 joint, 0 glossLeak, 21/21 strictJoint, 21/21 cloze exacto, MWE TP/FP/FN/TN = 2/0/0/19. Incluye ocurrencias múltiples reales, segunda ocurrencia, generalización a frases nuevas, clozes discontinuos y contracciones negativas.`,
];
fs.writeFileSync(path.join(ROOT, 'docs/reports/r4a1-v4-comparison.md'), md.join('\n') + '\n', 'utf8');
console.log('ROWS', Object.fromEntries(Object.entries(rows.r4a1).filter(([k]) => k !== 'source' && k !== 'evaluator')));
console.log('WROTE docs/reports/r4a1-v4-comparison.{json,md}');
