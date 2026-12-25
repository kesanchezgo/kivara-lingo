/**
 * The KivaraLingo note model, in AnkiConnect's `createModel` shape.
 *
 * One canonical definition (fields, templates, CSS) shared by the SW's
 * ANKI_ENSURE_MODEL handler and the save-path rescue: the bespoke card
 * preview (CardPreview) only draws this layout when
 * `mapping.modelName === 'KivaraLingo'`, so the installed model MUST match
 * the fields CardsTab automaps and the preview reads.
 */

import type { AnkiMapping, KivaraFrontStyle } from './types';
import { autoMapFields, migrateFieldSources } from './anki-field-detect';
import { KNOWN_OFFICIAL_KIVARA_VERSIONS, type KnownKivaraModelVersion } from './anki-model-versions';

export const KIVARA_MODEL_NAME = 'KivaraLingo';

/** The canonical KivaraLingo fields (v2 adds `nuance`; old notes keep working
 * because Anki fields are additive). Exported so the save path can automap an
 * EMPTY fieldSources against the model it just installed. */
export const KIVARA_MODEL_FIELDS = [
  // Base y contexto (11)
  'word',
  'phonetic',
  'sentence',
  'cloze',
  'translation',
  'bilingual',
  'monolingual',
  'picture',
  'sentence audio',
  'word audio',
  'source',
  // Enriquecimiento léxico (7)
  'frequency',
  'synonyms',
  'antonyms',
  'collocations',
  'examples',
  'etymology',
  'mnemonic',
  // R4B v2: AI nuance/register/source context shown discreetly on the Back.
  'nuance',
] as const;

export interface AnkiCardTemplate {
  Name: string;
  Front: string;
  Back: string;
}

/**
 * The templates of the note types a learner is most likely to already have, in
 * Anki's own syntax. AnkiConnect hands the real `modelTemplates` when it is
 * connected; this is the fallback the card preview draws with — the same three
 * the prototype keeps (`mocks/anki.ts`). Without it the preview falls back to
 * "first field on the front, the rest on the back", which puts the WORD where a
 * Migaku card shows its sentence, and a Cloze note loses its `{{cloze:}}` gap.
 *
 * KivaraLingo is deliberately absent: it is the note type Kivara installs and
 * its design is drawn by the preview itself (`CardPreview`), not by a template.
 */
export const MODEL_TEMPLATES: Record<string, { front: string; back: string }> = {
  Basic: { front: '{{Front}}', back: '{{FrontSide}}<hr id=answer>{{Back}}' },
  Cloze: { front: '{{cloze:Text}}', back: '{{cloze:Text}}<br>{{Extra}}' },
  Migaku: {
    front: '{{sentence}}<br>{{audio}}',
    back: '{{FrontSide}}<hr id=answer>{{word}}<br>{{definition}}<br>{{picture}}',
  },
};

export interface AnkiModelDefinition {
  modelName: string;
  inOrderFields: string[];
  cardTemplates: AnkiCardTemplate[];
  css: string;
  isCloze: false;
}

/**
 * The card CSS: the exposure design of the prototype, light + `.night_mode`.
 * (Not exported: it rides inside `buildKivaraModel()`.)
 */
