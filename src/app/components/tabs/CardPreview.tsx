import React from 'react';
import { Volume2, Info, Eye, AlertTriangle, FilmSlate } from '../../../ui/icons';
import { t } from '../../../shared/i18n';
import { formatRankBand } from '../../../shared/frequency';
import type { AnkiMapping, FieldSource } from '../../../shared/types';
import type { PreviewData } from '../../../shared/preview-data';
import { detectFieldSource } from '../../../shared/anki-field-detect';
import { MODEL_TEMPLATES } from '../../../shared/anki-model';
import { extensionAssetUrl } from '../../../ui/asset-url';
import { findClozeSpans } from '../../../shared/cloze';
import cinemaScene from '../../../assets/player-scene-cinema.png';

/**
 * Anki card preview.
 *
 * Every field of the note type is rendered with the value its mapped source
 * would produce (the same mapping the Cards tab edits), plus the layout of the
 * note type. KivaraLingo — the model Kivara installs — is drawn here; any other
 * model uses its real Anki template (`{{Field}}`, `{{FrontSide}}`,
 * `{{cloze:Field}}`). A field on `manual` or without data renders empty, the
 * same as the note would.
 */

/** What a note field carries, for drawing purposes. */
export type FieldValue =
  | { kind: 'text'; text: string }
  | { kind: 'cloze' }
  | { kind: 'image' }
  | { kind: 'audio'; what: 'sentence' | 'word' }
  | { kind: 'empty' };

/** The preview payload plus the optional enrichment fields the card can use. */
export interface CardPreviewData extends PreviewData {
  source?: string;
  examples?: string[];
  synonyms?: string[];
  antonyms?: string[];
  collocations?: string[];
  etymology?: string;
  imageUrl?: string;
  /** Subtitle rank from the bundled frequency list (F5), when it has one. */
  frequencyRank?: number;
  /** AI association for the word — NOT its definition (`monolingual`). */
  mnemonic?: string;
  ai?: {
    synonyms?: string[];
    collocations?: string[];
    nuance?: string;
    register?: string;
  };
}

const EMPTY: FieldValue = { kind: 'empty' };
const text = (s?: string | null): FieldValue => (s && s.trim() ? { kind: 'text', text: s } : EMPTY);
const list = (xs?: string[]): FieldValue => text(xs?.length ? xs.join(' · ') : '');

/** The value a source would put in the card. */
function fieldValue(
  src: FieldSource,
  card: CardPreviewData,
  aiOn: boolean,
  /** False when the collection has no word-audio signal (no human recording,
   *  no TTS): the preview must not promise a clip the card will not carry. */
  wordAudio: boolean,
): FieldValue {
  switch (src) {
    case 'selection': return text(card.word);
    case 'cue': return text(card.targetSentence);
    // The preview has no neighbouring cues, so it shows the same value the
    // mapper produces when a save carried no `contextLines`: the line alone.
    case 'context': return text(card.targetSentence);
    case 'cloze': return { kind: 'cloze' };
    case 'source': return text(card.source);
    case 'phonetic': return text(card.phonetic);
    case 'translation':
    case 'translate': return text(card.nativeSentence);
    case 'bilingual': return text(card.bilingual ?? card.translation);
    case 'monolingual':
    case 'dictionary': return text(card.monolingual);
    case 'examples': return list(card.examples);
    case 'frame': return { kind: 'image' };
    case 'image': return card.imageUrl ? { kind: 'image' } : EMPTY;
    case 'sentence-audio':
    case 'tabCapture': return { kind: 'audio', what: 'sentence' };
    case 'word-audio':
    case 'tts': return wordAudio ? { kind: 'audio', what: 'word' } : EMPTY;
    case 'synonyms': return list(card.synonyms);
    case 'antonyms': return list(card.antonyms);
    case 'collocations': return list(card.collocations);
    // The real F5 band (the same ladder FrequencyBadge paints), and empty
    // while the list has no entry instead of inventing one.
    case 'frequency': return card.frequencyRank ? text(formatRankBand(card.frequencyRank)) : EMPTY;
    case 'etymology': return text(card.etymology);
    case 'video-link': return text(`YouGlish · ${card.word}`);
    // Only with AI configured (Preferences › AI premium). The MONOLINGUAL
    // field is the definition, not a mnemonic: reading it here showed the
    // dictionary line under the mnemonic's label.
    case 'mnemonic': return aiOn ? text(card.mnemonic) : EMPTY;
    case 'ai-definition': return aiOn ? text(card.monolingual) : EMPTY;
    case 'ai-synonyms': return aiOn ? list(card.ai?.synonyms) : EMPTY;
    case 'ai-collocations': return aiOn ? list(card.ai?.collocations) : EMPTY;
    case 'ai-nuance': return aiOn ? text(card.ai?.nuance) : EMPTY;
    case 'ai-register': return aiOn ? text(card.ai?.register) : EMPTY;
    case 'manual': return EMPTY;
  }
}

