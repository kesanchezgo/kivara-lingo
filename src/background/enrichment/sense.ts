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
import { maskOtherOccurrences, sentencePosHint } from '../../shared/pos-hint';
import { lemmaCandidates } from '../../content/nlp/lemma';
import type { LexicalTarget, NativeHintKind, ResolvedSense, SenseEvidence } from '../../shared/types';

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
    en: /\b(?:phone|telephone|mobile|cell ?phone|landline|dial|dialed|dialled|caller|ringtone|phone call|make a call|answer the (?:phone|call)|call (?:me|him|her|us|them|you) (?:back|later|tonight|tomorrow|at|on|when|up)\b|ring (?:me|him|her|us|them|you)|give .+ a ring)\b/i,
    es: /\b(?:ll[aá]m(?:ar|ada|ado|a|ame|an|ó|o|ando|arle|arme|e)|tel[eé]fon(?:o|ear|ada|e|a)|marcar)\b/i,
  },
  {
    id: 'jewelry',
    en: /\b(?:gold(?:en)? ring|diamond|wedding (?:ring|band)|engagement ring|jewel(?:le?ry|s)?|ornament|worn on (?:a|the) finger|wore (?:a|an|the|her|his|my|your)?\s*(?:[\w-]+\s+){0,2}ring|ring on (?:a|the|her|his|my|your) finger|earring|pendant|bracelet|ring finger)\b/i,
    es: /\b(?:anillo|anilla|anillas|aro|sortija|joya|joyas|dedo|oro|diamante|pendiente|pulsera)\b/i,
  },
  {
    id: 'arena',
    en: /\b(?:boxing ring|circus ring|bullring|wrestling ring|arena|stadium)\b/i,
    es: /\b(?:pista|ruedo|cuadril[aá]tero|plaza de toros)\b/i,
  },
  {
    id: 'finance',
    en: /\b(?:bank (?:manager|account|teller|clerk|branch|loan|statement|robber|robbery)|money|loans?|deposits?|withdraw(?:al|als)?|credit|debit|cash|financial|mortgage|salary|interest rate|fee|invoice|payment|price|cost|dollar|euro|fund|profit|invest(?:ment|ments)?|savings|balance|debt|rob(?:bed|bery)? a bank|branch office|financial institution|banks? (?:are|is|were|was) (?:closed|open)|closed their doors|at a bank|works? at a bank|offer(?:s|ed|ing)?\s+(?:loans?|credit|accounts?)|banca|banque|moneychanger)\b/i,
    es: /\b(?:bancos?|bancari[ao]s?|dinero|cuenta|préstamo|prestamo|depósito|deposito|crédito|credito|efectivo|hipoteca|interés|interes|factura|pago|pagar|cobrar|precio|costo|dólar|dolar|euro|billete|fondo|ganancia|inversión|inversion|deuda|saldo|institución financiera|institucion financiera)\b/i,
  },
  {
    id: 'water_edge',
    en: /\b(?:river|lake|stream|shoreline|coast|seaside|riverside|bank of the (?:river|lake|stream|water)|edge of the (?:river|water|lake)|water'?s edge|brook|creek|land alongside|(?:river|lake|sea|ocean|water|coast|sandy|rocky)\s+shore)\b/i,
    es: /\b(?:orilla|ribera|margen|(?<!me )(?<!se )río|(?<!me )(?<!se )rio|laguna|lago|arroyo|playa|costa)\b/i,
  },
  {
    id: 'motion',
    en: /\b(?:ran (?:home|away|fast|quickly)|run(?:s)? (?:every \w+|(?:very |so |too )?(?:fast|quickly)|home|away)|run(?:s|ning)?\s+(?:at\s+)?(?:dawn|dusk|noon|midnight|night|sunrise|sunset)|(?:run|runs|ran|running)\b[^,.;!?]{0,24}\b(?:miles?|kilomet(?:er|re)s?|kilómetros?|laps?)\b|running (?:fast|late|away|home|when|shoes?)|(?:he|she|they|we|you|i)\s+(?:was|were|is|are|am|'s|'re)\s+running|jog(?:ging|ged|s)?|sprint(?:ed|ing)?|marathon|treadmill|on foot|strid(?:e|es)|rac(?:e|ed|ing)|runners?|move (?:quickly|swiftly)|fast pace|(?:go|went|for|morning|evening) (?:for )?a? ?run|run in the car|leave the ground|both feet)\b/i,
    es: /\b(?:correr|corre|corría|corria|corrió|corrio|carrera|caminar|trotar|a pie|maratón|maraton|piernas|campo a través)\b/i,
  },
  {
    id: 'manage',
    en: /\b(?:company|business|team|project|firm|enterprise|startup|organi[sz]ation|department|manage[sd]?|management|in charge|boss|director|ceo|campaign|election|own business|run the (?:company|business|team|show)|runs? (?:a|the|his|her|their) (?:company|business|team|shop|store|restaurant|cafe|café|bar|hotel)|(?:run|runs|ran|running)\s+(?:a|an|the|his|her|their|our|my|its)\s+(?!(?:marathon|race|miles?|laps?|errands?|bath|shower|risk|chance|temperature|fever|tests?|trials?|experiments?|demo|program(?:me)?|course|play|scene|line|tab|bill|ads?|[a-z]+ing)\b)[a-z][\w-]*(?=\s*(?:$|[.,;!?]|\b(?:and|but|or|yet|so|while|when|before|after|by|in|on|at|for|with|to|from|every|each)\b))|control or manage|be in charge)\b/i,
    es: /\b(?:dirig(?:ir|e|ía|ia|ió|io|irá|ira|a|iendo|e la)|gestion(?:ar|a|ó|o|ando)|administr(?:ar|a|ó|o|ando)|empresa|negocio|jefe|jefa|encargarse|encarga|gerente|director|directora)\b/i,
  },
  {
    id: 'operate',
    en: /\b(?:engine|motor|machine|machinery|computer|program|software|system|device|appliance|function(?:ing|s)?|operate|operating|operates|in operation|in motion|running smoothly|working properly|power down)\b/i,
    es: /\b(?:motor|máquina|maquina|funcion(?:ar|a|ando|amiento|a bien)|en marcha|encendid[oa]|oper(?:ar|a|ando)|ordenador|computadora|programa|sistema|marcha)\b/i,
  },
  {
    id: 'run_out',
    en: /\b(?:out of (?:time|money|cash|food|gas|fuel|breath|ideas|patience|luck|stock)|ran out|run out|running out|used up|use up|exhaust(?:ed|ing)?|short of|no more (?:time|money)|run out of)\b/i,
    es: /\b(?:qued(?:arse|amos|é|ó|a|an|amos) sin|sin (?:tiempo|dinero|comida|gasolina|aire|ideas)|se acab[oó]|agot(?:ar|é|ó|a|an)|acabarse)\b/i,
  },
  {
    id: 'correct',
    en: /\b(?:correct|correctly|true|wrong|agree|agrees|agreed|exactly|(?:am|is|are|was|were|that'?s|ain'?t|feel|seems|too)\s+right|right (?:thing|answer|choice|way)|all right|right\s+(?!(?:now|away|back|here|there|side|hand|corner|wing|turn|left|at|after|before|to|of|on|in|off)\b)[a-z]+\b)\b/i,
    es: /\b(?:correcto|correcta|bien|cierto|razón|razon|verdad|acertado|equivocado)\b/i,
  },
  {
    id: 'direction',
    en: /\b(?:turn (?:right|left)|turns (?:right|left)|turned (?:right|left)|right (?:at|after|before|here|there|side|hand|corner|wing|turn)|on the right|to the right|right[- ]hand(?:ed)?|left (?:at|after|side|hand|corner)|straight ahead|clockwise|go (?:right|left)|keep (?:right|left)|direction|bend)\b/i,
    es: /\b(?:derecha|izquierda|gir(?:ar|a|ó|o|ando)|esquina|dirección|direccion|recto)\b/i,
  },
  {
    id: 'immediacy',
    en: /\b(?:right (?:back|away|now|here|there|after|before|behind)|be right|immediately|at once|in a moment|in a second|right this (?:second|minute))\b/i,
    es: /\b(?:enseguida|ahora mismo|en un momento|en un segundo|ya mismo|inmediat[oa]s?|inmediatamente|vuelvo)\b/i,
  },
  {
    id: 'entitlement',
    en: /\b(?:(?:have|has|had|having|claim|exercise|waive|violate|protect)\s+(?:the|a|an|my|your|his|her|our|their)\s+rights?\b|right\s+to\s+(?:remain|silence|vote|speak|free speech|(?:a|an) (?:lawyer|attorney)|counsel|due process|privacy|liberty|life|education|health|bear arms|housing)\b|rights\b|remain silent|lawyer|attorney|entitled|entitlement|(?:legal or )?moral entitlement|freedom of|(?:legal|human) right|constitutional)\b/i,
    es: /\b(?:derecho|derechos|guardar silencio|abogado|tener derecho|libertad de|constitucional)\b/i,
  },
  {
    id: 'device_switch',
    en: /\b(?:turn(?:s|ed|ing)?\s+(?:it|that|this|them|the\s+(?:tv|television|telly|light|lights|lamp|computer|laptop|screen|radio|music|heater|oven|fan|engine|tap|faucet|water|alarm|phone|stove|gas|power|machine|device))|turn(?:s|ed|ing)?\s+(?:off|on)\s+(?:the|a|that|this|your|my|his|her|their)?\s*(?:tv|television|telly|light|lights|lamp|computer|laptop|screen|radio|music|heater|oven|fan|engine|tap|faucet|water|alarm|phone|stove|gas|power|machine|device)|switch(?:es|ed|ing)?\s+(?:it|that|this|them|the\s+(?:tv|television|telly|light|lights|lamp|computer|laptop|screen|radio|music|heater|oven|fan|engine|power))|switch(?:es|ed|ing)?\s+(?:off|on)|power(?:s|ed|ing)?\s+(?:off|down|up)|shut(?:s|ting)? down|plug in|unplug)\b/i,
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
    en: /\b(?:(?:the|a|an|some|this|that|turn on|turn off|switch on|switch off|dim)\s+(?:the\s+)?lights?|lights|lightbulb|bulbs?|lamps?|lantern|sunlight|sun(?:shine)?|moonlight|bright|darkness|shin(?:e|es|ing)|illuminat\w*|glow|source of illumination|(?:enough|too much|some|no|more|less)\s+light|room is light)\b/i,
    es: /\b(?:luz|luces|lámpara|lampara|bombilla|brillo|iluminar|iluminación|iluminacion|oscuro|oscuridad|clar[oa]s?|pálid[oa]s?|palido)\b/i,
  },
  {
    id: 'weight_light',
    en: /\b(?:(?:is|are|was|were|too|very|so|really|quite|surprisingly|extremely)\s+light(?:weight)?\b|lightweight|heavy|weighs?|weighing|luggage|suitcase|feather|kilos?|pounds?)\b/i,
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
    en: /\b(?:fruit|palm|kernel|pulp|eat|ate|eating|meal|recipe|cook(?:ed|ing)?|sugar|milk|cream|cheese|meat|bread|soup|salad|sauce|flavor|flavour|taste|beans|vegetables?|green beans)\b/i,
    es: /\b(?:fruta|palmera|fruto|comer|comida|plato|receta|cocinar|azúcar|azucar|leche|crema|queso|carne|sopa|ensalada|salsa|sabor)\b/i,
  },
  {
    id: 'sports_event',
    en: /\b(?:a match|the match|match starts|match was|football match|soccer match|tennis match|boxing match|matches|game|games|team|playing|score|goal|league|tournament|championship|final|playoff|kick-off|kickoff|umpire|referee|stadium|boxing meet)\b/i,
    es: /\b(?:partido|partidos|equipo|jugar|juega|jugando|gol|marcador|liga|torneo|campeonato|estadio|árbitro|arbitro)\b/i,
  },
  {
    id: 'trust_rely',
    en: /\b(?:bank on|rely on|relies on|relied on|rely|count on|counts on|depend on|depends on|trust(?:ed|s)?|confide in|lean on)\b/i,
    es: /\b(?:contar con|cuenta con|confiar|confía|confia|depender|fiarse)\b/i,
  },
  {
    id: 'timepiece',
    en: /\b(?:wristwatch|pocket watch|timepiece|clock|looked at (?:his|her|my|the) watch|(?:his|her|my|your|the|these|those)\s+watch(?:es)?|check (?:the )?time|(?:broken|expensive|cheap|old|new|vintage|repair(?:ing|ed)?|fix(?:ing|ed)?)\s+(?:\w+\s+){0,2}watch(?:es)?|watch(?:es)?\s+(?:shop|store|maker|repair|strap|battery|hands|face|clockwork))\b/i,
    es: /\b(?:reloj|guanche|hora)\b/i,
  },
  {
    id: 'naming',
    en: /\b(?:call(?:s|ed|ing)? (?:him|her|me|them|us|you) (?!back\b|up\b|off\b|out\b|in\b|over\b)[a-z]+\b|give (?:a |the )?name\b|name (?:him|her|them|it)\b|named)\b/i,
    es: /(?:^|\s)(?:llamar(?:le|lo|la|se)?|nombrar(?:le|lo)?|nombre)\b/i,
  },
  {
    id: 'physical_grasp',
    en: /\b(?:grasp|grip|clutch|hold(?:s|ing)? (?:the|my|your|his|her|their|this|that)\s+(?:door|hand|bag|key|keys|cup|phone|rope|box|book|arm|handle))\b/i,
    es: /\b(?:agarrar|sujetar|sostener|asir|tener cogido)\b/i,
  },
  {
    id: 'event',
    en: /\b(?:hold(?:s|ing)? (?:a|an|the) (?:meeting|event|party|election|conference)|organize|organise|carry out an event|meeting|conference|ceremony|party)\b/i,
    es: /\b(?:celebrar|organizar|evento|reunión|reunion|fiesta|ceremonia|conferencia)\b/i,
  },
  {
    id: 'color_shade',
    en: /\b(?:light (?:blue|green|grey|gray|brown|yellow|pink|red|purple|orange|color|colour)|pale (?:blue|green|grey|gray|yellow|pink|color|colour)|dark (?:blue|green|grey|gray|brown|red|color|colour))\b/i,
    es: /\b(?:azul claro|verde claro|gris claro|marrón claro|color claro|tono claro)\b/i,
  },
  {
    id: 'piggy_bank',
    en: /\b(?:piggy bank|piggybank|coin bank|money box|container[^.]{0,80}slot[^.]{0,80}money|slot in the top|keeping money at home|savings bank)\b/i,
    es: /\b(?:alcancía|alcancia|hucha|caja de ahorros)\b/i,
  },
  {
    id: 'investigate',
    en: /\b(?:look(?:s|ed|ing)? into|investigat(?:e|es|ed|ing|ion)|inquir(?:y|ies)|police|detective|probe|examine the matter|look into the matter)\b/i,
    es: /\b(?:investigar|investiga|investigación|investigacion|indagar|policía|policia|averiguar)\b/i,
  },
  {
    id: 'recover',
    en: /\b(?:recover(?:s|ed|ing|y)?|get(?:s|ting)? over (?:the |a |an |his |her |their |my |your )?(?:illness|flu|cold|operation|surgery|injury|breakup|disease|divorce)|illness|surgery|operation|breakup|injury|disease|flu)\b/i,
    es: /\b(?:recuperar(?:se|a|ó|o|ación|acion)?|superar|enfermedad|operación|operacion|gripe|lesión|lesion|ruptura)\b/i,
  },
  {
    id: 'wait_patience',
    en: /(?:\b(?:hold on|hang on|until|till|any longer|cannot wait|can['’]t wait|patience|be patient|delay(?:ed)?)\b|(?:['’])til\b)/i,
    es: /\b(?:esper(?:ar|a|e|en|ando|emos)|aguanta|paciencia|hasta|retraso)\b/i,
  },
  {
    id: 'sight',
    en: /\b(?:look(?:s|ed|ing)? (?:closely |carefully |around |back |up |down )?at|look for|looking for|stare|staring|glance|glancing|gaze|gazing|watch(?:ing|ed)?|watch(?:es)?\s+(?:a|an|the|him|her|it|them|me|you|us|something|someone|birds?|tv|television|movies?|films?|shows?|games?)|see(?:s|ing)?|saw\s+(?:a|an|the|him|her|it|them|me|you|us|something|someone|nothing|what|that)|eyes?|notice)\b/i,
    es: /\b(?:mirar|mira|mirada|mirando|mirándome|mirandome|ver|viendo|observar|observando|fijamente|ojos?)\b/i,
  },
  {
    id: 'appear_seem',
    en: /\b(?:look like|looks like|looked like|look as if|looks? as if|looks? (?:tired|happy|sad|angry|worried|nervous|young|old|sick|ill|pale|great|good|bad|fine|nice|beautiful|strange|different|similar|familiar|ready|busy)\b|seem|seems|seemed|appear|appears|appeared|sound like)\b/i,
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

/** Domains narrow enough that naming them in a candidate contradicts a scene
 * that did not name them, even if a broader shared domain also matches
 * (a piggy bank definition also contains "money" → finance, but "She works at
 * a bank." is institutional finance, not a container). */
const NARROW_DOMAINS = new Set([
  'piggy_bank', 'arena', 'road_exit', 'disgust', 'weight_light',
  'entitlement', 'phone_ring_sound', 'run_out', 'investigate', 'recover',
]);

function hasNarrowConflict(
  candidateDomains: Set<string>,
  contextDomains: Set<string> | undefined,
): boolean {
  if (!contextDomains || contextDomains.size === 0) return false;
  for (const id of candidateDomains) {
    if (NARROW_DOMAINS.has(id) && !contextDomains.has(id)) return true;
  }
  return false;
}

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

/** Clause boundaries used to keep a cue in another clause from steering the
 * target sense ("She wore a ring while making a phone call."). */
const CLAUSE_BREAK_RE = /[,;:.!?—–]|\b(?:while|when|because|although|though|whereas|however|which|who|whose|that)\b/gi;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findTargetRange(text: string, token: string): { start: number; end: number } | null {
  const clean = token.trim().toLowerCase();
  if (!clean) return null;
  const full = new RegExp(`\\b${escapeRegex(clean)}\\b`, 'i').exec(text);
  if (full) return { start: full.index, end: full.index + full[0].length };
  const head = clean.split(/\s+/)[0]!;
  const inflected = new RegExp(`\\b${escapeRegex(head)}(?:s|es|ed|d|ing|in['’])?\\b`, 'i').exec(text);
  if (inflected) return { start: inflected.index, end: inflected.index + inflected[0].length };
  return null;
}

/**
 * R4A: si el llamante aporta un `LexicalTarget`, el rango es SUYO (incluido
 * el primer span del phrasal separable). Un target inválido o de otra oración
 * devuelve `range: null` con `provided: true` para que WSD se abstenga en vez
 * de caer silenciosamente en la primera aparición. Sin target se conserva el
 * fallback legado documentado (primera coincidencia).
 */
function resolveTargetRange(
  text: string,
  token: string,
  target?: LexicalTarget,
): { provided: boolean; range: { start: number; end: number } | null } {
  if (!target) return { provided: false, range: findTargetRange(text, token) };
  if (target.sentence !== undefined && target.sentence !== text) return { provided: true, range: null };
  const span = target.spans?.[0] ?? { start: target.startOffset, end: target.endOffset };
  if (!Number.isInteger(span.start) || !Number.isInteger(span.end)) return { provided: true, range: null };
  if (span.start < 0 || span.end <= span.start || span.end > text.length) return { provided: true, range: null };
  if (text.slice(span.start, span.end) !== target.surface) return { provided: true, range: null };
  return { provided: true, range: { start: span.start, end: span.end } };
}

function clauseAroundRange(
  text: string,
  range: { start: number; end: number },
  surface?: string,
): { scope: string; targetStart: number } {
  let start = 0;
  let end = text.length;
  CLAUSE_BREAK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CLAUSE_BREAK_RE.exec(text)) !== null) {
    const mStart = match.index;
    const mEnd = mStart + match[0].length;
    if (mStart < range.start) start = mEnd;
    else if (mStart >= range.end) {
      // A relative clause right after the target describes it; keep it.
      if (/^(?:that|which|who|whose|whom)$/i.test(match[0])
        && /^\s*$/.test(text.slice(range.end, mStart))) continue;
      end = mStart;
      break;
    }
  }
  // Repeated surface: isolate each occurrence in its coordinated clause.
  if (surface) {
    const esc = surface.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const occs = [...text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, 'giu'))]
      .map((m) => m.index ?? 0);
    if (occs.length > 1) {
      const nx = occs.find((o) => o >= range.end);
      const ni = nx === undefined ? -1 : text.slice(range.end, nx).search(/\b(?:and|but|or|yet|so)\b/i);
      if (ni >= 0) end = Math.min(end, range.end + ni);
      const pv = [...occs].reverse().find((o) => o < range.start);
      if (pv !== undefined) {
        const seg = text.slice(pv + surface.length, range.start);
        const ms = [...seg.matchAll(/\b(?:and|but|or|yet|so)\b/gi)];
        const last = ms[ms.length - 1];
        if (last) start = Math.max(start, pv + surface.length + (last.index ?? 0) + last[0].length);
      }
    }
  }
  if (start > range.start) start = 0;
  return { scope: text.slice(start, end), targetStart: range.start - start };
}

