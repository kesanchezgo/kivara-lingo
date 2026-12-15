/**
 * Mapping step — deck, note type and field mapping (F8; mock view, repo
 * field rules).
 *
 * The deck is the one of the language chosen in the Lang/Level steps
 * (`mapping.decks[lang]`), never a single global deck: level, marks and the
 * check belong to the language, and changing the deck must not move them.
 * The gate in `steps.ts` reads that same per-language entry.
 */
import { KIVARA_MODEL_NAME } from '../../shared/anki-model';
import { t } from '../../shared/i18n';
import { CheckCircle2, Loader2, ChevronRight, LayoutGrid, Wand2, ListChecks, ArrowLeft } from '../../ui/icons';
import type { AnkiMapping, FieldSource } from '../../shared/types';
import { detectFieldSource } from '../../shared/anki-field-detect';
import { deckFor, withDeck } from '../../shared/study/decks';
import { Button, FOCUS, surface } from '../../ui/primitives/settings-primitives';
import { Select, inputLgCls } from '../../ui/primitives/controls';
import { StepSection } from './StepSection';

/** Source picker grouped per the mock — Natives / Multi-source / AI / Other —
 *  the same catalogue and labels as the Cards tab, so a note model with 30+
 *  fields stays scannable. */
const SOURCE_META: Record<FieldSource, { label: string }> = {
  selection: { label: 'cards.wordSelection' },
  cue: { label: 'cards.srcLabelCue' },
  context: { label: 'cards.srcLabelContext' },
  cloze: { label: 'cards.srcLabelCloze' },
  source: { label: 'cards.srcLabelSource' },
  phonetic: { label: 'cards.phonetic' },
  translation: { label: 'cards.translation' },
  bilingual: { label: 'cards.srcLabelBilingual' },
  monolingual: { label: 'cards.srcLabelMonolingual' },
  examples: { label: 'cards.examples' },
  frame: { label: 'cards.srcLabelPicture' },
  'sentence-audio': { label: 'cards.srcLabelSentenceAudio' },
  'word-audio': { label: 'cards.srcLabelWordAudio' },
  'ai-definition': { label: 'cards.aiDefinitionLabel' },
  'ai-synonyms': { label: 'cards.aiSynonymsLabel' },
  'ai-collocations': { label: 'cards.aiCollocationsLabel' },
  'ai-nuance': { label: 'cards.aiNuanceLabel' },
  'ai-register': { label: 'cards.aiRegisterLabel' },
  synonyms: { label: 'cards.synonyms' },
  antonyms: { label: 'cards.antonyms' },
  collocations: { label: 'cards.srcLabelCombos' },
  frequency: { label: 'cards.srcLabelFrequency' },
  etymology: { label: 'cards.etymology' },
  mnemonic: { label: 'cards.mnemonic' },
  image: { label: 'cards.srcLabelImage' },
  'video-link': { label: 'cards.srcLabelVideoLink' },
  dictionary: { label: 'cards.srcLabelDictionary' },
  translate: { label: 'cards.srcLabelTranslate' },
  tabCapture: { label: 'cards.srcLabelTabCapture' },
  tts: { label: 'cards.srcLabelTts' },
  manual: { label: 'cards.srcLabelManual' },
};

const SOURCE_GROUPS: { label: string; options: FieldSource[] }[] = [
  {
    label: 'cards.groupNative',
    options: [
      'selection', 'cue', 'context', 'cloze', 'source', 'phonetic', 'translation', 'bilingual',
      'monolingual', 'examples', 'frame', 'sentence-audio', 'word-audio',
    ],
  },
  {
    label: 'cards.groupMulti',
    options: ['synonyms', 'antonyms', 'collocations', 'frequency', 'etymology', 'image', 'video-link'],
  },
  {
    label: 'cards.groupAi',
    options: ['ai-definition', 'ai-synonyms', 'ai-collocations', 'ai-nuance', 'ai-register', 'mnemonic'],
  },
  {
    label: 'cards.groupOther',
    options: ['manual'],
  },
];

export interface MappingStepProps {
  /** Language being learned: the deck chosen here is ITS deck. */
  lang: string;
  mapping: AnkiMapping;
  setMapping: (m: AnkiMapping) => void;
  decks: string[] | null;
  models: string[] | null;
  fields: string[] | null;
  busy: boolean;
  deckCreateMode: boolean;
  setDeckCreateMode: (v: boolean) => void;
  modelCreateMode: boolean;
  setModelCreateMode: (v: boolean) => void;
  onLoadDecks: () => void;
  onLoadFields: (m: string) => void;
}

