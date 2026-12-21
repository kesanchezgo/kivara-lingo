#!/usr/bin/env node
/**
 * Ronda 3 — segundo corpus de evaluación (independiente del v1).
 *
 * 110 casos SINTÉTICOS (no son diálogos reales de películas/series ni se
 * atribuyen a ninguna obra), CC0-1.0, con registro variado, diálogo cotidiano,
 * inglés informal/contracciones, modismos, polisemia fuera del léxico de
 * dominios actual, señales contradictorias y lemas repetidos.
 *
 * Estado de revisión: anotado por el mismo agente que implementa el resolver
 * (`same-agent-annotated`); revisión humana independiente PENDIENTE. No se
 * presenta como representativo de todo el inglés.
 *
 * Split determinista (hash de id % 5 === 0 → eval) para reservar ~20% como
 * evaluación; el conjunto se ejecuta una vez congelado el código.
 *
 * Uso: node scripts/build-r3-independent-corpus.mjs
 */
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(__dirname, '../tests/golden/independent-corpus-r3.json');

const esc = (s) => s
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

function clozeFor(sentence, surface) {
  const idx = sentence.toLowerCase().indexOf(surface.toLowerCase());
  if (idx < 0) throw new Error(`surface not in sentence: ${surface} / ${sentence}`);
  const actual = sentence.slice(idx, idx + surface.length);
  return esc(sentence.slice(0, idx)) + `<b>${esc(actual)}</b>` + esc(sentence.slice(idx + surface.length));
}

function offsetFor(sentence, surface) {
  const idx = sentence.toLowerCase().indexOf(surface.toLowerCase());
  if (idx < 0) throw new Error(`surface not in sentence: ${surface} / ${sentence}`);
  return { start: idx, end: idx + surface.length };
}

function splitOf(id) {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % 5 === 0 ? 'eval' : 'dev';
}

/** @type {any[]} */
const cases = [];
function add(type, register, sentence, token, surface, opts) {
  const id = `${type}-${String(cases.filter((c) => c.type === type).length + 1).padStart(2, '0')}`;
  const exprType = opts.exprType ?? 'word';
  const row = {
    id,
    split: splitOf(id),
    provenance: 'synthetic-constructed-r3',
    license: 'CC0-1.0',
    reviewStatus: 'same-agent-annotated (pending independent human review)',
    type,
    register,
    prevCue: '',
    currentCue: sentence,
    nextCue: '',
    token,
    surface,
    offsets: offsetFor(sentence, surface),
    expectedLemma: opts.lemma ?? token,
    ...(opts.pos ? { expectedPos: opts.pos } : {}),
    expressionType: exprType,
    ...(opts.resolvedPhrase ? { resolvedPhrase: opts.resolvedPhrase } : {}),
    sense: opts.sense,
    acceptableTranslations: opts.acc,
    incompatibleTranslations: opts.inc ?? [],
    expectedDefinitionConcepts: opts.defOk,
    incompatibleDefinitionConcepts: opts.defBad ?? [],
    nativeHint: opts.hint ?? '',
    expectedCloze: clozeFor(sentence, surface),
    ambiguity: opts.amb ?? 'medium',
    missingEvidenceBehavior: 'keep-neutral',
  };
  cases.push(row);
}

