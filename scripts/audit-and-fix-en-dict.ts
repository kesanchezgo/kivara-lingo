/**
 * Bloque 3 — Auditoría y saneamiento léxico de `src/assets/dictionaries/en.json`
 * y `en-extensions.json`.
 *
 * Reproducible: `pnpm exec tsx scripts/audit-and-fix-en-dict.ts` (o `--dry`).
 *
 * Qué hace:
 *  1. Limpia artículos determinantes sueltos al inicio de `translation` en
 *     lemas nominales (banco, pareja, hija, rey, ciencia, cosas, esposo…).
 *  2. Corrige glosas corruptas detectadas (look, the, wait, catch, going,
 *     right, wouldn't, officer(s), match, light, fair, charge, date, fine,
 *     mean, point, matter, care, deal, turn, pick, drop, hold, y las de forma
 *     rota como `areas: 76.` o `awesome: impresionanteComment`).
 *  3. Rellena las 266 entradas de `en.json` sin `translation` y todas las
 *     palabras del top 1.500 de subtítulos F5 (CEFR A1–B1) que no tenían
 *     entrada o tenían glosa vacía/placeholder — incluida `ring`.
 *  4. Añade `ring`, `pull`, `push` y las elisiones orales/coloquiales que
 *     necesitan entrada propia (`dunno`, `lemme`, `gimme`, `kinda`, `sorta`,
 *     `outta`, `c'mon`) con `translation`, `bilingual`, `monolingual` y
 *     `examples` limpios.
 *
 * Es idempotente: re-ejecutarlo sobre el JSON ya saneado no produce cambios.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const EN_PATH = resolve(ROOT, 'src/assets/dictionaries/en.json');
const EXT_PATH = resolve(ROOT, 'src/assets/dictionaries/en-extensions.json');

interface Entry {
  token: string;
  type: 'word' | 'phrase';
  phraseKind?: 'idiom' | 'phrasal';
  level?: string;
  translation: string;
  phonetic?: string;
  bilingual?: string;
  monolingual?: string;
  examples?: string[];
  synonyms?: string[];
  antonyms?: string[];
  collocations?: string[];
  [key: string]: unknown;
}

/** Correcciones exactas de entradas existentes (translation + bilingual). */
const CORRECTIONS: Record<string, { translation: string; bilingual?: string; monolingual?: string; examples?: string[]; phonetic?: string }> = {
  do: {
    translation: 'hacer',
    bilingual: '(verbo) hacer; auxiliar para preguntas/negaciones',
    monolingual: 'To perform or carry out an action; used as an auxiliary verb.',
  },
  them: {
    translation: 'los, las, les, ellos, ellas',
    bilingual: '(pron.) los, las, les, ellos, ellas',
    monolingual: 'Used as the object form of they.',
  },
  "let's": {
    translation: 'vamos, vayamos',
    bilingual: '(contracción de let us) vamos, vayamos',
    monolingual: 'Contraction of let us, used to make a suggestion.',
  },
  leave: {
    translation: 'salir, irse, dejar',
    bilingual: '(verbo) salir, irse; dejar (algo/alguien)',
    monolingual: 'To go away from a place; to let something or someone remain behind.',
    examples: ['She left early.', 'She left her keys on the table.'],
  },
  leaving: {
    translation: 'saliendo, yéndose, dejando',
    bilingual: '(verbo) saliendo, yéndose; dejando',
    monolingual: 'Present participle and gerund of leave.',
  },
  thought: {
    translation: 'pensamiento, idea',
    bilingual: '(sust.) pensamiento, idea; pasado de think',
    monolingual: 'An idea or opinion produced by thinking.',
    examples: ['She thought it was a strange thought.'],
  },
  striker: {
    translation: 'delantero, atacante',
    bilingual: '(sust.) delantero, atacante (fútbol)',
    monolingual: 'An attacking player in football who tries to score goals.',
    examples: ['The striker scored twice before half-time.'],
  },
  coulda: {
    translation: 'podría haber, podría',
    bilingual: '(coloq.) podría haber (could have)',
    monolingual: 'Informal contraction of "could have".',
    examples: ['I coulda told you.'],
  },
  shoulda: {
    translation: 'deberías haber, debería haber',
    bilingual: '(coloq.) deberías haber (should have)',
    monolingual: 'Informal contraction of "should have".',
    examples: ['You shoulda called me.'],
  },
  woulda: {
    translation: 'habría, habría ayudado',
    bilingual: '(coloq.) habría (would have)',
    monolingual: 'Informal contraction of "would have".',
    examples: ['I woulda helped you.'],
  },
  look: {
    translation: 'mirar, parecer',
    bilingual: '(verbo) mirar, parecer',
    monolingual: 'To direct the eyes toward something; to seem or appear.',
  },
  the: {
    translation: 'el, la, los, las',
    bilingual: '(art.) el, la, los, las',
  },
  wait: {
    translation: 'esperar',
    bilingual: '(verbo) esperar',
    monolingual: 'To delay movement or action until some event or time.',
  },
  catch: {
    translation: 'atrapar, coger',
    bilingual: '(verbo) atrapar, coger',
    monolingual: 'To intercept and hold something moving; to capture.',
  },
  going: {
    translation: 'yendo, ir',
    bilingual: '(verbo) yendo (gerundio de go), ir',
  },
  a: {
    translation: 'un, una',
    bilingual: '(art.) un, una',
    monolingual: 'The indefinite article, used before a singular countable noun.',
  },
  right: {
    translation: 'correcto, correcta, bien, derecha, derecho, enseguida',
    bilingual: '(adj./adv./sust.) correcto, correcta, bien, derecha, derecho (entitlement); enseguida (ahora mismo)',
    monolingual: 'Correct or true; the right-hand side; a legal or moral entitlement; immediately or exactly.',
    examples: ['The right answer is on the right side of the page.'],
  },
  "wouldn't": {
    translation: 'no haría, no lo haría',
    bilingual: '(verbo) no haría, no lo haría',
    monolingual: 'Contraction of would not.',
  },
  // R4A.1 Bloque G — contracciones negativas que faltaban y correcciones
  // defectuosas detectadas en la auditoría léxica (nunca una negación
  // inglesa puede publicarse como afirmación española).
  "shouldn't": {
    translation: 'no debería, no deberías',
    bilingual: '(verbo) no debería, no deberías',
    monolingual: 'Contraction of should not; used to say that something is not advisable.',
  },
  "mustn't": {
    translation: 'no debe, no debes, no se debe',
    bilingual: '(verbo) no debe, no debes, no se debe',
    monolingual: 'Contraction of must not; used to say that something is forbidden or not allowed.',
  },
  "weren't": {
    translation: 'no eran, no estaban, no fueron',
    bilingual: '(verbo) no eran, no estaban, no fueron',
    monolingual: 'Contraction of were not.',
  },
  "hasn't": {
    translation: 'no ha, no tiene',
    bilingual: '(verbo) no ha, no tiene',
    monolingual: 'Contraction of has not.',
  },
  "hadn't": {
    translation: 'no había, no tenía',
    bilingual: '(verbo) no había, no tenía',
    monolingual: 'Contraction of had not.',
  },
  "oughtn't": {
    translation: 'no debería, no deberías',
    bilingual: '(verbo) no debería, no deberías',
    monolingual: 'Contraction of ought not; used to say that something is not right or advisable.',
  },
  "needn't": {
    translation: 'no hace falta, no necesita',
    bilingual: '(verbo) no hace falta, no necesita',
    monolingual: 'Contraction of need not; used to say that something is not necessary.',
  },
  "mightn't": {
    translation: 'puede que no, quizá no',
    bilingual: '(verbo) puede que no, quizá no',
    monolingual: 'Contraction of might not; used to say that something is possible but not certain.',
  },
  dunno: {
    translation: 'no sé (coloq. de don\'t know)',
    bilingual: '(coloq.) no sé',
    monolingual: 'Informal contraction of "don\'t know".',
  },
  should: {
    translation: 'debería, deberías',
    bilingual: '(modal) debería, deberías',
    monolingual: 'Used to indicate obligation, duty, or advice; past of shall.',
  },
  shall: {
    translation: 'debería, deberá, vamos a',
    bilingual: '(modal) debería, deberá; vamos a (sugerencia)',
    monolingual: 'Used with I and we to talk about the future or to make a suggestion; used with you, he, she, it, they to express obligation.',
  },
  "aren't": {
    translation: 'no son, no somos, no están, no estamos',
    bilingual: '(verbo) no son, no somos, no están, no estamos',
    monolingual: 'Contraction of are not.',
  },
  "wasn't": {
    translation: 'no era, no estaba, no fue',
    bilingual: '(verbo) no era, no estaba, no fue',
    monolingual: 'Contraction of was not.',
  },
  carry: {
    translation: 'llevar, cargar, transportar',
    bilingual: '(verbo) llevar, cargar, transportar',
    monolingual: 'To lift and move something from one place to another; to transport.',
    examples: ['She carries her bag to work.'],
  },
  booked: {
    translation: 'reservado, reservó',
    bilingual: '(verbo/adj.) reservado, reservó',
    monolingual: 'Past tense of book; reserved in advance.',
    examples: ['We booked a table for two.'],
  },
  parked: {
    translation: 'aparcado, estacionado',
    bilingual: '(verbo/adj.) aparcado, estacionado',
    monolingual: 'Left a vehicle in a particular place for a time.',
    examples: ['The car is parked outside.'],
  },
  left: {
    translation: 'izquierda, izquierdo, dejó, dejado',
    bilingual: '(adj./verbo) izquierda, izquierdo; dejó, dejado (pasado de leave)',
    monolingual: 'On the west side when facing north; past tense and past participle of leave.',
    examples: ['The left side.', 'She left her keys on the table.'],
  },
  present: {
    translation: 'presente, actual, regalo, presentar',
    bilingual: '(adj./sust./verbo) presente, actual; regalo; presentar',
    monolingual: 'Existing or happening now; a gift; to introduce or show something.',
    examples: ['She gave me a present.', 'The present situation.'],
  },
  kind: {
    translation: 'tipo, clase, amable, bondadoso',
    bilingual: '(sust./adj.) tipo, clase; amable, bondadoso',
    monolingual: 'A type or category; considerate, friendly and generous.',
    examples: ['What kind of music do you like?', 'She is very kind.'],
  },
  spring: {
    translation: 'primavera, manantial, resorte, saltar',
    bilingual: '(sust./verbo) primavera; manantial; resorte; saltar',
    monolingual: 'The season after winter; a natural source of water; a coil; to jump suddenly.',
    examples: ['Spring is my favourite season.'],
  },
  train: {
    translation: 'tren, entrenar, capacitar',
    bilingual: '(sust./verbo) tren; entrenar, capacitar',
    monolingual: 'A railway vehicle; to teach or prepare someone for a skill or sport.',
    examples: ['We took the train to London.', 'She trains every morning.'],
  },
  nail: {
    translation: 'uña, clavo, clavar',
    bilingual: '(sust./verbo) uña; clavo; clavar',
    monolingual: 'A hard covering at the end of a finger or toe; a small metal spike; to fasten with nails.',
    examples: ['She painted her nails.', 'He nailed the picture to the wall.'],
  },
  waved: {
    translation: 'saludó con la mano, agitó, ondeó',
    bilingual: '(verbo) saludó con la mano, agitó, ondeó',
    monolingual: 'Moved the hand to and fro as a greeting; moved something in the air.',
    examples: ['She waved goodbye at the station.'],
  },
  officer: {
    translation: 'oficial, agente',
    bilingual: '(sust.) oficial, agente',
    monolingual: 'A person holding a position of authority, especially in the police or military.',
  },
  officers: {
    translation: 'oficiales, agentes',
    bilingual: '(sust.) oficiales, agentes',
  },
  bank: {
    translation: 'banco · orilla · contar con',
    bilingual: '(sust./verbo) banco (dinero); orilla (río); contar con (confiar)',
    monolingual: 'A financial institution; the land alongside a river or lake; to rely on or depend on.',
  },
  run: {
    translation: 'correr · dirigir, gestionar · funcionar · quedarse sin',
    bilingual: '(verbo) correr; dirigir, gestionar (empresa); funcionar (máquina); quedarse sin (tiempo)',
    monolingual: 'To move quickly on foot; to manage or control; to function or operate; to use up or exhaust.',
    examples: ['He runs every morning.', 'She runs the company.'],
  },
  watch: {
    translation: 'mirar, ver, reloj',
    bilingual: '(verbo/sust.) mirar, ver; reloj',
    monolingual: 'A portable or wearable timepiece; to look at attentively.',
  },
  call: {
    translation: 'llamar, llamada',
    bilingual: '(verbo/sust.) llamar, llamada',
    monolingual: "To reach out with one's voice; to make a telephone call.",
  },
  couple: {
    translation: 'pareja, par',
    bilingual: '(sust.) pareja, par',
  },
  daughter: {
    translation: 'hija',
    bilingual: '(sust.) hija',
  },
  husband: {
    translation: 'esposo, marido',
    bilingual: '(sust.) esposo, marido',
  },
  king: {
    translation: 'rey',
    bilingual: '(sust.) rey',
  },
  science: {
    translation: 'ciencia',
    bilingual: '(sust.) ciencia',
  },
  gold: {
    translation: 'oro',
    bilingual: '(sust.) oro',
  },
  things: {
    translation: 'cosas',
    bilingual: '(sust.) cosas',
  },
  wife: {
    translation: 'esposa, mujer',
    bilingual: '(sust.) esposa, mujer',
  },
  match: {
    translation: 'partido, coincidencia, cerilla; coincidir',
    bilingual: '(sust./verbo) partido, coincidencia, cerilla; coincidir',
  },
  light: {
    translation: 'luz · ligero · encender',
    bilingual: '(sust./adj./verbo) luz; ligero; encender',
    monolingual: 'A source of illumination; not heavy; to ignite or switch on.',
  },
  fair: {
    translation: 'justo, feria, rubio',
    bilingual: '(adj./sust.) justo, feria, rubio',
  },
  charge: {
    translation: 'carga, acusación; cobrar, cargar',
    bilingual: '(sust./verbo) carga, acusación; cobrar, cargar',
  },
  date: {
    translation: 'fecha, cita, dátil',
    bilingual: '(sust./verbo) fecha, cita, dátil; salir con',
    monolingual: 'A point in time; a romantic outing; the fruit of the date palm.',
  },
  fine: {
    translation: 'bien, multa, fino',
    bilingual: '(adj./sust.) bien, multa, fino',
  },
  mean: {
    translation: 'significar, media, malo',
    bilingual: '(verbo/sust./adj.) significar, media, malo',
  },
  point: {
    translation: 'punto, señalar',
    bilingual: '(sust./verbo) punto, señalar',
  },
  matter: {
    translation: 'asunto, importar',
    bilingual: '(sust./verbo) asunto, importar',
  },
  mind: {
    translation: 'mente, importar',
    bilingual: '(sust./verbo) mente, importar',
  },
  care: {
    translation: 'cuidado, atención, importar',
    bilingual: '(sust./verbo) cuidado, atención, importar',
  },
  deal: {
    translation: 'trato, acuerdo, oferta',
    bilingual: '(sust./verbo) trato, acuerdo, oferta; repartir',
  },
  turn: {
    translation: 'girar, turno, convertir',
    bilingual: '(verbo/sust.) girar, turno, convertir',
  },
  pick: {
    translation: 'recoger, elegir, pico',
    bilingual: '(verbo/sust.) recoger, elegir, pico',
  },
  drop: {
    translation: 'dejar caer, gota',
    bilingual: '(verbo/sust.) dejar caer, gota',
  },
  hold: {
    translation: 'sostener, mantener',
    bilingual: '(verbo/sust.) sostener, mantener',
  },
  nothing: {
    translation: 'nada',
    bilingual: '(pron.) nada',
  },
  talk: {
    translation: 'hablar, conversar, charla',
    bilingual: '(verbo/sust.) hablar, conversar, charla',
    monolingual: 'To speak about something or have a conversation; to speak (a certain language).',
    examples: ["Let's sit down and talk.", 'What are you talking about?'],
  },
  // Glosas con forma rota / basura de la auditoría.
  areas: { translation: 'áreas, zonas', bilingual: '(sust.) áreas, zonas' },
  awesome: { translation: 'impresionante, genial', bilingual: '(adj.) impresionante, genial' },
  believe: { translation: 'creer', bilingual: '(verbo) creer' },
  club: { translation: 'club, club nocturno', bilingual: '(sust.) club, club nocturno' },
  co: { translation: 'compañía (Co.)', bilingual: '(sust.) compañía (Co.)' },
  film: { translation: 'película, filme', bilingual: '(sust.) película, filme' },
  gone: { translation: 'ido, desaparecido (pasado de go)', bilingual: '(verbo) ido, desaparecido (pasado de go)' },
  happens: { translation: 'sucede, ocurre', bilingual: '(verbo) sucede, ocurre' },
  "i'm": { translation: 'soy, estoy', bilingual: '(verbo) soy, estoy' },
  "it's": { translation: 'es, está', bilingual: '(verbo) es, está' },
  mrs: { translation: 'señora (Mrs.)', bilingual: '(sust.) señora (Mrs.)' },
  oh: { translation: 'oh', bilingual: '(interj.) oh' },
  plan: { translation: 'plan, planear', bilingual: '(sust./verbo) plan, planear' },
  put: { translation: 'poner, colocar', bilingual: '(verbo) poner, colocar' },
  went: { translation: 'fui, fue (pasado de go)', bilingual: '(verbo) fui, fue (pasado de go)' },
  against: { translation: 'contra', bilingual: '(prep.) contra' },
  agreement: { translation: 'acuerdo', bilingual: '(sust.) acuerdo' },
  allow: { translation: 'permitir, dejar', bilingual: '(verbo) permitir, dejar' },
  approach: { translation: 'enfoque, acercarse', bilingual: '(sust./verbo) enfoque, acercarse' },
  association: { translation: 'asociación', bilingual: '(sust.) asociación' },
  award: { translation: 'premio, otorgar', bilingual: '(sust./verbo) premio, otorgar' },
  beach: { translation: 'playa', bilingual: '(sust.) playa' },
  asking: { translation: 'preguntando', bilingual: '(verbo) preguntando' },
  appeared: { translation: 'apareció, aparecieron', bilingual: '(verbo) apareció, aparecieron' },
  across: { translation: 'a través de, al otro lado', bilingual: '(prep./adv.) a través de, al otro lado' },
  agree: { translation: 'estar de acuerdo, acordar', bilingual: '(verbo) estar de acuerdo, acordar' },
  agreed: { translation: 'acordado, de acuerdo', bilingual: '(adj./verbo) acordado, de acuerdo' },
  ahead: { translation: 'delante, adelante', bilingual: '(adv.) delante, adelante' },
  authoritative: { translation: 'autoritativo, con autoridad', bilingual: '(adj.) autoritativo, con autoridad' },
  away: { translation: 'lejos, fuera', bilingual: '(adv.) lejos, fuera' },
  abstract: { translation: 'abstracto, resumen', bilingual: '(adj./sust.) abstracto, resumen' },
  abide: { translation: 'cumplir, soportar', bilingual: '(verbo) cumplir, soportar' },
  advice: { translation: 'consejo', bilingual: '(sust.) consejo' },
  // Entradas que faltaban en el bundle (top F5 / subtítulos).
  ring: {
    translation: 'anillo · llamada, llamar · sonar',
    bilingual: '(sust./verbo) anillo, sortija, llamada; llamar (por teléfono); sonar (timbre)',
    phonetic: '/rɪŋ/',
    monolingual: 'A circular band worn on a finger; a phone call; to make a phone call; to produce a ringing sound.',
    examples: ['Give me a ring tonight.', 'She wore a gold ring.'],
  },
  pull: {
    translation: 'tirar, atraer',
    bilingual: '(verbo/sust.) tirar, atraer, tirón',
    phonetic: '/pʊl/',
    monolingual: 'To exert force on something to move it toward oneself.',
    examples: ['Pull the door open.'],
  },
  push: {
    translation: 'empujar, empujón',
    bilingual: '(verbo/sust.) empujar, empujón',
    phonetic: '/pʊʃ/',
    monolingual: 'To press against something to move it away from oneself.',
    examples: ['Push the button.'],
  },
};

