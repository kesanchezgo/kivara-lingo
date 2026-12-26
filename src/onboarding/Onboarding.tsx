/**
 * Onboarding root — the 8-step wizard (F8; docs/REDESIGN-V2.md §5.4, §7 F8).
 *
 * The view is the mock's — 2px progress hairline, a 54px header with the
 * brand, a centred step label/meta and interactive micro-pill stepper, the
 * radial main surface and a 54px footer — while the machine stays the
 * repo's. `steps.ts` owns the order and the lock rules, the root only drives
 * them, and the one side effect that belongs here is the `completed` write
 * when the last regular step emits `done`.
 *
 * The Anki state machine keeps the repo's guards: each ping and each field
 * list carries an id so a late reply from a superseded request cannot
 * overwrite a newer one, and only the latest request owns the busy flag.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../shared/i18n';
import {
  STEPS as OB_STEPS,
  DEMO_URL,
  canAdvance as obCanAdvance,
  nextStepId as obNextStepId,
  prevStepId as obPrevStepId,
  type StepId,
} from './steps';

import { WelcomeStep } from './steps/WelcomeStep';
import { AnkiStep } from './steps/AnkiStep';
import { LevelStep } from './steps/LevelStep';
import { MappingStep } from './steps/MappingStep';
import { AIStep } from './steps/AIStep';
import { DemoStep } from './steps/DemoStep';
import { DoneStep } from './steps/DoneStep';
import { LangStep } from './steps/LangStep';
import { DictStep } from './steps/DictStep';

import { sendMessage } from 'webext-bridge/options';
import { CheckCircle2, ChevronRight, ChevronLeft, Moon, Sun } from '../ui/icons';
import { BrandGlyph } from '../ui/BrandGlyph';
import { TooltipHost } from '../content/ui/TooltipHost';
import { PageToaster } from '../ui/PageToaster';
import { Badge, Button, FOCUS } from '../ui/primitives/settings-primitives';
import { useKivaraStore } from '../shared/use-kivara-store';
import { autoMapFields } from '../shared/anki-field-detect';
import { deckFor } from '../shared/study/decks';
import { useWordStudy } from '../content/ui/study';
import type { AiSettings, AnkiPingResponse, AnkiListsResponse, AnkiFieldsResponse, TranslateSettings } from '../shared/types';

export function Onboarding() {
  const {
    isDarkMode, setIsDarkMode,
    ankiMapping, setAnkiMapping,
    onboarding, setOnboarding,
    ai, setAi,
    translate, setTranslate,
  } = useKivaraStore();

  const [step, setStep] = useState<StepId>('welcome');
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const [direction, setDirection] = useState<1 | -1>(1);
  /**
   * AIStep's handlers run several store writes inside ONE click
   * (`chooseProvider` sets the provider and then the model; a compat preset
   * sets url + model + wire format). Every `setAi({ ...ai, … })` closed over
   * the render's snapshot, so the LAST write restored the fields the first one
   * had just changed — picking a provider left `provider` where it was.
   * A functional patch makes each write compose with the previous one.
   */
  const patchAi = useCallback(
    (patch: Partial<AiSettings>) => setAi((prev) => ({ ...prev, ...patch })),
    [setAi],
  );
  /**
   * The language pair is the same shape: LangStep's swap and its "pick the
   * other slot's language" branch fire BOTH setters inside one click. Today
   * `canSwap` is false (only `en` is learnable and only `es` speaks), so the
   * branch is unreachable — but the moment a second language opens, a
   * `setTranslate({ ...translate, … })` pair from the render's snapshot would
   * have the second write undo the first, leaving the pair on the same
   * language. The functional patch is correct whatever the registry says.
   */
  const patchTranslate = useCallback(
    (patch: Partial<TranslateSettings>) => setTranslate((prev) => ({ ...prev, ...patch })),
    [setTranslate],
  );
  /** The wizard's scrollable body: each step starts at its top. */
  const mainRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => { mainRef.current?.scrollTo({ top: 0 }); }, [step]);
  /** Furthest step the user has reached; the micro-pills only jump back to it
   *  (or forward through the steps whose gate is already satisfied). */
  const [maxVisited, setMaxVisited] = useState(0);
  /** Last ping request issued, so a late reply from a superseded one is dropped. */
  const pingIdRef = useRef(0);
  /** Last field-list request issued — the same idea, per model switch. */
  const fieldIdRef = useRef(0);
  const fieldQueueId = () => ++fieldIdRef.current;
  const [ping, setPing] = useState<{ status: 'idle' | 'pinging' | 'ok' | 'error'; version?: number; error?: string }>({ status: 'idle' });
  const [decks, setDecks] = useState<string[] | null>(null);
  const [models, setModels] = useState<string[] | null>(null);
  const [fields, setFields] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [deckCreateMode, setDeckCreateMode] = useState(false);
  const [modelCreateMode, setModelCreateMode] = useState(false);

  const sourceLang = translate.sourceLang || 'en';
  const targetLang = translate.targetLanguage || 'es';
  // The Level step's evidence, read through the F5 engine: the gate must
  // follow what was actually written, not a local copy.
  const study = useWordStudy(sourceLang);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDarkMode);
    document.documentElement.classList.toggle('light', !isDarkMode);
  }, [isDarkMode]);

  const url = ankiMapping.ankiUrl;
  const apiKey = ankiMapping.apiKey;

  async function runPing() {
    // Tag the run so a stale response cannot overwrite a newer one. The user
    // edits the URL while a previous ping is still in flight (Anki cold takes
    // seconds), and two ticks ago that older `.ok` would land on top of the
    // newer attempt's state — the wizard moved on to a connection that no
    // longer matched what was typed.
    const id = pingIdRef.current + 1;
    pingIdRef.current = id;
    setPing({ status: 'pinging' });
    try {
      const r = (await sendMessage('ANKI_PING', { url, apiKey }, 'background')) as AnkiPingResponse;
      if (id !== pingIdRef.current) return; // superseded while waiting
      if (r.ok) {
        setPing({ status: 'ok', version: r.version });
        // Eagerly load decks + models so the next step is ready instantly.
        void loadDecksAndModels(id);
      } else {
        setPing({ status: 'error', error: r.error });
      }
    } catch (err) {
      if (id !== pingIdRef.current) return; // superseded while waiting
      setPing({ status: 'error', error: err instanceof Error ? err.message : 'unknown' });
    }
  }

  async function loadDecksAndModels(afterPingId = pingIdRef.current) {
    setBusy(true);
    try {
      const r = (await sendMessage('ANKI_DECKS', { url, apiKey }, 'background')) as AnkiListsResponse;
      if (afterPingId !== pingIdRef.current) return; // a newer ping owns the state
      if (r.decks) setDecks(r.decks);
      if (r.models) setModels(r.models);
    } catch (err) {
      // An unhandled rejection here took the whole onboarding wizard down on a
      // cold Anki: the promise from `sendMessage` was floating, so a failed
      // ping on entry left the user on a broken step with no way back.
      if (afterPingId !== pingIdRef.current) return;
      setPing({ status: 'error', error: err instanceof Error ? err.message : 'unknown' });
    } finally {
      // Only the LATEST request owns the busy flag: the earlier one used to
      // clear it while the newer one was still running, so the button looked
      // idle while the wrong list was in flight.
      if (afterPingId === pingIdRef.current) setBusy(false);
    }
  }

  async function loadFields(modelName: string, afterQueueId = fieldIdRef.current) {
    const id = fieldQueueId();
    setBusy(true);
    try {
      const r = (await sendMessage('ANKI_FIELDS', { url, apiKey, modelName }, 'background')) as AnkiFieldsResponse;
      // Tagged, like the pings: the user switches model while the field list
      // for the previous one is still in flight, and the stale reply set
      // `modelName` BACK to a model they had already moved away from.
      if (id !== fieldIdRef.current) return;
      if (r.ok === false || r.error) {
        setFields([]);
        setPing({ status: 'error', error: r.error || 'unknown' });
        return;
      }
      if (r.fields?.length) {
        setFields(r.fields);
        // FUNCTIONAL update: this runs after an await, and `ankiMapping` was
        // captured when the effect started. Spreading the captured object
        // wrote back every edit the user made in between — the same trap
        // `CardsTab` avoids with `(prev) =>`.
        setAnkiMapping((prev) => ({
          ...prev,
          modelName,
          fieldSources: autoMapFields(r.fields!, prev.fieldSources, modelName),
        }));
      } else {
        setFields([]);
      }
    } catch (err) {
      if (id !== fieldIdRef.current) return;
      setFields([]);
      setPing({ status: 'error', error: err instanceof Error ? err.message : 'unknown' });
    } finally {
      // Only the LATEST queued request owns the busy flag: the earlier one
      // used to clear it while the newer one was still running, so the button
      // looked idle while the wrong field list was being fetched.
      if (id === fieldIdRef.current) setBusy(false);
      void afterQueueId;
    }
  }

  // Re-ping when the Anki step opens.
  useEffect(() => {
    if (step === 'anki' && ping.status === 'idle') void runPing();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // Pull fields the first time the mapping step opens with a known model.
  useEffect(() => {
    if (step === 'mapping' && fields == null && ankiMapping.modelName) {
      void loadFields(ankiMapping.modelName);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // If the persisted deck/model name doesn't appear in the lists, switch into
  // "create" mode so the user's value stays editable. The deck is the one of
  // the language being learned (`mapping.decks[lang]`), not a global one.
  const deck = deckFor(ankiMapping, sourceLang);
  useEffect(() => {
    if (decks && deck && !decks.includes(deck)) {
      setDeckCreateMode(true);
    }
  }, [decks, deck]);
  useEffect(() => {
    if (models && ankiMapping.modelName && !models.includes(ankiMapping.modelName)) {
      setModelCreateMode(true);
    }
  }, [models, ankiMapping.modelName]);

  function next() {
    // `done` is terminal. Keeping this guard explicit prevents a future
    // refactor from refreshing completedAt if a terminal CTA is added.
    if (step === 'done') return;
    // Leaving the mapping step with a TYPED (new) deck or model: ask Anki to
    // create them NOW, so the first save does not die on "deck/model was not
    // found". The save path also rescues both failures (round 11) — this is
    // the eager path so the user leaves the wizard with everything in place.
    if (step === 'mapping') {
      void (async () => {
        try {
          if (deckCreateMode && deck.trim()) {
            await sendMessage('ANKI_CREATE_DECK', { deckName: deck.trim() }, 'background');
          }
          if (modelCreateMode) {
            const r = (await sendMessage('ANKI_ENSURE_MODEL', {}, 'background')) as { ok?: boolean };
            // The installed model's 9 fields automap here: the step's field
            // list was empty (the model did not exist to query).
            if (r?.ok) await loadFields(ankiMapping.modelName || 'KivaraLingo');
          }
        } catch {
          // A failed creation is non-fatal here: the save path rescues the
          // same failures, and Anki errors surface on the first save.
        }
      })();
    }
    // steps.ts owns the ordering; the `completed` write stays here because
    // the pure function only returns the id and this is the one side effect
    // that belongs to the root — it IS the onboarding's whole point.
    const n = obNextStepId(step);
    setDirection(1);
    if (n === 'done' && !onboarding.completed) {
      // Last regular step ('demo') → mark complete and slide into 'done'.
      setOnboarding({ completed: true, completedAt: Date.now() });
    }
    setStep(n);
    const idx = OB_STEPS.findIndex((s) => s.id === n);
    if (idx > maxVisited) setMaxVisited(idx);
  }

  function prev() {
    const n = obPrevStepId(step);
    // `n === step` means there is nowhere to go: welcome, or done.
    if (n === step) return;
    setDirection(-1);
    setStep(n);
  }

  // tabs.create rejects asynchronously — a sync try/catch never sees it, so
  // the awaited call is what the catch guards.
  async function openDemo() {
    try {
      await chrome.tabs.create({ url: DEMO_URL });
      window.close();
    } catch {
      window.open(DEMO_URL, '_blank', 'noopener');
    }
  }

  function skipAll() {
    setOnboarding({ completed: true, completedAt: Date.now() });
    try {
      window.close();
    } catch {
      /* ignore */
    }
  }

  // Block "Siguiente" until each step's preconditions are met.
  // The lock rules live in steps.ts; the buttons ask that, not a copy.
  const canAdvance = obCanAdvance(step, {
    ping,
    ankiMapping: {
      deckName: ankiMapping.deckName,
      modelName: ankiMapping.modelName,
      decks: ankiMapping.decks,
    },
    lang: sourceLang,
    level: {
      selfLevel: study.profile.selfLevel,
      tested: Boolean(study.profile.vocabTest),
    },
  });

  const stepIndex = OB_STEPS.findIndex((s) => s.id === step);
  const currentStep = stepIndex >= 0 ? OB_STEPS[stepIndex] : null;
  const progressPct = step === 'done' ? 100 : Math.round(((stepIndex + 1) / OB_STEPS.length) * 100);
  const levelDone = Boolean(study.profile.selfLevel) || Boolean(study.profile.vocabTest);
  const ankiDone = ping.status === 'ok';
  const mappingDone = Boolean(deck && ankiMapping.modelName);
  /** The mock's jump rule: back is always open, forward only through the
   *  gates already satisfied (or the first three steps, which have none). */
  const canJumpTo = (idx: number) => {
    if (step === 'done' || idx <= stepIndex || idx <= maxVisited) return true;
    if (idx <= 2) return true;
    if (idx === 3) return levelDone;
    if (idx === 4) return levelDone && ankiDone;
    return levelDone && ankiDone && mappingDone;
  };

  return (
    <div
      ref={setRootEl}
      className={`kvl-ui fixed inset-0 z-[100] flex flex-col ${isDarkMode ? 'dark bg-[#0c0c10] text-zinc-100' : 'light bg-[#f5f6f9] text-zinc-900'}`}
      style={{ colorScheme: isDarkMode ? 'dark' : 'light' }}
    >
      <TooltipHost roots={[rootEl]} />
      <PageToaster theme={isDarkMode ? 'dark' : 'light'} />
      {/* Continuous 2px signature progress hairline */}
      <div className="h-[2px] w-full shrink-0 bg-black/[0.07] dark:bg-white/[0.08] overflow-hidden" aria-hidden="true">
        <div
          className="h-full bg-gradient-to-r from-indigo-600 via-indigo-500 to-violet-500 transition-[width] duration-300 ease-out"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Header — 54px, brand left, step label/meta centred, theme/skip right */}
      <header className="shrink-0 border-b border-black/[0.065] dark:border-white/[0.065] bg-[#f5f6f9] dark:bg-[#0c0c10] px-6 h-[54px] grid grid-cols-[1fr_auto_1fr] items-center gap-4">
        <div className="flex items-center gap-2.5 min-w-0">
          {/* Icon-only, no KivaraLingoLogo to avoid double name */}
          <div className="w-7.5 h-7.5 rounded-full bg-gradient-to-b from-indigo-500 to-indigo-600 shadow-[inset_0_1px_0_rgba(255,255,255,.26),0_4px_12px_-3px_rgba(79,70,229,.5)] flex items-center justify-center shrink-0">
            <BrandGlyph size={14} className="text-white" />
          </div>
          <div className="kvl-display text-[14.5px] font-semibold text-zinc-900 dark:text-white leading-5 whitespace-nowrap">
            Kivara <span className="text-indigo-600 dark:text-indigo-400">Lingo</span>
          </div>
        </div>

        {/* Centred step label + micro-pills */}
        <div className="flex flex-col items-center justify-center gap-1.5">
          {currentStep ? (
            <div className="flex items-center gap-1.5">
              <span className="kvl-num text-[11.5px] font-semibold text-zinc-500 dark:text-zinc-400">
                {stepIndex + 1} / {OB_STEPS.length}
              </span>
              <span className="hidden sm:inline text-zinc-300 dark:text-zinc-600 text-[11px]" aria-hidden="true">·</span>
              <span className="hidden sm:inline kvl-control-text text-[12px] font-semibold text-zinc-800 dark:text-zinc-100">
                {t(currentStep.label)}
              </span>
              {currentStep.recommended && <Badge tone="amber">{t('onb.recommendedTag')}</Badge>}
              {currentStep.optional && <Badge>{t('onb.optionalTag')}</Badge>}
            </div>
          ) : (
            <span className="kvl-control-text inline-flex items-center gap-1.5 text-[12px] font-semibold text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 size={13} /> {t('onb.allSet')}
            </span>
          )}
          <div className="flex items-center gap-1" role="navigation" aria-label={t('onb.configInit')}>
            {OB_STEPS.map((s, i) => {
              const done = step === 'done' || i < stepIndex;
              const active = i === stepIndex;
              const unlocked = canJumpTo(i);
              return (
                <button
                  key={s.id}
                  type="button"
                  disabled={!unlocked}
                  data-testid={`onboarding-step-${s.id}`}
                  data-step-state={done ? 'done' : active ? 'active' : 'pending'}
                  data-step-index={i}
                  title={`${i + 1}. ${t(s.label)}`}
                  aria-label={`${i + 1}. ${t(s.label)}`}
                  aria-current={active ? 'step' : undefined}
                  onClick={() => {
                    if (!unlocked || active) return;
                    setDirection(i > stepIndex ? 1 : -1);
                    setMaxVisited((m) => Math.max(m, i));
                    setStep(s.id);
                  }}
                  className={`h-1.5 rounded-full transition-[width,background-color] duration-300 ${FOCUS} ${
                    active
                      ? 'w-6 bg-indigo-600 dark:bg-indigo-400'
                      : done
                        ? 'w-2.5 bg-indigo-500/55 dark:bg-indigo-400/50 hover:bg-indigo-600 dark:hover:bg-indigo-300 cursor-pointer'
                        : unlocked
                          ? 'w-2 bg-black/[0.14] dark:bg-white/[0.16] hover:bg-black/[0.28] dark:hover:bg-white/[0.30] cursor-pointer'
                          : 'w-2 bg-black/[0.08] dark:bg-white/[0.09] cursor-not-allowed'
                  }`}
                />
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-end gap-1">
          <Button
            variant="ghost"
            onClick={() => setIsDarkMode(!isDarkMode)}
            aria-label={t('popup.theme', { mode: isDarkMode ? t('popup.theme.light') : t('popup.theme.dark') })}
            title={t('popup.theme', { mode: isDarkMode ? t('popup.theme.light') : t('popup.theme.dark') })}
            icon={isDarkMode ? <Sun size={15} /> : <Moon size={15} />}
            className="!w-7.5 !h-7.5 !px-0"
          />
          <Button variant="ghost" size="sm" onClick={skipAll} className="duration-150">
            {t('onb.skip')} <ChevronRight size={14} />
          </Button>
        </div>
      </header>

      {/* Main content (animated step transition) */}
      <main ref={mainRef} className="flex-1 overflow-y-auto overflow-x-hidden kvl-scroll bg-[radial-gradient(56%_42%_at_50%_0%,rgba(99,102,241,0.06),transparent)] dark:bg-[radial-gradient(56%_42%_at_50%_0%,rgba(129,140,248,0.075),transparent)]">
        <div key={step} className={direction === 1 ? 'sl-animate-step-fwd' : 'sl-animate-step-back'}>
          <div className="max-w-xl mx-auto px-6 py-7">
            {step === 'welcome' && <WelcomeStep steps={OB_STEPS.length} />}
            {step === 'lang' && (
              <LangStep
                sourceLang={sourceLang}
                setSourceLang={(v) => patchTranslate({ sourceLang: v })}
                targetLang={targetLang}
                setTargetLang={(v) => patchTranslate({ targetLanguage: v })}
              />
            )}
            {step === 'level' && <LevelStep sourceLang={sourceLang} />}
            {step === 'anki' && (
              <AnkiStep
                mapping={ankiMapping}
                setMapping={setAnkiMapping}
                ping={ping}
                onRunPing={() => void runPing()}
              />
            )}
            {step === 'mapping' && (
              <MappingStep
                lang={sourceLang}
                mapping={ankiMapping}
                setMapping={setAnkiMapping}
                decks={decks}
                models={models}
                fields={fields}
                busy={busy}
                deckCreateMode={deckCreateMode}
                setDeckCreateMode={setDeckCreateMode}
                modelCreateMode={modelCreateMode}
                setModelCreateMode={setModelCreateMode}
                onLoadDecks={() => void loadDecksAndModels()}
                onLoadFields={(m) => void loadFields(m)}
              />
            )}
            {step === 'dict' && <DictStep />}
            {step === 'ai' && (
              <AIStep
                aiProvider={ai.provider}
                setAiProvider={(v) => patchAi({ provider: v })}
                aiApiKey={ai.apiKey}
                setAiApiKey={(v) => patchAi({ apiKey: v })}
                aiModel={ai.model}
                setAiModel={(v) => patchAi({ model: v })}
                aiEnrichOnSave={ai.enrichOnSave}
                setAiEnrichOnSave={(v) => patchAi({ enrichOnSave: v })}
                aiEnrichOnHover={ai.enrichOnHover}
                setAiEnrichOnHover={(v) => patchAi({ enrichOnHover: v })}
                aiCacheTtlDays={ai.cacheTtlDays}
                setAiCacheTtlDays={(v) => patchAi({ cacheTtlDays: v })}
                aiBaseUrl={ai.baseUrl ?? ''}
                setAiBaseUrl={(v) => patchAi({ baseUrl: v })}
                aiApiFormat={ai.apiFormat ?? 'openai-chat'}
                setAiApiFormat={(v) => patchAi({ apiFormat: v })}
              />
            )}
            {step === 'demo' && <DemoStep />}
            {step === 'done' && (
              <DoneStep
                completedAt={onboarding.completedAt}
                onComplete={openDemo}
                sourceLang={sourceLang}
                targetLang={targetLang}
                mapping={ankiMapping}
                aiProvider={ai.provider}
              />
            )}
          </div>
        </div>
      </main>

      {/* Navigation footer — same 54px chrome as the header */}
      <footer className="shrink-0 border-t border-black/[0.065] dark:border-white/[0.065] bg-[#f5f6f9] dark:bg-[#0c0c10] h-[54px]">
        <div className="max-w-xl mx-auto px-6 h-full flex items-center justify-between gap-4">
          <Button
            variant="secondary"
            aria-label={t('common.back')}
            data-testid="onboarding-back"
            onClick={prev}
            disabled={step === 'welcome' || step === 'done'}
            icon={<ChevronLeft size={14} />}
          >
            {t('common.back')}
          </Button>

          {step !== 'done' && (
            <div className="flex items-center gap-3">
              {step === 'anki' && ping.status !== 'ok' && (
                <span className="text-[12px] text-zinc-400 dark:text-zinc-500 hidden sm:block">
                  {t('onb.confirmAnki')}
                </span>
              )}
              {step === 'mapping' && !canAdvance && (
                <span className="text-[12px] text-zinc-400 dark:text-zinc-500 hidden sm:block">
                  {t('onb.pickDeckModel')}
                </span>
              )}
              {step === 'level' && !canAdvance && (
                <span className="text-[12px] text-zinc-400 dark:text-zinc-500 hidden sm:block">
                  {t('onb.pickLevel')}
                </span>
              )}
              {(step === 'dict' || step === 'ai') && (
                <span className="text-[12px] text-zinc-400 dark:text-zinc-500 hidden sm:block">
                  {step === 'dict' ? t('onb.recommendedLater') : t('onb.optionalStep')}
                </span>
              )}
              <Button
                variant="primary"
                aria-label={step === 'demo' ? t('onb.startAction') : t('onb.nextAction')}
                data-testid="onboarding-next"
                onClick={next}
                disabled={!canAdvance}
              >
                {step === 'demo' ? t('onb.startAction') : t('onb.nextAction')}
                <ChevronRight size={14} />
              </Button>
            </div>
          )}
        </div>
      </footer>
    </div>
  );
}
