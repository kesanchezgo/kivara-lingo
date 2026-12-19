/**
 * Bloque 4 — Elisiones orales de subtítulos y phrasal verbs separables.
 *
 * RED antes de tocar producción:
 *  - `-in'` (talkin', nothin', runnin', goin', doin', somethin', lookin')
 *    resuelve con el lema real (talk, nothing, run, go, do, something, look).
 *  - Aféresis con apóstrofe inicial cerradas ('til, 'cause, 'em, 'bout,
 *    'round) son UN token; las comillas simples de diálogo ('hello') NO.
 *  - Contracciones coloquiales (c'mon, dunno, lemme, gimme, kinda, sorta,
 *    outta) tienen entrada limpia en el bundle.
 *  - Phrasal verbs separables ("turn it off", "pick him up", "let me down",
 *    "figure this out") enlazan el verbo/partícula al verbo frasal sin
 *    comerse el pronombre intermedio ni romper los índices.
 */
import { describe, expect, it } from 'vitest';
import { tokenizeSentence } from '../../src/content/nlp/tokenize';
import { lemmaCandidates } from '../../src/content/nlp/lemma';
import { lookupDictionary } from '../../src/content/nlp/dictionary';

describe('Bloque 4 — elisiones -in\'', () => {
  it('lemmaCandidates genera la forma -ing y aplica la lematización normal', () => {
    expect(lemmaCandidates("talkin'")).toContain('talk');
    expect(lemmaCandidates("talkin'")[0]).toBe("talkin'");
    expect(lemmaCandidates("nothin'")).toContain('nothing');
    expect(lemmaCandidates("runnin'")).toContain('run');
    expect(lemmaCandidates("goin'")).toContain('go');
    expect(lemmaCandidates("doin'")).toContain('do');
    expect(lemmaCandidates("lookin'")).toContain('look');
  });

  it('"Nothin\' happened." tokeniza nothin\' como known con lemma nothing', () => {
    const tokens = tokenizeSentence("Nothin' happened.");
    const tok = tokens.find((t) => t.text.toLowerCase() === "nothin'");
    expect(tok).toBeDefined();
    expect(tok?.kind).toBe('known');
    expect(tok?.lemma).toBe('nothing');
    expect(tok?.key).toBe('nothing');
  });

  it('"What are you talkin\' about?" resuelve talkin\' con lemma talk', () => {
    const tokens = tokenizeSentence("What are you talkin' about?");
    const tok = tokens.find((t) => t.text.toLowerCase() === "talkin'");
    expect(tok).toBeDefined();
    expect(tok?.kind).toBe('known');
    expect(tok?.lemma).toBe('talk');
    expect(tok?.key).toBe('talk');
  });

  it('"runnin\'" resuelve run y "somethin\'" something', () => {
    const run = tokenizeSentence("He's runnin' away.").find((t) => t.text.toLowerCase() === "runnin'");
    expect(run?.lemma).toBe('run');
    const some = tokenizeSentence("I want somethin' else.").find((t) => t.text.toLowerCase() === "somethin'");
    expect(some?.lemma).toBe('something');
  });
});

describe('Bloque 4 — aféresis con apóstrofe inicial', () => {
  it("'til, 'cause, 'em, 'bout, 'round son UN token known", () => {
    for (const [surface, lemma] of [["'til", 'until'], ["'cause", 'because'], ["'em", 'them'], ["'bout", 'about'], ["'round", 'around']] as const) {
      const tokens = tokenizeSentence(`Wait ${surface} tomorrow.`);
      const tok = tokens.find((t) => t.text.toLowerCase() === surface);
      expect(tok, `token ${surface}`).toBeDefined();
      expect(tok?.kind, `${surface} debe ser known`).toBe('known');
      // La entrada del bundle traduce la elisión; la key apunta al lema real.
      expect(tok?.key).toBe(lemma);
    }
  });

  it("comillas simples de diálogo: 'hello' NO es una contracción", () => {
    const tokens = tokenizeSentence("She said 'hello' to me.");
    const word = tokens.find((t) => t.text === 'hello');
    expect(word, 'hello debe ser token de palabra').toBeDefined();
    expect(word?.kind).toBe('known');
    // Las comillas quedan como tokens de puntuación, nunca pegadas a la palabra.
    expect(tokens.some((t) => t.text === "'")).toBe(true);
    expect(tokens.some((t) => t.text === "'hello'" && t.kind !== 'punct')).toBe(false);
  });

  it('las contracciones coloquiales tienen entrada limpia', () => {
    for (const word of ["'til", "'cause", "'em", "'bout", "'round", "c'mon", 'dunno', 'lemme', 'gimme', 'kinda', 'sorta', 'outta']) {
      const entry = lookupDictionary(word);
      expect(entry, `entrada de ${word}`).toBeDefined();
      expect(entry?.translation, `translation de ${word}`).toBeTruthy();
      expect(entry?.translation).not.toBe('—');
    }
  });
});