/** Relleno de las 266 entradas de en.json sin `translation` + top F5 faltante. */
const FILL: Record<string, { t: string; b: string; m?: string }> = {
  ability: { t: 'habilidad, capacidad', b: '(sust.) habilidad, capacidad' },
  agency: { t: 'agencia', b: '(sust.) agencia' },
  al: { t: 'símbolo del attolitro', b: '(sust.) símbolo del attolitro' },
  am: { t: 'soy, estoy (forma de be)', b: '(verbo) soy, estoy (forma de be)' },
  and: { t: 'y, e', b: '(conj.) y, e' },
  around: { t: 'alrededor de, cerca', b: '(prep./adv.) alrededor de, cerca' },
  arsenal: { t: 'arsenal', b: '(sust.) arsenal' },
  as: { t: 'como, mientras', b: '(prep./conj.) como, mientras' },
  audible: { t: 'audible, oíble', b: '(adj.) audible, oíble' },
  b: { t: 'b (letra)', b: '(sust.) b (letra)' },
  bar: { t: 'bar, barra', b: '(sust.) bar, barra' },
  base: { t: 'base, fundamento', b: '(sust.) base, fundamento' },
  be: { t: 'ser, estar', b: '(verbo) ser, estar' },
  beyond: { t: 'más allá de', b: '(prep.) más allá de' },
  bicameral: { t: 'bicameral', b: '(adj.) bicameral' },
  biodegradable: { t: 'biodegradable', b: '(adj.) biodegradable' },
  brand: { t: 'marca', b: '(sust.) marca' },
  break: { t: 'romper, pausa', b: '(verbo/sust.) romper, pausa' },
  brutal: { t: 'brutal, salvaje', b: '(adj.) brutal, salvaje' },
  c: { t: 'c (letra)', b: '(sust.) c (letra)' },
  cardiovascular: { t: 'cardiovascular', b: '(adj.) cardiovascular' },
  caused: { t: 'causado, causó', b: '(verbo) causado, causó' },
  celestial: { t: 'celestial', b: '(adj.) celestial' },
  central: { t: 'central', b: '(adj.) central' },
  cerebral: { t: 'cerebral', b: '(adj.) cerebral' },
  chip: { t: 'chip, patata frita', b: '(sust.) chip, patata frita' },
  choice: { t: 'elección, opción', b: '(sust.) elección, opción' },
  civil: { t: 'civil', b: '(adj.) civil' },
  colonial: { t: 'colonial', b: '(adj.) colonial' },
  color: { t: 'color', b: '(sust.) color' },
  common: { t: 'común, frecuente', b: '(adj.) común, frecuente' },
  conceptual: { t: 'conceptual', b: '(adj.) conceptual' },
  condition: { t: 'condición, estado', b: '(sust.) condición, estado' },
  council: { t: 'consejo, ayuntamiento', b: '(sust.) consejo, ayuntamiento' },
  count: { t: 'contar, conde', b: '(verbo/sust.) contar, conde' },
  crisis: { t: 'crisis', b: '(sust.) crisis' },
  crucial: { t: 'crucial, decisivo', b: '(adj.) crucial, decisivo' },
  de: { t: 'de', b: '(prep.) de' },
  debate: { t: 'debate, debatir', b: '(sust./verbo) debate, debatir' },
  dental: { t: 'dental', b: '(adj.) dental' },
  diabetes: { t: 'diabetes', b: '(sust.) diabetes' },
  did: { t: 'hice, hizo (pasado de do)', b: '(verbo) hice, hizo (pasado de do)' },
  digital: { t: 'digital', b: '(adj.) digital' },
  director: { t: 'director', b: '(sust.) director' },
  doctoral: { t: 'doctoral', b: '(adj.) doctoral' },
  dr: { t: 'dr. (doctor)', b: '(sust.) dr. (doctor)' },
  editor: { t: 'editor', b: '(sust.) editor' },
  effect: { t: 'efecto', b: '(sust.) efecto' },
  else: { t: 'otro, más', b: '(adv./adj.) otro, más' },
  embargo: { t: 'embargo', b: '(sust.) embargo' },
  etc: { t: 'etcétera', b: '(adv.) etcétera' },
  every: { t: 'cada, todos', b: '(det.) cada, todos' },
  executive: { t: 'ejecutivo', b: '(adj./sust.) ejecutivo' },
  explain: { t: 'explicar', b: '(verbo) explicar' },
  extra: { t: 'extra, adicional', b: '(adj.) extra, adicional' },
  face: { t: 'cara, rostro', b: '(sust.) cara, rostro' },
  facebook: { t: 'Facebook', b: '(sust.) Facebook' },
  familiar: { t: 'familiar, conocido', b: '(adj.) familiar, conocido' },
  fans: { t: 'aficionados, fans', b: '(sust.) aficionados, fans' },
  far: { t: 'lejos, lejano', b: '(adv./adj.) lejos, lejano' },
  favor: { t: 'favor', b: '(sust.) favor' },
  federal: { t: 'federal', b: '(adj.) federal' },
  final: { t: 'final', b: '(adj./sust.) final' },
  firmware: { t: 'firmware', b: '(sust.) firmware' },
  fiscal: { t: 'fiscal', b: '(adj.) fiscal' },
  flora: { t: 'flora', b: '(sust.) flora' },
  formidable: { t: 'formidable', b: '(adj.) formidable' },
  forward: { t: 'hacia delante, reenviar', b: '(adv./verbo) hacia delante, reenviar' },
  fundamental: { t: 'fundamental', b: '(adj.) fundamental' },
  funeral: { t: 'funeral', b: '(sust.) funeral' },
  gas: { t: 'gas, gasolina', b: '(sust.) gas, gasolina' },
  gay: { t: 'gay, homosexual', b: '(adj.) gay, homosexual' },
  general: { t: 'general', b: '(adj./sust.) general' },
  gets: { t: 'obtiene, consigue', b: '(verbo) obtiene, consigue' },
  gigabyte: { t: 'gigabyte', b: '(sust.) gigabyte' },
  glaucoma: { t: 'glaucoma', b: '(sust.) glaucoma' },
  global: { t: 'global, mundial', b: '(adj.) global, mundial' },
  google: { t: 'Google, buscar en Google', b: '(sust./verbo) Google, buscar en Google' },
  gotta: { t: 'tener que (coloquial)', b: '(verbo) tener que (coloquial)' },
  guys: { t: 'chicos, gente', b: '(sust.) chicos, gente' },
  h: { t: 'h (letra)', b: '(sust.) h (letra)' },
  hardware: { t: 'hardware, equipo', b: '(sust.) hardware, equipo' },
  he: { t: 'él', b: '(pron.) él' },
  "he's": { t: 'él es, él está', b: '(pron.+verbo) él es, él está' },
  herbal: { t: 'herbal, de hierbas', b: '(adj.) herbal, de hierbas' },
  home: { t: 'hogar, casa', b: '(sust.) hogar, casa' },
  honor: { t: 'honor', b: '(sust.) honor' },
  horror: { t: 'horror', b: '(sust.) horror' },
  hospital: { t: 'hospital', b: '(sust.) hospital' },
  hotel: { t: 'hotel', b: '(sust.) hotel' },
  idea: { t: 'idea', b: '(sust.) idea' },
  ideas: { t: 'ideas', b: '(sust.) ideas' },
  ii: { t: 'II (dos)', b: '(sust.) II (dos)' },
  inalienable: { t: 'inalienable', b: '(adj.) inalienable' },
  include: { t: 'incluir', b: '(verbo) incluir' },
  incremental: { t: 'incremental', b: '(adj.) incremental' },
  india: { t: 'India', b: '(sust.) India' },
  indispensable: { t: 'indispensable', b: '(adj.) indispensable' },
  individual: { t: 'individual, individuo', b: '(adj./sust.) individual, individuo' },
  industrial: { t: 'industrial', b: '(adj.) industrial' },
  inevitable: { t: 'inevitable', b: '(adj.) inevitable' },
  insurance: { t: 'seguro', b: '(sust.) seguro' },
  intangible: { t: 'intangible', b: '(adj.) intangible' },
  integral: { t: 'integral', b: '(adj.) integral' },
  internet: { t: 'internet', b: '(sust.) internet' },
  ion: { t: 'ion', b: '(sust.) ion' },
  it: { t: 'eso, lo', b: '(pron.) eso, lo' },
  jobs: { t: 'trabajos, empleos', b: '(sust.) trabajos, empleos' },
  john: { t: 'John (nombre)', b: '(sust.) John (nombre)' },
  judicial: { t: 'judicial', b: '(adj.) judicial' },
  k: { t: 'k (letra)', b: '(sust.) k (letra)' },
  kill: { t: 'matar', b: '(verbo) matar' },
  kilobyte: { t: 'kilobyte', b: '(sust.) kilobyte' },
  knew: { t: 'sabía, supe (pasado de know)', b: '(verbo) sabía, supe (pasado de know)' },
  l: { t: 'l (letra)', b: '(sust.) l (letra)' },
  la: { t: 'nota musical (la)', b: '(sust.) nota musical (la)' },
  lateral: { t: 'lateral', b: '(adj.) lateral' },
  lava: { t: 'lava', b: '(sust.) lava' },
  law: { t: 'ley, derecho', b: '(sust.) ley, derecho' },
  legal: { t: 'legal', b: '(adj.) legal' },
  legible: { t: 'legible', b: '(adj.) legible' },
  line: { t: 'línea, fila', b: '(sust.) línea, fila' },
  lives: { t: 'vidas, vive', b: '(sust./verbo) vidas, vive' },
  local: { t: 'local', b: '(adj./sust.) local' },
  lol: { t: 'jajaja (risa)', b: '(interj.) jajaja (risa)' },
  longitudinal: { t: 'longitudinal', b: '(adj.) longitudinal' },
  lunar: { t: 'lunar', b: '(adj.) lunar' },
  made: { t: 'hecho, hizo (pasado de make)', b: '(verbo) hecho, hizo (pasado de make)' },
  magma: { t: 'magma', b: '(sust.) magma' },
  malware: { t: 'malware', b: '(sust.) malware' },
  material: { t: 'material', b: '(sust./adj.) material' },
  media: { t: 'medios de comunicación', b: '(sust.) medios de comunicación' },
  medical: { t: 'médico', b: '(adj.) médico' },
  megabyte: { t: 'megabyte', b: '(sust.) megabyte' },
  melanoma: { t: 'melanoma', b: '(sust.) melanoma' },
  memorable: { t: 'memorable', b: '(adj.) memorable' },
  mental: { t: 'mental', b: '(adj.) mental' },
  military: { t: 'militar', b: '(adj./sust.) militar' },
  mineral: { t: 'mineral', b: '(sust.) mineral' },
  modular: { t: 'modular', b: '(adj.) modular' },
  monitor: { t: 'monitor, monitorear', b: '(sust./verbo) monitor, monitorear' },
  moral: { t: 'moral', b: '(adj./sust.) moral' },
  mother: { t: 'madre', b: '(sust.) madre' },
  motor: { t: 'motor', b: '(sust.) motor' },
  mr: { t: 'señor (Mr.)', b: '(sust.) señor (Mr.)' },
  multicultural: { t: 'multicultural', b: '(adj.) multicultural' },
  multimedia: { t: 'multimedia', b: '(sust./adj.) multimedia' },
  municipal: { t: 'municipal', b: '(adj.) municipal' },
  my: { t: 'mi, mis', b: '(det.) mi, mis' },
  naval: { t: 'naval', b: '(adj.) naval' },
  neutral: { t: 'neutral', b: '(adj.) neutral' },
  no: { t: 'no', b: '(adv.) no' },
  noble: { t: 'noble', b: '(adj.) noble' },
  nominal: { t: 'nominal', b: '(adj.) nominal' },
  normal: { t: 'normal', b: '(adj.) normal' },
  notable: { t: 'notable', b: '(adj.) notable' },
  nuclear: { t: 'nuclear', b: '(adj.) nuclear' },
  o: { t: 'o (letra)', b: '(sust.) o (letra)' },
  oasis: { t: 'oasis', b: '(sust.) oasis' },
  oil: { t: 'aceite, petróleo', b: '(sust.) aceite, petróleo' },
  or: { t: 'o, u', b: '(conj.) o, u' },
  oral: { t: 'oral', b: '(adj.) oral' },
  original: { t: 'original', b: '(adj./sust.) original' },
  otherwise: { t: 'de lo contrario, si no', b: '(adv.) de lo contrario, si no' },
  out: { t: 'fuera, afuera', b: '(adv.) fuera, afuera' },
  p: { t: 'p (letra)', b: '(sust.) p (letra)' },
  past: { t: 'pasado, más allá de', b: '(sust./prep.) pasado, más allá de' },
  peace: { t: 'paz', b: '(sust.) paz' },
  peculiar: { t: 'peculiar, raro', b: '(adj.) peculiar, raro' },
  pellet: { t: 'píldora, perdigón', b: '(sust.) píldora, perdigón' },
  percent: { t: 'por ciento', b: '(sust.) por ciento' },
  personal: { t: 'personal', b: '(adj.) personal' },
  plasma: { t: 'plasma', b: '(sust.) plasma' },
  plausible: { t: 'plausible, creíble', b: '(adj.) plausible, creíble' },
  politics: { t: 'política', b: '(sust.) política' },
  pop: { t: 'pop, estallido', b: '(sust./adj.) pop, estallido' },
  popular: { t: 'popular', b: '(adj.) popular' },
  power: { t: 'poder, energía', b: '(sust.) poder, energía' },
  price: { t: 'precio', b: '(sust.) precio' },
  primate: { t: 'primate', b: '(sust.) primate' },
  principal: { t: 'principal, director', b: '(adj./sust.) principal, director' },
  pro: { t: 'profesional, a favor', b: '(sust./adj.) profesional, a favor' },
  propaganda: { t: 'propaganda', b: '(sust.) propaganda' },
  radar: { t: 'radar', b: '(sust.) radar' },
  radio: { t: 'radio', b: '(sust.) radio' },
  ran: { t: 'corrió (pasado de run)', b: '(verbo) corrió (pasado de run)' },
  range: { t: 'rango, gama, cordillera', b: '(sust.) rango, gama, cordillera' },
  ransomware: { t: 'ransomware', b: '(sust.) ransomware' },
  reactor: { t: 'reactor', b: '(sust.) reactor' },
  real: { t: 'real, verdadero', b: '(adj.) real, verdadero' },
  regular: { t: 'regular', b: '(adj.) regular' },
  rifle: { t: 'rifle', b: '(sust.) rifle' },
  rival: { t: 'rival', b: '(sust.) rival' },
  rumor: { t: 'rumor', b: '(sust.) rumor' },
  rural: { t: 'rural', b: '(adj.) rural' },
  said: { t: 'dicho, dijo (pasado de say)', b: '(verbo) dicho, dijo (pasado de say)' },
  san: { t: 'san (santo)', b: '(sust.) san (santo)' },
  score: { t: 'puntuación, marcar', b: '(sust./verbo) puntuación, marcar' },
  sector: { t: 'sector', b: '(sust.) sector' },
  senior: { t: 'mayor, senior', b: '(adj.) mayor, senior' },
  sensor: { t: 'sensor', b: '(sust.) sensor' },
  shock: { t: 'choque, conmoción', b: '(sust.) choque, conmoción' },
  side: { t: 'lado', b: '(sust.) lado' },
  similar: { t: 'similar, parecido', b: '(adj.) similar, parecido' },
  simple: { t: 'simple, sencillo', b: '(adj.) simple, sencillo' },
  sit: { t: 'sentarse', b: '(verbo) sentarse' },
  small: { t: 'pequeño', b: '(adj.) pequeño' },
  smart: { t: 'inteligente, elegante', b: '(adj.) inteligente, elegante' },
  so: { t: 'así, entonces, muy', b: '(adv./conj.) así, entonces, muy' },
  social: { t: 'social', b: '(adj.) social' },
  software: { t: 'software', b: '(sust.) software' },
  solar: { t: 'solar', b: '(adj.) solar' },
  some: { t: 'algo, algunos', b: '(det./pron.) algo, algunos' },
  son: { t: 'hijo', b: '(sust.) hijo' },
  sonar: { t: 'sonar', b: '(sust.) sonar' },
  st: { t: 'san, santo (St.)', b: '(sust.) san, santo (St.)' },
  stand: { t: 'estar de pie, soportar, puesto', b: '(verbo/sust.) estar de pie, soportar, puesto' },
  stock: { t: 'existencias, acciones', b: '(sust.) existencias, acciones' },
  store: { t: 'tienda, almacenar', b: '(sust./verbo) tienda, almacenar' },
  super: { t: 'súper, genial', b: '(adj.) súper, genial' },
  tangible: { t: 'tangible', b: '(adj.) tangible' },
  technology: { t: 'tecnología', b: '(sust.) tecnología' },
  terabyte: { t: 'terabyte', b: '(sust.) terabyte' },
  terminal: { t: 'terminal', b: '(sust./adj.) terminal' },
  terrible: { t: 'terrible', b: '(adj.) terrible' },
  terror: { t: 'terror', b: '(sust.) terror' },
  test: { t: 'prueba, examen, probar', b: '(sust./verbo) prueba, examen, probar' },
  texas: { t: 'Texas', b: '(sust.) Texas' },
  title: { t: 'título', b: '(sust.) título' },
  to: { t: 'a, hacia, para', b: '(prep.) a, hacia, para' },
  tom: { t: 'Tom (nombre)', b: '(sust.) Tom (nombre)' },
  total: { t: 'total', b: '(adj./sust.) total' },
  transistor: { t: 'transistor', b: '(sust.) transistor' },
  tribunal: { t: 'tribunal', b: '(sust.) tribunal' },
  tropical: { t: 'tropical', b: '(adj.) tropical' },
  tsunami: { t: 'tsunami', b: '(sust.) tsunami' },
  tumor: { t: 'tumor', b: '(sust.) tumor' },
  tv: { t: 'tele, televisión', b: '(sust.) tele, televisión' },
  twitter: { t: 'Twitter, gorjeo', b: '(sust.) Twitter, gorjeo' },
  uk: { t: 'Reino Unido (UK)', b: '(sust.) Reino Unido (UK)' },
  union: { t: 'unión, sindicato', b: '(sust.) unión, sindicato' },
  upon: { t: 'sobre, encima de', b: '(prep.) sobre, encima de' },
  us: { t: 'nosotros, nos', b: '(pron.) nosotros, nos' },
  v: { t: 'v (letra)', b: '(sust.) v (letra)' },
  verbal: { t: 'verbal', b: '(adj.) verbal' },
  veto: { t: 'veto, vetar', b: '(sust./verbo) veto, vetar' },
  viable: { t: 'viable', b: '(adj.) viable' },
  video: { t: 'vídeo, video', b: '(sust.) vídeo, video' },
  vigilante: { t: 'vigilante', b: '(sust.) vigilante' },
  virtual: { t: 'virtual', b: '(adj.) virtual' },
  virus: { t: 'virus', b: '(sust.) virus' },
  visa: { t: 'visado, visa', b: '(sust.) visado, visa' },
  visual: { t: 'visual', b: '(adj.) visual' },
  vs: { t: 'contra (vs.)', b: '(prep.) contra (vs.)' },
  w: { t: 'w (letra)', b: '(sust.) w (letra)' },
  war: { t: 'guerra', b: '(sust.) guerra' },
  washington: { t: 'Washington', b: '(sust.) Washington' },
  way: { t: 'camino, manera', b: '(sust.) camino, manera' },
  who: { t: 'quién, quien', b: '(pron.) quién, quien' },
  wide: { t: 'ancho, amplio', b: '(adj.) ancho, amplio' },
  wish: { t: 'deseo, desear', b: '(sust./verbo) deseo, desear' },
  word: { t: 'palabra', b: '(sust.) palabra' },
  x: { t: 'x (letra)', b: '(sust.) x (letra)' },
  york: { t: 'York', b: '(sust.) York' },

  // Top F5 presentes solo como stub CEFR (translation '—'): entrada real.
  own: { t: 'propio, poseer', b: '(adj./verbo) propio, poseer' },
  bite: { t: 'mordisco, morder', b: '(sust./verbo) mordisco, morder' },
  ah: { t: 'ah (interj.)', b: '(interj.) ah' },
  excuse: { t: 'excusa, disculpa; disculpar', b: '(sust./verbo) excusa, disculpa; disculpar' },
  shut: { t: 'cerrar, cerrado', b: '(verbo/adj.) cerrar, cerrado' },
  afraid: { t: 'asustado, temeroso', b: '(adj.) asustado, temeroso' },
  dear: { t: 'querido, estimado', b: '(adj.) querido, estimado' },
  yours: { t: 'tuyo, suyo (de usted)', b: '(pron.) tuyo, suyo (de usted)' },
  bye: { t: 'adiós, chao', b: '(interj.) adiós, chao' },
  alive: { t: 'vivo, con vida', b: '(adj.) vivo, con vida' },
  dinner: { t: 'cena', b: '(sust.) cena' },
  boss: { t: 'jefe, jefa', b: '(sust.) jefe, jefa' },
  promise: { t: 'promesa, prometer', b: '(sust./verbo) promesa, prometer' },
  anybody: { t: 'alguien, cualquiera', b: '(pron.) alguien, cualquiera' },
  scared: { t: 'asustado, con miedo', b: '(adj.) asustado, con miedo' },

  // Top 1.500 F5 sin entrada en el bundle.
  uh: { t: 'eh, uh (interj.)', b: '(interj.) eh, uh' },
  huh: { t: '¿eh?, hm (interj.)', b: '(interj.) ¿eh?, hm' },
  haven: { t: 'refugio, puerto', b: '(sust.) refugio, puerto' },
  um: { t: 'eh, este (interj.)', b: '(interj.) eh, este' },
  whoa: { t: '¡vaya!, ¡eh! (interj.)', b: '(interj.) ¡vaya!, ¡eh!' },
  honey: { t: 'miel, cariño', b: '(sust.) miel, cariño' },
  em: { t: 'les, los (coloquial de them)', b: '(pron.) les, los (coloquial de them)' },
  sighs: { t: 'suspiros, suspira', b: '(sust./verbo) suspiros, suspira' },
  alright: { t: 'bien, de acuerdo, vale', b: '(adv.) bien, de acuerdo, vale' },
  ma: { t: 'mamá', b: '(sust.) mamá' },
  ha: { t: 'ja (risa)', b: '(interj.) ja (risa)' },
  laughs: { t: 'risas, se ríe', b: '(sust./verbo) risas, se ríe' },
  hmm: { t: 'mm, hm (interj.)', b: '(interj.) mm, hm' },
  jack: { t: 'Jack (nombre)', b: '(sust.) Jack (nombre)' },
  bitch: { t: 'perra, zorra (insulto)', b: '(sust.) perra, zorra (insulto)' },
  daddy: { t: 'papi, papá', b: '(sust.) papi, papá' },
  chuckles: { t: 'risitas, se ríe por lo bajo', b: '(sust./verbo) risitas, se ríe por lo bajo' },
  laughing: { t: 'riendo, riéndose', b: '(verbo) riendo, riéndose' },
  ooh: { t: 'oh, ooh (interj.)', b: '(interj.) oh, ooh' },
  gentlemen: { t: 'caballeros', b: '(sust.) caballeros' },
  darling: { t: 'cariño, querido', b: '(sust.) cariño, querido' },
  dude: { t: 'tío, colega (coloq.)', b: '(sust.) tío, colega (coloq.)' },
  sam: { t: 'Sam (nombre)', b: '(sust.) Sam (nombre)' },
  ya: { t: 'ya, tú (coloq.)', b: '(adv./pron.) ya, tú (coloq.)' },
  eh: { t: '¿eh?, eh (interj.)', b: '(interj.) ¿eh?, eh' },
  christmas: { t: 'Navidad', b: '(sust.) Navidad' },
  mike: { t: 'Mike (nombre)', b: '(sust.) Mike (nombre)' },
  american: { t: 'americano, estadounidense', b: '(adj./sust.) americano, estadounidense' },
  crying: { t: 'llorando, llanto', b: '(verbo/sust.) llorando, llanto' },
  bastard: { t: 'bastardo, cabrón (insulto)', b: '(sust.) bastardo, cabrón (insulto)' },
  screaming: { t: 'gritando, chillando', b: '(verbo) gritando, chillando' },
  mm: { t: 'mm (interj.)', b: '(interj.) mm' },
  ben: { t: 'Ben (nombre)', b: '(sust.) Ben (nombre)' },
  mama: { t: 'mamá', b: '(sust.) mamá' },
  lieutenant: { t: 'teniente', b: '(sust.) teniente' },
  lt: { t: 'teniente (Lt.)', b: '(sust.) teniente (Lt.)' },
  bloody: { t: 'sangriento, maldito (Brit. coloq.)', b: '(adj.) sangriento, maldito (Brit. coloq.)' },
  cops: { t: 'policías', b: '(sust.) policías' },
  liked: { t: 'gustó, gustaba (pasado de like)', b: '(verbo) gustó, gustaba (pasado de like)' },
  likes: { t: 'le gusta, gustos', b: '(verbo/sust.) le gusta, gustos' },
  congratulations: { t: 'felicidades, enhorabuena', b: '(interj./sust.) felicidades, enhorabuena' },
  dying: { t: 'muriendo, moribundo', b: '(verbo/adj.) muriendo, moribundo' },
  mmm: { t: 'mmm (interj.)', b: '(interj.) mmm' },
  madam: { t: 'señora', b: '(sust.) señora' },
  grunts: { t: 'gruñidos, gruñe', b: '(sust./verbo) gruñidos, gruñe' },
  colonel: { t: 'coronel', b: '(sust.) coronel' },
  max: { t: 'máximo, Max (nombre)', b: '(sust./adj.) máximo, Max (nombre)' },
  cheers: { t: 'salud, gracias (coloq.)', b: '(interj.) salud, gracias (coloq.)' },
  christ: { t: 'Cristo', b: '(sust.) Cristo' },
  henry: { t: 'Henry (nombre)', b: '(sust.) Henry (nombre)' },
  shoes: { t: 'zapatos', b: '(sust.) zapatos' },
  yo: { t: 'hola, oye (coloq.)', b: '(interj.) hola, oye (coloq.)' },
  harry: { t: 'Harry (nombre)', b: '(sust.) Harry (nombre)' },
  aah: { t: 'ah (interj.)', b: '(interj.) ah' },
  bob: { t: 'Bob (nombre)', b: '(sust.) Bob (nombre)' },
  ow: { t: '¡ay! (interj.)', b: '(interj.) ¡ay!' },
  gasps: { t: 'jadeos, jadea', b: '(sust./verbo) jadeos, jadea' },
  yep: { t: 'sí, sip (coloq.)', b: '(adv.) sí, sip (coloq.)' },
  shh: { t: 'chist, shh (interj.)', b: '(interj.) chist, shh' },
  crap: { t: 'mierda, basura (coloq.)', b: '(sust.) mierda, basura (coloq.)' },
  drugs: { t: 'drogas, medicamentos', b: '(sust.) drogas, medicamentos' },
  arrived: { t: 'llegó, llegado (pasado de arrive)', b: '(verbo) llegó, llegado (pasado de arrive)' },
  nick: { t: 'Nick (nombre)', b: '(sust.) Nick (nombre)' },
  narrator: { t: 'narrador', b: '(sust.) narrador' },
  dollars: { t: 'dólares', b: '(sust.) dólares' },
  legs: { t: 'piernas', b: '(sust.) piernas' },
  grunting: { t: 'gruñendo', b: '(verbo) gruñendo' },
  jimmy: { t: 'Jimmy (nombre)', b: '(sust.) Jimmy (nombre)' },
  sergeant: { t: 'sargento', b: '(sust.) sargento' },
  locked: { t: 'cerrado con llave, bloqueado', b: '(adj./verbo) cerrado con llave, bloqueado' },
  applause: { t: 'aplausos', b: '(sust.) aplausos' },
  groans: { t: 'gemidos, gime', b: '(sust./verbo) gemidos, gime' },
  mommy: { t: 'mami, mamá', b: '(sust.) mami, mamá' },
  lee: { t: 'Lee (nombre)', b: '(sust.) Lee (nombre)' },
  billy: { t: 'Billy (nombre)', b: '(sust.) Billy (nombre)' },
  majesty: { t: 'majestad', b: '(sust.) majestad' },
  flowers: { t: 'flores', b: '(sust.) flores' },
  goddamn: { t: 'maldito, condenado', b: '(adj.) maldito, condenado' },
  sweetheart: { t: 'cariño, amor', b: '(sust.) cariño, amor' },
  asshole: { t: 'capullo, imbécil (vulgar)', b: '(sust.) capullo, imbécil (vulgar)' },
  fuckin: { t: 'puto, jodido (vulgar)', b: '(adj.) puto, jodido (vulgar)' },
  cheering: { t: 'vitoreando, animando', b: '(verbo) vitoreando, animando' },
  dick: { t: 'polla (vulgar), Dick (nombre)', b: '(sust.) polla (vulgar), Dick (nombre)' },
  johnny: { t: 'Johnny (nombre)', b: '(sust.) Johnny (nombre)' },
  folks: { t: 'gente, familia (coloq.)', b: '(sust.) gente, familia (coloq.)' },
  bullshit: { t: 'tonterías, mierda (vulgar)', b: '(sust.) tonterías, mierda (vulgar)' },
  grandma: { t: 'abuela', b: '(sust.) abuela' },
  shouting: { t: 'gritando', b: '(verbo) gritando' },
  pardon: { t: 'perdón, indulto', b: '(sust./verbo) perdón, indulto' },
  martin: { t: 'Martin (nombre)', b: '(sust.) Martin (nombre)' },
  aw: { t: 'oh, ay (interj.)', b: '(interj.) oh, ay' },
  screams: { t: 'gritos, grita', b: '(sust./verbo) gritos, grita' },
  soldiers: { t: 'soldados', b: '(sust.) soldados' },
  doc: { t: 'médico, doctor (coloq.)', b: '(sust.) médico, doctor (coloq.)' },
  grandpa: { t: 'abuelo', b: '(sust.) abuelo' },
  chinese: { t: 'chino, china', b: '(adj./sust.) chino, china' },
  honestly: { t: 'honestamente, sinceramente', b: '(adv.) honestamente, sinceramente' },
  bro: { t: 'hermano, tío (coloq.)', b: '(sust.) hermano, tío (coloq.)' },
  bobby: { t: 'Bobby (nombre)', b: '(sust.) Bobby (nombre)' },
  sweetie: { t: 'cariño, cielo', b: '(sust.) cariño, cielo' },
  whoo: { t: '¡yuju!, ¡guau! (interj.)', b: '(interj.) ¡yuju!, ¡guau!' },
  papa: { t: 'papá', b: '(sust.) papá' },
  ugh: { t: 'uf, puaj (interj.)', b: '(interj.) uf, puaj' },
  invited: { t: 'invitó, invitado', b: '(verbo) invitó, invitado' },
  sheriff: { t: 'alguacil, sheriff', b: '(sust.) alguacil, sheriff' },
  aye: { t: 'sí (voto afirmativo)', b: '(adv.) sí (voto afirmativo)' },
  ho: { t: 'puta (vulgar)', b: '(sust.) puta (vulgar)' },
  british: { t: 'británico', b: '(adj./sust.) británico' },
  nuts: { t: 'nueces, loco (coloq.)', b: '(sust./adj.) nueces, loco (coloq.)' },
  bucks: { t: 'dólares, machos (ciervos)', b: '(sust.) dólares, machos (ciervos)' },
  mister: { t: 'señor', b: '(sust.) señor' },
  daniel: { t: 'Daniel (nombre)', b: '(sust.) Daniel (nombre)' },
  anna: { t: 'Anna (nombre)', b: '(sust.) Anna (nombre)' },
  indistinct: { t: 'indistinto, confuso', b: '(adj.) indistinto, confuso' },
  disappeared: { t: 'desapareció', b: '(verbo) desapareció' },
  babe: { t: 'nena, cariño (coloq.)', b: '(sust.) nena, cariño (coloq.)' },
  spanish: { t: 'español, española', b: '(adj./sust.) español, española' },
  discovered: { t: 'descubrió, descubierto', b: '(verbo) descubrió, descubierto' },
  insane: { t: 'loco, demente', b: '(adj.) loco, demente' },
  nope: { t: 'no (coloq.)', b: '(adv.) no (coloq.)' },
  russian: { t: 'ruso, rusa', b: '(adj./sust.) ruso, rusa' },
  ohh: { t: 'oh (interj.)', b: '(interj.) oh' },
  pal: { t: 'amigo, compadre (coloq.)', b: '(sust.) amigo, compadre (coloq.)' },
  ed: { t: 'Ed (nombre)', b: '(sust.) Ed (nombre)' },
  nah: { t: 'no (coloq.)', b: '(adv.) no (coloq.)' },
  fbi: { t: 'FBI', b: '(sust.) FBI' },
  buried: { t: 'enterrado, enterró', b: '(verbo/adj.) enterrado, enterró' },
  thoughts: { t: 'pensamientos', b: '(sust.) pensamientos' },
  maria: { t: 'María (nombre)', b: '(sust.) María (nombre)' },
  gosh: { t: '¡vaya!, Dios mío (interj.)', b: '(interj.) ¡vaya!, Dios mío' },
  ruined: { t: 'arruinado, arruinó', b: '(verbo/adj.) arruinado, arruinó' },
  outta: { t: 'fuera de (coloq. de out of)', b: '(prep.) fuera de (coloq. de out of)' },
  japanese: { t: 'japonés, japonesa', b: '(adj./sust.) japonés, japonesa' },
  ears: { t: 'orejas, oídos', b: '(sust.) orejas, oídos' },
  cos: { t: 'porque (coloq. de because)', b: '(conj.) porque (coloq. de because)' },
  jerry: { t: 'Jerry (nombre)', b: '(sust.) Jerry (nombre)' },
  eggs: { t: 'huevos', b: '(sust.) huevos' },
  goin: { t: 'yendo (coloq. de going)', b: '(verbo) yendo (coloq. de going)' },
  lover: { t: 'amante, pareja', b: '(sust.) amante, pareja' },
  beeping: { t: 'pitidos, pita', b: '(sust./verbo) pitidos, pita' },
  santa: { t: 'Papá Noel, Santa', b: '(sust.) Papá Noel, Santa' },
  yelling: { t: 'gritando, chillando', b: '(verbo) gritando, chillando' },
  nights: { t: 'noches', b: '(sust.) noches' },
  matt: { t: 'Matt (nombre)', b: '(sust.) Matt (nombre)' },
  da: { t: 'papá (coloq. de dad)', b: '(sust.) papá (coloq. de dad)' },
};

