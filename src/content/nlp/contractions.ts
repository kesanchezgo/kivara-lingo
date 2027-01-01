/**
 * R4A Bloque 4 — contracciones, negación y polaridad.
 *
 * Una contracción negativa puede compartir raíz verbal con su auxiliar
 * afirmativo (`do` / `don't`), pero la resolución contextual debe usar la
 * entrada negativa curada (`lookupKey = "don't"`) y conservar la polaridad
 * negativa. Las contracciones ambiguas (`'s`, `'d`) NO imponen una única
 * expansión sin contexto.
 */
export type LexicalPolarity = 'affirmative' | 'negative' | 'unknown';

export interface ContractionInfo {
  /** Clave canónica de diccionario/resolución (apóstrove ASCII). */
  lookupKey: string;
  /** Lema morfológico/raíz cuando es inequívoco (p. ej. don't → do). */
  lemma?: string;
  /** Unidad léxica contextual (la contracción canónica). */
  lexicalUnit: string;
  polarity: LexicalPolarity;
  /** Expansión inequívoca; ausente en contracciones ambiguas o negaciones ambiguas. */
  expansion?: string;
  ambiguous?: boolean;
}

const APOSTROPHE_RE = /[\u2018\u2019\u02BC]/g;

function foldApostrophes(value: string): string {
  const lower = value.trim().toLowerCase();
  if (lower.includes('\u2018') || lower.includes('\u2019') || lower.includes('\u02bc')) {
    return lower.replace(APOSTROPHE_RE, "'");
  }
  return lower;
}

