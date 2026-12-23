import { describe, expect, it } from 'vitest';
import { tokenizeSentence } from '../../src/content/nlp/tokenize';
import { lookupDictionary } from '../../src/content/nlp/dictionary';
import { targetFromToken } from '../../src/content/nlp/lexical-target';
import { buildResolvedSense } from '../../src/background/enrichment/sense';

const words = (s: string) => tokenizeSentence(s).filter((t) => t.kind !== 'punct' && t.text.trim());
const tok = (s: string, text: string) => words(s).find((t) => t.text.toLowerCase() === text.toLowerCase())!;

describe('R4A Bloque 4 — contracciones, polaridad y claves semánticas', () => {
  it("Don't conserva la negación en lookupKey/polaridad y no resuelve como 'sí'", () => {
    const t = tok("Don't touch the stove.", "Don't");
    expect(t).toBeDefined();
    expect(t.lookupKey).toBe("don't");
    expect(t.lexicalUnit).toBe("don't");
    expect(t.lemma).toBe('do');
    expect(t.polarity).toBe('negative');
    expect(t.expansion).toBe('do not');
    expect(lookupDictionary(t.lookupKey!)).toMatchObject({ translation: 'no' });
    const target = targetFromToken(t, "Don't touch the stove.")!;
    expect(target).toMatchObject({
      surface: "Don't", lookupKey: "don't", lexicalUnit: "don't", lemma: 'do', polarity: 'negative',
    });
    const positive = tok('Do touch the stove.', 'Do');
    expect(positive.polarity).toBe('affirmative');
    expect(positive.lookupKey ?? positive.key).toBe('do');
    expect(targetFromToken(positive, 'Do touch the stove.')!.polarity).toBe('affirmative');
  });

  const pairs: Array<[string, string, string, string]> = [
    // affirmative, negative surface, root lemma, expansion
    ['can', "can't", 'can', 'can not'],
    ['will', "won't", 'will', 'will not'],
    ['could', "couldn't", 'could', 'could not'],
    ['should', "shouldn't", 'should', 'should not'],
    ['would', "wouldn't", 'would', 'would not'],
    ['is', "isn't", 'be', 'is not'],
    ['are', "aren't", 'be', 'are not'],
    ['was', "wasn't", 'be', 'was not'],
    ['were', "weren't", 'be', 'were not'],
    ['have', "haven't", 'have', 'have not'],
    ['has', "hasn't", 'have', 'has not'],
    ['had', "hadn't", 'have', 'had not'],
    ['must', "mustn't", 'must', 'must not'],
    ['ought', "oughtn't", 'ought', 'ought not'],
    ['need', "needn't", 'need', 'need not'],
    ['might', "mightn't", 'might', 'might not'],
  ];
  const hasSpanishNegation = (text: string) => /(?:^|\s)(?:no|nunca|jamás|jamas|ni|nada|nadie|ning[uú]n|ninguna|tampoco|sin)(?=\s|$)/i.test(text);
  for (const [pos, neg, root, expansion] of pairs) {
    it(`${pos} / ${neg}: ${neg} conserva polaridad negativa y raíz ${root}`, () => {
      const nt = tok(`I ${neg} go.`, neg);
      expect(nt).toBeDefined();
      expect(nt.lookupKey).toBe(neg);
      expect(nt.lexicalUnit).toBe(neg);
      expect(nt.lemma).toBe(root);
      expect(nt.polarity).toBe('negative');
      expect(nt.expansion).toBe(expansion);
      const entry = lookupDictionary(nt.lookupKey!);
      expect(entry, `entrada ${neg}`).toBeDefined();
      expect((entry?.translation ?? '').trim()).not.toBe('');
      expect(entry?.translation).not.toBe('—');
      // R4A.1 G: la traducción publicada conserva la negación en español;
      // nunca shouldn't → deberá ni mustn't → debe.
      expect(hasSpanishNegation(entry?.translation ?? ''), `${neg} → ${entry?.translation}`).toBe(true);
      if (neg === "shouldn't") expect(entry?.translation).not.toMatch(/deber[aá]/i);
      if (neg === "mustn't") expect(entry?.translation).not.toMatch(/^(?:debe|deben)$/i);
      const pt = tok(`I ${pos} go.`, pos);
      expect(pt.polarity).toBe('affirmative');
      expect([pos, root]).toContain(pt.lookupKey ?? pt.key);
      expect(pt.lemma ?? root).toBe(root);
    });
  }

  it("Let's go no se convierte en let go; let go sigue siendo su propia MWE", () => {
    const toks = words("Let's go now.");
    expect(toks.map((t) => t.text)).toEqual(["Let's", 'go', 'now']);
    const lets = toks[0]!;
    expect(lets.key).toBe("let's");
    expect(lets.lookupKey).toBe("let's");
    expect(lets.lexicalUnit).toBe("let's");
    expect(lets.lemma).toBe('let');
    expect(lets.expansion).toBe('let us');
    expect(lets.polarity).toBe('affirmative');
    const letGo = tok('Let go of it.', 'Let go');
    expect(letGo).toBeDefined();
    expect(letGo.key).toBe('let go');
    expect(letGo.kind).toBe('mwe');
  });

  it("contracciones ambiguas ('s, 'd) no imponen una expansión única", () => {
    const heGone = tok("He's gone.", "He's");
    const heTired = tok("He's tired.", "He's");
    for (const t of [heGone, heTired]) {
      expect(t.lookupKey).toBe("he's");
      expect(t.key).toBe("he's");
      expect(t.lemma).not.toBe('be');
      expect(t.lemma).not.toBe('have');
      expect(t.polarity).toBe('affirmative');
    }
    const idGone = tok("I'd gone.", "I'd");
    const idLike = tok("I'd like it.", "I'd");
    for (const t of [idGone, idLike]) {
      expect(t.lookupKey).toBe("i'd");
      expect(t.lemma).not.toBe('had');
      expect(t.lemma).not.toBe('would');
    }
  });

  it("ain't no fuerza una expansión única; dunno conserva 'no sé'", () => {
    const aint = tok("That ain't fair.", "ain't");
    expect(aint.lookupKey).toBe("ain't");
    expect(aint.polarity).toBe('negative');
    expect(aint.expansion).toBeUndefined();
    expect(lookupDictionary("ain't")?.translation).toMatch(/no/i);
    const dunno = tok('I dunno where he went.', 'dunno');
    expect(dunno.lookupKey).toBe('dunno');
    expect(dunno.polarity).toBe('negative');
    expect(dunno.expansion).toBe('do not know');
    expect(lookupDictionary('dunno')?.translation).toMatch(/no sé/i);
  });

  it("Tell 'em usa la entrada curada 'em, no them→utiliza; them sigue siendo them", () => {
    const em = tok("Tell 'em the truth.", "'em");
    expect(em).toBeDefined();
    expect(em.key).toBe('them');
    expect(em.lookupKey).toBe("'em");
    expect(em.lexicalUnit).toBe("'em");
    expect(em.lemma).toBe('them');
    expect(em.polarity).toBe('affirmative');
    const entry = lookupDictionary(em.lookupKey!);
    expect(entry?.translation).toMatch(/les|los|las/i);
    expect(entry?.translation).not.toMatch(/utiliza/i);
    const them = tok('Tell them the truth.', 'them');
    expect(them.key).toBe('them');
    expect(them.lookupKey).toBe('them');
  });

  it('coulda / shoulda / woulda / c\'mon conservan forma, raíz y expansión', () => {
    for (const [surf, root, expansion] of [
      ['coulda', 'could', 'could have'],
      ['shoulda', 'should', 'should have'],
      ['woulda', 'would', 'would have'],
    ] as const) {
      const t = tok(`I ${surf} told you.`, surf);
      expect(t).toBeDefined();
      expect(t.lookupKey).toBe(surf);
      expect(t.lexicalUnit).toBe(surf);
      expect(t.lemma).toBe(root);
      expect(t.expansion).toBe(expansion);
      expect(t.polarity).toBe('affirmative');
    }
    const cmon = tok("C'mon, we're late.", "C'mon");
    expect(cmon.lookupKey).toBe("c'mon");
    expect(cmon.lemma).toBe('come on');
    expect(cmon.polarity).toBe('affirmative');
  });

  it('apóstrofes ASCII y tipográficos producen la misma clave canónica', () => {
    const typo = tok('Don\u2019t touch the stove.', 'Don\u2019t');
    expect(typo.lookupKey).toBe("don't");
    expect(typo.lemma).toBe('do');
    expect(typo.polarity).toBe('negative');
    const lets = tok('Let\u2019s go now.', 'Let\u2019s');
    expect(lets.lookupKey).toBe("let's");
    expect(lets.key).toBe("let's");
  });

  it('striker, driver, teacher y player no se degradan por sufijo -er', () => {
    for (const [sentence, surface] of [
      ['The striker scored twice.', 'striker'],
      ['The driver stopped the car.', 'driver'],
      ['The teacher explained it.', 'teacher'],
      ['The player scored.', 'player'],
    ] as const) {
      const t = tok(sentence, surface);
      expect(t.key).toBe(surface);
      expect(t.key).not.toBe('strike');
      expect(t.key).not.toBe('drive');
      expect(t.key).not.toBe('teach');
      expect(t.key).not.toBe('play');
    }
    // Un comparativo real sigue resolviendo si hace falta (faster → fast).
    const fast = tok('This car is faster.', 'faster');
    expect(['faster', 'fast']).toContain(fast.key);
  });
});