const D = 'everyday-dialogue';
add(D, 'neutral', 'Could you open the window, please?', 'open', 'open', {
  pos: 'verb', acc: ['abrir'], inc: ['inaugurar'], defOk: ['open', 'closed', 'move', 'window'], defBad: ['begin', 'start', 'inaugurate'], hint: '¿Podrías abrir la ventana, por favor?',
});
add(D, 'neutral', 'Please close the door quietly.', 'close', 'close', {
  pos: 'verb', acc: ['cerrar'], inc: ['cerca'], defOk: ['shut', 'close', 'block', 'opening', 'door'], defBad: ['near', 'distance'], hint: 'Por favor, cierra la puerta con cuidado.',
});
add(D, 'neutral', 'She will carry the bag upstairs.', 'carry', 'carry', {
  pos: 'verb', acc: ['llevar', 'cargar'], inc: [], defOk: ['hold', 'transport', 'carry', 'weight'], defBad: ['support', 'generate'], hint: 'Ella llevará la bolsa arriba.',
});
add(D, 'neutral', 'I need to borrow a book from the library.', 'borrow', 'borrow', {
  pos: 'verb', acc: ['pedir prestado', 'tomar prestado'], inc: ['prestar'], defOk: ['take', 'use', 'return', 'permission', 'temporary'], defBad: ['lend', 'give'], hint: 'Necesito pedir prestado un libro de la biblioteca.',
});
add(D, 'neutral', 'Can you lend me ten dollars?', 'lend', 'lend', {
  pos: 'verb', acc: ['prestar'], inc: ['pedir prestado'], defOk: ['give', 'loan', 'temporary', 'money'], defBad: ['borrow', 'take'], hint: '¿Puedes prestarme diez dólares?',
});
add(D, 'neutral', 'We spent the afternoon at the beach.', 'spent', 'spent', {
  lemma: 'spend', pos: 'verb', acc: ['pasamos', 'pasar'], inc: ['gastar'], defOk: ['pass', 'time', 'use', 'spend'], defBad: ['money', 'pay', 'cost'], hint: 'Pasamos la tarde en la playa.',
});
add(D, 'neutral', 'Do not waste your time on that.', 'waste', 'waste', {
  pos: 'verb', acc: ['desperdiciar', 'perder', 'malgastar'], inc: ['residuos', 'basura'], defOk: ['use', 'carelessly', 'unnecessarily', 'time'], defBad: ['garbage', 'trash', 'rubbish'], hint: 'No desperdicies tu tiempo en eso.',
});
add(D, 'neutral', 'Hurry, or we will miss the bus.', 'miss', 'miss', {
  pos: 'verb', acc: ['perder'], inc: ['extrañar'], defOk: ['fail', 'catch', 'bus', 'late', 'lose'], defBad: ['feel', 'absence', 'long for'], hint: 'Date prisa o perderemos el autobús.',
});
add(D, 'neutral', 'We have to catch the early train.', 'catch', 'catch', {
  pos: 'verb', acc: ['tomar', 'coger', 'alcanzar'], inc: [], defOk: ['board', 'take', 'train', 'reach'], defBad: ['throw', 'hold', 'capture'], hint: 'Tenemos que tomar el tren temprano.',
});
add(D, 'neutral', "I'm meeting a friend for coffee tomorrow.", 'meeting', 'meeting', {
  lemma: 'meet', pos: 'verb', acc: ['ver', 'encontrar', 'quedar', 'reunir'], inc: ['cumplir'], defOk: ['come together', 'see', 'join', 'encounter'], defBad: ['satisfy', 'requirements'], hint: 'Mañana me reúno con un amigo para tomar café.',
});
add(D, 'neutral', 'She is saving money for a new car.', 'saving', 'saving', {
  lemma: 'save', pos: 'verb', acc: ['ahorrar', 'ahorrando'], inc: ['salvar'], defOk: ['keep', 'reserve', 'money', 'future'], defBad: ['rescue', 'danger'], hint: 'Está ahorrando dinero para un coche nuevo.',
});
add(D, 'neutral', 'Remember to save the file before closing.', 'save', 'save', {
  pos: 'verb', acc: ['guardar'], inc: ['salvar', 'ahorrar'], defOk: ['store', 'record', 'keep', 'disk', 'file'], defBad: ['rescue', 'money'], hint: 'Recuerda guardar el archivo antes de cerrar.',
});
add(D, 'neutral', 'The doctor told him to take the medicine.', 'take', 'take', {
  pos: 'verb', acc: ['tomar'], inc: ['llevar'], defOk: ['consume', 'swallow', 'drug', 'medicine'], defBad: ['carry', 'bring'], hint: 'El médico le dijo que tomara la medicina.',
});
add(D, 'neutral', 'She took a photo of the sunset.', 'took', 'took', {
  lemma: 'take', pos: 'verb', acc: ['tomó', 'tomar', 'sacó', 'sacar'], inc: ['llevó'], defOk: ['photograph', 'picture', 'capture', 'take'], defBad: ['carry', 'bring'], hint: 'Ella tomó una foto del atardecer.',
});
add(D, 'neutral', 'We watched a movie after dinner.', 'watched', 'watched', {
  lemma: 'watch', pos: 'verb', acc: ['vimos', 'ver', 'miramos', 'mirar'], inc: ['reloj'], defOk: ['look', 'observe', 'film', 'movie', 'screen'], defBad: ['timepiece', 'wrist', 'duty'], hint: 'Vimos una película después de cenar.',
});
add(D, 'neutral', 'I booked a flight to Madrid.', 'booked', 'booked', {
  lemma: 'book', pos: 'verb', acc: ['reservé', 'reservar'], inc: ['libro'], defOk: ['reserve', 'arrange', 'ticket', 'flight'], defBad: ['written', 'pages', 'read'], hint: 'Reservé un vuelo a Madrid.',
});
add(D, 'neutral', 'He parked the car outside the hotel.', 'parked', 'parked', {
  lemma: 'park', pos: 'verb', acc: ['aparcó', 'estacionó', 'aparcar', 'estacionar'], inc: ['parque'], defOk: ['leave', 'vehicle', 'car', 'stop', 'space'], defBad: ['garden', 'green', 'children'], hint: 'Aparcó el coche fuera del hotel.',
});
add(D, 'neutral', 'Turn to the left at the corner.', 'left', 'left', {
  pos: 'noun', acc: ['izquierda'], inc: ['dejado'], defOk: ['side', 'direction', 'turn', 'left'], defBad: ['went away', 'departed'], hint: 'Gira a la izquierda en la esquina.',
});
add(D, 'neutral', 'That is the right answer.', 'right', 'right', {
  pos: 'adjective', acc: ['correcta', 'correcto', 'bien'], inc: ['derecha'], defOk: ['correct', 'true', 'proper', 'answer'], defBad: ['side', 'east', 'direction'], hint: 'Esa es la respuesta correcta.',
});
add(D, 'neutral', 'He gave her a present for her birthday.', 'present', 'present', {
  pos: 'noun', acc: ['regalo'], inc: ['presente', 'actual'], defOk: ['gift', 'give', 'object'], defBad: ['current', 'now', 'introduce'], hint: 'Le dio un regalo por su cumpleaños.',
});
add(D, 'neutral', 'She is a very kind person.', 'kind', 'kind', {
  pos: 'adjective', acc: ['amable', 'buena', 'bueno'], inc: ['tipo'], defOk: ['friendly', 'caring', 'gentle', 'nice'], defBad: ['type', 'sort', 'category'], hint: 'Es una persona muy amable.',
});
add(D, 'neutral', 'It was a mean comment.', 'mean', 'mean', {
  pos: 'adjective', acc: ['malo', 'cruel', 'grosero'], inc: ['significar', 'media'], defOk: ['unkind', 'cruel', 'nasty', 'rude'], defBad: ['signify', 'intend', 'average'], hint: 'Fue un comentario cruel.',
});
add(D, 'neutral', 'The weather is fine today.', 'fine', 'fine', {
  pos: 'adjective', acc: ['bueno', 'agradable', 'estupendo'], inc: ['multa'], defOk: ['pleasant', 'good', 'clear', 'sunny'], defBad: ['money', 'penalty', 'pay'], hint: 'Hoy hace buen tiempo.',
});
add(D, 'neutral', 'He got a fine for parking there.', 'fine', 'fine', {
  pos: 'noun', acc: ['multa'], inc: ['bueno'], defOk: ['penalty', 'money', 'pay', 'ticket'], defBad: ['pleasant', 'good', 'acceptable'], hint: 'Le pusieron una multa por aparcar allí.',
});

