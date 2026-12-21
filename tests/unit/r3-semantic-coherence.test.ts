import { describe, expect, it } from 'vitest';
import { mergeFields } from '../../src/background/enrichment/merge';
import { collectContextDomains, buildResolvedSense } from '../../src/background/enrichment/sense';
import type { EnrichmentContext, EnrichmentSource, SourcePartial } from '../../src/background/enrichment/types';

function src(id: string): EnrichmentSource {
  return { id, label: id } as unknown as EnrichmentSource;
}

function merge(token: string, partials: Array<[string, SourcePartial]>, ctx: Partial<EnrichmentContext>) {
  return mergeFields(
    token,
    partials.map(([id, partial]) => ({ source: src(id), partial })),
    { sourceLang: 'en', targetLang: 'es', timeoutMs: 1000, ...ctx } as EnrichmentContext,
  );
}

describe('Ronda 3 — WSD por cláusula y proximidad', () => {
  it('una señal de otra cláusula no gobierna el sentido del objetivo', () => {
    expect([...collectContextDomains({ sentence: 'She wore a ring while making a phone call.', token: 'ring' })]).toEqual(['jewelry']);
    expect([...collectContextDomains({ sentence: 'He runs a company that makes running shoes.', token: 'runs' })]).toEqual(['manage']);
    expect([...collectContextDomains({ sentence: 'He runs a company that makes running shoes.', token: 'running' })]).toEqual(['motion']);
    expect([...collectContextDomains({ sentence: 'The light in this room is too bright.', token: 'light' })]).toEqual(['illumination']);
    expect([...collectContextDomains({ sentence: 'This suitcase is surprisingly light.', token: 'light' })]).toEqual(['weight_light']);
    expect([...collectContextDomains({ sentence: 'He turned off the TV because the show turned him off.', token: 'turn off' })]).toEqual(['device_switch']);
    expect([...collectContextDomains({ sentence: 'The company is running out of money.', token: 'running' })]).toEqual(['run_out']);
    expect([...collectContextDomains({ sentence: 'He was running when his phone started to ring.', token: 'running' })]).toEqual(['motion']);
    expect([...collectContextDomains({ sentence: 'You can bank on me.', token: 'bank' })]).toEqual(['trust_rely']);
    expect([...collectContextDomains({ sentence: "Wait 'til tomorrow.", token: 'wait' }).values()].sort()).toEqual(['calendar_time', 'wait_patience']);
  });

  it('la proximidad al objetivo decide entre dos dominios de la misma cláusula', () => {
    expect([...collectContextDomains({ sentence: 'The bank manager walked along the river.', token: 'bank' })]).toContain('finance');
    expect([...collectContextDomains({ sentence: 'Meet me by the river bank.', token: 'bank' })]).toEqual(['water_edge']);
    expect([...collectContextDomains({ sentence: 'The phone started to ring.', token: 'ring' })]).toEqual(['phone_ring_sound']);
    expect([...collectContextDomains({ sentence: 'Give me a ring tonight.', token: 'ring' })]).toEqual(['telephone']);
  });

  it('la negación no invierte el dominio del sentido', () => {
    expect([...collectContextDomains({ sentence: "She didn't turn off the TV.", token: 'turn off' })]).toEqual(['device_switch']);
    expect([...collectContextDomains({ sentence: "She didn't run the company.", token: 'run' })]).toEqual(['manage']);
  });

  it('nativeHint de traducción automática NO es evidencia de sentido; el subtítulo humano sí', () => {
    const mt = collectContextDomains({
      sentence: 'She went to the bank.',
      nativeHint: 'Ella fue al banco.',
      nativeHintKind: 'machine-translation',
    });
    expect(mt.size).toBe(0);
    const human = collectContextDomains({
      sentence: 'She went to the bank.',
      nativeHint: 'Ella fue al banco.',
      nativeHintKind: 'native-track',
    });
    expect([...human]).toEqual(['finance']);
  });
});

