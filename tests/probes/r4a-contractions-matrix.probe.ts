/**
 * R4A Bloque 4/10 — artefacto reproducible de contracciones negativas,
 * polaridad, lema/expansión y clave de resolución (diccionario bundled).
 */
// @vitest-environment node
import { describe, it } from 'vitest';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { tokenizeSentence } from '../../src/content/nlp/tokenize';
import { targetFromToken } from '../../src/content/nlp/lexical-target';
import { lookupDictionary } from '../../src/content/nlp/dictionary';

const ROOT = process.cwd();
const NEGATIVE_PAIRS: Array<[string, string, string, string]> = [
  ['do', "don't", 'do', 'do not'],
  ['can', "can't", 'can', 'can not'],
  ['will', "won't", 'will', 'will not'],
  ['could', "couldn't", 'could', 'could not'],
  ['should', "shouldn't", 'should', 'should not'],
  ['would', "wouldn't", 'would', 'would not'],
  ['is', "isn't", 'be', 'is not'],
  ['have', "haven't", 'have', 'have not'],
  ['must', "mustn't", 'must', 'must not'],
  ['are', "aren't", 'be', 'are not'],
  ['was', "wasn't", 'be', 'was not'],
  ['were', "weren't", 'be', 'were not'],
  ['has', "hasn't", 'have', 'has not'],
  ['had', "hadn't", 'have', 'had not'],
  ['ought', "oughtn't", 'ought', 'ought not'],
  ['need', "needn't", 'need', 'need not'],
  ['might', "mightn't", 'might', 'might not'],
];
const NEGATION_RE = /(?:^|\s)(?:no|nunca|jamás|jamas|ni|nada|nadie|ning[uú]n|ninguna|tampoco|sin)(?=\s|$)/i;
const OTHER: Array<{ sentence: string; surface: string; note: string }> = [
  { sentence: "That ain't fair.", surface: "ain't", note: 'negativa sin expansión única' },
  { sentence: 'I dunno where he went.', surface: 'dunno', note: 'negativa con expansión do not know' },
  { sentence: "Let's go now.", surface: "Let's", note: 'afirmativa let us; no se confunde con let go' },
  { sentence: "Tell 'em the truth.", surface: "'em", note: 'apócope afirmativa: lookup curado, lema them' },
  { sentence: 'I coulda told you.', surface: 'coulda', note: 'afirmativa could have' },
  { sentence: "C'mon, we're late.", surface: "C'mon", note: 'afirmativa come on' },
  { sentence: "He's gone.", surface: "He's", note: 'ambigua sin expansión forzada' },
  { sentence: "I'd like it.", surface: "I'd", note: 'ambigua sin expansión forzada' },
];

function tokFor(sentence: string, surface: string) {
  return tokenizeSentence(sentence).find((t) => t.kind !== 'punct'
    && t.text.toLowerCase() === surface.toLowerCase());
}

describe('r4a contractions artifact', () => {
  it('writes docs/reports/r4a-contractions-matrix.{json,md}', () => {
    const rows: any[] = [];
    for (const [positive, negative, root, expansion] of NEGATIVE_PAIRS) {
      const sentence = `I ${negative} go.`;
      const negTok = tokFor(sentence, negative)!;
      const target = targetFromToken(negTok, sentence)!;
      const entry = lookupDictionary(target.lookupKey);
      const posTok = tokFor(`I ${positive} go.`, positive)!;
      const translation = entry?.translation ?? '';
      const spanishNegationPreserved = NEGATION_RE.test(translation);
      rows.push({
        kind: 'negative-contraction',
        affirmative: positive,
        surface: negative,
        lookupKey: target.lookupKey,
        lexicalUnit: target.lexicalUnit,
        lemma: target.lemma,
        expansion: negTok.expansion ?? null,
        polarity: target.polarity,
        dictionaryTranslation: entry?.translation ?? null,
        publishedTranslation: translation || null,
        spanishNegationPreserved,
        expectedRoot: root,
        expectedExpansion: expansion,
        affirmativePolarity: posTok.polarity ?? null,
        affirmativeLookupKey: posTok.lookupKey ?? posTok.key ?? null,
        affirmativeLemma: posTok.lemma ?? null,
        passes: target.lookupKey === negative && target.lexicalUnit === negative
          && target.lemma === root && target.polarity === 'negative'
          && (negTok.expansion ?? null) === expansion
          && Boolean(translation) && translation !== '—'
          && spanishNegationPreserved
          && posTok.polarity === 'affirmative',
      });
    }
    for (const item of OTHER) {
      const tok = tokFor(item.sentence, item.surface)!;
      const target = targetFromToken(tok, item.sentence)!;
      const entry = lookupDictionary(target.lookupKey);
      rows.push({
        kind: item.note.includes('ambigua') ? 'ambiguous'
          : item.note.includes('negativa') ? 'negative-other' : 'affirmative-other',
        surface: item.surface,
        sentence: item.sentence,
        lookupKey: target.lookupKey,
        lexicalUnit: target.lexicalUnit,
        lemma: target.lemma,
        expansion: tok.expansion ?? null,
        polarity: target.polarity,
        dictionaryTranslation: entry?.translation ?? null,
        ambiguous: Boolean(tok.ambiguous),
        note: item.note,
        passes: Boolean(target.lookupKey) && Boolean(target.polarity)
          && (item.surface.toLowerCase() !== "ain't" || tok.expansion === undefined),
      });
    }
    const payload = {
      version: 'r4a-contractions-matrix-v2-r4a1',
      generatedAt: new Date().toISOString(),
      generator: 'tests/probes/r4a-contractions-matrix.probe.ts',
      rows,
      totals: { rows: rows.length, passed: rows.filter((r) => r.passes).length },
    };
    const outDir = resolve(ROOT, 'docs/reports');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(resolve(outDir, 'r4a-contractions-matrix.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8');
    const md = [
      '# R4A — Matriz de contracciones negativas, polaridad y claves semánticas',
      '',
      `Generado por \`${payload.generator}\` (tokenizer + target + diccionario bundled).`,
      '',
      '| Superficie | lookupKey | lexicalUnit | lema | expansión | polaridad | glosa | negación ES | afirmativa / nota | OK |',
      '|---|---|---|---|---|---|---|---|---|---|',
      ...rows.map((r) => `| \`${r.surface}\` | \`${r.lookupKey}\` | \`${r.lexicalUnit}\` | \`${r.lemma}\` | ${r.expansion ? `\`${r.expansion}\`` : '—'} | ${r.polarity} | ${r.dictionaryTranslation ?? '—'} | ${r.spanishNegationPreserved === undefined ? '—' : (r.spanishNegationPreserved ? 'sí' : 'NO')} | ${r.affirmative ? `${r.affirmative} (${r.affirmativePolarity})` : (r.note ?? '—')} | ${r.passes ? 'sí' : 'NO'} |`),
      '',
      `Total: **${payload.totals.passed}/${payload.totals.rows}** filas verificadas.`,
    ];
    writeFileSync(resolve(outDir, 'r4a-contractions-matrix.md'), md.join('\n') + '\n', 'utf8');
    console.log('CONTRACTIONS', JSON.stringify(payload.totals));
  });
});