const KIVARA_MODEL_CSS = `
.card {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
  font-size: 16px;
  text-align: left;
  color: #18181b;
  background-color: #f4f4f5;
  margin: 0;
  padding: 0;
}
.card.night_mode, .night_mode .card {
  color: #f4f4f5;
  background-color: #0b0b10;
}
.kvl-shell {
  max-width: 520px;
  margin: 18px auto;
  padding: 22px 24px;
  border-radius: 18px;
  background: #ffffff;
  color: #18181b;
  border: 1px solid rgba(0,0,0,0.08);
  box-shadow: 0 12px 32px -16px rgba(0,0,0,0.18);
  text-align: left;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
  box-sizing: border-box;
}
.night_mode .kvl-shell {
  background: #14141b;
  color: #f4f4f5;
  border-color: rgba(255,255,255,0.09);
  box-shadow: 0 18px 44px -18px rgba(0,0,0,0.75);
}
.kvl-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 32px; }
.kvl-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border-radius: 999px;
  background: rgba(24,24,27,0.045);
  padding: 4px 10px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #52525b;
}
.night_mode .kvl-eyebrow { background: rgba(255,255,255,0.055); color: #d4d4d8; }
.kvl-dot { width: 6px; height: 6px; border-radius: 999px; background: #6366f1; }
.kvl-audio { display: inline-flex; align-items: center; }
.kvl-center { display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 16px 0; }
.kvl-word { font-size: 30px; font-weight: 700; line-height: 1.1; color: #18181b; word-break: break-word; }
.night_mode .kvl-word { color: #ffffff; }
.kvl-word-back { font-size: 22px; font-weight: 700; line-height: 1.15; margin-top: 8px; color: #18181b; word-break: break-word; }
.night_mode .kvl-word-back { color: #ffffff; }
.kvl-ipa { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; color: #71717a; margin-top: 6px; }
.night_mode .kvl-ipa { color: #a1a1aa; }
.kvl-peek {
  filter: blur(4.5px);
  opacity: 0.38;
  transition: filter 0.18s ease, opacity 0.18s ease;
  cursor: help;
}
.kvl-peek:hover, .kvl-peek:active, .kvl-peek:focus, .kvl-peek:focus-visible { filter: none; opacity: 1; }
.kvl-box {
  margin-top: 16px;
  padding: 12px 14px;
  border-radius: 12px;
  background: rgba(24,24,27,0.03);
  border: 1px solid rgba(24,24,27,0.055);
}
.night_mode .kvl-box { background: rgba(255,255,255,0.035); border-color: rgba(255,255,255,0.065); }
.kvl-box-head { display: flex; align-items: center; justify-content: space-between; min-height: 28px; margin-bottom: 6px; }
.kvl-label {
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #a1a1aa;
}
.night_mode .kvl-label { color: #71717a; }
.kvl-cloze-front { font-size: 13px; line-height: 1.55; color: #3f3f46; }
.night_mode .kvl-cloze-front { color: #d4d4d8; }
.kvl-cloze-front b {
  color: transparent;
  background: rgba(99,102,241,0.16);
  border-radius: 6px;
  padding: 1px 8px;
  position: relative;
  display: inline-block;
  min-width: 2.4em;
}
.kvl-cloze-front b::after {
  content: "[ … ]";
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #6366f1;
  font-weight: 600;
  visibility: visible;
  white-space: nowrap;
}
.night_mode .kvl-cloze-front b { background: rgba(129,140,248,0.18); }
.night_mode .kvl-cloze-front b::after { color: #818cf8; }
.kvl-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.kvl-head-main { min-width: 0; }
.kvl-head-side { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.kvl-chip {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  background: rgba(99,102,241,0.10);
  color: #4f46e5;
  padding: 3px 9px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}
.night_mode .kvl-chip { background: rgba(129,140,248,0.16); color: #a5b4fc; }
.kvl-sep { height: 1px; margin: 14px 0; background: rgba(24,24,27,0.06); }
.night_mode .kvl-sep { background: rgba(255,255,255,0.07); }
.kvl-section { margin-top: 4px; }
.kvl-meaning { font-size: 15px; font-weight: 600; line-height: 1.45; color: #27272a; margin-top: 4px; }
.night_mode .kvl-meaning { color: #f4f4f5; }
.kvl-dashed {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px dashed rgba(24,24,27,0.12);
  background: rgba(24,24,27,0.02);
}
.night_mode .kvl-dashed { border-color: rgba(255,255,255,0.10); background: rgba(255,255,255,0.035); }
.kvl-mono { font-size: 13px; line-height: 1.45; color: #3f3f46; margin-top: 4px; }
.night_mode .kvl-mono { color: #d4d4d8; }
.kvl-pic { margin-top: 12px; }
.kvl-pic img { display: block; max-width: 100%; height: auto; border-radius: 12px; }
.kvl-sentence { font-size: 13.5px; font-style: italic; line-height: 1.5; color: #18181b; }
.night_mode .kvl-sentence { color: #f4f4f5; }
.kvl-cloze-back b {
  background: rgba(99,102,241,0.12);
  color: #4338ca;
  border-radius: 6px;
  padding: 1px 6px;
  font-weight: 600;
  font-style: normal;
}
.night_mode .kvl-cloze-back b { background: rgba(129,140,248,0.18); color: #c7d2fe; }
.kvl-translation { margin-top: 10px; }
.kvl-translation-body { font-size: 13px; line-height: 1.45; color: #52525b; margin-top: 2px; }
.night_mode .kvl-translation-body { color: #d4d4d8; }
.kvl-extras { margin-top: 14px; display: flex; flex-direction: column; gap: 8px; }
.kvl-row { display: flex; align-items: flex-start; gap: 8px; font-size: 12.5px; line-height: 1.45; color: #3f3f46; }
.night_mode .kvl-row { color: #d4d4d8; }
.kvl-row-label {
  flex-shrink: 0;
  min-width: 86px;
  padding-top: 1px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: #a1a1aa;
}
.night_mode .kvl-row-label { color: #71717a; }
.kvl-row-val { min-width: 0; word-break: break-word; }
.kvl-source { display: flex; align-items: flex-start; gap: 6px; margin-top: 14px; font-size: 12px; line-height: 1.35; color: #71717a; }
.night_mode .kvl-source { color: #a1a1aa; }
.kvl-source svg { flex-shrink: 0; margin-top: 1px; }
.kvl-target {
  background: rgba(99,102,241,0.14);
  color: #4338ca;
  border-radius: 5px;
  padding: 0 4px;
  font-weight: 700;
  font-style: normal;
}
.night_mode .kvl-target { background: rgba(129,140,248,0.22); color: #c7d2fe; }
.kvl-nuance .kvl-mono { font-style: normal; }
`;