describe('Ronda 3 — ResolvedSense separa significados y no mezcla POS', () => {
  const ringBundle: SourcePartial = {
    translations: ['anillo · llamada, llamar · sonar'],
    definitions: ['A circular band worn on a finger; a phone call; to make a phone call; to produce a ringing sound.'],
  };

  it('ring telefónico: el campo principal no mezcla anillo ni sonar', () => {
    const m = merge('ring', [['bundled', ringBundle]], {
      sentence: 'Give me a ring tonight.',
      nativeHint: 'Llámame esta noche.',
    });
    expect(m.entry?.translation).toBe('llamada');
    expect(m.entry?.bilingual?.split(' · ')).toContain('llamada');
    expect(m.entry?.bilingual).not.toMatch(/anillo/);
    expect(m.entry?.bilingual).not.toMatch(/sonar/);
    expect(m.vip.sense?.alternativeTranslations).toEqual(expect.arrayContaining(['anillo', 'sonar']));
  });

  it('ring de timbre: sonar es compatible y llamar queda fuera del principal', () => {
    const m = merge('ring', [['bundled', ringBundle]], {
      sentence: 'The phone started to ring.',
      nativeHint: 'El teléfono empezó a sonar.',
    });
    expect(m.entry?.translation).toBe('sonar');
    expect(m.entry?.bilingual).not.toMatch(/llamar/);
    expect(m.vip.sense?.compatibleTranslations).toContain('sonar');
  });

  it('bank río: solo orilla/ribera en el campo principal; banco y contar con son alternativas', () => {
    const m = merge('bank', [['bundled', {
      translations: ['banco · orilla · contar con'],
      definitions: ['A financial institution; the land alongside a river or lake; to rely on or depend on.'],
    }]], { sentence: 'Meet me by the river bank.', nativeHint: 'Nos vemos en la orilla del río.' });
    expect(m.entry?.translation).toBe('orilla');
    expect(m.entry?.bilingual).not.toMatch(/banco|contar con/);
    expect(m.vip.sense?.alternativeTranslations).toEqual(expect.arrayContaining(['banco', 'contar con']));
  });

  it('run empresa: solo dirigir/gestionar/administrar en el principal', () => {
    const m = merge('run', [['bundled', {
      translations: ['correr · dirigir, gestionar · funcionar · quedarse sin'],
      definitions: ['To move quickly on foot; to manage or control; to function or operate; to use up or exhaust.'],
    }]], { sentence: 'She runs the company.', nativeHint: 'Ella dirige la empresa.' });
    expect(m.entry?.translation).toBe('dirigir');
    expect(m.entry?.bilingual).not.toMatch(/correr|funcionar|quedarse sin/);
    expect(m.vip.sense?.alternativeTranslations).toEqual(expect.arrayContaining(['correr', 'funcionar', 'quedarse sin']));
  });

  it('wait: esperar es verbal; espera/retraso (nominales) no se mezclan', () => {
    const m = merge('wait', [['wiktApi', {
      translations: ['esperar', 'espera', 'retraso'],
      definitions: ['To delay movement or action until some event or time.'],
    }], ['tatoeba', {
      synonyms: ['time wasted'],
      examples: [
        { text: 'Just wait.' },
        { text: 'to wait dinner' },
        { text: "to wait one's turn" },
        { text: 'They lay in wait for the patrol.' },
        { text: 'Wait here until your car arrives.' },
      ],
    }]], { sentence: "Wait 'til tomorrow.", nativeHint: 'Espera hasta mañana.' });
    expect(m.entry?.translation).toBe('esperar');
    expect(m.entry?.bilingual).toBe('esperar');
    expect(m.vip.sense?.alternativeTranslations).toEqual(expect.arrayContaining(['espera', 'retraso']));
    expect(m.entry?.synonyms ?? []).not.toContain('time wasted');
    const examples = m.entry?.examples ?? [];
    expect(examples.join(' | ')).not.toMatch(/to wait dinner|to wait one|lay in wait/);
    expect(examples.join(' | ')).toContain('Wait here until your car arrives.');
  });

  it('buildResolvedSense mantiene alternatives y no promociona un choque de POS', () => {
    const sense = buildResolvedSense({
      token: 'wait',
      sentence: "Wait 'til tomorrow.",
      targetLang: 'es',
      glosses: ['esperar', 'espera', 'retraso'],
      definitions: ['To delay movement or action until some event or time.'],
      definitionCompatible: true,
    });
    expect(sense.compatibleTranslations).toEqual(['esperar']);
    expect(sense.alternativeTranslations).toEqual(['espera', 'retraso']);
    expect(sense.lexicalUnit).toBe('wait');
  });
});