const INFO: Record<string, ContractionInfo> = {
  "don't": { lookupKey: "don't", lemma: 'do', lexicalUnit: "don't", polarity: 'negative', expansion: 'do not' },
  "doesn't": { lookupKey: "doesn't", lemma: 'do', lexicalUnit: "doesn't", polarity: 'negative', expansion: 'does not' },
  "didn't": { lookupKey: "didn't", lemma: 'do', lexicalUnit: "didn't", polarity: 'negative', expansion: 'did not' },
  "isn't": { lookupKey: "isn't", lemma: 'be', lexicalUnit: "isn't", polarity: 'negative', expansion: 'is not' },
  "aren't": { lookupKey: "aren't", lemma: 'be', lexicalUnit: "aren't", polarity: 'negative', expansion: 'are not' },
  "wasn't": { lookupKey: "wasn't", lemma: 'be', lexicalUnit: "wasn't", polarity: 'negative', expansion: 'was not' },
  "weren't": { lookupKey: "weren't", lemma: 'be', lexicalUnit: "weren't", polarity: 'negative', expansion: 'were not' },
  "haven't": { lookupKey: "haven't", lemma: 'have', lexicalUnit: "haven't", polarity: 'negative', expansion: 'have not' },
  "hasn't": { lookupKey: "hasn't", lemma: 'have', lexicalUnit: "hasn't", polarity: 'negative', expansion: 'has not' },
  "hadn't": { lookupKey: "hadn't", lemma: 'have', lexicalUnit: "hadn't", polarity: 'negative', expansion: 'had not' },
  "won't": { lookupKey: "won't", lemma: 'will', lexicalUnit: "won't", polarity: 'negative', expansion: 'will not' },
  "wouldn't": { lookupKey: "wouldn't", lemma: 'would', lexicalUnit: "wouldn't", polarity: 'negative', expansion: 'would not' },
  "can't": { lookupKey: "can't", lemma: 'can', lexicalUnit: "can't", polarity: 'negative', expansion: 'can not' },
  "couldn't": { lookupKey: "couldn't", lemma: 'could', lexicalUnit: "couldn't", polarity: 'negative', expansion: 'could not' },
  "shouldn't": { lookupKey: "shouldn't", lemma: 'should', lexicalUnit: "shouldn't", polarity: 'negative', expansion: 'should not' },
  "mustn't": { lookupKey: "mustn't", lemma: 'must', lexicalUnit: "mustn't", polarity: 'negative', expansion: 'must not' },
  "oughtn't": { lookupKey: "oughtn't", lemma: 'ought', lexicalUnit: "oughtn't", polarity: 'negative', expansion: 'ought not' },
  "needn't": { lookupKey: "needn't", lemma: 'need', lexicalUnit: "needn't", polarity: 'negative', expansion: 'need not' },
  "mightn't": { lookupKey: "mightn't", lemma: 'might', lexicalUnit: "mightn't", polarity: 'negative', expansion: 'might not' },
  cannot: { lookupKey: 'cannot', lemma: 'can', lexicalUnit: 'cannot', polarity: 'negative', expansion: 'can not' },
  "ain't": { lookupKey: "ain't", lexicalUnit: "ain't", polarity: 'negative', ambiguous: true },
  dunno: { lookupKey: 'dunno', lemma: 'know', lexicalUnit: 'dunno', polarity: 'negative', expansion: 'do not know' },
  "'em": { lookupKey: "'em", lemma: 'them', lexicalUnit: "'em", polarity: 'affirmative' },
  "'til": { lookupKey: "'til", lemma: 'until', lexicalUnit: "'til", polarity: 'affirmative' },
  "'cause": { lookupKey: "'cause", lemma: 'because', lexicalUnit: "'cause", polarity: 'affirmative' },
  "'bout": { lookupKey: "'bout", lemma: 'about', lexicalUnit: "'bout", polarity: 'affirmative' },
  "'round": { lookupKey: "'round", lemma: 'around', lexicalUnit: "'round", polarity: 'affirmative' },
  "let's": { lookupKey: "let's", lemma: 'let', lexicalUnit: "let's", polarity: 'affirmative', expansion: 'let us' },
  "c'mon": { lookupKey: "c'mon", lemma: 'come on', lexicalUnit: "c'mon", polarity: 'affirmative', expansion: 'come on' },
  coulda: { lookupKey: 'coulda', lemma: 'could', lexicalUnit: 'coulda', polarity: 'affirmative', expansion: 'could have' },
  shoulda: { lookupKey: 'shoulda', lemma: 'should', lexicalUnit: 'shoulda', polarity: 'affirmative', expansion: 'should have' },
  woulda: { lookupKey: 'woulda', lemma: 'would', lexicalUnit: 'woulda', polarity: 'affirmative', expansion: 'would have' },
  // Contracciones ambiguas: se conserva la forma y no se fuerza be/have o had/would.
  "he's": { lookupKey: "he's", lexicalUnit: "he's", polarity: 'affirmative', ambiguous: true },
  "she's": { lookupKey: "she's", lexicalUnit: "she's", polarity: 'affirmative', ambiguous: true },
  "it's": { lookupKey: "it's", lexicalUnit: "it's", polarity: 'affirmative', ambiguous: true },
  "that's": { lookupKey: "that's", lexicalUnit: "that's", polarity: 'affirmative', ambiguous: true },
  "there's": { lookupKey: "there's", lexicalUnit: "there's", polarity: 'affirmative', ambiguous: true },
  "what's": { lookupKey: "what's", lexicalUnit: "what's", polarity: 'affirmative', ambiguous: true },
  "who's": { lookupKey: "who's", lexicalUnit: "who's", polarity: 'affirmative', ambiguous: true },
  "here's": { lookupKey: "here's", lexicalUnit: "here's", polarity: 'affirmative', ambiguous: true },
  "where's": { lookupKey: "where's", lexicalUnit: "where's", polarity: 'affirmative', ambiguous: true },
  "i'm": { lookupKey: "i'm", lexicalUnit: "i'm", polarity: 'affirmative', ambiguous: true },
  "i've": { lookupKey: "i've", lexicalUnit: "i've", polarity: 'affirmative', ambiguous: true },
  "i'll": { lookupKey: "i'll", lexicalUnit: "i'll", polarity: 'affirmative', ambiguous: true },
  "i'd": { lookupKey: "i'd", lexicalUnit: "i'd", polarity: 'affirmative', ambiguous: true },
  "you're": { lookupKey: "you're", lexicalUnit: "you're", polarity: 'affirmative', ambiguous: true },
  "you've": { lookupKey: "you've", lexicalUnit: "you've", polarity: 'affirmative', ambiguous: true },
  "you'll": { lookupKey: "you'll", lexicalUnit: "you'll", polarity: 'affirmative', ambiguous: true },
  "you'd": { lookupKey: "you'd", lexicalUnit: "you'd", polarity: 'affirmative', ambiguous: true },
  "we're": { lookupKey: "we're", lexicalUnit: "we're", polarity: 'affirmative', ambiguous: true },
  "we've": { lookupKey: "we've", lexicalUnit: "we've", polarity: 'affirmative', ambiguous: true },
  "we'll": { lookupKey: "we'll", lexicalUnit: "we'll", polarity: 'affirmative', ambiguous: true },
  "we'd": { lookupKey: "we'd", lexicalUnit: "we'd", polarity: 'affirmative', ambiguous: true },
  "they're": { lookupKey: "they're", lexicalUnit: "they're", polarity: 'affirmative', ambiguous: true },
  "they've": { lookupKey: "they've", lexicalUnit: "they've", polarity: 'affirmative', ambiguous: true },
  "they'll": { lookupKey: "they'll", lexicalUnit: "they'll", polarity: 'affirmative', ambiguous: true },
  "they'd": { lookupKey: "they'd", lexicalUnit: "they'd", polarity: 'affirmative', ambiguous: true },
  "he'll": { lookupKey: "he'll", lexicalUnit: "he'll", polarity: 'affirmative', ambiguous: true },
  "he'd": { lookupKey: "he'd", lexicalUnit: "he'd", polarity: 'affirmative', ambiguous: true },
  "she'll": { lookupKey: "she'll", lexicalUnit: "she'll", polarity: 'affirmative', ambiguous: true },
  "she'd": { lookupKey: "she'd", lexicalUnit: "she'd", polarity: 'affirmative', ambiguous: true },
  "it'll": { lookupKey: "it'll", lexicalUnit: "it'll", polarity: 'affirmative', ambiguous: true },
  "it'd": { lookupKey: "it'd", lexicalUnit: "it'd", polarity: 'affirmative', ambiguous: true },
};

const NEGATIVE_WORDS = new Set([
  'not', 'never', 'no', 'nothing', 'nobody', 'none', 'neither', 'nor', 'without',
  'hardly', 'barely', 'scarcely', "nothin'", 'nothin\u2019',
]);

export function contractionInfo(surface: string): ContractionInfo | null {
  const key = foldApostrophes(surface);
  return INFO[key] ?? null;
}

/** Polaridad de la unidad léxica objetivo (negativa explícita o afirmativa). */
export function tokenPolarity(
  surface: string,
  known: ContractionInfo | null = contractionInfo(surface),
): LexicalPolarity {
  if (known) return known.polarity;
  const key = foldApostrophes(surface);
  if (NEGATIVE_WORDS.has(key)) return 'negative';
  return 'affirmative';
}
