/**
 * R4A Bloque 9/10 — genera la matriz reproducible de 10 casos de ocurrencias
 * y semántica con el motor actual (sin mocks), y la exporta a JSON + Markdown.
 */
// @vitest-environment node
import { describe, it } from 'vitest';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { tokenizeSentence } from '../../src/content/nlp/tokenize';
import { targetFromToken } from '../../src/content/nlp/lexical-target';
import { sentencePosHint } from '../../src/shared/pos-hint';
import { buildClozeHtml } from '../../src/shared/cloze';
import { collectContextDomains } from '../../src/background/enrichment/sense';
import { mergeFields } from '../../src/background/enrichment/merge';
import { lookupDictionary } from '../../src/content/nlp/dictionary';
import { wordIdentity, senseTag } from '../../src/shared/word-identity';
import type { EnrichmentContext, EnrichmentSource, SourcePartial } from '../../src/background/enrichment/types';

const ROOT = process.cwd();
function src(id: string): EnrichmentSource { return { id, label: id } as unknown as EnrichmentSource; }

interface Occ {
  requiredSurface: string; occurrence: number; key: string; lemma: string; pos: string;
  cloze: string; gloss: RegExp | null; glossText: string; semanticLimited?: boolean;
}
interface MatrixCase { id: string; sentence: string; occurrences: Occ[]; note?: string; }

const CASES: MatrixCase[] = [
  { id: '1-saw-saw', sentence: 'I saw a saw in the workshop.', occurrences: [
    { requiredSurface: 'saw', occurrence: 1, key: 'see', lemma: 'see', pos: 'verb', cloze: 'I <b>saw</b> a saw in the workshop.', gloss: /ver/i, glossText: 'ver' },
    { requiredSurface: 'saw', occurrence: 2, key: 'saw', lemma: 'saw', pos: 'noun', cloze: 'I saw a <b>saw</b> in the workshop.', gloss: /sierra/i, glossText: 'sierra' },
  ] },
  { id: '2-thought-thought', sentence: 'She thought it was a strange thought.', occurrences: [
    { requiredSurface: 'thought', occurrence: 1, key: 'think', lemma: 'think', pos: 'verb', cloze: 'She <b>thought</b> it was a strange thought.', gloss: /pens|creer/i, glossText: 'pensar' },
    { requiredSurface: 'thought', occurrence: 2, key: 'thought', lemma: 'thought', pos: 'noun', cloze: 'She thought it was a strange <b>thought</b>.', gloss: /pensamiento|idea/i, glossText: 'pensamiento' },
  ] },
  { id: '3-right-right', sentence: 'The right answer is on the right side of the page.', occurrences: [
    { requiredSurface: 'right', occurrence: 1, key: 'right', lemma: 'right', pos: 'adjective', cloze: 'The <b>right</b> answer is on the right side of the page.', gloss: /correcto|bien/i, glossText: 'correcto' },
    { requiredSurface: 'right', occurrence: 2, key: 'right', lemma: 'right', pos: 'adjective', cloze: 'The right answer is on the <b>right</b> side of the page.', gloss: /derech/i, glossText: 'derecha' },
  ] },
  { id: '4-turn-off-turned-him-off', sentence: 'He turned off the TV because the show turned him off.', occurrences: [
    { requiredSurface: 'turned off', occurrence: 1, key: 'turn off', lemma: 'turn off', pos: 'verb', cloze: 'He <b>turned off</b> the TV because the show turned him off.', gloss: /apag/i, glossText: 'apagar' },
    { requiredSurface: 'turned', occurrence: 1, key: 'turn off', lemma: 'turn off', pos: 'verb', cloze: 'He turned off the TV because the show <b>turned</b> him <b>off</b>.', gloss: /desagrad|repel|disgust/i, glossText: 'desagradar' },
  ] },
  { id: '5-runs-company-runs-morning', sentence: 'He runs a company and runs every morning.', occurrences: [
    { requiredSurface: 'runs', occurrence: 1, key: 'run', lemma: 'run', pos: 'verb', cloze: 'He <b>runs</b> a company and runs every morning.', gloss: /dirig|gestion|administr/i, glossText: 'dirigir' },
    { requiredSurface: 'runs', occurrence: 2, key: 'run', lemma: 'run', pos: 'verb', cloze: 'He runs a company and <b>runs</b> every morning.', gloss: /corre|correr/i, glossText: 'correr' },
  ] },
  { id: '6-watches-birds-watches-shop', sentence: 'He watches birds; the watches in the shop are expensive.', occurrences: [
    { requiredSurface: 'watches', occurrence: 1, key: 'watch', lemma: 'watch', pos: 'verb', cloze: 'He <b>watches</b> birds; the watches in the shop are expensive.', gloss: /mirar|ver|observ/i, glossText: 'mirar' },
    { requiredSurface: 'watches', occurrence: 2, key: 'watch', lemma: 'watch', pos: 'noun', cloze: 'He watches birds; the <b>watches</b> in the shop are expensive.', gloss: /reloj/i, glossText: 'reloj' },
  ] },
  { id: '7-left-left', sentence: 'She left early and left her keys on the table.', note: 'Limitación semántica declarada: leave+early vs leave+object no se desambigua automáticamente; la identidad de ocurrencia, offsets, POS, lema, MWE y cloze sí.', occurrences: [
    { requiredSurface: 'left', occurrence: 1, key: 'leave', lemma: 'leave', pos: 'verb', cloze: 'She <b>left</b> early and left her keys on the table.', gloss: null, glossText: 'salir', semanticLimited: true },
    { requiredSurface: 'left', occurrence: 2, key: 'leave', lemma: 'leave', pos: 'verb', cloze: 'She left early and <b>left</b> her keys on the table.', gloss: null, glossText: 'dejar', semanticLimited: true },
  ] },
  { id: '8-id-dots', sentence: 'Show your I.D. please.', occurrences: [
    { requiredSurface: 'I.D.', occurrence: 1, key: 'id', lemma: 'id', pos: 'noun', cloze: 'Show your <b>I.D.</b> please.', gloss: /identificaci/i, glossText: 'identificación' },
  ] },
  { id: '9-talkin', sentence: "He was talkin' about it.", occurrences: [
    { requiredSurface: "talkin'", occurrence: 1, key: 'talk', lemma: 'talk', pos: 'verb', cloze: 'He was <b>talkin&#39;</b> about it.', gloss: /habl/i, glossText: 'hablar' },
  ] },
  { id: '10-turn-television-off', sentence: 'Can you turn the television off?', occurrences: [
    { requiredSurface: 'turn', occurrence: 1, key: 'turn off', lemma: 'turn off', pos: 'verb', cloze: 'Can you <b>turn</b> the television <b>off</b>?', gloss: /apag/i, glossText: 'apagar' },
  ] },
];