const P = 'polysemy-unseen';
add(P, 'neutral', 'These shoes match your dress.', 'match', 'match', {
  pos: 'verb', acc: ['combinar', 'hacer juego', 'igualar'], inc: ['partido'], defOk: ['similar', 'suitable', 'correspond', 'harmonize', 'equal'], defBad: ['game', 'sport', 'competition'], hint: 'Estos zapatos combinan con tu vestido.',
});
add(P, 'neutral', 'The match starts at three.', 'match', 'match', {
  pos: 'noun', acc: ['partido'], inc: ['combinar'], defOk: ['game', 'sport', 'competition', 'team'], defBad: ['equal', 'similar', 'harmonize'], hint: 'El partido empieza a las tres.',
});
add(P, 'neutral', 'Spring is my favourite season.', 'Spring', 'Spring', {
  pos: 'noun', acc: ['primavera'], inc: ['resorte', 'manantial'], defOk: ['season', 'year', 'summer', 'winter'], defBad: ['coil', 'metal', 'jump'], hint: 'La primavera es mi estación favorita.',
});
add(P, 'neutral', 'The spring in the toy broke.', 'spring', 'spring', {
  pos: 'noun', acc: ['resorte', 'muelle'], inc: ['primavera'], defOk: ['coil', 'metal', 'elastic', 'jump', 'bounce'], defBad: ['season', 'summer', 'winter'], hint: 'El resorte del juguete se rompió.',
});
add(P, 'neutral', 'We drank water from a mountain spring.', 'spring', 'spring', {
  pos: 'noun', acc: ['manantial'], inc: ['primavera', 'resorte'], defOk: ['water', 'source', 'natural', 'ground'], defBad: ['season', 'coil', 'metal'], hint: 'Bebimos agua de un manantial de montaña.',
});
add(P, 'neutral', 'The price was fair.', 'fair', 'fair', {
  pos: 'adjective', acc: ['justo', 'razonable'], inc: ['feria'], defOk: ['reasonable', 'just', 'equitable', 'price'], defBad: ['carnival', 'exhibition', 'market'], hint: 'El precio era justo.',
});
add(P, 'neutral', 'We visited the county fair.', 'fair', 'fair', {
  pos: 'noun', acc: ['feria'], inc: ['justo'], defOk: ['exhibition', 'carnival', 'market', 'event', 'show'], defBad: ['reasonable', 'just', 'equity'], hint: 'Visitamos la feria del condado.',
});
add(P, 'neutral', 'I need to charge my phone.', 'charge', 'charge', {
  pos: 'verb', acc: ['cargar'], inc: ['cobrar', 'acusar'], defOk: ['power', 'electricity', 'battery', 'energy'], defBad: ['money', 'price', 'accuse', 'crime'], hint: 'Necesito cargar mi teléfono.',
});
add(P, 'neutral', 'They will charge a fee for delivery.', 'charge', 'charge', {
  pos: 'verb', acc: ['cobrar'], inc: ['cargar'], defOk: ['money', 'price', 'fee', 'payment', 'amount'], defBad: ['battery', 'electricity', 'accuse'], hint: 'Cobrarán una tarifa por la entrega.',
});
add(P, 'neutral', 'The police decided to charge him.', 'charge', 'charge', {
  pos: 'verb', acc: ['acusar', 'imputar'], inc: ['cobrar'], defOk: ['accuse', 'crime', 'court', 'police', 'law'], defBad: ['money', 'battery', 'price'], hint: 'La policía decidió acusarlo.',
});
add(P, 'neutral', 'She pointed at the sign.', 'pointed', 'pointed', {
  lemma: 'point', pos: 'verb', acc: ['señaló', 'señalar', 'apuntó'], inc: ['punto'], defOk: ['finger', 'show', 'direct', 'aim', 'indicate'], defBad: ['idea', 'score', 'place', 'dot'], hint: 'Señaló el letrero.',
});
add(P, 'neutral', 'That is a good point.', 'point', 'point', {
  pos: 'noun', acc: ['punto', 'idea', 'argumento'], inc: ['señalar'], defOk: ['idea', 'argument', 'purpose', 'meaning', 'detail'], defBad: ['finger', 'direct', 'aim'], hint: 'Ese es un buen argumento.',
});
add(P, 'neutral', 'The train arrives at noon.', 'train', 'train', {
  pos: 'noun', acc: ['tren'], inc: ['entrenar'], defOk: ['railway', 'rail', 'engine', 'transport', 'station'], defBad: ['teach', 'practice', 'exercise'], hint: 'El tren llega al mediodía.',
});
add(P, 'neutral', 'Athletes train every day.', 'train', 'train', {
  pos: 'verb', acc: ['entrenan', 'entrenar'], inc: ['tren'], defOk: ['teach', 'practice', 'exercise', 'coach', 'prepare'], defBad: ['railway', 'engine', 'station'], hint: 'Los atletas entrenan todos los días.',
});
add(P, 'neutral', 'A bat flew out of the cave.', 'bat', 'bat', {
  pos: 'noun', acc: ['murciélago'], inc: ['bate'], defOk: ['animal', 'fly', 'night', 'wing', 'mammal'], defBad: ['baseball', 'wood', 'hit', 'sport'], hint: 'Un murciélago salió volando de la cueva.',
});
add(P, 'neutral', 'He swung the bat and hit the ball.', 'bat', 'bat', {
  pos: 'noun', acc: ['bate'], inc: ['murciélago'], defOk: ['baseball', 'wood', 'hit', 'club', 'sport'], defBad: ['animal', 'fly', 'mammal', 'wings'], hint: 'Blandió el bate y golpeó la pelota.',
});
add(P, 'neutral', 'The dog began to bark loudly.', 'bark', 'bark', {
  pos: 'verb', acc: ['ladrar'], inc: ['corteza'], defOk: ['dog', 'sound', 'shout', 'sharp'], defBad: ['tree', 'wood', 'outer', 'skin'], hint: 'El perro empezó a ladrar fuerte.',
});
add(P, 'neutral', 'The bark of the tree was rough.', 'bark', 'bark', {
  pos: 'noun', acc: ['corteza'], inc: ['ladrar'], defOk: ['tree', 'wood', 'outer', 'covering', 'skin'], defBad: ['dog', 'sound', 'shout'], hint: 'La corteza del árbol era áspera.',
});
add(P, 'neutral', 'She painted her nails red.', 'nails', 'nails', {
  lemma: 'nail', pos: 'noun', acc: ['uñas'], inc: ['clavos'], defOk: ['finger', 'hand', 'body', 'keratin'], defBad: ['metal', 'wood', 'hammer', 'tool'], hint: 'Se pintó las uñas de rojo.',
});
add(P, 'neutral', 'He hammered a nail into the wall.', 'nail', 'nail', {
  pos: 'noun', acc: ['clavo'], inc: ['uña'], defOk: ['metal', 'wood', 'hammer', 'tool', 'fasten'], defBad: ['finger', 'hand', 'body'], hint: 'Clavó un clavo en la pared.',
});
add(P, 'neutral', 'The wooden board was wet.', 'board', 'board', {
  pos: 'noun', acc: ['tabla', 'tablero'], inc: ['junta', 'consejo'], defOk: ['wood', 'flat', 'piece', 'plank', 'surface'], defBad: ['committee', 'group', 'directors'], hint: 'La tabla de madera estaba mojada.',
});
add(P, 'neutral', 'The board approved the budget.', 'board', 'board', {
  pos: 'noun', acc: ['junta', 'consejo'], inc: ['tabla'], defOk: ['committee', 'group', 'directors', 'manage', 'company'], defBad: ['wood', 'plank', 'surface'], hint: 'La junta aprobó el presupuesto.',
});
add(P, 'neutral', 'She waved from the platform.', 'waved', 'waved', {
  lemma: 'wave', pos: 'verb', acc: ['saludó', 'despidió', 'saludar'], inc: ['ola'], defOk: ['hand', 'move', 'greet', 'gesture', 'goodbye'], defBad: ['ocean', 'water', 'sea', 'beach'], hint: 'Saludó desde el andén.',
});
add(P, 'neutral', 'A huge wave hit the shore.', 'wave', 'wave', {
  pos: 'noun', acc: ['ola'], inc: ['saludar'], defOk: ['ocean', 'water', 'sea', 'beach', 'movement'], defBad: ['hand', 'greet', 'gesture'], hint: 'Una ola enorme golpeó la orilla.',
});
add(P, 'neutral', 'The room was painted light blue.', 'light', 'light', {
  pos: 'adjective', acc: ['claro', 'clara'], inc: ['oscuro', 'pesado'], defOk: ['pale', 'bright', 'color', 'shade'], defBad: ['weight', 'heavy', 'lamp'], hint: 'La habitación estaba pintada de azul claro.',
});