/** Entradas nuevas que se añaden a `en-extensions.json`. */
/** Correcciones exactas en en-extensions.json (frases hechas / phrasal). */
const EXT_CORRECTIONS: Record<string, { translation: string; bilingual?: string; monolingual?: string; examples?: string[] }> = {
  // `en-extensions.json` se superpone a `en.json` al construir el diccionario
  // efectivo: su `run` antiguo (solo «correr» + definición de movimiento) tapaba
  // la entrada multisentido de en.json y provocaba la contradicción dirigir ↔
  // "To move quickly on foot" en la tarjeta. Se corrige aquí con las cuatro
  // acepciones en cláusulas separadas.
  run: {
    translation: 'correr · dirigir, gestionar · funcionar · quedarse sin',
    bilingual: '(verbo) correr; dirigir, gestionar (empresa); funcionar (máquina); quedarse sin (tiempo)',
    monolingual: 'To move quickly on foot; to manage or control; to function or operate; to use up or exhaust.',
    examples: ['He runs every morning.', 'She runs the company.'],
  },
  'turn off': {
    translation: 'apagar · desagradar · salir de',
    bilingual: '(phrasal) apagar (un aparato); desagradar (quitar el interés); salir de (una carretera)',
    monolingual: 'To switch off a device; to repel or disgust; to leave a road.',
  },
};