const tplLabel = 'kvl-control-text text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400 dark:text-zinc-500';
const tplBlock = 'rounded-xl bg-black/[0.03] dark:bg-white/[0.035] ring-1 ring-inset ring-black/[0.055] dark:ring-white/[0.065]';
// `blur-none`, not `blur-0`: in Tailwind v4 `blur-0` does not exist and the
// text stayed blurred on hover.
const peek = 'blur-[5px] opacity-30 select-none transition-opacity duration-200 group-hover/peek:blur-none group-hover/peek:opacity-100';

function EyebrowTag({ children, dot }: { children: React.ReactNode; dot?: boolean }) {
  return (
    <span className="kvl-control-text inline-flex items-center gap-1.5 rounded-full bg-zinc-900/[0.045] dark:bg-white/[0.055] px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-600 dark:text-zinc-300 select-none">
      {dot && <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 dark:bg-indigo-400" />}
      {children}
    </span>
  );
}

/** Audio marker. The preview does not play it — it shows the field carries audio. */
function AudioDot({ what }: { what: 'sentence' | 'word' }) {
  const small = what === 'sentence';
  return (
    <span
      title={what === 'sentence' ? t('cards.tabAudioTitle') : t('cards.wordAudioTitle')}
      className={`${small ? 'w-7 h-7' : 'w-8 h-8'} shrink-0 rounded-full inline-flex items-center justify-center bg-indigo-500/[0.10] dark:bg-indigo-400/[0.15] ring-1 ring-inset ring-indigo-500/[0.16] dark:ring-indigo-400/[0.22] text-indigo-600 dark:text-indigo-300`}
    >
      <Volume2 size={small ? 13 : 15} />
    </span>
  );
}

function SceneImage() {
  return (
    <div className="relative rounded-xl overflow-hidden ring-1 ring-black/[0.08] dark:ring-white/[0.09] h-[92px] bg-zinc-900">
      <img
        src={extensionAssetUrl(cinemaScene)}
        alt={t('cards.sceneImage')}
        onError={(e) => { e.currentTarget.style.display = 'none'; }}
        className="absolute inset-0 w-full h-full object-cover"
      />
    </div>
  );
}

/** The sentence with the word hidden (front) or highlighted (back). */
function ClozeSentence({ card, reveal }: { card: CardPreviewData; reveal: boolean }) {
  // R4A: mismo contrato de rangos que la nota (`shared/cloze`), no un regex
  // split propio. Con target se usan sus spans (incluidos los discontinuos de
  // un phrasal separable); sin target se usa el fallback legado compartido.
  const targetSpans = card.target
    ? (card.target.sentence !== undefined && card.target.sentence !== card.targetSentence)
      ? []
      : (card.target.spans?.length
        ? card.target.spans
        : [{ start: card.target.startOffset, end: card.target.endOffset }])
    : undefined;
  const spans = findClozeSpans({
    sentence: card.targetSentence,
    token: card.word,
    ...(targetSpans !== undefined ? { spans: targetSpans } : {}),
  });
  if (!spans || spans.length === 0) return <>{card.targetSentence}</>;
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  spans.forEach((span, i) => {
    if (span.start > cursor) {
      nodes.push(<React.Fragment key={`t${i}`}>{card.targetSentence.slice(cursor, span.start)}</React.Fragment>);
    }
    nodes.push(
      <span
        key={`h${i}`}
        className={`rounded-md px-1 py-px font-semibold ${reveal
          ? 'bg-indigo-500/12 dark:bg-indigo-400/18 text-indigo-700 dark:text-indigo-300'
          : 'bg-indigo-500/12 dark:bg-indigo-400/18 tracking-[0.05em] text-indigo-700 dark:text-indigo-300'}`}
      >
        {reveal ? card.targetSentence.slice(span.start, span.end) : '[ … ]'}
      </span>,
    );
    cursor = span.end;
  });
  if (cursor < card.targetSentence.length) {
    nodes.push(<React.Fragment key="tail">{card.targetSentence.slice(cursor)}</React.Fragment>);
  }
  return <>{nodes}</>;
}

function FieldNode({ value, card, side }: { value: FieldValue; card: CardPreviewData; side: 'front' | 'back' }) {
  switch (value.kind) {
    case 'text': return <>{value.text}</>;
    case 'cloze': return <ClozeSentence card={card} reveal={side === 'back'} />;
    case 'image': return <span className="block my-2"><SceneImage /></span>;
    case 'audio': return <span className="inline-flex align-middle mx-1"><AudioDot what={value.what} /></span>;
    case 'empty': return null;
  }
}

const isEmpty = (v: FieldValue) => v.kind === 'empty';
/** The field carries the target sentence: the template hides / highlights the word in it. */
const isTargetSentence = (v: FieldValue, card: CardPreviewData) =>
  v.kind === 'cloze' || (v.kind === 'text' && v.text === card.targetSentence);

/** In-face notice: Anki refuses to create a card with an empty front. */
function EmptyFront() {
  return (
    <p className="flex items-start justify-center gap-1.5 text-[12px] leading-4 text-amber-700 dark:text-amber-400/90 text-center">
      <AlertTriangle size={13} className="shrink-0 mt-px" /> {t('cards.emptyFront')}
    </p>
  );
}

type FieldOf = (field: string) => FieldValue;

/* ── KivaraLingo: the note type Kivara installs ─────────────────────────── */

function KivaraFront({ v, card, frontStyle = 'word' }: {
  v: FieldOf;
  card: CardPreviewData;
  frontStyle?: 'word' | 'word-sentence';
}) {
  const word = v('word');
  const sentence = v('sentence');
  const cloze = v('cloze');
  const wordAudio = v('word audio');
  const context = cloze.kind === 'cloze' ? cloze : sentence;
  const showSentence = frontStyle === 'word-sentence' && !isEmpty(sentence);
  return (
    <div className="kvl-ui flex-1 flex flex-col min-h-[230px]">
      <div className="flex items-center justify-between min-h-8">
        <EyebrowTag dot>{t('cards.tplTarget')}</EyebrowTag>
        {wordAudio.kind === 'audio' && <AudioDot what="word" />}
      </div>
      <div className="flex-1 flex flex-col items-center justify-center text-center py-4">
        {isEmpty(word) && isEmpty(sentence) ? <EmptyFront /> : (
          <div className="kvl-display text-[30px] font-bold leading-[1.1] text-zinc-900 dark:text-white break-words max-w-full">
            <FieldNode value={word} card={card} side="front" />
          </div>
        )}
        {v('phonetic').kind === 'text' && (
          <span className="group/peek mt-1.5 cursor-help">
            <span className={`block font-mono text-[13px] text-zinc-500 dark:text-zinc-400 ${peek}`}>
              <FieldNode value={v('phonetic')} card={card} side="front" />
            </span>
          </span>
        )}
      </div>
      {showSentence ? (
        <div className={`${tplBlock} px-3.5 py-3`}>
          <div className={`${tplLabel} mb-1.5`}>{t('cards.tplSentence')}</div>
          <p className="text-[13px] leading-relaxed text-zinc-700 dark:text-zinc-300">
            <ClozeSentence card={card} reveal />
          </p>
        </div>
      ) : !isEmpty(context) && (
        <div className={`${tplBlock} px-3.5 py-3`}>
          <div className={`${tplLabel} mb-1.5`}>{t('cards.tplCloze')}</div>
          <p className="text-[13px] leading-relaxed text-zinc-700 dark:text-zinc-300">
            {isTargetSentence(context, card)
              ? <ClozeSentence card={card} reveal={false} />
              : <FieldNode value={context} card={card} side="front" />}
          </p>
        </div>
      )}
    </div>
  );
}

/** One lexical-extra row: label + value, only when the field has content. */
function ExtraRow({ label, value, card }: { label: string; value: FieldValue; card: CardPreviewData }) {
  if (isEmpty(value)) return null;
  return (
    <div className="flex items-start gap-2 text-[12.5px] leading-snug text-zinc-700 dark:text-zinc-300">
      <span className="shrink-0 min-w-[86px] pt-px text-[10px] font-semibold uppercase tracking-[0.07em] text-zinc-400 dark:text-zinc-500">
        {label}
      </span>
      <span className="min-w-0 break-words">
        <FieldNode value={value} card={card} side="back" />
      </span>
    </div>
  );
}

function KivaraBack({ v, card }: { v: FieldOf; card: CardPreviewData }) {
  const sentence = v('sentence');
  const cloze = v('cloze');
  const sentenceAudio = v('sentence audio');
  const translation = v('translation');
  const source = v('source');
  const frequency = v('frequency');
  const context = cloze.kind === 'cloze' ? cloze : sentence;
  return (
    <div className="kvl-ui space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <EyebrowTag>{t('cards.tplVocab')}</EyebrowTag>
          <div className="kvl-display mt-2 text-[22px] font-bold leading-[1.15] text-zinc-900 dark:text-white truncate">
            <FieldNode value={v('word')} card={card} side="back" />
          </div>
          {v('phonetic').kind === 'text' && (
            <div className="font-mono text-[12.5px] text-zinc-500 dark:text-zinc-400 mt-0.5">
              <FieldNode value={v('phonetic')} card={card} side="back" />
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {frequency.kind === 'text' && (
            <span className="inline-flex items-center rounded-full bg-indigo-500/[0.10] dark:bg-indigo-400/[0.16] text-indigo-700 dark:text-indigo-300 px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap">
              <FieldNode value={frequency} card={card} side="back" />
            </span>
          )}
          {v('word audio').kind === 'audio' && <AudioDot what="word" />}
        </div>
      </div>

      <div className="h-px bg-zinc-900/[0.06] dark:bg-white/[0.07]" />

      {!isEmpty(v('bilingual')) && (
        <div>
          <div className={`${tplLabel} mb-1`}>{t('cards.tplMeaning')}</div>
          <div className="text-[15px] font-semibold leading-snug text-zinc-800 dark:text-zinc-100">
            <FieldNode value={v('bilingual')} card={card} side="back" />
          </div>
        </div>
      )}

      {!isEmpty(v('monolingual')) && (
        <div className="group/peek rounded-xl bg-zinc-50 dark:bg-white/[0.035] border border-dashed border-zinc-200 dark:border-white/10 px-3 py-2.5 cursor-help">
          <div className={`${tplLabel} flex items-center gap-1.5 mb-1 transition-colors group-hover/peek:text-indigo-600 dark:group-hover/peek:text-indigo-300`}>
            <Info size={12} /> {t('cards.tplMono')}
          </div>
          <div className={`text-[13px] leading-snug text-zinc-700 dark:text-zinc-300 ${peek}`}>
            <FieldNode value={v('monolingual')} card={card} side="back" />
          </div>
        </div>
      )}

      {!isEmpty(v('nuance')) && (
        <div className="rounded-xl bg-zinc-50 dark:bg-white/[0.035] border border-dashed border-zinc-200 dark:border-white/10 px-3 py-2.5">
          <div className={`${tplLabel} mb-1`}>{t('cards.tplNuance')}</div>
          <div className="text-[13px] leading-snug text-zinc-700 dark:text-zinc-300">
            <FieldNode value={v('nuance')} card={card} side="back" />
          </div>
        </div>
      )}

      {v('picture').kind === 'image' && <SceneImage />}

      {(!isEmpty(context) || !isEmpty(translation)) && (
        <div className={`${tplBlock} px-3.5 py-3`}>
          <div className="flex items-center justify-between mb-1.5 min-h-7">
            <span className={tplLabel}>{t('cards.tplContext')}</span>
            {sentenceAudio.kind === 'audio' && <AudioDot what="sentence" />}
          </div>
          {!isEmpty(context) && (
            <div className="text-[13.5px] italic leading-snug text-zinc-900 dark:text-zinc-100">
              “{isTargetSentence(context, card)
                ? <ClozeSentence card={card} reveal />
                : <FieldNode value={context} card={card} side="back" />}”
            </div>
          )}
          {!isEmpty(translation) && (
            <div className="group/peek mt-2.5 pt-2 border-t border-dashed border-zinc-200 dark:border-white/10 cursor-help">
              <div className={`${tplLabel} flex items-center gap-1.5 mb-0.5 transition-colors group-hover/peek:text-indigo-600 dark:group-hover/peek:text-indigo-300`}>
                <Eye size={12} /> {t('cards.tplTranslation')}
              </div>
              <div className={`text-[13px] leading-snug text-zinc-600 dark:text-zinc-300 ${peek}`}>
                <FieldNode value={translation} card={card} side="back" />
              </div>
            </div>
          )}
        </div>
      )}

      <div className="space-y-2">
        <ExtraRow label={t('cards.synonyms')} value={v('synonyms')} card={card} />
        <ExtraRow label={t('cards.antonyms')} value={v('antonyms')} card={card} />
        <ExtraRow label={t('cards.srcLabelCombos')} value={v('collocations')} card={card} />
        <ExtraRow label={t('cards.examples')} value={v('examples')} card={card} />
        <ExtraRow label={t('cards.etymology')} value={v('etymology')} card={card} />
        <ExtraRow label={t('cards.mnemonic')} value={v('mnemonic')} card={card} />
      </div>

      {source.kind === 'text' && (
        <div className="flex items-start gap-1.5 text-[12px] leading-4 text-zinc-500 dark:text-zinc-400">
          <FilmSlate size={13} className="shrink-0 mt-px" />
          <span className="min-w-0 break-words">{source.text}</span>
        </div>
      )}
    </div>
  );
}

/* ── Other note types: their real Anki templates ────────────────────────── */

const TOKEN_RE = /(\{\{[^}]+\}\}|<hr id=answer>|<br\s*\/?>)/;

/** Fields a template uses (to know whether a side ends up empty). */
function templateFields(tpl: string): string[] {
  return [...tpl.matchAll(/\{\{([^}]+)\}\}/g)]
    .map((m) => m[1].trim())
    .filter((f) => f !== 'FrontSide')
    .map((f) => f.split(':').pop()!.trim());
}

export function TemplateSide({
  tpl, frontTpl, side, v, card,
}: {
  tpl: string; frontTpl: string; side: 'front' | 'back'; v: FieldOf; card: CardPreviewData;
}) {
  // Real Anki conditionals: {{#Field}}…{{/Field}} shows only when the field
  // is non-empty; {{^Field}}…{{/Field}} only when empty. Without this the
  // preview painted orphan separators (and literal {{…}} markers) for
  // templates that real cards render conditionally.
  const pieces = tpl.split(TOKEN_RE);
  const nodes: React.ReactNode[] = [];
  const stack: Array<{ field: string; negated: boolean; on: boolean; buf: React.ReactNode[] }> = [];
  const emit = (node: React.ReactNode) => {
    const top = stack[stack.length - 1];
    if (top) top.buf.push(node);
    else nodes.push(node);
  };
  pieces.forEach((piece, i) => {
    if (!piece) return;
    const m = /^\{\{\s*([#^\/])?\s*([^}]+?)\s*\}\}$/.exec(piece);
    if (m && (m[1] === '#' || m[1] === '^')) {
      const field = m[2]!.split(':').pop()!.trim();
      const empty = isEmpty(v(field));
      stack.push({ field, negated: m[1] === '^', on: m[1] === '^' ? empty : !empty, buf: [] });
      return;
    }
    if (m && m[1] === '/') {
      const closed = stack.pop();
      if (closed && closed.field === m[2]!.split(':').pop()!.trim() && closed.on) {
        for (const n of closed.buf) emit(n);
      }
      return;
    }
    if (stack.some((f) => !f.on)) return;
    if (piece.startsWith('<hr')) { emit(<hr key={i} className="my-3 border-zinc-200 dark:border-white/10" />); return; }
    if (piece.startsWith('<br')) { emit(<br key={i} />); return; }
    if (!m) { emit(<React.Fragment key={i}>{piece.replace(/<[^>]+>/g, '')}</React.Fragment>); return; }
    const tag = m[2]!.trim();
    if (tag === 'FrontSide') {
      emit(<TemplateSide key={i} tpl={frontTpl} frontTpl={frontTpl} side="front" v={v} card={card} />);
      return;
    }
    const field = tag.split(':').pop()!.trim();
    emit(<FieldNode key={i} value={v(field)} card={card} side={side} />);
  });
  // Unclosed conditionals: flush whatever was shown (Anki would error; the
  // preview stays forgiving rather than blank).
  while (stack.length) {
    const open = stack.pop()!;
    if (open.on) for (const n of open.buf) emit(n);
  }
  return <>{nodes}</>;
}

function GenericSide({
  model, fields, side, v, card,
}: {
  model: string; fields: string[]; side: 'front' | 'back'; v: FieldOf; card: CardPreviewData;
}) {
  // A note type we know (Basic, Cloze, Migaku…) gets its OWN template; only an
  // unknown one falls back to first-field-on-the-front, every-field-on-the-back.
  const tpl = MODEL_TEMPLATES[model] ?? {
    front: fields[0] ? `{{${fields[0]}}}` : '',
    back: ['{{FrontSide}}<hr id=answer>', ...fields.slice(1).map((f) => `{{${f}}}`)].join('<br>'),
  };
  const frontEmpty = templateFields(tpl.front).every((f) => isEmpty(v(f)));
  return (
    <div className="kvl-ui min-h-[160px] flex flex-col items-center justify-center text-center text-[16px] leading-relaxed text-zinc-800 dark:text-zinc-100 break-words">
      {side === 'front' && frontEmpty
        ? <EmptyFront />
        : (
          <div className="w-full">
            <TemplateSide
              tpl={side === 'front' ? tpl.front : tpl.back}
              frontTpl={tpl.front}
              side={side}
              v={v}
              card={card}
            />
          </div>
        )}
    </div>
  );
}

/**
 * One side of the card. `fields` are the note type's fields; their source
 * comes from the mapping or, when there is none yet, from the field name —
 * the same thing the mapping list shows.
 */
export function CardFace({
  side, mapping, fields, card, aiOn = false, wordAudio = true,
}: {
  side: 'front' | 'back';
  mapping: AnkiMapping;
  fields: string[];
  card: CardPreviewData;
  aiOn?: boolean;
  /** Does the card carry word audio? Defaults to true (the optimistic path). */
  wordAudio?: boolean;
}) {
  const v: FieldOf = (field) => (fields.includes(field)
    ? fieldValue(mapping.fieldSources[field] ?? detectFieldSource(field, mapping.modelName), card, aiOn, wordAudio)
    : EMPTY);
  if (mapping.modelName === 'KivaraLingo') {
    const frontStyle = mapping.frontStyle ?? 'word';
    return side === 'front'
      ? <KivaraFront v={v} card={card} frontStyle={frontStyle} />
      : <KivaraBack v={v} card={card} />;
  }
  return <GenericSide model={mapping.modelName} fields={fields} side={side} v={v} card={card} />;
}