const I = 'idioms-phrasal';
add(I, 'informal', 'The quiz was a piece of cake.', 'piece of cake', 'piece of cake', {
  exprType: 'idiom', acc: ['pan comido', 'muy fácil'], inc: ['pastel', 'tarta'], defOk: ['easy', 'simple', 'very easy', 'something'], defBad: ['cake', 'dessert', 'bake'], hint: 'El examen era pan comido.',
});
add(I, 'informal', 'He told a joke to break the ice.', 'break the ice', 'break the ice', {
  exprType: 'idiom', acc: ['romper el hielo', 'entablar conversación'], inc: ['hielo roto'], defOk: ['conversation', 'strangers', 'start', 'social', 'relax'], defBad: ['freeze', 'frozen', 'water', 'ice cube'], hint: 'Contó un chiste para romper el hielo.',
});
add(I, 'informal', "I'm really tired; time to hit the sack.", 'hit the sack', 'hit the sack', {
  exprType: 'idiom', acc: ['irse a dormir', 'ir a la cama'], inc: ['saco'], defOk: ['sleep', 'bed', 'go to bed', 'rest'], defBad: ['bag', 'sack', 'hit', 'strike'], hint: 'Estoy muy cansado; hora de irse a la cama.',
});
add(I, 'informal', "Don't spill the beans about the surprise.", 'spill the beans', 'spill the beans', {
  exprType: 'idiom', acc: ['revelar el secreto', 'revelar un secreto', 'contar el secreto'], inc: ['frijoles', 'habas'], defOk: ['reveal', 'secret', 'tell', 'information', 'disclose'], defBad: ['beans', 'food', 'spill', 'liquid'], hint: 'No reveles el secreto de la sorpresa.',
});
add(I, 'informal', 'She only calls once in a blue moon.', 'once in a blue moon', 'once in a blue moon', {
  exprType: 'idiom', acc: ['muy rara vez', 'de vez en cuando', 'casi nunca'], inc: ['luna azul'], defOk: ['rarely', 'seldom', 'rare', 'almost never'], defBad: ['moon', 'blue', 'sky', 'night'], hint: 'Solo llama muy de vez en cuando.',
});
add(I, 'informal', "I'm feeling under the weather today.", 'under the weather', 'under the weather', {
  exprType: 'idiom', acc: ['mal', 'pachucho', 'indispuesto', 'enfermo'], inc: ['clima'], defOk: ['ill', 'sick', 'unwell', 'slightly ill'], defBad: ['weather', 'rain', 'cloud', 'forecast'], hint: 'Hoy me siento un poco mal.',
});
add(I, 'informal', 'That watch cost an arm and a leg.', 'cost an arm and a leg', 'cost an arm and a leg', {
  exprType: 'idiom', acc: ['costar un ojo de la cara', 'muy caro', 'costar caro'], inc: ['brazo'], defOk: ['expensive', 'cost', 'very expensive', 'price'], defBad: ['arm', 'leg', 'body', 'limb'], hint: 'Ese reloj costó un ojo de la cara.',
});
add(I, 'neutral', 'They work two jobs to make ends meet.', 'make ends meet', 'make ends meet', {
  exprType: 'idiom', acc: ['llegar a fin de mes', 'salir adelante'], inc: ['extremos'], defOk: ['money', 'financially', 'budget', 'get by', 'income'], defBad: ['end', 'meet', 'join', 'final'], hint: 'Trabajan en dos empleos para llegar a fin de mes.',
});
add(I, 'neutral', 'Take it easy after the operation.', 'take it easy', 'Take it easy', {
  token: 'take it easy', exprType: 'idiom', acc: ['tomárselo con calma', 'descansar', 'relajarse'], inc: ['fácil'], defOk: ['relax', 'rest', 'calm', 'slow', 'not exert'], defBad: ['easy', 'simple', 'difficulty'], hint: 'Tómatelo con calma después de la operación.',
});
add(I, 'neutral', 'Look up the word in a dictionary.', 'look up', 'Look up', {
  token: 'look up', exprType: 'phrasal', acc: ['buscar', 'consultar'], inc: ['mirar hacia arriba'], defOk: ['search', 'information', 'dictionary', 'check', 'find'], defBad: ['upward', 'ceiling', 'sky', 'raise eyes'], hint: 'Busca la palabra en el diccionario.',
});
add(I, 'neutral', "He didn't give up despite the failure.", 'give up', 'give up', {
  exprType: 'phrasal', acc: ['rendirse', 'abandonar', 'darse por vencido'], inc: ['dar'], defOk: ['surrender', 'stop trying', 'quit', 'abandon'], defBad: ['give', 'upward', 'hand'], hint: 'No se rindió a pesar del fracaso.',
});
add(I, 'neutral', 'They put off the meeting until Friday.', 'put off', 'put off', {
  exprType: 'phrasal', acc: ['aplazar', 'posponer', 'retrasar'], inc: ['quitar'], defOk: ['delay', 'postpone', 'later', 'defer'], defBad: ['remove', 'take off', 'place'], hint: 'Aplazaron la reunión hasta el viernes.',
});
add(I, 'neutral', 'Please carry on with your story.', 'carry on', 'carry on', {
  exprType: 'phrasal', acc: ['continuar', 'seguir'], inc: ['llevar'], defOk: ['continue', 'proceed', 'keep going'], defBad: ['carry', 'lift', 'transport'], hint: 'Por favor, continúa con tu historia.',
});
add(I, 'neutral', 'Did you find out who called?', 'find out', 'find out', {
  exprType: 'phrasal', acc: ['averiguar', 'descubrir', 'enterarse'], inc: ['encontrar fuera'], defOk: ['discover', 'learn', 'information', 'determine'], defBad: ['outside', 'locate', 'exit'], hint: '¿Averiguaste quién llamó?',
});
add(I, 'neutral', "I'll come back in an hour.", 'come back', 'come back', {
  exprType: 'phrasal', acc: ['volver', 'regresar'], inc: ['venir detrás'], defOk: ['return', 'come again', 'go back'], defBad: ['arrive', 'forward', 'behind'], hint: 'Volveré en una hora.',
});
add(I, 'neutral', 'It took months to get over the illness.', 'get over', 'get over', {
  exprType: 'phrasal', acc: ['recuperarse', 'superar'], inc: ['pasar por encima'], defOk: ['recover', 'illness', 'overcome', 'feel better'], defBad: ['over', 'above', 'jump', 'cross'], hint: 'Tardó meses en recuperarse de la enfermedad.',
});
add(I, 'neutral', 'The police will look into the complaint.', 'look into', 'look into', {
  exprType: 'phrasal', acc: ['investigar', 'indagar'], inc: ['mirar dentro'], defOk: ['investigate', 'examine', 'research', 'inquiry'], defBad: ['inside', 'into', 'look', 'see'], hint: 'La policía investigará la denuncia.',
});
add(I, 'neutral', 'We run out of coffee every week.', 'run out', 'run out', {
  exprType: 'phrasal', acc: ['quedarse sin', 'acabarse', 'agotarse'], inc: ['correr'], defOk: ['use up', 'exhaust', 'no more', 'supply', 'finished'], defBad: ['run', 'jog', 'move quickly', 'feet'], hint: 'Nos quedamos sin café todas las semanas.',
});
add(I, 'neutral', 'Please turn off the lights.', 'turn off', 'turn off', {
  exprType: 'phrasal', acc: ['apagar'], inc: ['desagradar'], defOk: ['switch off', 'device', 'light', 'power', 'stop'], defBad: ['disgust', 'repel', 'road', 'leave'], hint: 'Por favor, apaga las luces.',
});
add(I, 'neutral', 'She turned on the radio.', 'turned on', 'turned on', {
  token: 'turn on', exprType: 'phrasal', acc: ['encendió', 'encender'], inc: ['desagradar'], defOk: ['switch on', 'device', 'power', 'start', 'radio'], defBad: ['disgust', 'repel', 'attack'], hint: 'Ella encendió la radio.',
});

