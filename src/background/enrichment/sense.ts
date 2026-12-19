/**
 * One contextual sense, shared by every field of a card.
 *
 * The audit (2026-12-18) found the same word's fields coming from different
 * senses: `ring` had the phone gloss with the jewelry definition, `run`
 * ("She runs the company.") had `dirigir` with the motion definition and the
 * motion examples, `right` ("I'll be right back.") had `Real; veritable`.
 * The root cause was structural: each field was ranked by its own signal
 * (`pickDefinitions` by POS + a few hand-written rules, `pickExamples` by
 * sentence overlap, `pickRelatedTerms` by an anchor built from the WHOLE
 * multi-sense bundled definition) and nothing tied them to the same meaning.
 *
 * This module introduces the missing linchpin: a compact BILINGUAL CONCEPT
 * LEXICON plus a `ResolvedSense` value computed once from the human evidence
 * (the sentence and the native subtitle the user actually saw — never from a
 * system-generated translation, which would confirm its own guess). Every
 * field then asks whether a candidate belongs to the context's concept
 * domains. It is deliberately a lexicon of ~25 everyday domains (telephone,
 * jewelry, finance, river edge, motion, management, device switching, …),
 * NOT a per-word exception table: one entry covers any word whose sense
 * touches that concept, in English and Spanish alike.
 */
import { sentencePosHint } from '../../shared/pos-hint';
import { lemmaCandidates } from '../../content/nlp/lemma';
import type { ResolvedSense, SenseEvidence } from '../../shared/types';

export type { ResolvedSense, SenseEvidence };

export interface ConceptDomain {
  id: string;
  /** English cues (sentence / definition / example / synonym side). */
  en: RegExp;
  /** Spanish cues (native subtitle / target-language gloss side). */
  es: RegExp;
}

/**
 * Bilingual concept lexicon. Each domain lists cue words that reveal that
 * concept in a sentence or gloss. Keep the cues precise: a cue that fires on
 * ordinary prose (`call`, `run`, `date`, `bank`, `light`, `pay`) is worse
 * than no cue, so those bare words are only matched inside a phrase that
 * actually points at the domain.
 */
