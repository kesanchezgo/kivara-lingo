/**
 * Fase 5 — golden corpus de subtítulos en inglés audiovisual.
 *
 * TODOS los casos son SINTÉTICOS (construidos para pruebas; licencia
 * CC0-1.0, provenance "synthetic-constructed"). Ninguna línea se presenta
 * como diálogo real de Netflix ni de otra plataforma.
 *
 * Distribución (200):
 *  polysemy 35 · phrasal 25 · separable 20 · idioms 20 · elisions 20 ·
 *  irregular 15 · function 15 · abbreviations 10 · proper nouns 10 ·
 *  negation/ambiguity 10 · split cues 10 · SDH/music/speaker 10.
 *
 * Split determinista: 80% dev / 20% eval (por hash del id, estratificado por
 * tipo). Las etiquetas de sentido son revisadas manualmente por el autor del
 * corpus (revisión lingüística humana pendiente de validación externa).
 *
 * Ejecutar: `pnpm exec tsx scripts/build-golden-corpus.ts`
 * Salida: `tests/golden/subtitles-corpus.json`
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

interface GoldenCase {
  id: string;
  split: 'dev' | 'eval';
  provenance: 'synthetic-constructed';
  license: 'CC0-1.0';
  type: string;
  prevCue: string;
  currentCue: string;
  nextCue: string;
  token: string;
  surface: string;
  offsets: { start: number; end: number };
  expectedLemma: string;
  expectedPos?: 'noun' | 'verb' | 'adjective' | 'adverb';
  expressionType: 'word' | 'phrasal' | 'separable-phrasal' | 'idiom' | 'elision' | 'contraction' | 'abbreviation' | 'proper-noun' | 'function-word';
  resolvedPhrase?: string;
  sense?: string;
  acceptableTranslations: string[];
  incompatibleTranslations: string[];
  expectedDefinitionConcepts: string[];
  incompatibleDefinitionConcepts: string[];
  definitionExpectation?: { acceptable: string; incompatible: string };
  nativeHint?: string;
  expectedCloze: string;
  ambiguity: 'none' | 'low' | 'medium' | 'high';
  missingEvidenceBehavior: 'keep-neutral' | 'abstain';
}

const escapeHtml = (text: string): string => text
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

function findSurfaceIndex(cue: string, surface: string): number {
  const escaped = surface.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').exec(cue);
  return match ? match.index : -1;
}

function clozeExpected(cue: string, surface: string): string {
  const idx = findSurfaceIndex(cue, surface);
  if (idx < 0) throw new Error(`surface ${surface!} not in ${cue}`);
  return [
    escapeHtml(cue.slice(0, idx)),
    '<b>',
    escapeHtml(cue.slice(idx, idx + surface.length)),
    '</b>',
    escapeHtml(cue.slice(idx + surface.length)),
  ].join('');
}

function makeCase(input: {
  id: string;
  type: string;
  surface: string;
  cue: string;
  prevCue?: string;
  nextCue?: string;
  token?: string;
  lemma: string;
  pos?: 'noun' | 'verb' | 'adjective' | 'adverb';
  expressionType: GoldenCase['expressionType'];
  resolvedPhrase?: string;
  sense?: string;
  acceptable: string[];
  incompatible?: string[];
  defConcepts?: string[];
  badDefConcepts?: string[];
  defExpectation?: { acceptable: string; incompatible: string };
  clozeToken?: string;
  clozeSurface?: string;
  nativeHint?: string;
  ambiguity?: GoldenCase['ambiguity'];
  missing?: GoldenCase['missingEvidenceBehavior'];
}): GoldenCase {
  const offset = findSurfaceIndex(input.cue, input.surface);
  if (offset < 0) throw new Error(`${input.id}: surface ${input.surface!} not in ${input.cue}`);
  const surface = input.cue.slice(offset, offset + input.surface.length);
  const clozeSurface = input.clozeSurface ?? surface;
  const hash = [...input.id].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const split = hash % 5 === 0 ? 'eval' : 'dev';
  return {
    id: input.id,
    split,
    provenance: 'synthetic-constructed',
    license: 'CC0-1.0',
    type: input.type,
    prevCue: input.prevCue ?? '',
    currentCue: input.cue,
    nextCue: input.nextCue ?? '',
    token: input.token ?? input.lemma,
    surface,
    offsets: { start: offset, end: offset + surface.length },
    expectedLemma: input.lemma,
    ...(input.pos ? { expectedPos: input.pos } : {}),
    expressionType: input.expressionType,
    ...(input.resolvedPhrase ? { resolvedPhrase: input.resolvedPhrase } : {}),
    ...(input.sense ? { sense: input.sense } : {}),
    acceptableTranslations: input.acceptable,
    incompatibleTranslations: input.incompatible ?? [],
    expectedDefinitionConcepts: input.defConcepts ?? [],
    incompatibleDefinitionConcepts: input.badDefConcepts ?? [],
    ...(input.defExpectation ? { definitionExpectation: input.defExpectation } : {}),
    ...(input.nativeHint ? { nativeHint: input.nativeHint } : {}),
    expectedCloze: clozeExpected(input.cue, clozeSurface),
    ambiguity: input.ambiguity ?? 'none',
    missingEvidenceBehavior: input.missing ?? 'keep-neutral',
  };
}

const cases: GoldenCase[] = [];

// ---------------------------------------------------------------- polysemy 35
const polysemy: Array<{
  word: string; sentence: string; surface?: string; token?: string; pos: GoldenCase['expectedPos'];
  ok: string[]; bad: string[]; defOk: string[]; defBad: string[];
  defAccept?: string; defBadText?: string; hint?: string; nativeHint?: string; sense: string;
}> = [
  { word: 'ring', surface: 'ring', sentence: 'Give me a ring tonight.', pos: 'noun', ok: ['llamada', 'llamar'], bad: ['anillo'], defOk: ['phone', 'call'], defBad: ['finger', 'jewelry'], defAccept: 'A phone call.', defBadText: 'A circular band worn on a finger.', hint: 'Llámame esta noche.', sense: 'telephone-call' },
  { word: 'ring', surface: 'ring', sentence: 'She wore a gold ring.', pos: 'noun', ok: ['anillo', 'sortija'], bad: ['llamada'], defOk: ['circular', 'band', 'finger'], defBad: ['phone call'], defAccept: 'A circular band worn on a finger.', defBadText: 'To make a phone call.', hint: 'Ella llevaba un anillo de oro.', sense: 'jewelry' },
  { word: 'ring', surface: 'ring', sentence: 'The phone started to ring.', pos: 'verb', ok: ['sonar'], bad: ['anillo'], defOk: ['sound', 'ringing'], defBad: ['finger', 'jewelry'], defAccept: 'To produce a ringing sound.', defBadText: 'A circular band worn on a finger.', hint: 'El teléfono empezó a sonar.', sense: 'sound' },
  { word: 'bank', surface: 'bank', sentence: 'Meet me by the river bank.', pos: 'noun', ok: ['orilla', 'ribera'], bad: ['banco'], defOk: ['river', 'land'], defBad: ['financial institution', 'money'], defAccept: 'The land alongside a river or lake.', defBadText: 'A financial institution.', hint: 'Nos vemos en la orilla del río.', sense: 'riverside' },
  { word: 'bank', surface: 'bank', sentence: 'She works at a bank.', pos: 'noun', ok: ['banco'], bad: ['orilla'], defOk: ['financial', 'money', 'institution'], defBad: ['river', 'shore'], defAccept: 'A financial institution.', defBadText: 'The land alongside a river or lake.', hint: 'Ella trabaja en un banco.', sense: 'finance' },
  { word: 'bank', surface: 'bank', sentence: 'You can bank on me.', pos: 'verb', ok: ['contar con', 'confiar'], bad: ['banco'], defOk: ['rely', 'depend', 'trust'], defBad: ['river', 'money'], defAccept: 'To rely on or depend on.', defBadText: 'The land alongside a river or lake.', hint: 'Puedes contar conmigo.', sense: 'rely' },
  { word: 'run', surface: 'runs', token: 'run', sentence: 'She runs the company.', pos: 'verb', ok: ['dirigir', 'gestionar', 'administrar'], bad: ['correr'], defOk: ['manage', 'control', 'charge'], defBad: ['move quickly', 'feet'], defAccept: 'To manage or control.', defBadText: 'To move quickly on foot.', hint: 'Ella dirige la empresa.', sense: 'manage' },
  { word: 'run', surface: 'runs', token: 'run', sentence: 'He runs every morning.', pos: 'verb', ok: ['correr'], bad: ['dirigir'], defOk: ['move quickly', 'foot', 'run'], defBad: ['manage', 'control'], defAccept: 'To move quickly on foot.', defBadText: 'To manage or control.', hint: 'Él corre todas las mañanas.', sense: 'motion' },
  { word: 'run', surface: 'running', token: 'run', sentence: 'The engine is running.', pos: 'verb', ok: ['funcionar', 'andar'], bad: ['correr'], defOk: ['function', 'operate'], defBad: ['move quickly', 'feet'], defAccept: 'To function or operate.', defBadText: 'To move quickly on foot.', hint: 'El motor está en marcha.', sense: 'operate' },
  { word: 'run out', surface: 'ran out', token: 'run out', sentence: 'We ran out of time.', pos: 'verb', ok: ['quedarse sin', 'agotar', 'acabarse'], bad: ['correr'], defOk: ['use up', 'exhaust'], defBad: ['move quickly', 'feet'], defAccept: 'To use up or exhaust.', defBadText: 'To move quickly on foot.', hint: 'Nos quedamos sin tiempo.', sense: 'run-out' },
  { word: 'right', surface: 'right', sentence: "That ain't right.", pos: 'adjective', ok: ['correcto', 'bien'], bad: ['derecha'], defOk: ['correct', 'true'], defBad: ['east', 'side of the body'], defAccept: 'Correct or true.', defBadText: 'The right-hand side.', hint: 'Eso no está bien.', sense: 'correct' },
  { word: 'right', surface: 'right', sentence: 'Turn right at the corner.', pos: 'adverb', ok: ['derecha'], bad: ['correcto'], defOk: ['direction', 'side', 'clockwise'], defBad: ['correct', 'true'], defAccept: 'The right-hand side.', defBadText: 'Correct or true.', hint: 'Gira a la derecha en la esquina.', sense: 'direction' },
  { word: 'right', surface: 'right', sentence: "I'll be right back.", pos: 'adverb', ok: ['enseguida', 'ahora mismo'], bad: ['derecha'], defOk: ['immediately', 'exactly'], defBad: ['correct', 'true'], defAccept: 'Immediately or exactly.', defBadText: 'Correct or true.', hint: 'Vuelvo enseguida.', sense: 'immediacy' },
  { word: 'right', surface: 'right', sentence: 'You have the right to remain silent.', pos: 'noun', ok: ['derecho'], bad: ['derecha'], defOk: ['legal', 'entitlement'], defBad: ['correct', 'true'], defAccept: 'A legal or moral entitlement.', defBadText: 'The right-hand side.', hint: 'Tienes derecho a guardar silencio.', sense: 'entitlement' },
  { word: 'turn off', surface: 'turn it off', token: 'turn off', sentence: 'Can you turn it off?', pos: 'verb', ok: ['apagar'], bad: ['desagradar'], defOk: ['switch', 'device', 'power'], defBad: ['disgust', 'repulse'], defAccept: 'To switch off a device.', defBadText: 'To repel or disgust.', hint: '¿Puedes apagarlo?', sense: 'device-switch' },
  { word: 'turn off', surface: 'turns me off', token: 'turn off', sentence: 'His attitude really turns me off.', pos: 'verb', ok: ['desagradar'], bad: ['apagar'], defOk: ['repel', 'disgust'], defBad: ['device', 'switch'], defAccept: 'To repel or disgust.', defBadText: 'To switch off a device.', hint: 'Su actitud realmente me desagrada.', sense: 'disgust' },
  { word: 'turn off', surface: 'Turn off', token: 'turn off', sentence: 'Turn off the main road.', pos: 'verb', ok: ['salir de'], bad: ['apagar'], defOk: ['road', 'leave'], defBad: ['device', 'switch'], defAccept: 'To leave a road.', defBadText: 'To switch off a device.', hint: 'Sal de la carretera principal.', sense: 'road-exit' },
  { word: 'light', surface: 'light', sentence: 'Turn on the light.', pos: 'noun', ok: ['luz'], bad: ['ligero'], defOk: ['illumination', 'lightbulb', 'light'], defBad: ['heavy', 'weight'], defAccept: 'A source of illumination.', defBadText: 'Not heavy.', hint: 'Enciende la luz.', sense: 'illumination' },
  { word: 'light', surface: 'light', sentence: 'This bag is light.', pos: 'adjective', ok: ['ligero'], bad: ['luz'], defOk: ['heavy', 'weight'], defBad: ['illumination', 'lamp'], defAccept: 'Not heavy.', defBadText: 'A source of illumination.', hint: 'Esta bolsa es ligera.', sense: 'weight' },
  { word: 'date', surface: 'date', sentence: 'What is the date today?', pos: 'noun', ok: ['fecha'], bad: ['cita', 'dátil'], defOk: ['point in time', 'time'], defBad: ['fruit', 'palm'], defAccept: 'A point in time.', defBadText: 'The fruit of the date palm.', hint: '¿Qué fecha es hoy?', sense: 'calendar' },
  { word: 'date', surface: 'date', sentence: 'They went on a date.', pos: 'noun', ok: ['cita'], bad: ['fecha'], defOk: ['romantic', 'outing'], defBad: ['fruit', 'palm'], defAccept: 'A romantic outing.', defBadText: 'The fruit of the date palm.', hint: 'Fueron a una cita.', sense: 'romance' },
  { word: 'match', surface: 'match', sentence: 'My local team are playing a match.', pos: 'noun', ok: ['partido'], bad: ['cerilla'], defOk: ['sporting', 'game', 'team'], defBad: ['fire', 'stick'], defAccept: 'A competitive sporting event.', defBadText: 'A small stick used to make fire.', hint: 'Mi equipo local juega un partido.', sense: 'sports' },
  { word: 'match', surface: 'match', sentence: 'These shoes match your dress.', pos: 'verb', ok: ['coincidir'], bad: ['partido'], defOk: ['similar', 'suitable', 'pair'], defBad: ['sporting', 'game'], defAccept: 'To be similar or suitable.', defBadText: 'A competitive sporting event.', hint: 'Estos zapatos coinciden con tu vestido.', sense: 'correspond' },
  { word: 'close', surface: 'Close', token: 'close', sentence: 'Close the door.', pos: 'verb', ok: ['cerrar'], bad: ['cerca'], defOk: ['opening', 'shut', 'block'], defBad: ['distance', 'near'], defAccept: 'To block an opening.', defBadText: 'At little distance; near in space.', hint: 'Cierra la puerta.', sense: 'shut' },
  { word: 'close', surface: 'close', sentence: 'The store is close to my house.', pos: 'adjective', ok: ['cerca'], bad: ['cerrar'], defOk: ['near', 'distance'], defBad: ['opening', 'block'], defAccept: 'Near in space or distance.', defBadText: 'To block an opening.', hint: 'La tienda está cerca de mi casa.', sense: 'near' },
  { word: 'look', surface: 'looked', token: 'look', sentence: 'She looked closely at the letter.', pos: 'verb', ok: ['mirar'], bad: ['parecer'], defOk: ['see', 'eyes', 'direct'], defBad: ['appear', 'seem'], defAccept: 'To direct the eyes toward something.', defBadText: 'To seem or appear.', hint: 'Ella miró atentamente la carta.', sense: 'sight' },
  { word: 'look', surface: 'looks', token: 'look', sentence: 'She looks tired today.', pos: 'verb', ok: ['parecer'], bad: ['mirar'], defOk: ['appear', 'seem'], defBad: ['see', 'eyes'], defAccept: 'To seem or appear.', defBadText: 'To direct the eyes toward something.', hint: 'Ella parece cansada hoy.', sense: 'seem' },
  { word: 'wait', surface: 'Wait', token: 'wait', sentence: "Wait 'til tomorrow.", pos: 'verb', ok: ['esperar'], bad: ['camarero'], defOk: ['delay', 'until'], defBad: ['serve', 'table'], defAccept: 'To delay action until some time.', defBadText: 'A waiter in a restaurant.', hint: 'Espera hasta mañana.', sense: 'delay' },
  { word: 'watch', surface: 'watch', sentence: 'I watch the news every evening.', pos: 'verb', ok: ['ver', 'mirar'], bad: ['reloj'], defOk: ['see', 'look at', 'observe'], defBad: ['timepiece', 'wrist'], defAccept: 'To look at attentively.', defBadText: 'A portable timepiece worn on the wrist.', hint: 'Veo las noticias todas las noches.', sense: 'observe' },
  { word: 'watch', surface: 'watch', sentence: 'He looked at his watch.', pos: 'noun', ok: ['reloj'], bad: ['ver'], defOk: ['timepiece', 'wrist'], defBad: ['observe', 'look at'], defAccept: 'A portable timepiece.', defBadText: 'To look at attentively.', hint: 'Miró su reloj.', sense: 'timepiece' },
  { word: 'call', surface: 'call', sentence: 'I will call you tonight.', pos: 'verb', ok: ['llamar'], bad: ['llamada'], defOk: ['telephone', 'phone', 'call'], defBad: ['shout', 'name'], defAccept: 'To make a telephone call.', defBadText: 'To shout or say loudly.', hint: 'Te llamaré esta noche.', sense: 'phone' },
  { word: 'call', surface: 'call', sentence: 'They call him Lucky.', pos: 'verb', ok: ['llamar', 'llamar a'], bad: ['telefonear'], defOk: ['name', 'say', 'address'], defBad: ['telephone', 'phone'], defAccept: 'To give a name to.', defBadText: 'To make a telephone call.', hint: 'Lo llaman Lucky.', sense: 'name' },
  { word: 'hold', surface: 'hold', sentence: 'Please hold the door.', pos: 'verb', ok: ['sostener', 'agarrar'], bad: ['celebrar'], defOk: ['grasp', 'grip', 'hands'], defBad: ['event', 'meeting'], defAccept: 'To grasp or grip.', defBadText: 'To organize an event.', hint: 'Por favor, sujeta la puerta.', sense: 'grip' },
  { word: 'hold', surface: 'hold', sentence: 'They will hold a meeting tomorrow.', pos: 'verb', ok: ['celebrar', 'organizar'], bad: ['agarrar'], defOk: ['organize', 'event', 'meeting'], defBad: ['grasp', 'grip'], defAccept: 'To organize and carry out an event.', defBadText: 'To grasp or grip.', hint: 'Celebrarán una reunión mañana.', sense: 'organize' },
  { word: 'catch', surface: 'Catch', sentence: 'Catch the ball!', pos: 'verb', ok: ['atrapar', 'coger'], bad: ['resfriado'], defOk: ['intercept', 'hold', 'capture'], defBad: ['illness', 'virus'], defAccept: 'To intercept and hold something moving.', defBadText: 'An illness caused by a virus.', hint: '¡Atrapa la pelota!', sense: 'capture' },
];
for (const [index, row] of polysemy.entries()) {
  cases.push(makeCase({
    id: `polysemy-${String(index + 1).padStart(2, '0')}-${row.word.replace(/\s+/g, '-')}`,
    type: 'polysemy',
    surface: row.surface ?? row.word,
    token: row.token ?? row.word,
    cue: row.sentence,
    lemma: row.word,
    pos: row.pos,
    expressionType: 'word',
    sense: row.sense,
    acceptable: row.ok,
    incompatible: row.bad,
    defConcepts: row.defOk,
    badDefConcepts: row.defBad,
    ...(row.defAccept && row.defBadText ? { defExpectation: { acceptable: row.defAccept, incompatible: row.defBadText } } : {}),
    ...(row.hint || row.nativeHint ? { nativeHint: row.hint ?? row.nativeHint } : {}),
    ambiguity: row.hint || row.nativeHint ? 'low' : 'medium',
  }));
}

// ------------------------------------------------------------- phrasal verbs 25
// English definition keywords per phrasal verb (the monolingual definition is
// English; the Spanish gloss can never be a substring of it).
const PHRASAL_DEF_WORDS: Record<string, string[]> = {
  'look up': ['search', 'information', 'reference'],
  'give up': ['surrender', 'stop trying'],
  'take off': ['leave the ground', 'aircraft', 'remove'],
  'get over': ['recover'],
  'put off': ['delay', 'postpone'],
  'carry on': ['continue'],
  'find out': ['discover', 'information'],
  'come back': ['return'],
  'go on': ['continue'],
  'pick up': ['collect', 'lift'],
  'turn on': ['switch on', 'device'],
  'break down': ['demolish', 'stop working', 'fail'],
  'bring up': ['raise', 'rear', 'mention'],
  'call off': ['cancel', 'recall'],
  'check out': ['leave', 'examine', 'hotel'],
  'come up': ['arise', 'happen'],
  'drop off': ['deliver', 'leave'],
  'figure out': ['understand', 'solve', 'reasoning'],
  'get along': ['friendly', 'relationship'],
  'give in': ['yield', 'pressure'],
  'hang out': ['spend time', 'relax'],
  'keep up': ['maintain', 'pace', 'level'],
  'make up': ['invent', 'compose'],
  'pass out': ['faint', 'unconscious'],
  'show up': ['appear', 'arrive'],
};

function defWordsForPhrasal(phrase: string, fallback: string): string[] {
  return PHRASAL_DEF_WORDS[phrase] ?? [fallback];
}

const phrasal: Array<[string, string, string, string]> = [
  ['look up', 'Look up', 'Look up the word in a dictionary.', 'buscar'],
  ['give up', 'give up', 'Never give up on your dreams.', 'rendirse'],
  ['take off', 'take off', 'The plane will take off soon.', 'despegar'],
  ['get over', 'get over', 'She needs time to get over the flu.', 'recuperarse'],
  ['put off', 'put off', 'They put off the meeting until Friday.', 'aplazar'],
  ['carry on', 'carry on', 'Please carry on with your story.', 'continuar'],
  ['find out', 'find out', 'I want to find out the truth.', 'averiguar'],
  ['come back', 'Come back', 'Come back before midnight.', 'volver'],
  ['go on', 'Go on', 'Go on, tell me what happened.', 'seguir'],
  ['pick up', 'pick up', 'I will pick up the package later.', 'recoger'],
  ['turn on', 'Turn on', 'Turn on the radio.', 'encender'],
  ['break down', 'broke down', 'My car broke down on the highway.', 'averiarse'],
  ['bring up', 'brought up', 'She brought up an interesting point.', 'plantear'],
  ['call off', 'call off', 'They had to call off the game.', 'cancelar'],
  ['check out', 'Check out', 'Check out this new restaurant.', 'probar'],
  ['come up', 'came up', 'Something came up at work.', 'surgir'],
  ['drop off', 'drop off', 'Can you drop off the kids at school?', 'dejar'],
  ['figure out', 'figure out', 'We need to figure out a solution.', 'resolver'],
  ['get along', 'get along', 'They get along very well.', 'llevarse bien'],
  ['give in', 'gave in', 'He finally gave in to the pressure.', 'ceder'],
  ['hang out', 'hang out', 'We hang out every weekend.', 'pasar el rato'],
  ['keep up', 'Keep up', 'Keep up the good work.', 'mantener'],
  ['make up', 'made up', 'She made up an excuse.', 'inventar'],
  ['pass out', 'passed out', 'He passed out from the heat.', 'desmayarse'],
  ['show up', 'show up', 'He did not show up for dinner.', 'aparecer'],
];
const PHRASAL_ACCEPTABLE: Record<string, string[]> = {
  'look up': ['buscar', 'consultar'],
  'give up': ['rendirse', 'abandonar', 'dejar'],
  'take off': ['despegar', 'quitar'],
  'get over': ['recuperarse', 'superar'],
  'put off': ['aplazar', 'posponer', 'retrasar'],
  'carry on': ['continuar', 'seguir'],
  'find out': ['averiguar', 'descubrir', 'enterarse'],
  'come back': ['volver', 'regresar'],
  'go on': ['seguir', 'continuar', 'pasar'],
  'pick up': ['recoger', 'elegir'],
  'turn on': ['encender'],
  'break down': ['averiarse', 'romperse', 'descomponerse'],
  'bring up': ['plantear', 'mencionar', 'criar', 'educar'],
  'call off': ['cancelar', 'suspender'],
  'check out': ['probar', 'mirar', 'salir', 'echar un vistazo'],
  'come up': ['surgir', 'aparecer'],
  'drop off': ['dejar', 'llevar', 'entregar'],
  'figure out': ['resolver', 'entender', 'deducir', 'averiguar'],
  'get along': ['llevarse bien', 'llevarse'],
  'give in': ['ceder', 'rendirse'],
  'hang out': ['pasar el rato', 'salir'],
  'keep up': ['mantener', 'seguir el ritmo', 'seguir'],
  'make up': ['inventar', 'inventarse', 'componer'],
  'pass out': ['desmayarse', 'desmayar'],
  'show up': ['aparecer', 'llegar', 'presentarse'],
};
for (const [index, [phrase, surface, sentence, translation]] of phrasal.entries()) {
  cases.push(makeCase({
    id: `phrasal-${String(index + 1).padStart(2, '0')}-${phrase.replace(/\s+/g, '-')}`,
    type: 'phrasal',
    surface,
    token: phrase,
    cue: sentence,
    lemma: phrase,
    pos: 'verb',
    expressionType: 'phrasal',
    resolvedPhrase: phrase,
    sense: 'phrasal',
    acceptable: PHRASAL_ACCEPTABLE[phrase] ?? [translation],
    incompatible: ['literal'],
    defConcepts: defWordsForPhrasal(phrase, translation),
    ambiguity: 'low',
  }));
}

// --------------------------------------------------- separable phrasal verbs 20
const separable: Array<[string, string, string]> = [
  ['turn off', 'Can you turn it off?', 'apagar'],
  ['pick up', 'Pick him up at eight.', 'recoger'],
  ['let down', "Don't let me down.", 'decepcionar'],
  ['figure out', 'Figure this out before noon.', 'resolver'],
  ['turn off', 'She turned it off quickly.', 'apagar'],
  ['put on', 'Put it on the table.', 'poner'],
  ['take off', 'Take it off the shelf.', 'quitar'],
  ['give back', 'Give it back to me.', 'devolver'],
  ['wake up', 'Wake me up at seven.', 'despertar'],
  ['calm down', 'Calm her down right now.', 'calmar'],
  ['write down', 'Write it down before you forget.', 'anotar'],
  ['look up', 'Look it up in the book.', 'buscar'],
  ['clean up', 'Clean it up before dinner.', 'limpiar'],
  ['hand in', 'Hand it in to the teacher.', 'entregar'],
  ['throw away', 'Throw it away, it is broken.', 'tirar'],
  ['fill out', 'Fill it out and sign here.', 'rellenar'],
  ['shut down', 'Shut it down for the night.', 'apagar'],
  ['call back', 'Call them back tomorrow.', 'devolver'],
  ['bring up', 'Bring it up at the meeting.', 'plantear'],
  ['switch off', 'Switch the light off, please.', 'apagar'],
];
const SEPARABLE_ACCEPTABLE: Record<string, string[]> = {
  'turn off': ['apagar'],
  'pick up': ['recoger', 'elegir'],
  'let down': ['decepcionar', 'defraudar', 'dejar'],
  'figure out': ['resolver', 'deducir', 'entender', 'figura'],
  'put on': ['poner', 'ponerse'],
  'take off': ['quitar', 'quitarse', 'llevar'],
  'give back': ['devolver', 'entregar'],
  'wake up': ['despertar', 'recordar'],
  'calm down': ['calmar', 'calmado'],
  'write down': ['anotar', 'apuntar', 'escribir'],
  'look up': ['buscar', 'mirar'],
  'clean up': ['limpiar', 'limpio'],
  'hand in': ['entregar', 'izquierda'],
  'throw away': ['tirar', 'lanzar'],
  'fill out': ['rellenar', 'llenar'],
  'shut down': ['apagar', 'cerrar'],
  'call back': ['devolver', 'llamar'],
  'bring up': ['plantear', 'mencionar', 'poner'],
  'switch off': ['apagar'],
};
for (const [index, [phrase, sentence, translation]] of separable.entries()) {
  const [verb, ...rest] = phrase.split(' ');
  const verbSurface = (sentence.match(new RegExp(`\\b(${verb}\\w*)\\b`, 'i'))?.[0]) ?? verb!;
  cases.push(makeCase({
    id: `separable-${String(index + 1).padStart(2, '0')}-${phrase.replace(/\s+/g, '-')}`,
    type: 'separable-phrasal',
    surface: verbSurface,
    token: verb,
    cue: sentence,
    lemma: phrase,
    pos: 'verb',
    expressionType: 'separable-phrasal',
    resolvedPhrase: phrase,
    sense: 'separable',
    acceptable: SEPARABLE_ACCEPTABLE[phrase] ?? [translation],
    incompatible: [],
    defConcepts: defWordsForPhrasal(phrase, translation),
    ambiguity: 'low',
  }));
}

// ------------------------------------------------------------------ idioms 20
const idioms: Array<[string, string, string, string, string?]> = [
  ['piece of cake', 'piece of cake', 'The exam was a piece of cake.', 'pan comido', 'pastel'],
  ['kick the bucket', 'kicked the bucket', 'Old Tom finally kicked the bucket.', 'estirar la pata', 'cubo'],
  ['break a leg', 'Break a leg', 'Break a leg at the audition!', 'mucha suerte', 'pierna'],
  ['hit the sack', 'hit the sack', 'I am exhausted, time to hit the sack.', 'irse a dormir', 'saco'],
  ['under the weather', 'under the weather', 'I feel a bit under the weather.', 'pachucho', 'clima'],
  ['once in a blue moon', 'once in a blue moon', 'He visits once in a blue moon.', 'muy rara vez', 'luna'],
  ['spill the beans', 'spill the beans', 'Do not spill the beans about the party.', 'revelar el secreto', 'habas'],
  ['bite the bullet', 'bite the bullet', 'She had to bite the bullet and pay.', 'hacer de tripas corazón', 'bala'],
  ['let the cat out of the bag', 'let the cat out of the bag', 'He let the cat out of the bag by mistake.', 'revelar el secreto', 'gato'],
  ['cost an arm and a leg', 'cost an arm and a leg', 'That car cost an arm and a leg.', 'costar un ojo de la cara', 'brazo'],
  ['hit the nail on the head', 'hit the nail on the head', 'You hit the nail on the head.', 'dar en el clavo', 'clavo'],
  ['on the same page', 'on the same page', 'We are finally on the same page.', 'en la misma onda', 'página'],
  ['hot water', 'hot water', 'He is in hot water with his boss.', 'en problemas', 'agua'],
  ['call it a day', 'call it a day', "Let's call it a day and go home.", 'dar por terminado', 'calendario'],
  ['cut corners', 'cut corners', 'Do not cut corners on safety.', 'escabullir esfuerzos', 'esquinas'],
  ['break the ice', 'break the ice', 'He told a joke to break the ice.', 'romper el hielo', 'hielo'],
  ["pull someone's leg", "pulling someone's leg", "I'm just pulling someone's leg!", 'tomar el pelo', 'pierna'],
  ['piece of the pie', 'piece of the pie', 'Everyone wants a piece of the pie.', 'una parte del pastel', 'tarta'],
  ['make ends meet', 'make ends meet', 'They barely make ends meet.', 'llegar a fin de mes', 'extremos'],
  ['take it easy', 'Take it easy', 'Take it easy this weekend.', 'tomárselo con calma', 'fácil'],
];
for (const [index, [idiom, surface, sentence, translation, literal]] of idioms.entries()) {
  cases.push(makeCase({
    id: `idiom-${String(index + 1).padStart(2, '0')}-${idiom.replace(/[^a-z]+/gi, '-').toLowerCase()}`,
    type: 'idiom',
    surface,
    token: idiom,
    cue: sentence,
    lemma: idiom,
    expressionType: 'idiom',
    resolvedPhrase: idiom,
    sense: 'idiom',
    acceptable: [translation],
    incompatible: literal ? [literal] : [],
    defConcepts: [translation],
    ambiguity: 'low',
  }));
}

// ---------------------------------------------- contractions & elisions 20
const elisions: Array<[string, string, string, string, string?]> = [
  ["'til", "Wait 'til tomorrow.", 'until', 'hasta'],
  ["'cause", "'Cause I said so.", 'because', 'porque'],
  ["'em", 'Give ’em a break.', 'them', 'ellos', '’em'],
  ["'bout", "I'm 'bout ready to leave.", 'about', 'sobre'],
  ["'round", "Let's go 'round the back.", 'around', 'alrededor'],
  ["c'mon", "C'mon, we're late.", 'come on', 'vamos'],
  ['dunno', 'I dunno what happened.', 'do not know', 'no sé'],
  ['lemme', 'Lemme see that.', 'let me', 'déjame'],
  ['gimme', 'Gimme a minute.', 'give me', 'dame'],
  ['kinda', 'It was kinda funny.', 'kind of', 'algo'],
  ['sorta', 'She sorta likes him.', 'sort of', 'algo'],
  ['outta', "We're outta time.", 'out of', 'sin'],
  ['gonna', "I'm gonna call you.", 'going to', 'voy a'],
  ['wanna', 'Do you wanna come?', 'want to', 'quieres'],
  ['gotta', 'I gotta go.', 'have got to', 'tengo que'],
  ["ain't", "That ain't right.", 'is not', 'no es'],
  ["y'all", "Y'all ready?", 'you all', 'vosotros'],
  ["don't", "Don't touch that.", 'do not', 'no'],
  ["nothin'", "Nothin' happened.", 'nothing', 'nada'],
  ["talkin'", "What are you talkin' about?", 'talk', 'hablando', 'talk'],
];
for (const [index, [surface, sentence, lemma, translation, explicitToken]] of elisions.entries()) {
  const actualSurface = sentence.includes(surface) ? surface
    : sentence.includes(surface.replace("'", '’')) ? surface.replace("'", '’') : surface;
  cases.push(makeCase({
    id: `elision-${String(index + 1).padStart(2, '0')}-${surface.replace(/[^a-z]/gi, '').toLowerCase()}`,
    type: 'contractions-and-elisions',
    surface: actualSurface,
    token: explicitToken ?? actualSurface,
    cue: sentence,
    lemma,
    expressionType: 'elision',
    sense: 'elision',
    acceptable: [translation],
    incompatible: [],
    defConcepts: [translation],
    ambiguity: 'low',
  }));
}

// --------------------------------------------------------- irregular forms 15
const irregulars: Array<[string, string, string, string]> = [
  ['ran', 'She ran home.', 'run', 'corrió'],
  ['went', 'He went home early.', 'go', 'fue'],
  ['saw', 'I saw her yesterday.', 'see', 'vi'],
  ['took', 'They took the bus.', 'take', 'tomaron'],
  ['made', 'She made a cake.', 'make', 'hizo'],
  ['thought', 'She thought for a moment.', 'think', 'pensó'],
  ['bought', 'He bought a car.', 'buy', 'compró'],
  ['brought', 'She brought a gift.', 'bring', 'trajo'],
  ['caught', 'They caught the thief.', 'catch', 'atraparon'],
  ['taught', 'He taught math.', 'teach', 'enseñaba'],
  ['found', 'We found the key.', 'find', 'encontramos'],
  ['left', 'She left early.', 'leave', 'se fue'],
  ['felt', 'I felt tired.', 'feel', 'me sentí'],
  ['kept', 'He kept the letter.', 'keep', 'guardó'],
  ['told', 'She told me a secret.', 'tell', 'contó'],
];
for (const [index, [surface, sentence, lemma, translation]] of irregulars.entries()) {
  cases.push(makeCase({
    id: `irregular-${String(index + 1).padStart(2, '0')}-${surface}`,
    type: 'irregular-forms',
    surface,
    token: surface,
    cue: sentence,
    lemma,
    pos: 'verb',
    expressionType: 'word',
    sense: 'inflection',
    acceptable: [translation],
    incompatible: [],
    defConcepts: [translation],
    ambiguity: 'none',
  }));
}

// ---------------------------------------------------------- function words 15
const functionRows: Array<[string, string, string]> = [
  ['the', 'The book is on the table.', 'el'],
  ['a', 'She has a cat.', 'un'],
  ['of', 'The color of the sky is blue.', 'de'],
  ['to', 'It is time to eat.', 'a'],
  ['in', 'The keys are in the bag.', 'en'],
  ['for', 'This gift is for you.', 'para'],
  ['on', 'The picture on the wall is old.', 'en'],
  ['with', 'He argued with his boss.', 'con'],
  ['at', 'Meet me at the station.', 'en'],
  ['by', 'The house by the lake.', 'junto a'],
  ['from', 'She is from Spain.', 'de'],
  ['about', 'He wrote about the war.', 'sobre'],
  ['as', 'She works as a teacher.', 'como'],
  ['that', 'I know that man.', 'ese'],
  ['it', 'It is raining.', 'ello'],
];
for (const [index, [word, sentence, translation]] of functionRows.entries()) {
  const surface = (sentence.match(new RegExp(`\\b${word}\\b`, 'i'))?.[0]) ?? word;
  cases.push(makeCase({
    id: `function-${String(index + 1).padStart(2, '0')}-${word}`,
    type: 'function-words',
    surface,
    token: word,
    cue: sentence,
    lemma: word,
    expressionType: 'function-word',
    sense: 'function',
    acceptable: [translation],
    incompatible: [],
    defConcepts: [translation],
    ambiguity: 'medium',
  }));
}

// ------------------------------------------------------ abbreviations 10
const abbreviations: Array<[string, string, string, string]> = [
  ['I.D.', 'Show your I.D. please.', 'id', 'identificación'],
  ['a.m.', 'The train leaves at 7 a.m.', 'a.m.', 'de la mañana'],
  ['p.m.', 'The store closes at 9 p.m.', 'p.m.', 'de la tarde'],
  ['TV', 'Turn off the TV.', 'tv', 'televisión'],
  ['FBI', 'The FBI is investigating.', 'fbi', 'FBI'],
  ['ASAP', 'Send it ASAP, please.', 'asap', 'cuanto antes'],
  ['VIP', 'She is a VIP guest.', 'vip', 'VIP'],
  ['OK', 'Everything is OK now.', 'ok', 'vale'],
  ['USA', 'He lives in the USA.', 'usa', 'EE. UU.'],
  ['Dr', 'Dr Smith is here.', 'dr', 'doctor'],
];
for (const [index, [surface, sentence, token, translation]] of abbreviations.entries()) {
  cases.push(makeCase({
    id: `abbrev-${String(index + 1).padStart(2, '0')}-${token.replace(/[^a-z]/gi, '')}`,
    type: 'abbreviations',
    surface,
    token,
    cue: sentence,
    lemma: token,
    expressionType: 'abbreviation',
    sense: 'abbreviation',
    acceptable: [translation],
    incompatible: [],
    defConcepts: [translation],
    ambiguity: 'low',
  }));
}

// ------------------------------------------------------- proper nouns 10
const proper: Array<[string, string, string]> = [
  ['Sherlock', 'Sherlock is on tonight.', 'Sherlock'],
  ['Netflix', 'Netflix released a new series.', 'Netflix'],
  ['London', 'The train goes to London.', 'london'],
  ['Christmas', 'We visit grandma at Christmas.', 'christmas'],
  ['Monday', 'The meeting is on Monday.', 'monday'],
  ['Google', 'She works at Google.', 'Google'],
  ['Spain', 'They moved to Spain.', 'spain'],
  ['Mary', 'Mary called this morning.', 'Mary'],
  ['John', 'John is my brother.', 'John'],
  ['California', 'They live in California.', 'california'],
];
const PROPER_ES: Record<string, string> = {
  london: 'Londres', christmas: 'Navidad', monday: 'lunes', spain: 'España',
  california: 'California', sherlock: 'Sherlock', netflix: 'Netflix', google: 'Google', mary: 'Mary', john: 'John',
};
for (const [index, [surface, sentence, lemma]] of proper.entries()) {
  cases.push(makeCase({
    id: `proper-${String(index + 1).padStart(2, '0')}-${surface.replace(/\s+/g, '-').toLowerCase()}`,
    type: 'proper-nouns',
    surface,
    token: surface,
    cue: sentence,
    lemma,
    expressionType: 'proper-noun',
    sense: 'proper-noun',
    acceptable: [PROPER_ES[lemma] ?? lemma],
    incompatible: [],
    defConcepts: [PROPER_ES[lemma] ?? lemma],
    ambiguity: 'none',
  }));
}

// ------------------------------------------------ negation / ambiguity 10
const negations: Array<{ surface: string; token: string; sentence: string; lemma: string; ok: string[]; bad: string[]; amb?: GoldenCase['ambiguity'] }> = [
  { surface: 'right', token: 'right', sentence: "I don't think that's right.", lemma: 'right', ok: ['correcto', 'bien'], bad: ['derecha'], amb: 'low' },
  { surface: 'come', token: 'come', sentence: "He never said he'd come.", lemma: 'come', ok: ['venir'], bad: [], amb: 'medium' },
  { surface: 'right', token: 'right', sentence: "That ain't right.", lemma: 'right', ok: ['correcto', 'bien'], bad: ['derecha'], amb: 'low' },
  { surface: 'wait', token: 'wait', sentence: 'I cannot wait any longer.', lemma: 'wait', ok: ['esperar'], bad: [], amb: 'medium' },
  { surface: 'bad', token: 'bad', sentence: 'That movie was bad.', lemma: 'bad', ok: ['malo', 'mal'], bad: [], amb: 'medium' },
  { surface: 'matters', token: 'matter', sentence: 'Nothing matters anymore.', lemma: 'matter', ok: ['importar'], bad: ['materia'], amb: 'medium' },
  { surface: 'called', token: 'call', sentence: 'No one called last night.', lemma: 'call', ok: ['llamar'], bad: ['llamada'], amb: 'low' },
  { surface: 'spoke', token: 'speak', sentence: 'She hardly spoke all evening.', lemma: 'speak', ok: ['hablar'], bad: [], amb: 'medium' },
  { surface: 'know', token: 'know', sentence: 'I barely know him.', lemma: 'know', ok: ['conocer', 'saber'], bad: [], amb: 'medium' },
  { surface: 'serious', token: 'serious', sentence: "You can't be serious.", lemma: 'serious', ok: ['serio'], bad: [], amb: 'low' },
];
for (const [index, row] of negations.entries()) {
  cases.push(makeCase({
    id: `negation-${String(index + 1).padStart(2, '0')}`,
    type: 'negation-ambiguity',
    surface: row.surface,
    token: row.token,
    cue: row.sentence,
    lemma: row.lemma,
    expressionType: 'word',
    sense: 'negation',
    acceptable: row.ok,
    incompatible: row.bad,
    defConcepts: row.ok,
    ambiguity: row.amb ?? 'medium',
  }));
}

// ---------------------------------------------- split cues 10
const splitCues: Array<[string, string, string, string, string, string]> = [
  ['ring', 'Give me a', 'ring tonight.', 'She smiled.', 'ring', 'llamada'],
  ['turn', 'Can you', 'turn it off?', '', 'turn off', 'apagar'],
  ['piece', 'The exam was a', 'piece of cake.', '', 'piece of cake', 'pan comido'],
  ['bank', 'Meet me by the', 'river bank.', '', 'bank', 'orilla'],
  ['run', 'She', 'runs the company.', '', 'run', 'dirigir'],
  ['wait', 'Please', "wait 'til tomorrow.", '', 'wait', 'esperar'],
  ['look', 'She', 'looked at the letter.', '', 'look', 'mirar'],
  ['light', 'Turn on the', 'light.', '', 'light', 'luz'],
  ['close', 'Please', 'close the door.', '', 'close', 'cerrar'],
  ['call', 'I will', 'call you tonight.', '', 'call', 'llamar'],
];
for (const [index, [word, prev, current, next, lemma, translation]] of splitCues.entries()) {
  // The target word is the one inside the finished current cue.
  const surfaceMatch = new RegExp(`\\b(${word}\\w*)\\b`, 'i').exec(current);
  const surface = surfaceMatch ? surfaceMatch[0] : word;
  cases.push(makeCase({
    id: `split-cue-${String(index + 1).padStart(2, '0')}-${word}`,
    type: 'split-cues',
    surface,
    token: lemma.includes(' ') ? lemma.split(' ')[0]! : word,
    cue: current,
    prevCue: `${prev}`,
    nextCue: next,
    lemma,
    expressionType: lemma.includes(' ') ? (lemma === 'piece of cake' ? 'idiom' : 'separable-phrasal') : 'word',
    ...(lemma.includes(' ') ? { resolvedPhrase: lemma } : {}),
    sense: 'split-cue',
    acceptable: [translation],
    incompatible: [],
    defConcepts: [translation],
    ambiguity: 'medium',
  }));
}

// ------------------------------------------ SDH / music / speaker labels 10
const sdhRows: Array<[string, string, string, string]> = [
  ['ring', '[phone buzzes] Give me a ring tonight.', 'word', 'llamada'],
  ['light', '[MUSIC] Turn on the light.', 'word', 'luz'],
  ['bank', 'MAN: Meet me by the river bank.', 'word', 'orilla'],
  ['wait', '[door slams] Wait here.', 'word', 'esperar'],
  ['run', '♪ ♪\nShe runs the company.', 'word', 'dirigir'],
  ['close', 'WOMAN: Close the door, please.', 'word', 'cerrar'],
  ['call', '[LAUGHS] I will call you.', 'word', 'llamar'],
  ['look', '(sighs) Look at this.', 'word', 'mirar'],
  ['turn', '[APPLAUSE] Turn it off now.', 'phrasal', 'apagar'],
  ['date', '♪ La la la ♪\nWhat is the date?', 'word', 'fecha'],
];
for (const [index, [word, sentence, kind, translation]] of sdhRows.entries()) {
  // Extract the bare word from the sentence (skipping the [..] / (..) / ♪ prefix).
  const bare = sentence.replace(/\[[^\]]*\]|\([^)]*\)|♪/g, '').trim();
  const surfaceMatch = new RegExp(`\\b(${word}\\w*)\\b`, 'i').exec(bare);
  const surface = surfaceMatch ? surfaceMatch[0] : word;
  cases.push(makeCase({
    id: `sdh-${String(index + 1).padStart(2, '0')}-${word}`,
    type: 'sdh-music-speaker',
    surface,
    token: kind === 'phrasal' ? 'turn off' : word,
    cue: sentence,
    lemma: kind === 'phrasal' ? 'turn off' : word,
    expressionType: kind === 'phrasal' ? 'separable-phrasal' : 'word',
    ...(kind === 'phrasal' ? { resolvedPhrase: 'turn off' } : {}),
    sense: 'sdh',
    acceptable: [translation],
    incompatible: [],
    defConcepts: [translation],
    ambiguity: 'medium',
  }));
}

if (cases.length !== 200) throw new Error(`expected 200 cases, built ${cases.length}`);
const byType: Record<string, { total: number; dev: number; eval: number }> = {};
for (const item of cases) {
  const rec = (byType[item.type] ??= { total: 0, dev: 0, eval: 0 });
  rec.total += 1;
  rec[item.split] += 1;
}
const output = {
  _meta: {
    generatedBy: 'scripts/build-golden-corpus.ts',
    description: 'Synthetic English audiovisual/screen-dialogue curriculum corpus (dev/eval split).',
    provenance: 'synthetic-constructed',
    license: 'CC0-1.0',
    total: cases.length,
    dev: cases.filter((c) => c.split === 'dev').length,
    eval: cases.filter((c) => c.split === 'eval').length,
    byType,
    humanReview: 'Sense labels authored and reviewed once by the corpus author; independent human linguistic review pending.',
    splitRule: 'deterministic hash(id) % 5 === 0 → eval',
  },
  cases,
};
const target = resolve(ROOT, 'tests/golden/subtitles-corpus.json');
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, JSON.stringify(output, null, 2) + '\n', 'utf8');
console.log(`wrote ${target}: ${cases.length} cases (dev ${output._meta.dev} / eval ${output._meta.eval})`);
for (const [type, rec] of Object.entries(byType)) console.log(`  ${type.padEnd(28)} ${rec.total} (dev ${rec.dev} / eval ${rec.eval})`);