const C = 'informal-contractions';
add(C, 'informal', "We're gonna watch a movie.", 'gonna', 'gonna', {
  acc: ['ir a', 'vamos a', 'va a'], inc: [], defOk: ['going to', 'future', 'informal', 'intention'], defBad: ['movie', 'watch'], hint: 'Vamos a ver una película.',
});
add(C, 'informal', 'I wanna go home.', 'wanna', 'wanna', {
  acc: ['quiero', 'querer'], inc: [], defOk: ['want to', 'wish', 'desire', 'informal'], defBad: ['go', 'home'], hint: 'Quiero ir a casa.',
});
add(C, 'informal', 'We gotta leave now.', 'gotta', 'gotta', {
  acc: ['tener que', 'tenemos que', 'debemos'], inc: [], defOk: ['have to', 'got to', 'must', 'obligation'], defBad: ['leave', 'go'], hint: 'Tenemos que irnos ya.',
});
add(C, 'informal', "He's kinda tired.", 'kinda', 'kinda', {
  acc: ['algo', 'un poco', 'bastante'], inc: ['tipo'], defOk: ['kind of', 'somewhat', 'rather', 'informal'], defBad: ['kind', 'type', 'sort'], hint: 'Está un poco cansado.',
});
add(C, 'informal', 'I sorta liked the film.', 'sorta', 'sorta', {
  acc: ['algo', 'un poco'], inc: ['tipo'], defOk: ['sort of', 'somewhat', 'kind of', 'informal'], defBad: ['sort', 'type', 'kind'], hint: 'Me gustó un poco la película.',
});
add(C, 'informal', "We're outta time.", 'outta', 'outta', {
  acc: ['sin', 'fuera de'], inc: ['dentro'], defOk: ['out of', 'no', 'informal', 'from'], defBad: ['inside', 'into'], hint: 'Nos quedamos sin tiempo.',
});
add(C, 'informal', "C'mon, we'll be late.", "C'mon", "C'mon", {
  acc: ['vamos', 'venga', 'date prisa'], inc: ['venir'], defOk: ['come on', 'hurry', 'persuade', 'informal'], defBad: ['come', 'arrive'], hint: 'Vamos, llegaremos tarde.',
});
add(C, 'informal', 'I dunno where he went.', 'dunno', 'dunno', {
  acc: ['no sé', 'no lo sé'], inc: ['saber'], defOk: ['do not know', 'don\'t know', 'uncertain', 'informal'], defBad: ['know', 'go'], hint: 'No sé adónde fue.',
});
add(C, 'informal', "That ain't fair.", "ain't", "ain't", {
  acc: ['no es', 'no'], inc: ['es'], defOk: ['is not', 'am not', 'are not', 'negation', 'informal'], defBad: ['fair', 'yes'], hint: 'Eso no es justo.',
});
add(C, 'informal', "Y'all are welcome.", "Y'all", "Y'all", {
  acc: ['vosotros', 'ustedes', 'todos'], inc: [], defOk: ['you all', 'plural', 'southern', 'informal'], defBad: ['singular', 'one'], hint: 'Todos sois bienvenidos.',
});
add(C, 'informal', 'Lemme see that.', 'Lemme', 'Lemme', {
  token: 'lemme', acc: ['déjame', 'permíteme'], inc: ['dame'], defOk: ['let me', 'allow', 'informal'], defBad: ['give', 'leave'], hint: 'Déjame ver eso.',
});
add(C, 'informal', 'Gimme the ball.', 'Gimme', 'Gimme', {
  token: 'gimme', acc: ['dame', 'déjame'], inc: ['dar'], defOk: ['give me', 'hand', 'informal'], defBad: ['take', 'throw'], hint: 'Dame la pelota.',
});
add(C, 'informal', 'I coulda told you.', 'coulda', 'coulda', {
  acc: ['podría haber', 'podría'], inc: ['podía'], defOk: ['could have', 'past', 'conditional', 'informal'], defBad: ['could', 'present'], hint: 'Podría habértelo dicho.',
});
add(C, 'informal', 'You shoulda called me.', 'shoulda', 'shoulda', {
  acc: ['deberías haber', 'debías'], inc: ['deber'], defOk: ['should have', 'past', 'regret', 'informal'], defBad: ['should', 'future'], hint: 'Deberías haberme llamado.',
});
add(C, 'informal', 'I woulda helped you.', 'woulda', 'woulda', {
  acc: ['habría', 'habría ayudado'], inc: ['ayudaría'], defOk: ['would have', 'conditional', 'past', 'informal'], defBad: ['would', 'present'], hint: 'Te habría ayudado.',
});
add(C, 'informal', "Don't touch the stove.", "Don't", "Don't", {
  token: "don't", lemma: 'do', acc: ['no'], inc: ['sí'], defOk: ['do not', 'negative', 'imperative', 'negation'], defBad: ['affirmative', 'yes'], hint: 'No toques la estufa.',
});
add(C, 'informal', "I can't hear you.", "can't", "can't", {
  token: "can't", acc: ['no puedo', 'no'], inc: ['puedo'], defOk: ['cannot', 'can not', 'unable', 'negative'], defBad: ['able', 'affirmative'], hint: 'No puedo oírte.',
});
add(C, 'informal', "He won't answer the phone.", "won't", "won't", {
  token: "won't", acc: ['no', 'no va a', 'no quiere'], inc: [], defOk: ['will not', 'refuse', 'negative', 'future'], defBad: ['want', 'past'], hint: 'No responderá al teléfono.',
});
add(C, 'informal', "Let's go now.", "Let's", "Let's", {
  token: "let's", acc: ['vamos', 'vayamos'], inc: ['dejar'], defOk: ['let us', 'suggestion', 'imperative', 'us'], defBad: ['leave', 'allow'], hint: 'Vámonos ya.',
});
add(C, 'informal', "Tell 'em the truth.", "'em", "'em", {
  lemma: 'them', acc: ['les', 'ellos'], inc: [], defOk: ['them', 'plural', 'informal'], defBad: ['him', 'her'], hint: 'Diles la verdad.',
});