const KVL_FRONT_TOP = [
  '<div class="kvl-shell">',
  '<div class="kvl-top">',
  '<span class="kvl-eyebrow"><span class="kvl-dot"></span>TARGET</span>',
  '{{#word audio}}<span class="kvl-audio">{{word audio}}</span>{{/word audio}}',
  '</div>',
  '<div class="kvl-center">',
  '<div class="kvl-word">{{word}}</div>',
  '{{#phonetic}}<div class="kvl-ipa kvl-peek" tabindex="0">{{phonetic}}</div>{{/phonetic}}',
  '</div>',
].join('');

const KVL_FRONT = [
  KVL_FRONT_TOP,
  '{{#cloze}}<div class="kvl-box"><div class="kvl-label">CONTEXT</div><div class="kvl-cloze-front">{{cloze}}</div></div>{{/cloze}}',
  '</div>',
].join('');

/** R4B: `word-sentence` shows the visible sentence with the target highlighted
 * (`sentence` already carries <b class="kvl-target">…) on the Front. */
const KVL_FRONT_WORD_SENTENCE = [
  KVL_FRONT_TOP,
  '{{#sentence}}<div class="kvl-box kvl-front-sentence"><div class="kvl-label">CONTEXT</div><div class="kvl-sentence">{{sentence}}</div></div>{{/sentence}}',
  '{{^sentence}}{{#cloze}}<div class="kvl-box"><div class="kvl-label">CONTEXT</div><div class="kvl-cloze-front">{{cloze}}</div></div>{{/cloze}}{{/sentence}}',
  '</div>',
].join('');

const KVL_FILM_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"></rect><path d="M2 8h20M2 16h20M7 4v16M17 4v16"></path></svg>';