describe('R4A.1 Bloque G — diccionario curado y contracciones negativas traducidas', () => {
  it('entradas curadas presentes y con glosa español correcta', () => {
    const expected: Array<[string, RegExp]> = [
      ["shouldn't", /no deber/i], ["mustn't", /no debe/i], ["weren't", /no (?:eran|estaban|fueron)/i],
      ["hasn't", /no (?:ha|tiene)/i], ["hadn't", /no (?:había|habia|tenía|tenia)/i],
      ["oughtn't", /no deber/i], ["needn't", /no (?:hace falta|necesita)/i], ["mightn't", /no/i],
      ['dunno', /no sé/i], ['should', /debería/i], ['shall', /deber|vamos/i],
      ["aren't", /no (?:son|somos|están|estan|estamos)/i], ["wasn't", /no (?:era|estaba|fue)/i],
      ['carry', /llevar|cargar|transportar/i], ['booked', /reserv/i], ['parked', /aparc|estacion/i],
      ['left', /izquierd|dej|sali/i], ['present', /presente|regalo/i], ['kind', /tipo|amable/i],
      ['spring', /primavera|manantial|resorte/i], ['train', /tren|entren/i], ['nail', /uña|clavo/i],
      ['waved', /salud|agit|onde/i],
    ];
    for (const [word, re] of expected) {
      const entry = lookupDictionary(word);
      expect(entry, `entrada ${word}`).toBeDefined();
      expect(entry?.translation ?? '', `${word} → ${entry?.translation}`).toMatch(re);
      expect(entry?.translation ?? '').not.toBe('—');
    }
    // Las traducciones defectuosas concretas no reaparecen.
    expect(lookupDictionary('should')?.translation).not.toMatch(/^deberá/i);
    expect(lookupDictionary('shall')?.translation).not.toMatch(/^obligatoria/i);
    expect(lookupDictionary('carry')?.translation).not.toMatch(/devenga/i);
    expect(lookupDictionary('arent')?.translation ?? lookupDictionary("aren't")?.translation).not.toBe('no somos');
    expect(lookupDictionary('wasn')?.translation ?? lookupDictionary("wasn't")?.translation).not.toBe('no fuera');
  });
});

describe('R4A Bloque 4/5 — ResolvedSense conserva la identidad de la ocurrencia', () => {
  it('una contracción negativa no pierde lemma/lexicalUnit del target en el sentido resuelto', () => {
    const sentence = "Don't touch the stove.";
    const t = tok(sentence, "Don't");
    const target = targetFromToken(t, sentence)!;
    const sense = buildResolvedSense({
      token: target.lookupKey,
      sentence,
      target,
      targetLang: 'es',
      glosses: ['no'],
      definitions: [],
    });
    expect(sense.lexicalUnit).toBe("don't");
    expect(sense.lemma).toBe('do');
    expect(sense.surface).toBe("Don't");
  });

  it('una apócope conserva lemma curado (them) y surface original', () => {
    const sentence = 'Give ’em a break.';
    const t = tok(sentence, '’em');
    const target = targetFromToken(t, sentence)!;
    const sense = buildResolvedSense({
      token: target.lookupKey,
      sentence,
      target,
      targetLang: 'es',
      glosses: ['los'],
      definitions: [],
    });
    expect(sense.lexicalUnit).toBe("'em");
    expect(sense.lemma).toBe('them');
    expect(sense.surface).toBe('’em');
  });
});