const X = 'conflicting-signals';
add(X, 'neutral', 'She wore a ring while making a phone call.', 'ring', 'ring', {
  pos: 'noun', acc: ['anillo', 'sortija'], inc: ['llamada', 'sonar'], defOk: ['band', 'finger', 'circular', 'ring'], defBad: ['phone call', 'telephone'], hint: 'Llevaba un anillo mientras hacía una llamada.',
});
add(X, 'neutral', 'The bank manager walked along the river.', 'bank', 'bank', {
  pos: 'noun', acc: ['banco', 'banca'], inc: ['orilla', 'ribera'], defOk: ['financial', 'institution', 'money', 'bank'], defBad: ['river', 'shore', 'land'], hint: 'El gerente del banco caminó junto al río.',
});
add(X, 'neutral', 'He runs a company that makes running shoes.', 'runs', 'runs', {
  lemma: 'run', pos: 'verb', acc: ['dirige', 'dirigir', 'gestiona', 'administra'], inc: ['corre', 'correr'], defOk: ['manage', 'control', 'charge', 'business', 'company'], defBad: ['move quickly', 'feet', 'run'], hint: 'Dirige una empresa que fabrica zapatillas para correr.',
});
add(X, 'neutral', 'The light in this room is too bright.', 'light', 'light', {
  pos: 'noun', acc: ['luz', 'iluminación'], inc: ['ligero', 'peso'], defOk: ['illumination', 'brightness', 'shine', 'lamp', 'light'], defBad: ['weight', 'heavy', 'lightweight'], hint: 'La luz de esta habitación es demasiado brillante.',
});
add(X, 'neutral', 'This suitcase is surprisingly light.', 'light', 'light', {
  pos: 'adjective', acc: ['ligero', 'ligera', 'peso ligero'], inc: ['luz'], defOk: ['weight', 'lightweight', 'not heavy', 'carry'], defBad: ['light', 'bright', 'lamp', 'illumination'], hint: 'Esta maleta es sorprendentemente ligera.',
});
add(X, 'neutral', 'He turned off the TV because the show turned him off.', 'turned off', 'turned off', {
  token: 'turn off', lemma: 'turn off', pos: 'verb', acc: ['apagó', 'apagar'], inc: ['desagradar', 'repeler'], defOk: ['switch off', 'device', 'television', 'power'], defBad: ['disgust', 'repel', 'attitude'], hint: 'Apagó la televisión porque el programa le desagradó.',
});
add(X, 'neutral', 'I saw a saw in the workshop.', 'saw', 'saw', {
  pos: 'verb', acc: ['vi', 'ver'], inc: ['sierra'], defOk: ['see', 'eyes', 'perceive', 'look'], defBad: ['tool', 'blade', 'cut', 'workshop'], hint: 'Vi una sierra en el taller.',
});
add(X, 'neutral', 'She thought it was a strange thought.', 'thought', 'thought', {
  pos: 'verb', acc: ['pensó', 'pensar', 'creyó'], inc: ['idea', 'pensamiento'], defOk: ['think', 'consider', 'believe', 'opinion'], defBad: ['idea', 'concept', 'mental'], hint: 'Pensó que era una idea extraña.',
});
add(X, 'neutral', 'The company is running out of money.', 'run out', 'running out', {
  lemma: 'run out', exprType: 'phrasal', pos: 'verb', acc: ['quedarse sin', 'acabarse', 'agotarse'], inc: ['correr', 'funcionar'], defOk: ['use up', 'exhaust', 'no more', 'money', 'supply'], defBad: ['move quickly', 'feet', 'operate'], hint: 'La empresa se está quedando sin dinero.',
});
add(X, 'neutral', 'He was running when his phone started to ring.', 'running', 'running', {
  lemma: 'run', pos: 'verb', acc: ['corriendo', 'correr'], inc: ['funcionando', 'sonando'], defOk: ['move quickly', 'feet', 'run', 'legs'], defBad: ['operate', 'machine', 'function', 'phone'], hint: 'Estaba corriendo cuando su teléfono empezó a sonar.',
});