describe('Ronda 3 — defectos residuales R2 (talk/wait/piece of cake/run/bank/ring/turn off)', () => {
  it('talk about: elige la definición de hablar sobre algo y no la de hablar un idioma', () => {
    const m = merge('talk', [['wiktionaryApi', {
      translations: ['hablar', 'conversar'],
      definitions: [
        '(transitive) To speak (a certain language).',
        '(intransitive) To communicate, usually by means of speech.',
        'To discuss.',
        'To speak about something or have a conversation.',
      ],
    }]], { sentence: "What are you talkin' about?" });
    expect(m.entry?.monolingual).not.toMatch(/certain language/);
    expect(m.entry?.monolingual).toMatch(/about|discuss|communicate/i);
    expect(m.vip.sense?.confidence).not.toBe('high');
  });

  it('piece of cake: prefiere la definición breve para aprendices a la paráfrasis lexicográfica', () => {
    const m = merge('piece of cake', [
      ['wiktionaryApi', {
        translations: ['pan comido'],
        definitions: ['(idiomatic) A job, task or other activity that is pleasant or, by extension, easy or simple.'],
      }],
      ['bundled', {
        translations: ['pan comido'],
        definitions: ['Something very easy to do.'],
      }],
    ], { sentence: 'The exam was a piece of cake.' });
    expect(m.entry?.monolingual).toBe('Something very easy to do.');
  });
});

describe('Ronda 3 — multimedia semántica: la imagen no puede reforzar otra acepción', () => {
  const img = (url: string, title: string, tags: string[] = []) => ({ url, title, tags, width: 800, height: 600 });

  it('ring telefónico rechaza la imagen de anillo de diamantes', () => {
    const diamond = merge('ring', [['openverse', {
      translations: ['llamada'],
      definitions: ['A phone call.'],
      imageCandidates: [img('https://img.example/diamond.jpg', 'Diamond engagement ring on black', ['diamond', 'jewelry'])],
    }]], { sentence: 'Give me a ring tonight.', nativeHint: 'Llámame esta noche.' });
    expect(diamond.vip.imageUrl ?? undefined).toBeUndefined();

    const phone = merge('ring', [['openverse', {
      translations: ['llamada'],
      definitions: ['A phone call.'],
      imageCandidates: [
        img('https://img.example/diamond.jpg', 'Diamond engagement ring on black', ['diamond', 'jewelry']),
        img('https://img.example/phone.jpg', 'Phone call on a smartphone', ['phone', 'call']),
      ],
    }]], { sentence: 'Give me a ring tonight.', nativeHint: 'Llámame esta noche.' });
    expect(phone.vip.imageUrl).toBe('https://img.example/phone.jpg');
  });

  it('bank río rechaza la bolsa de dinero y su etimología financiera', () => {
    const m = merge('bank', [['openverse', {
      translations: ['orilla'],
      definitions: ['The land alongside a river or lake.'],
      imageCandidates: [
        img('https://img.example/money.jpg', 'Bank money bag with dollar bills', ['bank', 'money']),
        img('https://img.example/river.jpg', 'River bank with trees along the lake', ['river', 'lake']),
      ],
      etymology: "Inherited from Middle French banque, from Italian banca ('counter, moneychanger''s bench').",
    }]], { sentence: 'Meet me by the river bank.', nativeHint: 'Nos vemos en la orilla del río.' });
    expect(m.vip.imageUrl).toBe('https://img.example/river.jpg');
    expect(m.vip.etymology ?? '').not.toMatch(/banque|moneychanger|banca/);
  });

  it('run empresa rechaza la imagen de corredor', () => {
    const m = merge('run', [['openverse', {
      translations: ['dirigir'],
      definitions: ['To manage or control.'],
      imageCandidates: [img('https://img.example/runner.jpg', 'Runner running on a road', ['running', 'sport'])],
      examples: [
        { text: 'She ran home.' },
        { text: "I was hoping to make the team, but I didn't run the qualifying time." },
      ],
      collocations: ['run fast', 'run home'],
    }]], { sentence: 'She runs the company.', nativeHint: 'Ella dirige la empresa.' });
    expect(m.vip.imageUrl ?? undefined).toBeUndefined();
    expect(m.entry?.examples ?? []).toEqual([]);
    expect(m.entry?.collocations ?? []).toEqual([]);
  });

  it('turn off dispositivo rechaza una imagen sin dominio de dispositivo', () => {
    const bad = merge('turn off', [['openverse', {
      translations: ['apagar'],
      definitions: ['To switch off a device.'],
      imageCandidates: [img('https://img.example/pinup.jpg', 'Turn off woman in white lingerie', ['woman', 'lingerie'])],
    }]], { sentence: 'Can you turn it off?' });
    expect(bad.vip.imageUrl ?? undefined).toBeUndefined();

    const good = merge('turn off', [['openverse', {
      translations: ['apagar'],
      definitions: ['To switch off a device.'],
      imageCandidates: [
        img('https://img.example/pinup.jpg', 'Turn off woman in white lingerie', ['woman', 'lingerie']),
        img('https://img.example/tv.jpg', 'Turn off the TV with a remote control', ['television', 'remote', 'device']),
      ],
    }]], { sentence: 'Can you turn it off?' });
    expect(good.vip.imageUrl).toBe('https://img.example/tv.jpg');
  });
});