function wordIndexAt(text: string, charIndex: number): number {
  return (text.slice(0, Math.max(0, charIndex)).match(/[A-Za-zÀ-ÿ0-9']+/g) ?? []).length;
}

function wordIndexOfMatchEnd(text: string, charEnd: number): number {
  const words = wordIndexAt(text, charEnd);
  return Math.max(0, words - 1);
}

export function targetScopedSentence(text: string, token: string, target?: LexicalTarget): string {
  if (!target) return text;
  const r = resolveTargetRange(text, token, target);
  if (r.provided && !r.range) return '';
  if (!r.range) return text;
  const c = clauseAroundRange(text, r.range, target.surface);
  if (!target.surface) return c.scope;
  const st = r.range.start - c.targetStart;
  return maskOtherOccurrences(text, target.surface, r.range.start, r.range.end).slice(st, st + c.scope.length);
}

/**
 * Domains read from the clause that actually contains the target token, and
 * weighted by proximity: a cue that overlaps/abuts the target beats a domain
 * mentioned across the sentence ("The bank manager walked along the river."
 * → bank manager = finance, not the river). The target word itself never
 * supplies a domain: cues matching only the headword are excluded by keeping
 * domain regexes dependent on their disambiguating companions.
 */
function domainsNearTarget(text: string, token: string, lang: 'en' | 'es', target?: LexicalTarget): Set<string> {
  const resolved = resolveTargetRange(text, token, target);
  if (resolved.provided && !resolved.range) return new Set<string>();
  const clause = resolved.range ? clauseAroundRange(text, resolved.range, target?.surface) : null;
  if (!clause) return detectDomains(text, lang);
  // R4A Bloque 2/9: las otras apariciones de la MISMA superficie no deben
  // aportar dominios a esta ocurrencia ("I saw a saw" 2ª saw no hereda el
  // dominio sight de la 1ª). Se enmascaran fuera del rango objetivo.
  let scope = clause.scope;
  if (target?.surface && resolved.range) {
    const scopeStart = resolved.range.start - clause.targetStart;
    const maskedFull = maskOtherOccurrences(text, target.surface, resolved.range.start, resolved.range.end);
    scope = maskedFull.slice(scopeStart, scopeStart + clause.scope.length);
  }
  const targetWord = wordIndexAt(clause.scope, clause.targetStart);
  const distances = new Map<string, number>();
  for (const domain of CONCEPT_DOMAINS) {
    const base = lang === 'es' ? domain.es : domain.en;
    const flags = base.flags.includes('g') ? base.flags : `${base.flags}g`;
    const re = new RegExp(base.source, flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(scope)) !== null) {
      const mStartWord = wordIndexAt(scope, m.index);
      const mEndWord = wordIndexOfMatchEnd(scope, m.index + Math.max(1, m[0].length));
      const dist = targetWord >= mStartWord && targetWord <= mEndWord
        ? 0
        : Math.min(Math.abs(targetWord - mStartWord), Math.abs(targetWord - mEndWord));
      const prev = distances.get(domain.id);
      if (prev === undefined || dist < prev) distances.set(domain.id, dist);
      if (m.index === re.lastIndex) re.lastIndex += 1;
    }
  }
  if (distances.size === 0) return new Set<string>();
  const minDist = Math.min(...distances.values());
  const threshold = minDist === 0 ? 1 : Math.min(4, minDist + 1);
  const out = new Set<string>();
  for (const [id, dist] of distances) if (dist <= threshold) out.add(id);
  return out;
}

function narrowDomains(domains: Set<string>, sentence: string): Set<string> {
  // A scene cannot be leaving a road or disgusted AND switching an appliance
  // off at the same time ("Turn off the main road.", "turns me off"): the
  // narrower reading wins over the generic device-switch cue. Same for a
  // light-weight bag vs a light source, and a legal right vs a direction.
  if (domains.has('road_exit') || domains.has('disgust')) domains.delete('device_switch');
  if (domains.has('weight_light')) domains.delete('illumination');
  if (domains.has('entitlement')) domains.delete('direction');
  // "The phone started to ring." is the ring-sound sense, not "to call
  // someone": when the scene has a phone/bell producing a sound and no
  // call-making cue, the broad telephone domain must not legitimize
  // "llamar" as the primary meaning.
  if (domains.has('phone_ring_sound') &&
      !/\b(?:phone call|make a call|call (?:me|him|her|us|them|you)|ring (?:me|him|her|us|them|you)|give .+ a ring|dial)\b/i.test(sentence)) {
    domains.delete('telephone');
  }
  return domains;
}

/**
 * Concept domains read from the ONLY independent evidence available: the
 * English sentence the user hovered (scoped to the clause around the token)
 * and the native subtitle (altCue) they saw alongside it. A system-generated
 * translation is NEVER fed back in as evidence — the provenance `nativeHintKind`
 * is checked here, not just documented in a comment.
 */
export function collectContextDomains(ctx: {
  sentence?: string;
  nativeHint?: string;
  targetLang?: string;
  token?: string;
  nativeHintKind?: NativeHintKind;
  target?: LexicalTarget;
}): Set<string> {
  const domains = new Set<string>();
  if (ctx.sentence) {
    const read = ctx.token
      ? domainsNearTarget(ctx.sentence, ctx.token, 'en', ctx.target)
      : detectDomains(ctx.sentence, 'en');
    for (const id of read) domains.add(id);
  }
  // Solo una pista nativa humana (`native-track`) es evidencia; si la oración
  // ya acotó dominio(s) para esta ocurrencia, la pista de toda la línea no
  // añade dominios de otra cláusula.
  if (ctx.nativeHint && ctx.nativeHintKind === 'native-track') {
    const lang = (ctx.targetLang ?? 'es').slice(0, 2) === 'es' ? 'es' : 'en';
    for (const id of detectDomains(ctx.nativeHint, lang)) {
      if (domains.size === 0 || domains.has(id)) domains.add(id);
    }
  }
  return narrowDomains(domains, ctx.sentence ?? '');
}

/**
 * Coarse POS shape of a target-language gloss, read off its own surface
 * ("to move" / Spanish infinitives and gerunds are verbs; determiner-led
 * phrases are noun-like). Kept in this module so the bilingual separation and
 * the translation ranking share ONE definition (no circular import).
 */
export function glossPosShape(gloss: string): 'verb' | 'noun-adj' {
  const g = gloss.trim().toLowerCase();
  if (/^[a-záéíóúñü\s]+\s+(?:a|con|de|en|por|para|sobre)$/.test(g)) return 'verb';
  if (/^(?:[a-záéíóúñü]+(?:se)?)(?:\s+[a-záéíóúñü]+){0,3}$/.test(g) &&
      /^(?:[a-záéíóúñü]+(?:ar|er|ir)(?:se)?|(?:[a-záéíóúñü]+(?:ando|iendo)))\b/.test(g)) return 'verb';
  return 'noun-adj';
}

function glossMatchesPos(gloss: string, pos: 'noun' | 'verb' | 'adjective' | 'adverb' | undefined): boolean {
  if (!pos) return true;
  if (pos === 'verb') return glossPosShape(gloss) === 'verb';
  if (pos === 'noun' || pos === 'adjective') return glossPosShape(gloss) === 'noun-adj';
  return true;
}

type EvidenceClass = 'positive' | 'neutral' | 'contradictory' | 'absent';

/** Coarse shape of an ENGLISH definition: article-led = nominal; "to ..." = verb. */
function englishDefinitionShape(definition: string): 'verb' | 'nominal' | 'unknown' {
  const t = definition.trim().replace(/^\([^)]*\)\s*/, '').toLowerCase();
  if (/^(?:to\s+[a-z]|(?:verb|v)\b)/.test(t)) return 'verb';
  if (/^(?:(?:a|an|the|this|that|these|those|my|your|his|her|its|our|their)\b|(?:noun|n)\b)/.test(t)) return 'nominal';
  return 'unknown';
}
function evidenceClassOf(text: string | undefined, lang: 'en' | 'es', domains: Set<string>): EvidenceClass {
  if (!text || !text.trim()) return 'absent';
  if (!domains || domains.size === 0) return 'neutral';
  const detected = detectDomains(text, lang);
  if (detected.size === 0) return 'neutral';
  if (conflictsWithContext(text, lang, domains)) return 'contradictory';
  for (const id of detected) if (domains.has(id)) return 'positive';
  return 'neutral';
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
  if (hasNarrowConflict(domains, contextDomains)) return [10, ['penalty-sense-domain-conflict']];
  let matches = 0;
  for (const id of domains) {
    if (contextDomains.has(id)) matches += 1;
  }
  // More shared domains = more specific fit ("sonar" matches both the phone
  // domain and the ringing-sound domain, "llamar" only the phone one).
  // The reward scales with the share of the candidate's domains that match
  // the context: a long naval-watch definition that also says "period of
  // duty" and "look at" only half matches a timepiece scene and must not
  // beat "A portable timepiece." (100% match).
  const ratio = matches / domains.size;
  return [-Math.round(12 * ratio) - 4 * (matches - 1), ['ok-sense-domain-match']];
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
  if (hasNarrowConflict(domains, contextDomains)) return true;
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
  if (!trimmed.includes(';') && !/[.!?]\s+[A-Z]/.test(trimmed)) return [trimmed];
  const parts = trimmed
    .split(/\s*;\s*|(?<=[.!?])\s+(?=[A-Z])/)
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
  nativeHintKind?: NativeHintKind;
  target?: LexicalTarget;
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
    nativeHintKind: input.nativeHintKind,
    targetLang: input.targetLang,
    token: input.token,
    target: input.target,
  });
  const evidence: SenseEvidence[] = [];
  if (input.sentence) {
    const read = domainsNearTarget(input.sentence, input.token, 'en', input.target);
    for (const id of read) {
      evidence.push({ source: 'sentence', signal: `domain:${id}` });
    }
  }
  const hintIsHuman = Boolean(input.nativeHint) && input.nativeHintKind === 'native-track';
  if (hintIsHuman) {
    const hintLang = (input.targetLang ?? 'es').slice(0, 2) === 'es' ? 'es' : 'en';
    for (const id of detectDomains(input.nativeHint!, hintLang)) {
      evidence.push({ source: 'nativeHint', signal: `domain:${id}` });
    }
  }
  const pos = sentencePosHint(input.token, input.sentence, input.target);
  if (pos) evidence.push({ source: 'pos', signal: `pos:${pos}` });

  const compatibleTranslations: string[] = [];
  const alternativeTranslations: string[] = [];
  for (const gloss of input.glosses) {
    const domainConflict = conflictsWithContext(gloss, lang, contextDomains);
    const posConflict = !glossMatchesPos(gloss, pos);
    if (domainConflict || posConflict) alternativeTranslations.push(gloss);
    else compatibleTranslations.push(gloss);
  }
  // A POS hint inferred from the sentence can be wrong for an expression
  // ("under the weather" is adjectival, not a verb; "a" is a determiner).
  // When EVERY gloss was rejected only by POS (no domain conflict at all),
  // the POS hint is the doubtful signal, not the glosses: keep them
  // compatible instead of emptying the main field / hiding them as "other
  // meanings". Domain conflicts still separate meanings.
  if (compatibleTranslations.length === 0 && alternativeTranslations.length > 0 &&
      !input.glosses.some((gloss) => conflictsWithContext(gloss, lang, contextDomains))) {
    compatibleTranslations.push(...alternativeTranslations.splice(0, alternativeTranslations.length));
  }
  // A compatible primary gloss always leads; if every candidate conflicts
  // with the human hint (the lexicon and the subtitle disagree, or no
  // candidate exists), keep the ranked order but mark low confidence.
  const ranked = [...compatibleTranslations, ...alternativeTranslations];
  const primaryGloss = ranked[0];
  const primaryDefinition = input.definitionCompatible === false ? undefined : input.definitions[0];
  // R4A Bloque 7 — la ausencia de contradicción NO es evidencia positiva:
  // high exige coincidencia positiva en glosa Y definición; medium, al menos
  // una positiva y ninguna contradictoria; low en caso neutral/ausente/
  // contradictorio. Una definición nominal incompatible con un verbo (POS
  // suficiente) es contradictoria, no high. Una glosa ausente no es fiable.
  const definitionPosShape = primaryDefinition ? englishDefinitionShape(primaryDefinition) : 'unknown';
  // R4A.1 Bloque G: high nunca sin acuerdo de dominio Y POS, y sin ninguna
  // contradicción de definición. Un POS conocido que no casa con la forma de
  // la glosa o de la definición degrada la confianza aunque el dominio case.
  const posMismatchDefinition = Boolean(primaryDefinition) && (
    (pos === 'verb' && definitionPosShape === 'nominal')
    || ((pos === 'noun' || pos === 'adjective') && definitionPosShape === 'verb')
  );
  const glossPosMismatch = Boolean(pos && primaryGloss) && (
    (pos === 'verb' && glossPosShape(primaryGloss) !== 'verb')
    || ((pos === 'noun' || pos === 'adjective') && glossPosShape(primaryGloss) !== 'noun-adj')
  );
  const glossClass: EvidenceClass = primaryGloss
    ? (glossPosMismatch ? 'contradictory' : evidenceClassOf(primaryGloss, lang, contextDomains))
    : 'absent';
  const definitionClass: EvidenceClass = posMismatchDefinition || input.definitionCompatible === false
    ? 'contradictory'
    : primaryDefinition
      ? evidenceClassOf(primaryDefinition, 'en', contextDomains)
      : 'absent';
  const contradicted = glossClass === 'contradictory' || definitionClass === 'contradictory';
  const posAgreement = !pos || (!glossPosMismatch && !posMismatchDefinition);
  let confidence: ResolvedSense['confidence'] = 'low';
  if (!contradicted && posAgreement && glossClass === 'positive' && definitionClass === 'positive') {
    confidence = 'high';
  } else if (!contradicted && posAgreement && Boolean(primaryGloss)
    && (glossClass === 'positive' || definitionClass === 'positive')) {
    // Sin glosa (traducción ausente) NO se considera fiable ni medium.
    confidence = 'medium';
  }
  const fieldConfidence = {
    sense: confidence,
    gloss: glossClass === 'positive' ? 'high' as const : glossClass === 'neutral' ? 'medium' as const : 'low' as const,
    definition: definitionClass === 'positive' ? 'high' as const : definitionClass === 'neutral' ? 'medium' as const : 'low' as const,
  };
  const evidenceClasses = { gloss: glossClass, definition: definitionClass };
  const domainList = [...contextDomains].sort();
  return {
    // R4A: el sentido conserva la identidad léxica de la ocurrencia
    // (target): lookupKey/lexicalUnit y lemma no se confunden con el texto
    // de búsqueda de una contracción o de un MWE.
    lexicalUnit: input.target?.lexicalUnit ?? input.token,
    lemma: input.target?.lemma ?? input.token,
    surface: input.target?.surface ?? findSurfaceForm(input.sentence ?? '', input.token),
    pos,
    ...(domainList.length ? { senseId: `${input.token.toLowerCase()}::${domainList.join('+')}` } : {}),
    ...(primaryGloss ? { contextualGloss: primaryGloss } : {}),
    ...(primaryDefinition ? { contextualDefinition: primaryDefinition } : {}),
    compatibleTranslations,
    alternativeTranslations,
    confidence,
    fieldConfidence,
    evidenceClasses,
    evidence,
  };
}