const R = 'repeated-lemma';
add(R, 'neutral', 'She runs every morning and her brother runs every evening.', 'runs', 'runs', {
  lemma: 'run', pos: 'verb', acc: ['corre', 'correr'], inc: ['dirige'], defOk: ['move quickly', 'feet', 'jog', 'run'], defBad: ['manage', 'company', 'control'], hint: 'Ella corre todas las mañanas y su hermano corre todas las tardes.',
});
add(R, 'neutral', 'Please close the door; I will close the window too.', 'close', 'close', {
  pos: 'verb', acc: ['cierra', 'cerrar'], inc: ['cerca'], defOk: ['shut', 'close', 'block', 'opening'], defBad: ['near', 'distance'], hint: 'Por favor, cierra la puerta; yo cerraré la ventana también.',
});
add(R, 'neutral', 'Can you hand me the hand towel?', 'hand', 'hand', {
  pos: 'verb', acc: ['pasar', 'alcanzar', 'dar'], inc: ['mano'], defOk: ['give', 'pass', 'transfer', 'reach'], defBad: ['body', 'finger', 'arm'], hint: '¿Puedes pasarme la toalla de mano?',
});
add(R, 'neutral', 'He saw the sawdust on the floor.', 'saw', 'saw', {
  pos: 'verb', acc: ['vi', 'vio', 'ver'], inc: ['sierra'], defOk: ['see', 'eyes', 'perceive', 'look'], defBad: ['tool', 'blade', 'cut', 'wood'], hint: 'Vio el aserrín en el suelo.',
});
add(R, 'neutral', 'She made a cake and then made tea.', 'made', 'made', {
  lemma: 'make', pos: 'verb', acc: ['hizo', 'preparó', 'hacer'], inc: ['forzó'], defOk: ['create', 'prepare', 'produce', 'cook'], defBad: ['force', 'cause', 'arrive'], hint: 'Hizo un pastel y luego preparó té.',
});
add(R, 'neutral', 'The book on the table is a good book.', 'book', 'book', {
  pos: 'noun', acc: ['libro'], inc: ['reservar'], defOk: ['written', 'pages', 'read', 'volume'], defBad: ['reserve', 'ticket', 'arrange'], hint: 'El libro sobre la mesa es un buen libro.',
});
add(R, 'neutral', 'I love the smell of coffee; coffee wakes me up.', 'coffee', 'coffee', {
  pos: 'noun', acc: ['café'], inc: [], defOk: ['drink', 'beans', 'hot', 'brown'], defBad: [], hint: 'Me encanta el olor del café; el café me despierta.',
});
add(R, 'neutral', 'She left early and left her keys on the table.', 'left', 'left', {
  pos: 'verb', acc: ['se fue', 'salió', 'marchó'], inc: ['dejó'], defOk: ['depart', 'go away', 'leave', 'early'], defBad: ['remain', 'put', 'keys'], hint: 'Se fue temprano y dejó sus llaves sobre la mesa.',
});
add(R, 'neutral', 'He watches birds; the watches in the shop are expensive.', 'watches', 'watches', {
  lemma: 'watch', pos: 'verb', acc: ['observa', 'mira'], inc: ['relojes'], defOk: ['observe', 'look', 'birds', 'see'], defBad: ['timepiece', 'wrist', 'shop'], hint: 'Observa pájaros; los relojes de la tienda son caros.',
});
add(R, 'neutral', 'The right answer is on the right side of the page.', 'right', 'right', {
  pos: 'adjective', acc: ['correcta', 'correcto'], inc: ['derecha'], defOk: ['correct', 'true', 'proper', 'answer'], defBad: ['side', 'direction', 'page'], hint: 'La respuesta correcta está en el lado derecho de la página.',
});