const CONCEPT_DOMAINS: readonly ConceptDomain[] = [
  {
    id: 'telephone',
    en: /\b(?:phone|telephone|mobile|cell ?phone|landline|dial|dialed|dialled|caller|ringtone|phone call|make a call|answer the (?:phone|call)|call (?:me|him|her|us|them|you)|ring (?:me|him|her|us|them|you)|give .+ a ring|\brang\b|ringing|started to ring)\b/i,
    es: /\b(?:ll[aá]m(?:ar|ada|ado|a|ame|an|ó|o|ando|arle|arme|e)|tel[eé]fon(?:o|ear|ada|e|a)|marcar|sonar|suena|suene)\b/i,
  },
  {
    id: 'jewelry',
    en: /\b(?:gold(?:en)? ring|diamond|wedding (?:ring|band)|engagement ring|jewel(?:le?ry|s)?|ornament|worn on (?:a|the) finger|earring|pendant|bracelet|ring finger)\b/i,
    es: /\b(?:anillo|sortija|joya|joyas|dedo|oro|diamante|pendiente|pulsera)\b/i,
  },
  {
    id: 'finance',
    en: /\b(?:bank account|money|loan|deposit|withdraw(?:al)?|credit|debit|cash|financial|mortgage|salary|interest rate|fee|invoice|payment|price|cost|dollar|euro|fund|profit|invest(?:ment)?|savings|balance|debt|rob(?:bed|bery)? a bank|branch office|financial institution|banks? (?:are|is|were|was) (?:closed|open)|closed their doors|at a bank|works? at a bank)\b/i,
    es: /\b(?:bancos?|bancario|dinero|cuenta|préstamo|prestamo|depósito|deposito|crédito|credito|efectivo|hipoteca|interés|interes|factura|pago|pagar|cobrar|precio|costo|dólar|dolar|euro|billete|fondo|ganancia|inversión|inversion|deuda|saldo|institución financiera|institucion financiera)\b/i,
  },
  {
    id: 'water_edge',
    en: /\b(?:river|lake|stream|shore|shoreline|coast|seaside|riverside|bank of the (?:river|lake|stream|water)|edge of the (?:river|water|lake)|water'?s edge|brook|creek|land alongside)\b/i,
    es: /\b(?:orilla|ribera|margen|río|rio|laguna|lago|arroyo|playa|costa)\b/i,
  },
  {
    id: 'motion',
    en: /\b(?:ran (?:home|away|fast|quickly)|runs (?:every|fast|quickly|home|away)|running (?:fast|late|away|home)|jog(?:ging|ged|s)?|sprint(?:ed|ing)?|marathon|treadmill|on foot|stride|strides|race|raced|racing|move quickly|move swiftly|fast pace|go for a run|went for a run|morning run|evening run|run in the car|for a run|leave the ground|both feet)\b/i,
    es: /\b(?:correr|corre|corría|corria|corrió|corrio|carrera|caminar|trotar|a pie|maratón|maraton|piernas|campo a través)\b/i,
  },
  {
    id: 'manage',
    en: /\b(?:company|business|team|project|firm|enterprise|startup|organization|organisation|department|manage|manages|managed|manager|management|in charge|boss|director|ceo|run the (?:company|business|team|show)|runs? (?:a|the|his|her|their) (?:company|business|team|shop|store|restaurant|cafe|bar|hotel)|control or manage|be in charge)\b/i,
    es: /\b(?:dirig(?:ir|e|ía|ia|ió|io|irá|ira|a|iendo|e la)|gestion(?:ar|a|ó|o|ando)|administr(?:ar|a|ó|o|ando)|empresa|negocio|jefe|jefa|encargarse|encarga|gerente|director|directora)\b/i,
  },
  {
    id: 'operate',
    en: /\b(?:engine|motor|machine|machinery|computer|program|software|system|device|appliance|function(?:ing|s)?|operate|operating|operates|in operation|in motion|running smoothly|working properly|is running|are running|was running|were running|power down)\b/i,
    es: /\b(?:motor|máquina|maquina|funcion(?:ar|a|ando|amiento|a bien)|en marcha|encendid[oa]|oper(?:ar|a|ando)|ordenador|computadora|programa|sistema|marcha)\b/i,
  },
  {
    id: 'run_out',
    en: /\b(?:out of (?:time|money|cash|food|gas|fuel|breath|ideas|patience|luck|stock)|ran out|run out|running out|used up|use up|exhaust(?:ed|ing)?|short of|no more (?:time|money)|run out of)\b/i,
    es: /\b(?:qued(?:arse|amos|é|ó|a|an|amos) sin|sin (?:tiempo|dinero|comida|gasolina|aire|ideas)|se acab[oó]|agot(?:ar|é|ó|a|an)|acabarse)\b/i,
  },
  {
    id: 'correct',
    en: /\b(?:correct|correctly|true|wrong|agree|agrees|agreed|exactly|(?:am|is|are|was|were|that'?s|ain'?t|feel|seems|too)\s+right|right thing|right answer|right choice|right way|all right)\b/i,
    es: /\b(?:correcto|correcta|bien|cierto|razón|razon|verdad|acertado|equivocado)\b/i,
  },
  {
    id: 'direction',
    en: /\b(?:turn (?:right|left)|turns (?:right|left)|turned (?:right|left)|right (?:at|after|before|here|there|side|hand|corner|wing|turn)|on the right|to the right|right-hand|left (?:at|after|side|hand|corner)|straight ahead|clockwise|go (?:right|left)|keep (?:right|left)|direction|bend)\b/i,
    es: /\b(?:derecha|izquierda|gir(?:ar|a|ó|o|ando)|esquina|dirección|direccion|recto)\b/i,
  },
  {
    id: 'immediacy',
    en: /\b(?:right (?:back|away|now|here|there|after|before|behind)|be right|immediately|at once|in a moment|in a second|right this (?:second|minute))\b/i,
    es: /\b(?:enseguida|ahora mismo|en un momento|en un segundo|ya mismo|inmediat[oa]s?|inmediatamente|vuelvo)\b/i,
  },
  {
    id: 'entitlement',
    en: /\b(?:right to|have the right|has the right|rights\b|remain silent|lawyer|attorney|entitled|entitlement|legal or moral entitlement|moral entitlement|freedom of|legal right|human right|constitutional)\b/i,
    es: /\b(?:derecho|derechos|guardar silencio|abogado|tener derecho|libertad de|constitucional)\b/i,
  },
  {
    id: 'device_switch',
    en: /\b(?:(?:turn|switch|shut|power)\s+(?:it|that|this|them|the\s+(?:tv|television|telly|light|lights|lamp|computer|laptop|screen|radio|music|heater|oven|fan|engine|tap|faucet|water|alarm|phone|stove|gas|power))|turn (?:off|on)|switch (?:off|on)|power (?:off|down|up)|shut down|plug in|unplug)\b/i,
    es: /\b(?:apag(?:ar|a|ó|o|ando|alo|ala|uen|ar el|ar la|arlo|arla)|encend(?:er|ió|io|ia|iendo|er el|er la|elo|erla)|prender|prende|desenchufar|enchufar|power down)\b/i,
  },
  {
    id: 'disgust',
    en: /\b(?:turn(?:s|ed|ing)? (?:me|you|him|her|us|them) off|repulsive|repulsed|disgust(?:ing|ed|s)?|gross|put me off|unattractive|turn-off|bore, repulse|discourage)\b/i,
    es: /\b(?:desagrad(?:ar|a|ó|o|ando|able)|asquear|asquea|asqueroso|repugn(?:ar|a|ante)|me cae mal|aburr(?:ir|e|ido)|desanimar)\b/i,
  },
  {
    id: 'road_exit',
    en: /\b(?:turn off (?:the|a|at|onto) (?:main )?(?:road|highway|freeway|motorway|street|route)|turn off at|exit (?:the|a) (?:road|highway|freeway)|leave the (?:road|highway)|off-ramp|take the exit|leave a road)\b/i,
    es: /\b(?:carretera|autopista|desvi(?:ar|arse|o|ación|acion)|salida|desvío|desvio|salir de)\b/i,
  },
  {
    id: 'illumination',
    en: /\b(?:(?:the|a|an|some|this|that|turn on|turn off|switch on|switch off|dim)\s+(?:the\s+)?lights?|lights|lightbulb|bulbs?|lamps?|lantern|sunlight|moonlight|bright|darkness|shine|shining|illuminat\w*|glow|source of illumination)\b/i,
    es: /\b(?:luz|luces|lámpara|lampara|bombilla|brillo|iluminar|iluminación|iluminacion|oscuro|oscuridad)\b/i,
  },
  {
    id: 'weight_light',
    en: /\b(?:(?:is|are|was|were|too|very|so|really|quite)\s+light(?:weight)?\b|lightweight|heavy|weighs?|weighing|luggage|suitcase|feather|portable|kilos?|pounds?)\b/i,
    es: /\b(?:ligero|ligera|ligeros|ligeras|pesado|pesada|pesar|pesa|peso|maleta|plumas?)\b/i,
  },
  {
    id: 'calendar_time',
    en: /\b(?:today|tomorrow|yesterday|what(?:'s| is) the date|date of|date for|start date|due date|deadline|calendar|schedule|appointment|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|day of the week|point in time)\b/i,
    es: /\b(?:fecha|hoy|mañana|manana|ayer|calendario|agenda|lunes|martes|miércoles|miercoles|jueves|viernes|sábado|sabado|domingo|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b/i,
  },
  {
    id: 'romance',
    en: /\b(?:went on a date|on a date|first date|dating|dated (?:her|him|someone)|asked (?:her|him|me|them|someone) out|romantic|girlfriend|boyfriend|romance|fall(?:ing)? in love|kiss(?:ed|ing)?|dinner date|marriage|couple)\b/i,
    es: /\b(?:cita|saliendo|salir con|romántic[oa]|romantic[oa]|novio|novia|enamorarse|beso|pareja)\b/i,
  },
  {
    id: 'food_plant',
    en: /\b(?:fruit|palm|kernel|pulp|eat|ate|eating|meal|recipe|cook(?:ed|ing)?|sugar|milk|cream|cheese|meat|bread|soup|salad|sauce|flavor|flavour|taste)\b/i,
    es: /\b(?:fruta|palmera|fruto|comer|comida|plato|receta|cocinar|azúcar|azucar|leche|crema|queso|carne|sopa|ensalada|salsa|sabor)\b/i,
  },
  {
    id: 'sports_event',
    en: /\b(?:match|matches|game|games|team|playing|score|goal|league|tournament|championship|final|playoff|kick-off|kickoff|umpire|referee|stadium|boxing meet)\b/i,
    es: /\b(?:partido|partidos|equipo|jugar|juega|jugando|gol|marcador|liga|torneo|campeonato|estadio|árbitro|arbitro)\b/i,
  },
  {
    id: 'trust_rely',
    en: /\b(?:bank on|rely on|relies on|relied on|rely|count on|counts on|depend on|depends on|trust(?:ed|s)?|confide in|lean on)\b/i,
    es: /\b(?:contar con|cuenta con|confiar|confía|confia|depender|fiarse)\b/i,
  },
  {
    id: 'wait_patience',
    en: /\b(?:wait|waits|waited|waiting|hold on|hang on|until|till|patience|be patient|delay(?:ed)?)\b/i,
    es: /\b(?:esper(?:ar|a|e|en|ando|emos)|aguanta|paciencia|hasta|retraso)\b/i,
  },
  {
    id: 'sight',
    en: /\b(?:look at|looking at|looked at|look for|looking for|stare|staring|glance|glancing|gaze|gazing|watch(?:ing|ed)?|see|seeing|saw|eyes?|notice)\b/i,
    es: /\b(?:mirar|mira|mirada|mirando|mirándome|mirandome|ver|viendo|observar|observando|fijamente|ojos?)\b/i,
  },
  {
    id: 'appear_seem',
    en: /\b(?:look like|looks like|looked like|look as if|looks? as if|seem|seems|seemed|appear|appears|appeared|sound like)\b/i,
    es: /\b(?:parecer|parece|parecía|parecia|asemeja|luce)\b/i,
  },
  {
    id: 'anatomy_body',
    en: /\b(?:anus|penis|vagina|buttocks|genitals?|nipples?|breasts?|testicles?|rectum|scrotum)\b/i,
    es: /\b(?:ano|pene|vagina|nalgas|genitales|pechos|testículos|testiculos|recto|escroto)\b/i,
  },
  {
    id: 'chemistry',
    en: /\b(?:benzene|molecule|molecular|atom|atomic|chemical|compound|acid|oxide|hydrocarbon|polymer)\b/i,
    es: /\b(?:benceno|molécula|molecula|átomo|atomo|químico|quimico|compuesto|ácido|acido|óxido|hidrocarburo)\b/i,
  },
  {
    id: 'door_close',
    en: /\b(?:close the (?:door|window|gate|book|laptop)|closed the (?:door|window|gate)|shut the (?:door|window|gate)|door|window|gate|opening|lock(?:ed|ing)?|lid)\b/i,
    es: /\b(?:cerrar|cierra|cerró|cerro|puerta|ventana|portón|porton|tapa|abrir)\b/i,
  },
  {
    id: 'proximity',
    en: /\b(?:close to|near(?:by)?|far from|distance|next to|close by|adjacent)\b/i,
    es: /\b(?:cerca de|cerca|lejos|distancia|junto a)\b/i,
  },
  {
    id: 'phone_ring_sound',
    en: /\b(?:(?:phone|doorbell|bell|alarm)\b[^.]*\b(?:rings?|rang|ringing)\b|\b(?:rings?|rang|ringing)\b[^.]*\b(?:phone|doorbell|bell)\b|to produce a sound|to make a (?:ringing |loud )?sound|ringing sound|resound|echo)\b/i,
    es: /\b(?:sonar|suena|sonó|sono|timbre|sonido)\b/i,
  },
  {
    id: 'storage_bank',
    en: /\b(?:blood|data|sperm|food|organ) bank\b/i,
    es: /\b(?:banco de (?:sangre|datos|alimentos|esperma|órganos|organos))\b/i,
  },
  {
    id: 'emphasis',
    en: /\b(?:used emphatically|emphatic|emphatically|veritable)\b/i,
    es: /\b(?:enfáticamente|enfaticamente|veritable)\b/i,
  },
  {
    id: 'identity_document',
    en: /\b(?:identification|i\.?d\.?|document|passport|driver'?s? license|badge|identity card)\b/i,
    es: /\b(?:identificación|identificacion|documento|pasaporte|carnet|cédula|cedula|credencial)\b/i,
  },
];

/** Domains whose cue words appear in `text`. `lang` picks the cue list. */
export function detectDomains(text: string, lang: 'en' | 'es'): Set<string> {
  const out = new Set<string>();
  if (!text) return out;
  for (const domain of CONCEPT_DOMAINS) {
    const pattern = lang === 'es' ? domain.es : domain.en;
    if (pattern.test(text)) out.add(domain.id);
  }
  return out;
}

/**
 * Concept domains read from the ONLY independent human evidence available:
 * the English sentence the user hovered and the native subtitle (altCue) they
 * saw alongside it. A system-generated translation is NEVER fed back in as
 * evidence — that would let the pipeline confirm its own guess.
 */
export function collectContextDomains(ctx: {
  sentence?: string;
  nativeHint?: string;
  targetLang?: string;
}): Set<string> {
  const domains = new Set<string>();
  if (ctx.sentence) {
    for (const id of detectDomains(ctx.sentence, 'en')) domains.add(id);
  }
  if (ctx.nativeHint) {
    const lang = (ctx.targetLang ?? 'es').slice(0, 2) === 'es' ? 'es' : 'en';
    for (const id of detectDomains(ctx.nativeHint, lang)) domains.add(id);
  }
  // A scene cannot be leaving a road or disgusted AND switching an appliance
  // off at the same time ("Turn off the main road.", "turns me off"): the
  // narrower reading wins over the generic device-switch cue. Same for a
  // light-weight bag vs a light source, and a legal right vs a direction.
  if (domains.has('road_exit') || domains.has('disgust')) domains.delete('device_switch');
  if (domains.has('weight_light')) domains.delete('illumination');
  if (domains.has('entitlement')) domains.delete('direction');
  return domains;
}

/**
 * Compatibility of a candidate text with the context's domains:
 *  - shares a domain → contextual bonus,
 *  - names a different domain and none of the context's → different sense,
 *  - names no domain → neutral (cannot be judged from cues).
 * Lower score is better, matching the ranking convention in merge.ts.
 */
export function domainCompatibilityScore(
  text: string,
  lang: 'en' | 'es',
  contextDomains: Set<string> | undefined,
): [number, string[]] {
  if (!contextDomains || contextDomains.size === 0) return [0, []];
  const domains = detectDomains(text, lang);
  if (domains.size === 0) return [0, []];
  let matches = 0;
  for (const id of domains) {
    if (contextDomains.has(id)) matches += 1;
  }
  // More shared domains = more specific fit ("sonar" matches both the phone
  // domain and the ringing-sound domain, "llamar" only the phone one).
  if (matches > 0) return [-12 - 4 * (matches - 1), ['ok-sense-domain-match']];
  return [10, ['penalty-sense-domain-conflict']];
}

/** Hard gate for list fields (examples, synonyms, collocations): a candidate
 * that names a concept domain the context does not belong to is the wrong
 * sense and must not be shown. Neutral candidates pass. */
export function conflictsWithContext(
  text: string,
  lang: 'en' | 'es',
  contextDomains: Set<string> | undefined,
): boolean {
  if (!contextDomains || contextDomains.size === 0) return false;
  const domains = detectDomains(text, lang);
  if (domains.size === 0) return false;
  for (const id of domains) if (contextDomains.has(id)) return false;
  return true;
}

/**
 * Does a bundled definition list several senses? The curated bundle writes
 * polysemous entries as "A circular band worn on a finger; a phone call; to
 * make a phone call." — one string holding three senses. Publishing that
 * string for a phone-call scene contradicts the phone gloss, and its whole
 * text poisons the sense anchor for synonyms and examples. Splitting it into
 * separate candidates lets the normal ranking pick the clause that matches
 * the context. Only splits on ';' and only when every clause is a real phrase
 * (>= 2 words), so prose with a semicolon (`(slang) Money; profit.`) is left
 * untouched.
 */
export function splitSenseClauses(definition: string): string[] {
  const trimmed = definition.trim();
  if (!trimmed.includes(';')) return [trimmed];
  const parts = trimmed
    .split(/\s*;\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2 || parts.some((part) => part.split(/\s+/).length < 2)) return [trimmed];
  return parts.map((part) => {
    const clean = part.replace(/\.+$/, '');
    const capitalised = clean.charAt(0).toUpperCase() + clean.slice(1);
    return `${capitalised}.`;
  });
}

/** Surface form of `token` in `sentence` ("runs", "talkin'", "ring"). */
function findSurfaceForm(sentence: string, token: string): string {
  if (!sentence || !token) return token;
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(
    `(?<![\\p{L}\\p{N}])${escaped}(?:s|es|ed|d|ing|in['’])?(?![\\p{L}\\p{N}])`,
    'iu',
  ).exec(sentence);
  return match ? match[0] : token;
}

export interface SenseBuildInput {
  token: string;
  sentence?: string;
  nativeHint?: string;
  targetLang?: string;
  /** Ranked target-language glosses (primary first). */
  glosses: string[];
  /** Ranked source-language definitions (primary first). */
  definitions: string[];
  contextDomains?: Set<string>;
  /** Whether the winning definition is compatible with the context domains. */
  definitionCompatible?: boolean;
  /** Whether the winning gloss is compatible with the context domains. */
  glossCompatible?: boolean;
}

/**
 * Assemble the shared `ResolvedSense` from the rankings the merge layer
 * already produced. It does NOT re-rank anything: it orders the glosses into
 * compatible vs alternative and records the human evidence.
 */
export function buildResolvedSense(input: SenseBuildInput): ResolvedSense {
  const lang = (input.targetLang ?? 'es').slice(0, 2) === 'es' ? 'es' : 'en';
  const contextDomains = input.contextDomains ?? collectContextDomains({
    sentence: input.sentence,
    nativeHint: input.nativeHint,
    targetLang: input.targetLang,
  });
  const evidence: SenseEvidence[] = [];
  if (input.sentence) {
    for (const id of detectDomains(input.sentence, 'en')) {
      evidence.push({ source: 'sentence', signal: `domain:${id}` });
    }
  }
  if (input.nativeHint) {
    const hintLang = (input.targetLang ?? 'es').slice(0, 2) === 'es' ? 'es' : 'en';
    for (const id of detectDomains(input.nativeHint, hintLang)) {
      evidence.push({ source: 'nativeHint', signal: `domain:${id}` });
    }
  }
  const pos = sentencePosHint(input.token, input.sentence);
  if (pos) evidence.push({ source: 'pos', signal: `pos:${pos}` });

  const compatibleTranslations: string[] = [];
  const alternativeTranslations: string[] = [];
  for (const gloss of input.glosses) {
    if (conflictsWithContext(gloss, lang, contextDomains)) alternativeTranslations.push(gloss);
    else compatibleTranslations.push(gloss);
  }
  // A compatible primary gloss always leads; if every candidate conflicts
  // with the human hint (the lexicon and the subtitle disagree, or no
  // candidate exists), keep the ranked order but mark low confidence.
  const ranked = [...compatibleTranslations, ...alternativeTranslations];
  const primaryGloss = ranked[0];
  const primaryDefinition = input.definitionCompatible === false ? undefined : input.definitions[0];
  const hasHumanHint = Boolean(input.sentence || input.nativeHint);
  const matchedGloss = primaryGloss ? !alternativeTranslations.includes(primaryGloss) && compatibleTranslations.length > 0 : false;
  const matchedDefinition = Boolean(primaryDefinition) && contextDomains.size > 0 && input.definitionCompatible !== false;
  let confidence: ResolvedSense['confidence'] = 'low';
  if (matchedGloss && matchedDefinition) {
    // Both the gloss and the definition agree with the human evidence.
    confidence = 'high';
  } else if (contextDomains.size > 0 && (matchedGloss || matchedDefinition)) {
    // One field matched; the other is neutral or degraded (no compatible
    // definition published) — still a usable sense, never "high".
    confidence = 'medium';
  } else if (hasHumanHint && (input.glosses.length > 0 || input.definitions.length > 0)) {
    confidence = 'medium';
  }
  const domainList = [...contextDomains].sort();
  return {
    lemma: input.token,
    surface: findSurfaceForm(input.sentence ?? '', input.token),
    pos,
    ...(domainList.length ? { senseId: `${input.token.toLowerCase()}::${domainList.join('+')}` } : {}),
    ...(primaryGloss ? { contextualGloss: primaryGloss } : {}),
    ...(primaryDefinition ? { contextualDefinition: primaryDefinition } : {}),
    compatibleTranslations,
    alternativeTranslations,
    confidence,
    evidence,
  };
}

/** Does `text` name any of the context's domains? */
function matchesContextDomain(
  text: string,
  lang: 'en' | 'es',
  contextDomains: Set<string> | undefined,
): boolean {
  if (!contextDomains || contextDomains.size === 0 || !text) return false;
  for (const id of detectDomains(text, lang)) {
    if (contextDomains.has(id)) return true;
  }
  return false;
}

const EXAMPLE_STOPWORDS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'it', 'its', 'he', 'she',
  'they', 'we', 'you', 'i', 'me', 'him', 'her', 'them', 'us', 'my', 'your',
  'his', 'their', 'our', 'is', 'are', 'was', 'were', 'be', 'been', 'am', 'do',
  'does', 'did', 'to', 'of', 'in', 'on', 'at', 'for', 'by', 'with', 'from',
  'and', 'or', 'but', 'as', 'so', 'if', 'not', 'no', 'yes', 'there', 'here',
  'up', 'down', 'out', 'off', 'on', 'about', 'into', 'over', 'than', 'then',
]);

function contentWords(text: string, tokenWords: string[], excluded: Set<string>): Set<string> {
  const words = text.toLowerCase().match(/[a-záéíóúñü']+/g) ?? [];
  const out = new Set<string>();
  for (const rawWord of words) {
    const word = rawWord.replace(/'s$/, '');
    const stem = word.replace(/(?:s|es|ed|ing|d|in')$/, '');
    if (word.length < 3) continue;
    if (EXAMPLE_STOPWORDS.has(word)) continue;
    if (excluded.has(word) || excluded.has(stem)) continue;
    // Any inflected/irregular form of the headword ("turns", "ran",
    // "talkin'") belongs to the headword, not to the scene's content.
    const lemmas = lemmaCandidates(word);
    if (tokenWords.some((tk) => lemmas.includes(tk) || tk === stem)) continue;
    out.add(stem || word);
  }
  return out;
}

/**
 * Should this example appear on a card for `sentence`?
 *  - a conflicting concept domain is always the wrong sense (drop),
 *  - a domain match is relevant (keep),
 *  - a neutral example is kept only when it shares a content word with the
 *    scene beyond the headword; otherwise it is noise from another sense.
 * With no context domains (no human evidence) every example passes, so
 * monosemous words are unaffected.
 */
export function exampleBelongsToContext(
  example: { text: string; translation?: string },
  token: string,
  sentence: string | undefined,
  contextDomains: Set<string> | undefined,
  targetLang: 'en' | 'es',
): boolean {
  if (!contextDomains || contextDomains.size === 0) return true;
  if (conflictsWithContext(example.text, 'en', contextDomains)) return false;
  if (conflictsWithContext(example.translation ?? '', targetLang, contextDomains)) return false;
  if (matchesContextDomain(example.text, 'en', contextDomains)) return true;
  if (matchesContextDomain(example.translation ?? '', targetLang, contextDomains)) return true;
  const tokenLower = token.trim().toLowerCase();
  const tokenWords = tokenLower.split(/\s+/).filter(Boolean);
  const tokenForms = new Set<string>([tokenLower]);
  for (const part of tokenWords) {
    for (const form of [part, `${part}s`, `${part}es`, `${part}ed`, `${part}ing`, `${part}d`]) {
      tokenForms.add(form);
    }
  }
  const sentenceWords = contentWords(sentence ?? '', tokenWords, tokenForms);
  if (sentenceWords.size === 0) return true;
  const exampleWords = contentWords(example.text, tokenWords, tokenForms);
  for (const word of exampleWords) if (sentenceWords.has(word)) return true;
  return false;
}