const EXAMPLE_STOPWORDS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'it', 'its', 'he', 'she',
  'they', 'we', 'you', 'i', 'me', 'him', 'her', 'them', 'us', 'my', 'your',
  'his', 'their', 'our', 'is', 'are', 'was', 'were', 'be', 'been', 'am', 'do',
  'does', 'did', 'to', 'of', 'in', 'on', 'at', 'for', 'by', 'with', 'from',
  'and', 'or', 'but', 'as', 'so', 'if', 'not', 'no', 'yes', 'there', 'here',
  'up', 'down', 'out', 'off', 'on', 'about', 'into', 'over', 'than', 'then',
  'give', 'gives', 'gave', 'given', 'tell', 'tells', 'told', 'say', 'says',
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
  target?: LexicalTarget,
): boolean {
  if (!contextDomains || contextDomains.size === 0) return true;
  // POS coherence: a noun use of the headword cannot illustrate a verb scene
  // ("we're in for a long wait" on "Wait 'til tomorrow.") and vice versa.
  // Only fires when BOTH sides have a confident POS hint.
  const sentencePos = sentencePosHint(token, sentence, target);
  const examplePos = sentencePosHint(token, example.text);
  if (sentencePos && examplePos && sentencePos !== examplePos) return false;
  // Scope the domain read to the clause around THIS occurrence of the
  // headword, like the context itself. A whole-example scan let a shared
  // generic cue in another clause ("...make the team, but I didn't run the
  // qualifying time.") legitimize a different sense of the target.
  const local = domainsNearTarget(example.text, token, 'en');
  const translationDomains = example.translation
    ? detectDomains(example.translation, targetLang)
    : new Set<string>();
  const textShared = [...local].some((id) => contextDomains.has(id));
  const textConflict = [...local].some((id) => !contextDomains.has(id));
  const transShared = [...translationDomains].some((id) => contextDomains.has(id));
  const transConflict = [...translationDomains].some((id) => !contextDomains.has(id));
  // A conflicting domain in EITHER side wins over a shared one: an example
  // whose English is compatible but whose Spanish translation names another
  // domain (or vice versa) is misaligned or the wrong sense.
  if (textConflict || transConflict) return false;
  if (textShared || transShared) return true;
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



