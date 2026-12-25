/**
 * Heuristic auto-mapper from an Anki field name to a Kivara `FieldSource`.
 *
 * Used by both the onboarding wizard (first-run setup) and the Cards tab
 * (re-mapping after model changes). Centralised here so a regex tweak is
 * picked up by both call sites — having two slightly different detectors
 * caused real bugs (the previous onboarding hint table missed `Front` /
 * `Back` / `Sentence` patterns the CardsTab matched).
 *
 * Regex order matters: more specific patterns (audio sub-types,
 * "monolingual" inside "definition") come before broader ones to avoid
 * false matches. Patterns are case-insensitive and matched against the
 * lowercased + trimmed field name.
 */
import type { AnkiMapping, FieldSource } from './types';

/** Is this a Cloze note type? Name-based by design (the prototype's rule):
 *  Anki renames/localizes «Cloze», but a name heuristic is what a purely
 *  local detector has — `findModelsByName` would need a network round-trip
 *  per field. «Text» is only the gap sentence on these models. */
export function isClozeModelName(modelName?: string): boolean {
  return /cloze|hueco/i.test(modelName ?? '');
}

export function detectFieldSource(fieldName: string, modelName?: string): FieldSource {
  const n = fieldName.toLowerCase().trim();
  // Audio first — most specific.
  if (/audio/.test(n)) {
    if (/word|palabra|term/.test(n)) return 'word-audio';
    return 'sentence-audio'; // default: cue/sentence audio
  }
  if (/picture|frame|screenshot|captura/.test(n)) return 'frame';
  if (/image|imagen|illustration|ilustración|ilustracion/.test(n)) return 'image';
  if (/phon|ipa|pronun/.test(n)) return 'phonetic';
  // R4B: KivaraLingo's canonical `nuance` field maps to the AI nuance source.
  if (/^(nuance|matiz)$/.test(n)) return 'ai-nuance';

  // AI fields are explicit opt-in rich-card extras. Match them before the
  // generic dictionary buckets below so "AI Definition" does not collapse
  // into the regular `monolingual` field, and "AI Synonyms" does not
  // collapse into the merged multi-source `synonyms` field.
  const aiNamed = /\b(ai|ia|llm|gpt)\b/.test(n);
  if (aiNamed) {
    if (/definition|definic|meaning/.test(n)) return 'ai-definition';
    if (/synonym|sinónimo|sinonimo/.test(n)) return 'ai-synonyms';
    if (/colloc|colocac|combinaciones|combos|chunk/.test(n)) return 'ai-collocations';
    if (/nuance|matiz|nuanced/.test(n)) return 'ai-nuance';
    if (/register|registro|formal|slang/.test(n)) return 'ai-register';
  }

  if (/monoling|definition|definic|meaning|sentido/.test(n)) return 'monolingual';
  if (/biling/.test(n)) return 'bilingual';
  // Multi-source enrichment fields. Match before the generic "example"
  // / "translation" rules so a field literally called "Synonyms" or
  // "Collocations" gets the dedicated source.
  if (/synonym|sinónimo|sinonimo/.test(n)) return 'synonyms';
  if (/antonym|antónimo|antonimo|opposite/.test(n)) return 'antonyms';
  if (/colloc|colocac|combinaciones|combos|chunk/.test(n)) return 'collocations';
  if (/frequency|frecuencia|freq|word rank|rango/.test(n)) return 'frequency';
  if (/etymolog|etimolog/.test(n)) return 'etymology';
  if (/mnemonic|nemot|mnemot|memo/.test(n)) return 'mnemonic';
  if (/youglish|video|youtube/.test(n)) return 'video-link';
  if (/example|ejemplo/.test(n)) return 'examples';
  if (/translation|traducci|native|spanish|español/.test(n)) return 'translation';
  // Cloze gap sentence + the meaning fields of Basic/Cloze models. Order
  // matters: these come AFTER translation/examples (a field named
  // «Translation» is the sentence translation, not the word meaning) and
  // BEFORE the generic cue/selection rules, which used to swallow
  // «Reverso»/«Extra» as cue and «Texto» as selection — the bug behind
  // cards saved with an empty Back.
  if (/^(text|texto)$/.test(n) && isClozeModelName(modelName)) return 'cloze';
  if (/extra/.test(n) || /^(back|reverso)$/.test(n)) return 'bilingual';
  // KivaraLingo's own `cloze` field (and any «hueco» field): the gap sentence.
  // On a NON-Cloze model `clozeHtml` wraps the target word in `<b>…</b>`,
  // never `{{c1::…}}`, so this field is plain highlighting there.
  if (/^cloze$/.test(n) || /cloze|hueco/.test(n)) return 'cloze';
  if (/sentence|frase|context|cue/.test(n)) return 'cue';
  if (/\b(source|origen|origin)\b/.test(n)) return 'source';
  if (/word|palabra|term|anverso|front/.test(n)) return 'selection';
  // «Text»/«Texto» on a NON-Cloze model is not the gap sentence (Anki would
  // show `{{c1::…}}` literally) — manual, reserving the choice to the user.
  return 'manual';
}