describe('r4a occurrence matrix artifact', () => {
  it('writes docs/reports/r4a-occurrence-matrix.{json,md}', async () => {
    const reports: any[] = [];
    for (const c of CASES) {
      const tokensAll = c.occurrences.map((o) => {
        const all = tokenizeSentence(c.sentence).filter((t) => t.kind !== 'punct' && t.text === o.requiredSurface);
        const tok = all[o.occurrence - 1];
        if (!tok) throw new Error(`token ${o.requiredSurface}#${o.occurrence} missing in ${c.id}`);
        return tok;
      });
      const entryRows: any[] = [];
      const cacheKeys: string[] = [];
      const mod = await import('../../src/background/enrichment/orchestrator');
      for (let i = 0; i < c.occurrences.length; i += 1) {
        const expected = c.occurrences[i]!;
        const tok = tokensAll[i]!;
        const target = targetFromToken(tok, c.sentence)!;
        const entry = lookupDictionary(target.lookupKey);
        const partial: SourcePartial = entry ? {
          translations: entry.translation ? [entry.translation] : [],
          definitions: entry.monolingual ? [entry.monolingual] : [],
        } : {};
        const merged = mergeFields(tok.key, [{ source: src('bundled'), partial }], {
          sourceLang: 'en', targetLang: 'es', timeoutMs: 1000, sentence: c.sentence, target,
        } as EnrichmentContext);
        const domains = [...collectContextDomains({ sentence: c.sentence, token: tok.key, target })];
        const spans = target.spans ?? [{ start: target.startOffset, end: target.endOffset }];
        const clozeHtml = buildClozeHtml({ sentence: c.sentence, token: target.lookupKey, surface: target.surface, spans });
        const identity = wordIdentity({
          token: target.lookupKey, lang: 'en',
          kind: target.lookupKey.includes(' ') ? 'expression' : 'word',
        });
        const key = mod.makeCacheKey(tok.key, {
          sourceLang: 'en', targetLang: 'es', sentence: c.sentence, timeoutMs: 1000, target,
        } as EnrichmentContext, { enabled: false } as never, 'popover');
        cacheKeys.push(key);
        const publishedGloss = (merged.vip.sense?.contextualGloss
          ?? merged.entry?.translation?.split(/\s*[·;]\s*/)[0]
          ?? '').trim();
        entryRows.push({
          surface: target.surface,
          occurrenceIndex: target.occurrenceIndex,
          startOffset: target.startOffset,
          endOffset: target.endOffset,
          spans: target.spans ?? null,
          slice: c.sentence.slice(target.startOffset, target.endOffset),
          lookupKey: target.lookupKey,
          lemma: target.lemma,
          lexicalUnit: target.lexicalUnit,
          polarity: target.polarity ?? null,
          pos: sentencePosHint(target.lookupKey, c.sentence, target),
          clozeHtml,
          expectedCloze: expected.cloze,
          clozeMatchesExpected: clozeHtml === expected.cloze,
          gloss: merged.entry?.translation ?? null,
          bilingual: merged.entry?.bilingual ?? null,
          definition: merged.entry?.monolingual ?? null,
          expectedGloss: expected.gloss ? String(expected.gloss) : null,
          glossMatches: expected.gloss ? expected.gloss.test(merged.entry?.translation ?? '') : null,
          semanticLimited: Boolean(expected.semanticLimited),
          senseConfidence: merged.vip.sense?.confidence ?? null,
          evidenceClasses: merged.vip.sense?.evidenceClasses ?? null,
          domains,
          persistentIdentityKey: identity.key,
          publishedPrimaryGloss: publishedGloss || null,
          senseTag: publishedGloss ? senseTag(publishedGloss) : null,
        });
      }
      reports.push({
        id: c.id,
        sentence: c.sentence,
        note: c.note ?? null,
        occurrences: entryRows,
        cacheKeysDistinct: new Set(cacheKeys).size === cacheKeys.length,
        persistentIdentitySameKey: new Set(entryRows.map((r) => r.persistentIdentityKey)).size === 1,
      });
    }

    const payload = {
      version: 'r4a-occurrence-matrix-v2-r4a1',
      generatedAt: new Date().toISOString(),
      generator: 'tests/probes/r4a-occurrence-matrix.probe.ts',
      contract: {
        target: 'surface + lookupKey + lemma + lexicalUnit + startOffset/endOffset UTF-16 + occurrenceIndex + optional discontinuous spans + polarity',
        contextIdentity: 'cache key includes occurrence target + decision signature (12 parts); offsets not in persistent vocabulary identity',
        persistentIdentity: 'wordIdentity(key/kind/lang) + senseTag(gloss) for duplicate/sense separation',
        cloze: 'exact shared spans writer; invalid spans fall back to escaped sentence',
      },
      cases: reports,
      totals: {
        cases: reports.length,
        occurrences: reports.reduce((n, c) => n + c.occurrences.length, 0),
        exactCloze: reports.reduce((n, c) => n + c.occurrences.filter((o: any) => o.clozeMatchesExpected).length, 0),
        glossMatched: reports.reduce((n, c) => n + c.occurrences.filter((o: any) => o.glossMatches === true).length, 0),
        glossEvaluated: reports.reduce((n, c) => n + c.occurrences.filter((o: any) => o.glossMatches !== null).length, 0),
      },
    };
    const outDir = resolve(ROOT, 'docs/reports');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(resolve(outDir, 'r4a-occurrence-matrix.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8');
    const lines: string[] = [
      '# R4A — Matriz de 10 casos de ocurrencias y semántica',
      '',
      `Generado por \`${payload.generator}\` (motor actual, sin mocks).`,
      '',
      '| # | Caso | Superficie | # | Offsets (UTF-16) | lookupKey / lema | POS | Spans | Cloze | Glosa | Sentido/identidad |',
      '|---|---|---|---:|---|---|---|---|---|---|---|',
    ];
    for (const c of reports) {
      for (const o of c.occurrences) {
        const spans = o.spans ? o.spans.map((s: any) => `${s.start}-${s.end}`).join(', ') : `${o.startOffset}-${o.endOffset}`;
        lines.push(`| ${c.id.split('-')[0]} | \`${c.sentence}\` | \`${o.surface}\` | ${o.occurrenceIndex} | ${o.startOffset}-${o.endOffset} | ${o.lookupKey} / ${o.lemma} | ${o.pos} | ${spans} | \`${o.clozeHtml}\` | ${o.gloss ?? '—'} | ${o.semanticLimited ? 'limitación declarada' : `tag \`${o.senseTag}\``} |`);
      }
    }
    lines.push('', '## Limitaciones declaradas', '');
    for (const c of reports.filter((x) => x.note)) lines.push(`- **${c.id}**: ${c.note}`);
    lines.push('', '## Guardado y duplicados', '',
      'La prueba unitaria `tests/unit/r4a-occurrence-matrix.test.ts` recorre las 17 ocurrencias por `capture-orchestrator`, comprobando el cloze guardado, la glosa, la etiqueta `kivara::sense::…`, el `allowDuplicate` solo en `forceNewSense` y que el target llegue intacto a `runEnrichment`.');
    writeFileSync(resolve(outDir, 'r4a-occurrence-matrix.md'), lines.join('\n') + '\n', 'utf8');
    console.log('MATRIX', JSON.stringify(payload.totals));
    console.log('WROTE docs/reports/r4a-occurrence-matrix.{json,md}');
  });
});
