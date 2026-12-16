/**
 * The KivaraLingo note model, in AnkiConnect's `createModel` shape.
 *
 * One canonical definition (fields, templates, CSS) shared by the SW's
 * ANKI_ENSURE_MODEL handler and the save-path rescue: the bespoke card
 * preview (CardPreview) only draws this layout when
 * `mapping.modelName === 'KivaraLingo'`, so the installed model MUST match
 * the fields CardsTab automaps and the preview reads.
 */

import type { AnkiMapping } from './types';
import { autoMapFields, migrateFieldSources } from './anki-field-detect';

export const KIVARA_MODEL_NAME = 'KivaraLingo';

/** The 9 standard fields — same list as CardsTab's FALLBACK_FIELDS.
 * Exported so the save path can automap an EMPTY fieldSources against the
 * model it just installed. */
export const KIVARA_MODEL_FIELDS = [
  'word',
  'phonetic',
  'sentence',
  'translation',
  'bilingual',
  'monolingual',
  'picture',
  'sentence audio',
  'word audio',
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

/** The card CSS: dark-mode aware, readable over Anki's default white card.
 * (Not exported: it rides inside `buildKivaraModel()`.) */
const KIVARA_MODEL_CSS = `
.card {
  font-family: -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 18px;
  text-align: center;
  color: #1f2937;
  background-color: #ffffff;
}
.card.night_mode {
  color: #e5e7eb;
  background-color: #111827;
}
.phonetic {
  font-family: monospace;
  font-size: 14px;
  color: #6b7280;
}
.sentence {
  font-style: italic;
  color: #4b5563;
}
.card img {
  max-width: 80%;
  border-radius: 12px;
  margin-top: 12px;
}
/* Aligned 1:1 with CardPreview (KivaraFront/KivaraBack hierarchy). */
.kvl-card { text-align: left; }
.kvl-word { font-size: 28px; font-weight: 700; line-height: 1.15; }
.kvl-meaning { font-size: 17px; font-weight: 600; line-height: 1.45; margin-top: 10px; }
.kvl-mono { font-size: 14px; line-height: 1.5; opacity: 0.85; margin-top: 10px; }
.kvl-context { margin-top: 16px; padding: 10px 12px; border-radius: 10px; background: rgba(127,127,127,0.12); font-style: italic; }
.kvl-translation { font-size: 13px; font-style: normal; margin-top: 8px; opacity: 0.9; }
.night_mode .kvl-context { background: rgba(255,255,255,0.08); }
`;

/**
 * The ONE template, aligned with what CardPreview draws (KivaraFront /
 * KivaraBack) so the preview never promises a review layout Anki doesn't
 * render:
 *   Front — the word, its phonetic, the WORD's audio. Never the sentence
 *           audio: hearing the full line on the front gives the answer away.
 *   Back  — header (word + phonetic + word audio), meaning first
 *           (bilingual), definition (monolingual), picture VERBATIM (the
 *           field already holds `<img src="…">` markup; wrapping it in
 *           another `<img src="{{picture}}">` produced nested broken HTML),
 *           then the context block (sentence + sentence audio + translation).
 */
export function buildKivaraModel(): AnkiModelDefinition {
  return {
    modelName: KIVARA_MODEL_NAME,
    inOrderFields: [...KIVARA_MODEL_FIELDS],
    cardTemplates: [
      {
        Name: 'Card 1',
        Front: '<div class="kvl-card"><div class="kvl-word">{{word}}</div>{{#phonetic}}<br><span class="phonetic">{{phonetic}}</span>{{/phonetic}}{{#word audio}}<br>{{word audio}}{{/word audio}}</div>',
        // {{FrontSide}} already renders the whole Front — repeating
        // {{word}}/{{phonetic}}/{{word audio}} duplicated the header and
        // played the word MP3 twice on flip. Back starts at the meaning.
        Back: '{{FrontSide}}<hr id="answer">{{#bilingual}}<div class="kvl-meaning">{{bilingual}}</div>{{/bilingual}}{{#monolingual}}<div class="kvl-mono">{{monolingual}}</div>{{/monolingual}}{{#picture}}<br>{{picture}}{{/picture}}{{#sentence}}<div class="kvl-context"><span class="sentence">{{sentence}}</span>{{#sentence audio}}<br>{{sentence audio}}{{/sentence audio}}{{#translation}}<div class="kvl-translation">{{translation}}</div>{{/translation}}</div>{{/sentence}}',
      },
    ],
    css: KIVARA_MODEL_CSS,
    isCloze: false,
  };
}

/** The nested-`<img>` bug signature in an installed model's Back template. */
const BROKEN_PICTURE_TEMPLATE = 'src="{{picture}}"';

/**
 * Does this installed Back template need repair? Two known-bad shapes:
 * the nested-`<img src="{{picture}}">` bug, and the double-header build
 * (`{{FrontSide}}` immediately followed by a repeated `{{word}}` header).
 * Either one means the installed model predates the canonical template.
 */
export function needsKivaraTemplateRepair(backTemplate: string, frontTemplate?: string): boolean {
  if (backTemplate.includes(BROKEN_PICTURE_TEMPLATE)
    || backTemplate.includes('{{FrontSide}}<hr id="answer">{{word}}')
    // Pre-alignment builds (no .kvl-* classes): upgrade in place so the
    // installed model matches what CardPreview now draws.
    || (backTemplate.includes('{{bilingual}}') && !backTemplate.includes('kvl-meaning'))) {
    return true;
  }
  // Front without the .kvl-word wrapper: the CSS rule never applies.
  if (frontTemplate !== undefined && !frontTemplate.includes('kvl-word')) return true;
  return false;
}

/**
 * ONE normalization for every consumer of a stored mapping: a fresh install
 * can select KivaraLingo before it has any fieldSources (the model did not
 * exist yet), and every path that resolves fields — CREATE_CARD, the frame
 * update, add-context, delete and the content script — must see the SAME
 * 9-field map instead of falling back to { Front, Back }.
 */
export function normalizeAnkiMapping(mapping: AnkiMapping): AnkiMapping {
  // One-time repair of mappings saved under older detection rules (a Basic
  // whose Back stayed 'manual' — the empty-Back bug). Idempotent via
  // `fieldRulesVersion`; runs on every load/save path through here.
  const migrated = migrateFieldSources(mapping);
  if (
    migrated.modelName === KIVARA_MODEL_NAME
    && Object.keys(migrated.fieldSources ?? {}).length === 0
  ) {
    return { ...migrated, fieldSources: autoMapFields([...KIVARA_MODEL_FIELDS], {}, migrated.modelName) };
  }
  return migrated;
}