describe('Bloque 4 — phrasal verbs separables', () => {
  it('"Can you turn it off?" enlaza turn → turn off sin comerse el pronombre', () => {
    const tokens = tokenizeSentence('Can you turn it off?');
    const verb = tokens.find((t) => t.text.toLowerCase() === 'turn');
    const pronoun = tokens.find((t) => t.text.toLowerCase() === 'it');
    const particle = tokens.find((t) => t.text.toLowerCase() === 'off');
    expect(verb, 'verbo turn presente').toBeDefined();
    expect(pronoun, 'pronombre it presente').toBeDefined();
    expect(particle, 'partícula off presente').toBeDefined();
    expect(verb?.key).toBe('turn off');
    expect(verb?.lemma).toBe('turn off');
    expect(verb?.mweKind).toBe('phrasal');
    // El pronombre intermedio NO se lo come la expresión: sigue siendo su token.
    expect(pronoun?.text).toBe('it');
    expect(tokens.filter((t) => t.kind !== 'punct').length).toBe(5); // Can you turn it off
  });

  it('"Pick him up at eight." enlaza pick → pick up', () => {
    const tokens = tokenizeSentence('Pick him up at eight.');
    const verb = tokens.find((t) => t.text.toLowerCase() === 'pick');
    expect(verb?.key).toBe('pick up');
    expect(verb?.mweKind).toBe('phrasal');
    expect(tokens.find((t) => t.text.toLowerCase() === 'him')?.text).toBe('him');
  });

  it('"Don\'t let me down." enlaza let → let down', () => {
    const tokens = tokenizeSentence("Don't let me down.");
    const verb = tokens.find((t) => t.text.toLowerCase() === 'let');
    expect(verb?.key).toBe('let down');
    expect(verb?.mweKind).toBe('phrasal');
  });

  it('"Figure this out." enlaza figure → figure out con objeto this', () => {
    const tokens = tokenizeSentence('Figure this out.');
    const verb = tokens.find((t) => t.text.toLowerCase() === 'figure');
    expect(verb?.key).toBe('figure out');
    expect(verb?.mweKind).toBe('phrasal');
  });

  it('un verbo flexionado también enlaza ("turned it off" → turn off)', () => {
    const tokens = tokenizeSentence('She turned it off.');
    const verb = tokens.find((t) => t.text.toLowerCase() === 'turned');
    expect(verb?.key).toBe('turn off');
    expect(verb?.mweKind).toBe('phrasal');
  });

  it('con det + sustantivo ("turn the light off") enlaza turn → turn off', () => {
    const tokens = tokenizeSentence('Turn the light off.');
    const verb = tokens.find((t) => t.text.toLowerCase() === 'turn');
    expect(verb?.key).toBe('turn off');
    expect(verb?.mweKind).toBe('phrasal');
  });

  it('con puntuación entre medio NO enlaza ("turn, it off")', () => {
    const tokens = tokenizeSentence('Turn, it off.');
    const verb = tokens.find((t) => t.text.toLowerCase() === 'turn');
    expect(verb?.key).toBe('turn');
    expect(verb?.mweKind).toBeUndefined();
  });

  it('no enlaza si la combinación no es un phrasal del diccionario ("turn it on" sí, "turn it blue" no)', () => {
    const on = tokenizeSentence('Turn it on.');
    expect(on.find((t) => t.text.toLowerCase() === 'turn')?.key).toBe('turn on');
    const blue = tokenizeSentence('Turn it blue.');
    expect(blue.find((t) => t.text.toLowerCase() === 'turn')?.key).toBe('turn');
  });

  it('conserva todos los índices/textos de la frase original', () => {
    const tokens = tokenizeSentence('Can you turn it off?');
    expect(tokens.map((t) => t.text).join('')).toBe('Can you turn it off?');
  });
});