const EXT_ADDITIONS: Record<string, Entry> = {
  // Phrasal verbs que faltaban en el bundle (golden corpus, Fase 6): la
  // entrada existe en en-idioms con definición pero sin `phraseKind: phrasal`,
  // así que el tokenizer no los reconocía como phrasal separable.
  'shut down': {
    token: 'shut down',
    type: 'phrase',
    phraseKind: 'phrasal',
    translation: 'apagar, cerrar',
    bilingual: '(phrasal) apagar (un aparato, un negocio)',
    monolingual: 'To switch off or close something (a device, a business).',
    examples: ['Shut down the computer before you leave.'],
  },
  'call back': {
    token: 'call back',
    type: 'phrase',
    phraseKind: 'phrasal',
    translation: 'devolver la llamada',
    bilingual: '(phrasal) devolver la llamada',
    monolingual: 'To telephone someone again, or return a telephone call.',
    examples: ['I will call you back later.'],
  },
  'switch off': {
    token: 'switch off',
    type: 'phrase',
    phraseKind: 'phrasal',
    translation: 'apagar',
    bilingual: '(phrasal) apagar (un aparato)',
    monolingual: 'To turn off a device or appliance.',
    examples: ['Switch off the light, please.'],
  },
  "'til": {
    token: "'til",
    type: 'word',
    translation: 'hasta (coloq. de until)',
    bilingual: '(coloq.) hasta',
    monolingual: 'Informal contraction of "until".',
    examples: ["Wait 'til tomorrow."],
  },
  "'cause": {
    token: "'cause",
    type: 'word',
    translation: 'porque (coloq. de because)',
    bilingual: '(coloq.) porque',
    monolingual: 'Informal contraction of "because".',
    examples: ["I'm tired 'cause I didn't sleep."],
  },
  "'em": {
    token: "'em",
    type: 'word',
    translation: 'los, las, les (coloq. de them)',
    bilingual: '(coloq.) los, las, les',
    monolingual: 'Informal contraction of "them".',
    examples: ['Give me the keys — I need them.'],
  },
  "'bout": {
    token: "'bout",
    type: 'word',
    translation: 'sobre, acerca de (coloq. de about)',
    bilingual: '(coloq.) sobre, acerca de',
    monolingual: 'Informal contraction of "about".',
    examples: ["What are you talkin' about?"],
  },
  "'round": {
    token: "'round",
    type: 'word',
    translation: 'alrededor, alrededor de (coloq. de around)',
    bilingual: '(coloq.) alrededor, alrededor de',
    monolingual: 'Informal contraction of "around".',
    examples: ["I'll be 'round later."],
  },
  "c'mon": {
    token: "c'mon",
    type: 'phrase',
    phraseKind: 'idiom',
    translation: 'vamos, ¡venga!',
    bilingual: '(coloq.) vamos, ¡venga!',
    monolingual: 'Informal contraction of "come on".',
    examples: ["C'mon, we're going to be late!"],
  },
  dunno: {
    token: 'dunno',
    type: 'word',
    translation: 'no sé (coloq. de don\'t know)',
    bilingual: '(coloq.) no sé',
    monolingual: 'Informal contraction of "don\'t know".',
    examples: ["I dunno where he went."],
  },
  lemme: {
    token: 'lemme',
    type: 'word',
    translation: 'déjame (coloq. de let me)',
    bilingual: '(coloq.) déjame',
    monolingual: 'Informal contraction of "let me".',
    examples: ['Lemme see that.'],
  },
  gimme: {
    token: 'gimme',
    type: 'word',
    translation: 'dame (coloq. de give me)',
    bilingual: '(coloq.) dame',
    monolingual: 'Informal contraction of "give me".',
    examples: ['Gimme a second.'],
  },
  kinda: {
    token: 'kinda',
    type: 'word',
    translation: 'un poco, algo así (coloq. de kind of)',
    bilingual: '(coloq.) un poco, algo así',
    monolingual: 'Informal contraction of "kind of".',
    examples: ["I'm kinda tired."],
  },
  sorta: {
    token: 'sorta',
    type: 'word',
    translation: 'más o menos (coloq. de sort of)',
    bilingual: '(coloq.) más o menos',
    monolingual: 'Informal contraction of "sort of".',
    examples: ['It was sorta weird.'],
  },
};