/**
 * Detection-rules version. Bump when a new rule assigns fields that older
 * rules left in 'manual', so stored mappings repair themselves once
 * (see `migrateFieldSources`).
 *   v2 · Back/Reverso/Extra → bilingual · Text/Texto → cloze (Cloze models)
 *        · Source/Origen → source
 */
export const FIELD_RULES_VERSION = 2;

/** Does this stored mapping predate the current detection rules? */
function fieldRulesOutdated(m: AnkiMapping): boolean {
  const v = m.fieldRulesVersion;
  return typeof v !== 'number' || v < FIELD_RULES_VERSION;
}

/** What v2 assigns that the old rules left in 'manual' (name → source). */
const NEW_IN_V2: Array<[RegExp, FieldSource]> = [
  [/^(back|reverso)$/, 'bilingual'],
  [/^(text|texto)$/, 'cloze'],
  [/^anverso$/, 'selection'],
  [/\b(source|origen|origin)\b/, 'source'],
];

/**
 * One-time repair of a mapping saved under older rules: any NEW_IN_V2 field
 * still in 'manual' whose CURRENT detection (for its model) yields exactly
 * the v2 source is re-assigned. Every other manual choice is respected, and
 * once stamped with `fieldRulesVersion` it never runs again — a manual
 * chosen later stands. Returns the same object when already current.
 */
export function migrateFieldSources(m: AnkiMapping): AnkiMapping {
  if (!fieldRulesOutdated(m)) return m;
  const fieldSources = { ...m.fieldSources };
  for (const [field, src] of Object.entries(m.fieldSources ?? {})) {
    if (src !== 'manual') continue;
    const n = field.toLowerCase().trim();
    const rule = NEW_IN_V2.find(([re, to]) => re.test(n) && detectFieldSource(field, m.modelName) === to);
    if (rule) fieldSources[field] = rule[1];
  }
  return { ...m, fieldSources, fieldRulesVersion: FIELD_RULES_VERSION };
}

/**
 * Build a complete `fieldSources` mapping for the given Anki fields by
 * applying `detectFieldSource` to each one, while preserving any explicit
 * user choices that already exist in `existing`.
 *
 * @param fields    AnkiConnect field names (`modelFieldNames` response)
 * @param existing  Current `mapping.fieldSources` to honour as overrides
 * @returns         Fresh mapping ready to assign to `ankiMapping.fieldSources`
 */
export function autoMapFields(
  fields: string[],
  existing: Record<string, FieldSource> = {},
  modelName?: string,
): Record<string, FieldSource> {
  const next: Record<string, FieldSource> = {};
  for (const field of fields) {
    next[field] = existing[field] ?? detectFieldSource(field, modelName);
  }
  return next;
}