const G = 'register-variation';
add(G, 'formal', 'The committee will convene at noon to review the proposal.', 'convene', 'convene', {
  pos: 'verb', acc: ['reunirse', 'convocar', 'reunir'], inc: ['cancelar'], defOk: ['meet', 'gather', 'assemble', 'meeting'], defBad: ['end', 'cancel', 'separate'], hint: 'El comité se reunirá al mediodía para revisar la propuesta.',
});
add(G, 'formal', 'We regret to inform you that your application was declined.', 'declined', 'declined', {
  lemma: 'decline', pos: 'verb', acc: ['rechazada', 'denegada', 'rechazó'], inc: ['aceptada'], defOk: ['refuse', 'reject', 'say no', 'not accept'], defBad: ['accept', 'approve', 'agree'], hint: 'Lamentamos informarle de que su solicitud fue rechazada.',
});
add(G, 'formal', 'The findings were corroborated by two independent studies.', 'corroborated', 'corroborated', {
  lemma: 'corroborate', pos: 'verb', acc: ['corroborados', 'confirmados', 'respaldados'], inc: ['contradichos'], defOk: ['confirm', 'support', 'verify', 'evidence'], defBad: ['deny', 'contradict', 'refute'], hint: 'Los hallazgos fueron corroborados por dos estudios independientes.',
});
add(G, 'formal', 'The hypothesis was refuted by the experiment.', 'refuted', 'refuted', {
  lemma: 'refute', pos: 'verb', acc: ['refutada', 'desmentida'], inc: ['confirmada'], defOk: ['disprove', 'deny', 'show false', 'contradict'], defBad: ['prove', 'confirm', 'support'], hint: 'La hipótesis fue refutada por el experimento.',
});
add(G, 'formal', 'The mayor announced a new housing plan.', 'housing', 'housing', {
  pos: 'noun', acc: ['vivienda', 'casas'], inc: [], defOk: ['homes', 'houses', 'accommodation', 'building', 'residence'], defBad: ['mayor', 'plan', 'announce'], hint: 'El alcalde anunció un nuevo plan de vivienda.',
});
add(G, 'formal', 'The old lighthouse stood at the edge of the cliff.', 'lighthouse', 'lighthouse', {
  pos: 'noun', acc: ['faro'], inc: ['luz'], defOk: ['tower', 'light', 'beacon', 'coast', 'warning'], defBad: ['house', 'home', 'cabin'], hint: 'El viejo faro se alzaba al borde del acantilado.',
});
add(G, 'formal', 'The ship vanished into the thick fog.', 'vanished', 'vanished', {
  lemma: 'vanish', pos: 'verb', acc: ['desapareció', 'se esfumó'], inc: ['apareció'], defOk: ['disappear', 'sight', 'gone', 'fog'], defBad: ['appear', 'arrive', 'float'], hint: 'El barco desapareció en la densa niebla.',
});
add(G, 'formal', 'Both parties signed the contract.', 'parties', 'parties', {
  lemma: 'party', pos: 'noun', acc: ['partes', 'firmantes'], inc: ['fiestas'], defOk: ['person', 'group', 'side', 'contract', 'legal'], defBad: ['celebration', 'music', 'dance'], hint: 'Ambas partes firmaron el contrato.',
});
add(G, 'formal', 'The doctor prescribed a course of antibiotics.', 'prescribed', 'prescribed', {
  lemma: 'prescribe', pos: 'verb', acc: ['recetó', 'prescribió'], inc: ['describió'], defOk: ['medicine', 'drug', 'doctor', 'order', 'treat'], defBad: ['write', 'describe', 'inscribe'], hint: 'El médico recetó un ciclo de antibióticos.',
});
add(G, 'formal', 'The striker scored twice before half-time.', 'striker', 'striker', {
  pos: 'noun', acc: ['delantero', 'atacante'], inc: ['huelga'], defOk: ['player', 'forward', 'attack', 'football', 'goal'], defBad: ['strike', 'worker', 'protest'], hint: 'El delantero marcó dos goles antes del descanso.',
});

const byType = {};
for (const c of cases) {
  const rec = (byType[c.type] ??= { total: 0, dev: 0, eval: 0 });
  rec.total += 1;
  rec[c.split] += 1;
}
const report = {
  _meta: {
    id: 'kivara-independent-r3',
    version: 1,
    generatedBy: 'scripts/build-r3-independent-corpus.mjs',
    description: 'Second independent synthetic evaluation set (everyday dialogue, informal English, idioms/phrasal, polysemy outside current domains, conflicting signals, repeated lemmas, register variation).',
    provenance: 'synthetic-constructed-r3 (no real film/series dialogue; not attributed to any work)',
    license: 'CC0-1.0',
    reviewStatus: 'same-agent-annotated (author is also the resolver implementer); independent human linguistic review pending',
    total: cases.length,
    dev: cases.filter((c) => c.split === 'dev').length,
    eval: cases.filter((c) => c.split === 'eval').length,
    splitRule: 'hash(id) mod 5 === 0 -> eval (reserved; do not tune rules on it)',
    byType,
    nativeHints: 'All rows carry an author-written Spanish sentence line used as nativeHint in aligned-subtitle mode; they are synthetic annotations, not platform subtitles.',
  },
  cases,
};
writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log('wrote', OUT, 'cases=', cases.length, 'dev=', report._meta.dev, 'eval=', report._meta.eval);
console.log(JSON.stringify(byType, null, 2));