const KVL_BACK = [
  '<div class="kvl-shell">',
  '<div id="answer"></div>',
  '<div class="kvl-head">',
  '<div class="kvl-head-main">',
  '<span class="kvl-eyebrow">VOCAB</span>',
  '<div class="kvl-word-back">{{word}}</div>',
  '{{#phonetic}}<div class="kvl-ipa">{{phonetic}}</div>{{/phonetic}}',
  '</div>',
  '<div class="kvl-head-side">',
  '{{#frequency}}<span class="kvl-chip">{{frequency}}</span>{{/frequency}}',
  '{{#word audio}}<span class="kvl-audio">{{word audio}}</span>{{/word audio}}',
  '</div>',
  '</div>',
  '<div class="kvl-sep"></div>',
  '{{#bilingual}}<div class="kvl-section"><div class="kvl-label">MEANING</div><div class="kvl-meaning">{{bilingual}}</div></div>{{/bilingual}}',
  '{{#monolingual}}<div class="kvl-dashed"><div class="kvl-label">DEFINITION</div><div class="kvl-mono kvl-peek" tabindex="0">{{monolingual}}</div></div>{{/monolingual}}',
  '{{#nuance}}<div class="kvl-dashed kvl-nuance"><div class="kvl-label">NUANCE</div><div class="kvl-mono">{{nuance}}</div></div>{{/nuance}}',
  '{{#picture}}<div class="kvl-pic">{{picture}}</div>{{/picture}}',
  '<div class="kvl-box">',
  '<div class="kvl-box-head"><span class="kvl-label">IN CONTEXT</span>{{#sentence audio}}<span class="kvl-audio">{{sentence audio}}</span>{{/sentence audio}}</div>',
  '{{#cloze}}<div class="kvl-sentence">&ldquo;<span class="kvl-cloze-back">{{cloze}}</span>&rdquo;</div>{{/cloze}}{{^cloze}}{{#sentence}}<div class="kvl-sentence">&ldquo;{{sentence}}&rdquo;</div>{{/sentence}}{{/cloze}}',
  '{{#translation}}<div class="kvl-dashed kvl-translation"><div class="kvl-label">TRANSLATION</div><div class="kvl-translation-body kvl-peek" tabindex="0">{{translation}}</div></div>{{/translation}}',
  '</div>',
  '<div class="kvl-extras">',
  '{{#synonyms}}<div class="kvl-row"><span class="kvl-row-label">SYNONYMS</span><span class="kvl-row-val">{{synonyms}}</span></div>{{/synonyms}}',
  '{{#antonyms}}<div class="kvl-row"><span class="kvl-row-label">ANTONYMS</span><span class="kvl-row-val">{{antonyms}}</span></div>{{/antonyms}}',
  '{{#collocations}}<div class="kvl-row"><span class="kvl-row-label">COLLOCATIONS</span><span class="kvl-row-val">{{collocations}}</span></div>{{/collocations}}',
  '{{#examples}}<div class="kvl-row"><span class="kvl-row-label">EXAMPLES</span><span class="kvl-row-val">{{examples}}</span></div>{{/examples}}',
  '{{#etymology}}<div class="kvl-row"><span class="kvl-row-label">ETYMOLOGY</span><span class="kvl-row-val">{{etymology}}</span></div>{{/etymology}}',
  '{{#mnemonic}}<div class="kvl-row"><span class="kvl-row-label">MNEMONIC</span><span class="kvl-row-val">{{mnemonic}}</span></div>{{/mnemonic}}',
  '</div>',
  '{{#source}}<div class="kvl-source">' + KVL_FILM_ICON + '<span>{{source}}</span></div>{{/source}}',
  '</div>',
].join('');

/**
 * The ONE template, aligned with what CardPreview draws (KivaraFront /
 * KivaraBack) so the preview never promises a review layout Anki doesn't
 * render:
 *   Front — eyebrow, the word, its phonetic (peek) and the WORD's audio.
 *           Never the sentence audio: hearing the full line on the front
 *           gives the answer away. The context box masks the `<b>` word via
 *           pure CSS as `[ … ]` (KivaraLingo is NOT a Cloze model, so
 *           `{{c1::…}}` would render literally).
 *   Back  — its own `.kvl-shell` with `<div id="answer">` for scroll, header
 *           (word + phonetic + frequency + word audio), meaning (bilingual),
 *           definition (monolingual, peek), picture VERBATIM (the field
 *           already holds `<img src="…">` markup), context box (sentence
 *           audio + cloze highlight + peek translation), the rich lexical
 *           extras (only when non-empty) and the source footer.
 */
export function buildKivaraModel(frontStyle: KivaraFrontStyle = 'word'): AnkiModelDefinition {
  return {
    modelName: KIVARA_MODEL_NAME,
    inOrderFields: [...KIVARA_MODEL_FIELDS],
    cardTemplates: [
      {
        Name: 'Card 1',
        Front: frontStyle === 'word-sentence' ? KVL_FRONT_WORD_SENTENCE : KVL_FRONT,
        Back: KVL_BACK,
      },
    ],
    css: KIVARA_MODEL_CSS,
    isCloze: false,
  };
}