export function MappingStep({
  lang, mapping, setMapping, decks, models, fields, busy,
  deckCreateMode, setDeckCreateMode, modelCreateMode, setModelCreateMode,
  onLoadDecks, onLoadFields,
}: MappingStepProps) {
  const deck = deckFor(mapping, lang);
  const setDeck = (d: string) => setMapping(withDeck(mapping, lang, d));
  const deckChosen = Boolean(mapping.decks?.[lang]);

  return (
    <StepSection
      icon={<LayoutGrid size={20} />}
      title={t('onb.deckModelFields')}
      subtitle={t('onb.deckStepDesc')}
    >
      <div
        data-deck-for={lang}
        className={`${surface.group} divide-y divide-black/[0.06] dark:divide-white/[0.065]`}
      >
        {/* Deck */}
        <div className="flex items-start gap-3 px-4 py-4">
          <div className="w-8 h-8 rounded-full bg-indigo-500/[0.10] dark:bg-indigo-400/[0.14] ring-1 ring-inset ring-indigo-500/[0.16] dark:ring-indigo-400/[0.22] text-indigo-600 dark:text-indigo-300 flex items-center justify-center shrink-0 mt-0.5">
            <LayoutGrid size={16} />
          </div>
          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100">
                {t('onb.destDeck', { lang: t(`lang.${lang}`) })}
              </span>
              {deckChosen && !deckCreateMode && <CheckCircle2 size={13} className="text-emerald-500" />}
            </div>
            <div className="flex gap-2">
              {deckCreateMode ? (
                <input
                  type="text"
                  autoFocus
                  value={deck}
                  onChange={(e) => setDeck(e.target.value)}
                  placeholder={t('onb.newDeckPlaceholder')}
                  className={`${inputLgCls} flex-1`}
                />
              ) : (
                <Select
                  data-testid="onboarding-deck-select"
                  aria-label={t('onb.destDeck', { lang: t(`lang.${lang}`) })}
                  value={decks?.includes(deck) ? deck : ''}
                  onChange={(e) => setDeck(e.target.value)}
                  disabled={!decks || decks.length === 0}
                  size="lg"
                  className="flex-1"
                >
                  <option value="">{decks?.length ? t('onb.selectDeck') : t('common.loading')}</option>
                  {(decks ?? []).map((d) => <option key={d} value={d}>{d}</option>)}
                </Select>
              )}
              {/* Same loading convention as the rest: the text stays (accessible
                  name and stable width) and the icon spins beside it. */}
              <Button
                variant="secondary"
                onClick={onLoadDecks}
                disabled={busy}
                aria-busy={busy}
                icon={busy ? <Loader2 size={13} className="animate-spin" /> : undefined}
              >
                {t('onb.refresh')}
              </Button>
            </div>
            <button
              type="button"
              onClick={() => {
                if (deckCreateMode) {
                  setDeckCreateMode(false);
                  if (decks && !decks.includes(deck)) setDeck('');
                } else {
                  setDeckCreateMode(true);
                }
              }}
              className={`text-[12px] text-indigo-600 dark:text-indigo-400 hover:underline rounded-full px-1 -mx-1 ${FOCUS}`}
            >
              {deckCreateMode
                ? <span className="inline-flex items-center gap-1"><ArrowLeft size={12} />{t('onb.chooseExistingDeck')}</span>
                : t('onb.createDeck')}
            </button>
            <p className="text-[12px] leading-[17px] text-zinc-500 dark:text-zinc-400" data-deck-hint>{t('cards.deckLangHint')}</p>
          </div>
        </div>

        {/* Note type */}
        <div className="flex items-start gap-3 px-4 py-4">
          <div className="w-8 h-8 rounded-full bg-indigo-500/[0.10] dark:bg-indigo-400/[0.14] ring-1 ring-inset ring-indigo-500/[0.16] dark:ring-indigo-400/[0.22] text-indigo-600 dark:text-indigo-300 flex items-center justify-center shrink-0 mt-0.5">
            <ListChecks size={16} />
          </div>
          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100">{t('onb.noteModelTitle')}</span>
              {mapping.modelName && !modelCreateMode && <CheckCircle2 size={13} className="text-emerald-500" />}
            </div>
            {modelCreateMode ? (
              // The ONLY model we can install is our own: ANKI_ENSURE_MODEL
              // creates exactly KivaraLingo. A free-text name that it ignores
              // would leave the user with a deck pointing to no model, so the
              // control reads the pinned name and looks like the mock input.
              <input
                type="text"
                readOnly
                autoFocus
                value={KIVARA_MODEL_NAME}
                aria-label={t('onb.noteModelTitle')}
                className={`${inputLgCls} w-full`}
              />
            ) : (
              <Select
                data-testid="onboarding-model-select"
                aria-label={t('onb.noteModelTitle')}
                value={mapping.modelName}
                onChange={(e) => {
                  const m = e.target.value;
                  setMapping({ ...mapping, modelName: m });
                  if (m) onLoadFields(m);
                }}
                disabled={!models || models.length === 0}
                size="lg"
                className="w-full"
              >
                <option value="">{models?.length ? t('ai.selectModel') : t('common.loading')}</option>
                {(models ?? (mapping.modelName ? [mapping.modelName] : [])).map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </Select>
            )}
            <div className="flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  if (modelCreateMode) {
                    setModelCreateMode(false);
                    if (models && !models.includes(mapping.modelName)) setMapping({ ...mapping, modelName: '' });
                  } else {
                    // Pin our model: the install button below creates THIS
                    // model, and its 9 fields are automapped by onLoadFields.
                    setModelCreateMode(true);
                    setMapping({ ...mapping, modelName: KIVARA_MODEL_NAME });
                    onLoadFields(KIVARA_MODEL_NAME);
                  }
                }}
                className={`text-[12px] text-indigo-600 dark:text-indigo-400 hover:underline rounded-full px-1 -mx-1 ${FOCUS}`}
              >
                {modelCreateMode
                  ? <span className="inline-flex items-center gap-1"><ArrowLeft size={12} />{t('onb.chooseExistingModel')}</span>
                  : t('onb.createModel')}
              </button>
              {busy && (
                <span className="inline-flex items-center gap-1.5 text-[12px] text-zinc-500">
                  <Loader2 size={12} className="animate-spin" /> {t('onb.loading')}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Field mapping */}
      {fields && fields.length > 0 && (() => {
        // The Cards tab's resolution, on purpose: a field the user never
        // touched reads as its auto-detected source, and a field they set to
        // «Manual» reads back as manual because the choice is STORED (it used
        // to be deleted, so the Cards tab re-detected it on the next visit).
        const srcOf = (f: string): FieldSource => mapping.fieldSources[f] ?? detectFieldSource(f, mapping.modelName);
        const totalMapped = fields.filter((f) => srcOf(f) !== 'manual').length;
        const autoCount = fields.filter((f) => srcOf(f) !== 'manual' && srcOf(f) === detectFieldSource(f, mapping.modelName)).length;
        return (
          <>
            <div className="flex items-end justify-between gap-3 px-1 pt-4">
              <div>
                <p className="text-[15px] font-semibold tracking-[-0.01em] text-zinc-900 dark:text-white">{t('onb.fieldMapTitle')}</p>
                <p className="text-[12px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                  {t('onb.mappedFmt', { done: totalMapped, total: fields.length })}
                </p>
              </div>
              <span className="inline-flex items-center gap-1 h-6 text-[11px] font-medium text-indigo-600 dark:text-indigo-300 bg-indigo-500/[0.08] dark:bg-indigo-400/[0.12] px-2 rounded-full">
                <Wand2 size={12} /> {t('onb.autoDetectedFmt', { n: autoCount })}
              </span>
            </div>
            <div className={`${surface.group} overflow-hidden`}>
              <div className="divide-y divide-black/[0.06] dark:divide-white/[0.065]">
                {fields.map((field) => {
                  const current: FieldSource = srcOf(field);
                  const isAuto = current !== 'manual' && current === detectFieldSource(field, mapping.modelName);
                  const isManual = current === 'manual';
                  return (
                    <div key={field} className="flex items-center gap-3 px-4 h-[52px]">
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${isManual ? 'bg-zinc-300 dark:bg-zinc-700' : 'bg-emerald-500'}`} />
                      <div className="flex-1 min-w-0 flex items-center gap-2">
                        <span className="text-[13px] font-medium text-zinc-800 dark:text-zinc-200 truncate font-mono">{field}</span>
                        {isAuto && (
                          <span className="text-[12px] font-medium text-indigo-500 dark:text-indigo-400 shrink-0 inline-flex items-center gap-1">
                            <Wand2 size={12} /> auto
                          </span>
                        )}
                      </div>
                      <ChevronRight size={14} className="text-zinc-300 dark:text-zinc-600 shrink-0" />
                      <div className="w-[160px] shrink-0">
                        <Select
                          value={current}
                          onChange={(e) => {
                            // 'manual' is written EXPLICITLY: `undefined` means
                            // "never configured" and both tabs would auto-detect
                            // the field again on their next pass.
                            const src = e.target.value as FieldSource;
                            setMapping({ ...mapping, fieldSources: { ...mapping.fieldSources, [field]: src } });
                          }}
                        >
                          {/* Same catalogue and labels as the Cards tab. */}
                          {SOURCE_GROUPS.map((g) => (
                            <optgroup key={g.label} label={t(g.label)}>
                              {g.options.map((src) => <option key={src} value={src}>{t(SOURCE_META[src].label)}</option>)}
                            </optgroup>
                          ))}
                        </Select>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <p className="text-center text-[12px] leading-[18px] text-zinc-500 dark:text-zinc-400 px-6 pt-1">
              {t('onb.autoDetectedNote')}
            </p>
          </>
        );
      })()}
    </StepSection>
  );
}