/** Artículo determinante inicial en español (solo se limpia en lemas nominales). */
const ARTICLE_RE = /^(?:el|la|los|las|un|una)\s+/i;
const NOUN_BI_RE = /^\((?:sust|noun|sust\.\/|sust\/)/i;

function isNounEntry(entry: Entry): boolean {
  return NOUN_BI_RE.test(entry.bilingual ?? '');
}

function stripLeadingArticle(entry: Entry): boolean {
  const tr = (entry.translation ?? '').trim();
  if (!ARTICLE_RE.test(tr) || !isNounEntry(entry)) return false;
  const cleaned = tr.replace(ARTICLE_RE, '').trim();
  entry.translation = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  if (entry.bilingual) {
    entry.bilingual = entry.bilingual.replace(/^(\((?:sust|noun)[^)]*\)\s*)(?:el|la|los|las|un|una)\s+/i, '$1');
  }
  return true;
}

function main(): void {
  const dry = process.argv.includes('--dry');
  const en = JSON.parse(readFileSync(EN_PATH, 'utf8')) as Record<string, Entry>;
  const ext = JSON.parse(readFileSync(EXT_PATH, 'utf8')) as Record<string, Entry | unknown>;

  let corrected = 0;
  let stripped = 0;
  let filled = 0;
  let added = 0;
  let extAdded = 0;

  // 1. Correcciones exactas.
  for (const [key, fix] of Object.entries(CORRECTIONS)) {
    const current = en[key];
    if (current) {
      const before = JSON.stringify(current);
      en[key] = {
        ...current,
        translation: fix.translation,
        ...(fix.bilingual ? { bilingual: fix.bilingual } : {}),
        ...(fix.monolingual ? { monolingual: fix.monolingual } : {}),
        ...(fix.examples ? { examples: fix.examples } : {}),
        ...(fix.phonetic ? { phonetic: fix.phonetic } : {}),
      };
      if (JSON.stringify(en[key]) !== before) corrected += 1;
    } else {
      en[key] = {
        token: key,
        type: /\s/.test(key) ? 'phrase' : 'word',
        translation: fix.translation,
        ...(fix.bilingual ? { bilingual: fix.bilingual } : {}),
        ...(fix.monolingual ? { monolingual: fix.monolingual } : {}),
        ...(fix.examples ? { examples: fix.examples } : {}),
        ...(fix.phonetic ? { phonetic: fix.phonetic } : {}),
      };
      added += 1;
    }
  }

  // 1b. Correcciones exactas en en-extensions.json.
  for (const [key, fix] of Object.entries(EXT_CORRECTIONS)) {
    const current = ext[key] as Entry | undefined;
    if (!current) continue;
    const before = JSON.stringify(current);
    ext[key] = {
      ...current,
      translation: fix.translation,
      ...(fix.bilingual ? { bilingual: fix.bilingual } : {}),
      ...(fix.monolingual ? { monolingual: fix.monolingual } : {}),
      ...(fix.examples ? { examples: fix.examples } : {}),
    };
    if (JSON.stringify(ext[key]) !== before) extAdded += 1;
  }

  // 2. Limpiar artículos iniciales en lemas nominales restantes.
  for (const entry of Object.values(en)) {
    if (stripLeadingArticle(entry)) stripped += 1;
  }

  // 3. Rellenar las entradas sin translation (y el top F5 sin entrada).
  for (const [key, fill] of Object.entries(FILL)) {
    const current = en[key];
    if (!current) {
      en[key] = {
        token: key,
        type: 'word',
        translation: fill.t,
        bilingual: fill.b,
        ...(fill.m ? { monolingual: fill.m } : {}),
      };
      added += 1;
      continue;
    }
    const tr = (current.translation ?? '').trim();
    const needsFill = !tr || tr === '—' || tr === '-' || tr === '.';
    if (needsFill) {
      current.translation = fill.t;
      current.bilingual = fill.b;
      if (fill.m && !current.monolingual) current.monolingual = fill.m;
      filled += 1;
    }
  }

  // 4. Añadir elisiones/coloquiales a en-extensions.json.
  for (const [key, entry] of Object.entries(EXT_ADDITIONS)) {
    const existing = ext[key] as Entry | undefined;
    if (!existing) {
      ext[key] = entry;
      extAdded += 1;
    } else if (!existing.translation || existing.translation === '—') {
      ext[key] = { ...existing, ...entry };
      extAdded += 1;
    }
  }

  // 5. Auditoría final: ninguna entrada de en.json sin translation real.
  const stillEmpty = Object.entries(en)
    .filter(([, e]) => !e.translation || e.translation.trim() === '' || e.translation.trim() === '—' || e.translation.trim() === '-')
    .map(([k]) => k);
  const articleLeft = Object.entries(en)
    .filter(([, e]) => ARTICLE_RE.test((e.translation ?? '').trim()) && isNounEntry(e))
    .map(([k, e]) => `${k}: ${e.translation}`);

  console.log(`Corregidas: ${corrected}`);
  console.log(`Artículos limpiados: ${stripped}`);
  console.log(`Rellenadas: ${filled}`);
  console.log(`Añadidas a en.json: ${added}`);
  console.log(`Añadidas a en-extensions.json: ${extAdded}`);
  console.log(`Sin translation restantes: ${stillEmpty.length}${stillEmpty.length ? ` → ${stillEmpty.join(', ')}` : ''}`);
  console.log(`Con artículo inicial restante: ${articleLeft.length}${articleLeft.length ? ` → ${articleLeft.join(' | ')}` : ''}`);

  if (dry) {
    console.log('--dry: no se escriben cambios');
    return;
  }
  if (stillEmpty.length || articleLeft.length) {
    process.exitCode = 1;
    return;
  }

  // Orden alfabético estable para diffs legibles.
  const sorted: Record<string, Entry> = {};
  for (const k of Object.keys(en).sort()) sorted[k] = en[k];
  writeFileSync(EN_PATH, JSON.stringify(sorted, null, 2) + '\n', 'utf8');

  const sortedExt: Record<string, unknown> = {};
  for (const k of Object.keys(ext).sort()) {
    if (k === '_meta') continue;
    sortedExt[k] = ext[k];
  }
  sortedExt._meta = ext._meta;
  writeFileSync(EXT_PATH, JSON.stringify(sortedExt, null, 2) + '\n', 'utf8');
  console.log('Escrito en.json y en-extensions.json');
}

main();