describe('Ronda 3 — polisemia general fuera del corpus de dominio (look/watch/call/hold)', () => {
  it('look + closely/at → dirigir la mirada; look + adjetivo → parecer', () => {
    const defs = ['To direct the eyes toward something.', 'To seem or appear.'];
    const at = merge('look', [['wiktionaryApi', { translations: ['mirar'], definitions: defs }]], { sentence: 'She looked closely at the letter.' });
    expect(at.entry?.monolingual).toBe('To direct the eyes toward something.');
    const tired = merge('look', [['wiktionaryApi', { translations: ['parecer'], definitions: defs }]], { sentence: 'She looks tired today.' });
    expect(tired.entry?.monolingual).toBe('To seem or appear.');
  });

  it('watch en "looked at his watch" elige el reloj, no la guardia naval', () => {
    const m = merge('watch', [['wiktionaryApi', {
      translations: ['reloj'],
      definitions: [
        'A group of sailors and officers aboard a ship or shore station with a common period of duty: starboard watch, port watch.',
        'A portable timepiece.',
        'To look at attentively.',
      ],
    }]], { sentence: 'He looked at his watch.' });
    expect(m.entry?.monolingual).toBe('A portable timepiece.');
  });

  it('call en "call him Lucky" elige nombrar, no llamar por teléfono', () => {
    const m = merge('call', [['wiktionaryApi', {
      translations: ['llamar'],
      definitions: ['To make a telephone call.', 'To give a name to.'],
    }]], { sentence: 'They call him Lucky.' });
    expect(m.entry?.monolingual).toBe('To give a name to.');
  });

  it('hold la puerta → agarrar; hold una reunión → organizar', () => {
    const defs = ['To take place, to occur.', 'To grasp or grip.', 'To organize and carry out an event.', 'To reserve.'];
    const door = merge('hold', [['wiktionaryApi', { translations: ['sostener'], definitions: defs }]], { sentence: 'Please hold the door.' });
    expect(door.entry?.monolingual).toBe('To grasp or grip.');
    const meeting = merge('hold', [['wiktionaryApi', { translations: ['celebrar'], definitions: defs }]], { sentence: 'They will hold a meeting tomorrow.' });
    expect(meeting.entry?.monolingual).toBe('To organize and carry out an event.');
  });

  it('close remite a "See also close to." y pierde frente a una definición real', () => {
    const adj = merge('close', [['wiktionaryApi', {
      translations: ['cerca'],
      definitions: ['See also close to.', 'Near in space or distance.'],
    }]], { sentence: 'The store is close to my house.' });
    expect(adj.entry?.monolingual).toBe('Near in space or distance.');
  });
});