/**
 * Does this installed model need repair? Known-bad shapes:
 *   - the nested-`<img src="{{picture}}">` bug,
 *   - the double-header build (`{{FrontSide}}` followed by a repeated `{{word}}`),
 *   - any pre-`.kvl-shell` build (old `.kvl-card` hierarchy, missing fields).
 * Either side missing `.kvl-shell` means the installed model predates the
 * canonical template.
 */
export function needsKivaraTemplateRepair(
  backTemplate: string,
  frontTemplate?: string,
  frontStyle: KivaraFrontStyle = 'word',
): boolean {
  const current = buildKivaraModel(frontStyle).cardTemplates[0]!;
  const back = String(backTemplate ?? '').trim();
  if (frontTemplate === undefined) return back !== current.Back.trim();
  const front = String(frontTemplate ?? '').trim();
  return !(front === current.Front.trim() && back === current.Back.trim());
}

/** ¿Coincide exactamente (trim) con una versión oficial conocida de plantilla? */
export function findKnownOfficialTemplate(front: string, back: string): KnownKivaraModelVersion | null {
  const f = String(front ?? '').trim();
  const b = String(back ?? '').trim();
  return KNOWN_OFFICIAL_KIVARA_VERSIONS.find((v) => v.front.trim() === f && v.back.trim() === b) ?? null;
}

/** ¿Coincide exactamente (trim) con una versión oficial conocida de CSS? */
export function findKnownOfficialCss(css: string | undefined): KnownKivaraModelVersion | null {
  if (css === undefined) return null;
  const c = css.trim();
  return KNOWN_OFFICIAL_KIVARA_VERSIONS.find((v) => v.css.trim() === c) ?? null;
}

export function isCurrentCanonicalTemplate(
  front: string,
  back: string,
  frontStyle: KivaraFrontStyle = 'word',
): boolean {
  const current = buildKivaraModel(frontStyle).cardTemplates[0]!;
  return front.trim() === current.Front.trim() && back.trim() === current.Back.trim();
}

export function isCurrentCanonicalCss(css: string | undefined): boolean {
  return css !== undefined && css.trim() === buildKivaraModel().css.trim();
}

/**
 * Does the installed model's STYLESHEET need repair? Kept independent of the
 * templates on purpose: a model whose template is canonical still renders as a
 * bare note when the CSS lost `.kvl-shell` (the user retouched the deck's
 * styling, or the model inherited another deck's stylesheet). Repairing the
 * CSS must not rewrite templates the user may have edited, and vice versa.
 * An unreadable or empty stylesheet counts as broken.
 */
export function needsKivaraStylingRepair(css?: string): boolean {
  return !isCurrentCanonicalCss(css);
}

/**
 * ONE normalization for every consumer of a stored mapping: a fresh install
 * can select KivaraLingo before it has any fieldSources (the model did not
 * exist yet), and every path that resolves fields — CREATE_CARD, the frame
 * update, add-context, delete and the content script — must see the SAME
 * 18-field map instead of falling back to { Front, Back }.
 */
export function normalizeAnkiMapping(mapping: AnkiMapping): AnkiMapping {
  // One-time repair of mappings saved under older detection rules (a Basic
  // whose Back stayed 'manual' — the empty-Back bug). Idempotent via
  // `fieldRulesVersion`; runs on every load/save path through here.
  const migrated = migrateFieldSources(mapping);
  if (migrated.modelName === KIVARA_MODEL_NAME) {
    const existing = migrated.fieldSources ?? {};
    const missingCanonical = KIVARA_MODEL_FIELDS.some((field) => !(field in existing));
    if (missingCanonical || Object.keys(existing).length === 0) {
      // Auto-complete only the canonical fields absent from the map; the
      // user's earlier choices (including 'manual') are preserved, and any
      // extra field names already in the map stay untouched.
      return {
        ...migrated,
        fieldSources: {
          ...existing,
          ...autoMapFields([...KIVARA_MODEL_FIELDS], existing, migrated.modelName),
        },
      };
    }
  }
  return migrated;
}
