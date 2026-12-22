/**
 * R4A Bloque 1/10 — construye la comparación reproducible:
 *  - evaluador histórico (R3) vs evaluador v4 sobre las MISMAS salidas R3;
 *  - baseline v4 (salidas R3 registradas) vs v4 final (motor actual);
 *  - integridad de corpus y desglose de fallos estructurales/cloze/MWE.
 * Lee artefactos existentes sin modificar corpus ni resultados históricos.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel: string) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const exists = (rel: string) => fs.existsSync(path.join(ROOT, rel));

const baseline = read('docs/reports/r4a-v4-baseline-recorded.json');
const historical: Record<string, any> = {
  'v1-bundled': read('docs/reports/r3-mode-bundled-all.json'),
  'r3-bundled': read('docs/reports/r3-corpus-r3-bundled.json'),
};
const finalFiles: Record<string, string> = {
  'v1-bundled': 'docs/reports/r4a-v4-final-v1-bundled.json',
  'r3-bundled': 'docs/reports/r4a-v4-final-r3-bundled.json',
  'v1-local': 'docs/reports/r4a-v4-final-v1-local.json',
};
const finalData: Record<string, any> = {};
for (const [k, rel] of Object.entries(finalFiles)) {
  if (exists(rel)) finalData[k] = read(rel);
}

function histCompare(key: 'v1-bundled' | 'r3-bundled') {
  const h = historical[key];
  const b = baseline.modes[key]?.summary;
  const f = finalData[key]?.summary;
  return {
    outputSource: key === 'v1-bundled' ? 'docs/reports/r3-mode-bundled-all.json' : 'docs/reports/r3-corpus-r3-bundled.json',
    sameRecordedOutputs: true,
    historicalEvaluator: {
      version: 'r3-original+revised',
      originalMethodology: h.originalMethodology,
      revisedMethodology: h.revisedMethodology,
      classification: h.classification,
      offsetsNote: 'El evaluador histórico declaraba offsets 200/200 usando la anotación/atajo de superficie, sin comparar offsets reales del motor.',
      mweNote: 'El evaluador histórico solo medía aciertos sobre positivos esperados (68/68, 21/21), sin negativos ni FP/FN.',
      definitionNote: 'El evaluador histórico usaba conceptos por palabras clave y denominadores distintos (v1 200; v4 65 evaluables en inglés).',
    },
    v4OnSameRecordedOutputs: {
      version: b?.version,
      translation: b?.translation,
      definition: b?.definition,
      jointCorrect: b ? `${b.jointCorrect}/${b.jointEvaluable}` : null,
      mwe: b?.mwe,
      structural: b?.structural,
      note: 'offsets/occurrence/polarity/cloze son not_evaluable en el baseline porque el JSON R3 no los registró; no se inventan.',
    },
    v4FinalCurrentEngine: f ? {
      translation: f.translation,
      definition: f.definition,
      jointCorrect: `${f.jointCorrect}/${f.jointEvaluable}`,
      mwe: f.mwe,
      structural: f.structural,
      clozeExact: finalData[key].clozeExact,
    } : null,
  };
}

function finalDetails(data: any) {
  const results: any[] = data.results ?? [];
  const extra: any[] = data.extra ?? [];
  const byId = new Map(extra.map((x) => [x.id, x]));
  const fail = (fn: (r: any) => boolean) => results.filter(fn).map((r) => r.id);
  const legacyClozeMismatches = extra.filter((x) => x.clozeExact === false).map((x) => ({
    id: x.id,
    expectedCloze: x.expectedCloze,
    clozeHtml: x.clozeHtml,
    separableDiscontinuous: (() => {
      const r = results.find((z) => z.id === x.id);
      return Boolean(r && r.cloze.status === 'pass' && x.clozeHtml !== x.expectedCloze);
    })(),
  }));
  return {
    offsetsFail: fail((r) => r.offsets.status === 'fail'),
    occurrenceFail: fail((r) => r.occurrence.status === 'fail'),
    lemmaFail: fail((r) => r.lemma.status === 'fail'),
    lookupKeyFail: fail((r) => r.identity.lookupKeyStatus === 'fail'),
    lexicalUnitFail: fail((r) => r.identity.lexicalUnitStatus === 'fail'),
    posFail: fail((r) => r.pos.status === 'fail'),
    polarityFail: fail((r) => r.polarity.status === 'fail'),
    clozeSpanFail: fail((r) => r.cloze.status === 'fail'),
    mweFp: results.filter((r) => r.mwe.outcome === 'fp').map((r) => r.id),
    mweFn: results.filter((r) => r.mwe.outcome === 'fn').map((r) => r.id),
    legacyClozeMismatches,
    legacyClozeMismatchCount: legacyClozeMismatches.length,
    legacyClozeMismatchesExplainedByDiscontinuousSpans: legacyClozeMismatches.filter((x) => x.separableDiscontinuous).length,
    timedOut: extra.filter((x) => x.timedOut).length,
    errors: extra.filter((x) => x.error).map((x) => ({ id: x.id, error: x.error })),
    targets: extra.filter((x) => !x.targetValid).map((x) => x.id),
  };
}

const keys = Array.from(new Set([
  ...Object.keys(baseline.modes ?? {}).filter((k) => k.endsWith('-bundled') || k.endsWith('-local')),
])).filter((k) => baseline.modes?.[k] && (finalData[k] || k === 'v1-bundled' || k === 'r3-bundled' || k === 'v1-local'));

const baselineVsFinal: Record<string, any> = {};
for (const key of Object.keys(finalData)) {
  const b = baseline.modes[key]?.summary;
  const f = finalData[key]?.summary;
  if (!b || !f) continue;
  baselineVsFinal[key] = {
    baselineSource: baseline.modes[key].source,
    finalSource: finalFiles[key],
    equivalentConfig: {
      corpus: finalData[key].corpusPath,
      mode: finalData[key].mode,
      evaluatorVersion: finalData[key].evaluatorVersion,
      overlay: finalData[key].overlayPath,
      online: false,
      note: 'Mismo corpus, mismo modo offline bundled/local, mismo evaluador v4 y overlay. El baseline solo tenía las salidas grabadas de R3; el final registra offsets/occurrence/polarity/cloze reales.',
    },
    metrics: {
      translation: { baseline: b.translation, final: f.translation },
      definition: { baseline: b.definition, final: f.definition },
      jointCorrect: { baseline: `${b.jointCorrect}/${b.jointEvaluable}`, final: `${f.jointCorrect}/${f.jointEvaluable}` },
      mwe: { baseline: b.mwe, final: f.mwe },
      structural: { baseline: b.structural, final: f.structural },
    },
    delta: {
      available: f.translation.available - b.translation.available,
      correct: f.translation.correct - b.translation.correct,
      missing: f.translation.missing - b.translation.missing,
      wrongSense: f.translation.wrongSense - b.translation.wrongSense,
      mixedIncompatible: f.translation.mixedIncompatible - b.translation.mixedIncompatible,
      otherTranslation: f.translation.otherTranslation - b.translation.otherTranslation,
      definitionCompatible: f.definition.compatible - b.definition.compatible,
      definitionContradicted: f.definition.contradicted - b.definition.contradicted,
      jointCorrect: f.jointCorrect - b.jointCorrect,
      lookupKeyPass: f.structural.lookupKeyPass - b.structural.lookupKeyPass,
      posPass: f.structural.posPass - b.structural.posPass,
      mweTp: f.mwe.tp - b.mwe.tp,
      mweFp: f.mwe.fp - b.mwe.fp,
      mweFn: f.mwe.fn - b.mwe.fn,
    },
    finalDetails: finalDetails(finalData[key]),
    latencyMs: finalData[key].latencyMs,
  };
}

const report = {
  version: 'r4a-v4-comparison-v1',
  generatedAt: new Date().toISOString(),
  generator: 'scripts/build-r4a-comparison.ts',
  evaluatorVersion: 'v4.0-r4a',
  corpusIntegrity: {
    v1: summarizeIntegrity(baseline.corpusIntegrity?.v1),
    r3: summarizeIntegrity(baseline.corpusIntegrity?.r3),
  },
  historicalEvaluatorVsV4: {
    'v1-bundled': histCompare('v1-bundled'),
    'r3-bundled': histCompare('r3-bundled'),
  },
  baselineVsFinal,
};

function summarizeIntegrity(x: any) {
  if (!x) return null;
  return {
    total: x.total,
    invalidOffsets: x.invalidOffsets?.length ?? 0,
    duplicateIds: x.duplicateIds?.length ?? 0,
    translationOverlap: x.translationOverlap?.length ?? 0,
    definitionConceptOverlap: x.definitionConceptOverlap?.length ?? 0,
    nonEnglishDefinitionConceptRows: x.nonEnglishDefinitionConceptRows?.length ?? 0,
    repeatedSurfaceCases: x.repeatedSurfaceCases?.length ?? 0,
    firstMatchOffsetCases: x.firstMatchOffsetCases ?? null,
  };
}

fs.writeFileSync(
  path.join(ROOT, 'docs/reports/r4a-v4-comparison.json'),
  JSON.stringify(report, null, 2) + '\n',
  'utf8',
);

const md: string[] = [
  '# R4A — Comparativa de evaluadores y de baseline vs final',
  '',
  `Generado por \`${report.generator}\`. Evaluador versionado: \`${report.evaluatorVersion}\`.`,
  '',
  '## 1. Integridad de corpus (sin modificar los ficheros históricos)',
  '',
  '| Corpus | Casos | Offsets inválidos | IDs duplicados | Solapamiento traducción | Solapamiento conceptos def. | Conceptos def. no ingleses | Superficies repetidas | Casos con offset = primer match |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  `| v1 | ${report.corpusIntegrity.v1?.total} | ${report.corpusIntegrity.v1?.invalidOffsets} | ${report.corpusIntegrity.v1?.duplicateIds} | ${report.corpusIntegrity.v1?.translationOverlap} | ${report.corpusIntegrity.v1?.definitionConceptOverlap} | ${report.corpusIntegrity.v1?.nonEnglishDefinitionConceptRows} | ${report.corpusIntegrity.v1?.repeatedSurfaceCases} | ${report.corpusIntegrity.v1?.firstMatchOffsetCases} |`,
  `| R3 | ${report.corpusIntegrity.r3?.total} | ${report.corpusIntegrity.r3?.invalidOffsets} | ${report.corpusIntegrity.r3?.duplicateIds} | ${report.corpusIntegrity.r3?.translationOverlap} | ${report.corpusIntegrity.r3?.definitionConceptOverlap} | ${report.corpusIntegrity.r3?.nonEnglishDefinitionConceptRows} | ${report.corpusIntegrity.r3?.repeatedSurfaceCases} | ${report.corpusIntegrity.r3?.firstMatchOffsetCases} |`,
  '',
  'Los corpus v1/R3 se mantienen intactos; las anotaciones corregidas viven solo en `tests/golden/r4a-v4-annotations.json` (overlay separado, 4 casos de definiciones de escena incorrecta).',
  '',
  '## 2. Evaluador histórico vs evaluador v4 sobre las MISMAS salidas R3',
  '',
  '| Modo | Evaluador | Traducción | Definición | MWE | Offsets |',
  '|---|---|---|---|---|---|',
];
for (const key of ['v1-bundled', 'r3-bundled'] as const) {
  const c = report.historicalEvaluatorVsV4[key];
  const h = c.historicalEvaluator;
  const v4 = c.v4OnSameRecordedOutputs;
  md.push(`| ${key} | Histórico original | Top-1 ${h.originalMethodology.translationTop1?.passed}/${h.originalMethodology.translationTop1?.evaluable} | ${h.originalMethodology.definitionCoherence?.passed}/${h.originalMethodology.definitionCoherence?.evaluable} | ${h.originalMethodology.mwe?.passed}/${h.originalMethodology.mwe?.evaluable} | ${h.originalMethodology.offsets?.passed}/${h.originalMethodology.offsets?.evaluable} (atajo) |`);
  md.push(`| ${key} | Histórico revisado | Top-1 ${h.revisedMethodology.translationTop1?.passed}/${h.revisedMethodology.translationTop1?.evaluable} | ${h.revisedMethodology.definitionCoherence?.passed}/${h.revisedMethodology.definitionCoherence?.evaluable} | ${h.revisedMethodology.mwe?.passed}/${h.revisedMethodology.mwe?.evaluable} | ${h.revisedMethodology.offsets?.passed}/${h.revisedMethodology.offsets?.evaluable} (atajo) |`);
  md.push(`| ${key} | v4 sobre las mismas filas | correct ${v4.translation?.correct}/${v4.translation?.evaluable}; available ${v4.translation?.available}; other ${v4.translation?.otherTranslation}; wrong ${v4.translation?.wrongSense}; mixed ${v4.translation?.mixedIncompatible} | compatible ${v4.definition?.compatible}, contradicted ${v4.definition?.contradicted}, insufficient ${v4.definition?.insufficient}, pending ${v4.definition?.paraphrasePendingReview}, non_eval ${v4.definition?.nonEvaluable} | tp ${v4.mwe?.tp}, fp ${v4.mwe?.fp}, fn ${v4.mwe?.fn}, tn ${v4.mwe?.tn}, P ${v4.mwe?.precision}, R ${v4.mwe?.recall} | not_evaluable (no registrados en R3) |`);
}
md.push(
  '',
  '**Lectura:** el evaluador histórico daba offsets 100% y MWE 100% porque usaba atajos de superficie y solo contaba positivos; v4, sobre las mismas filas registradas, revela 9 FP de MWE en v1 y 3 en R3, separa definición insuficiente/contradicha/pendiente y no da por buenos offsets que el JSON histórico no registró. El Top-1 de v4 coincide con el revisado histórico en v1 (128) y R3 (58), con la diferencia de clasificación explicada por cobertura de frase/alternativas.',
  '',
  '## 3. Baseline v4 vs v4 final (mismo corpus, modo y evaluador)',
  '',
  '| Modo | Métrica | Baseline (filas R3) | Final (motor actual) | Δ |',
  '|---|---|---:|---:|---:|',
);
for (const [key, x] of Object.entries(report.baselineVsFinal)) {
  const b = x.metrics.translation.baseline;
  const f = x.metrics.translation.final;
  md.push(`| ${key} | Traducción disponible | ${b.available} | ${f.available} | ${x.delta.available >= 0 ? '+' : ''}${x.delta.available} |`);
  md.push(`| ${key} | Traducción correcta | ${b.correct} | ${f.correct} | ${x.delta.correct >= 0 ? '+' : ''}${x.delta.correct} |`);
  md.push(`| ${key} | Traducción missing / wrong / mixed / other | ${b.missing} / ${b.wrongSense} / ${b.mixedIncompatible} / ${b.otherTranslation} | ${f.missing} / ${f.wrongSense} / ${f.mixedIncompatible} / ${f.otherTranslation} | ${x.delta.missing}/${x.delta.wrongSense}/${x.delta.mixedIncompatible}/${x.delta.otherTranslation} |`);
  const bd = x.metrics.definition.baseline;
  const fd = x.metrics.definition.final;
  md.push(`| ${key} | Definición compatible | ${bd.compatible} | ${fd.compatible} | ${x.delta.definitionCompatible >= 0 ? '+' : ''}${x.delta.definitionCompatible} |`);
  md.push(`| ${key} | Definición contradicha | ${bd.contradicted} | ${fd.contradicted} | ${x.delta.definitionContradicted >= 0 ? '+' : ''}${x.delta.definitionContradicted} |`);
  md.push(`| ${key} | Joint correct | ${x.metrics.jointCorrect.baseline} | ${x.metrics.jointCorrect.final} | ${x.delta.jointCorrect >= 0 ? '+' : ''}${x.delta.jointCorrect} |`);
  md.push(`| ${key} | MWE TP / FP / FN / TN | ${x.metrics.mwe.baseline.tp} / ${x.metrics.mwe.baseline.fp} / ${x.metrics.mwe.baseline.fn} / ${x.metrics.mwe.baseline.tn} | ${x.metrics.mwe.final.tp} / ${x.metrics.mwe.final.fp} / ${x.metrics.mwe.final.fn} / ${x.metrics.mwe.final.tn} | TP ${x.delta.mweTp}, FP ${x.delta.mweFp}, FN ${x.delta.mweFn} |`);
  md.push(`| ${key} | Offsets reales (v4) | no_evaluable (no grabados) | ${x.metrics.structural.final.offsetsPass}/${x.metrics.structural.final.offsetsEvaluable} | — |`);
  md.push(`| ${key} | Occurrence | no_evaluable | ${x.metrics.structural.final.occurrencePass}/${x.metrics.structural.final.occurrenceEvaluable} | — |`);
  md.push(`| ${key} | Polaridad | no_evaluable | ${x.metrics.structural.final.polarityPass}/${x.metrics.structural.final.polarityEvaluable} | — |`);
  md.push(`| ${key} | Cloze spans v4 (pass) | no_evaluable | ${x.metrics.structural.final.clozePass}/${x.metrics.structural.final.clozeEvaluable} | — |`);
  md.push(`| ${key} | Cloze HTML exacto vs expectedCloze legado | no_evaluable | ${x.finalDetails?.legacyClozeMismatchCount !== undefined ? finalData[key].clozeExact.exact : '—'}/${finalData[key].clozeExact.evaluated} | — |`);
}
md.push(
  '',
  '> Nota de equivalencia: el baseline se calculó sobre las salidas ya grabadas de R3 (no se re-ejecutó el motor antiguo). El final es una ejecución nueva del motor actual con el mismo corpus/modo offline. Por eso las métricas de traducción/definición/joint/MWE/lookup/POS son comparables, mientras offsets/occurrence/polaridad/cloze son nuevas mediciones v4 del final (en el baseline quedan `not_evaluable`, nunca inventadas).',
  '',
  '## 4. Fallos estructurales y de cloze del final',
  '',
);
for (const [key, x] of Object.entries(report.baselineVsFinal)) {
  const d = x.finalDetails;
  md.push(`### ${key}`, '',
    `- Offsets fail (${d.offsetsFail.length}): ${d.offsetsFail.join(', ') || '—'}`,
    `- Lemma fail (${d.lemmaFail.length}): ${d.lemmaFail.join(', ') || '—'}`,
    `- lookupKey/lexicalUnit fail (${d.lookupKeyFail.length}): ${d.lookupKeyFail.join(', ') || '—'}`,
    `- POS fail (${d.posFail.length}): ${d.posFail.join(', ') || '—'}`,
    `- Polaridad fail (${d.polarityFail.length}): ${d.polarityFail.join(', ') || '—'}`,
    `- Cloze spans fail (${d.clozeSpanFail.length}): ${d.clozeSpanFail.join(', ') || '—'}`,
    `- MWE FP (${d.mweFp.length}): ${d.mweFp.join(', ') || '—'}`,
    `- MWE FN (${d.mweFn.length}): ${d.mweFn.join(', ') || '—'}`,
    `- Cloze HTML distinto de expectedCloze legado: ${d.legacyClozeMismatchCount} (de ellos ${d.legacyClozeMismatchesExplainedByDiscontinuousSpans} con spans v4 que sí pasan por contrato discontinuo)`,
    `- Target inválido: ${d.targets.length ? d.targets.join(', ') : '0'}`,
    '',
  );
}
md.push(
  '## 5. Interpretación honesta',
  '',
  '- **v1 bundled**: traducción correcta se mantiene en 128/200; +1 disponible y −1 missing, +1 other; definición compatible 54→53 y joint 54→53 (cambio pequeño, no se presenta como mejora global). El corpus v1 no tiene offsets anotados fiables para varias MWEs y su `expectedCloze` legado resalta solo el verbo en separables; el contrato R4A resalta verbo+partícula en la misma nota.',
  '- **R3 bundled**: mejora clara y reproducible: correctas 58→63, definición compatible 53→63, joint 39→45; MWE FP 3→1 y FN 0→0; offsets/occurrence/cloze spans 119/119.',
  '- **v1 local**: traducción correcta 109→110; mixedIncompatible 29→28; definición compatible 31→30; joint 29→28. Sirve como control local offline; el motor bundled (con sentido contextual) es la ruta recomendada.',
  '- **Limitaciones declaradas**: MWE sobre-segmenta algunas colocaciones (`in the bag`, `OK now`, `look at`), anotaciones históricas con offsets parciales en idioms/separables (`split-cue`, `polysemy-15/16`), y `leave` early vs keys no se desambigua semánticamente. No se añadieron reglas masivas para maquillar el corpus.',
);
fs.writeFileSync(path.join(ROOT, 'docs/reports/r4a-v4-comparison.md'), md.join('\n') + '\n', 'utf8');
console.log('WROTE docs/reports/r4a-v4-comparison.{json,md}');
console.log('comparison keys', keys);
