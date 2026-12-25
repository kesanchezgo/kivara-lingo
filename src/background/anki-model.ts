/**
 * ANKI_ENSURE_MODEL's engine: install the KivaraLingo note model when it is
 * missing, idempotently, and migrate OFFICIAL older builds in place. Both the
 * service worker handler and the save-path rescue (a `model was not found`
 * failure during addNote) call THIS function — one definition, no diverging
 * copies.
 *
 * Customization protection (Fase 8, audit 2026-12-18): an existing model is
 * only rewritten when it is recognisably an official Kivara build:
 *  - the canonical current templates/CSS (nothing to do), or
 *  - an exact known official legacy fingerprint from Git history (including
 *    the double-header build and the `.kvl-card` alignment) — migrated in
 *    place, notes untouched; unknown shapes are preserved.
 * A stylesheet or template the user customized is PRESERVED; a model with an
 * unrelated field set that merely shares the name is never touched. Missing
 * canonical fields are appended non-destructively (extra user fields and
 * renamed fields keep their data). `restoreKivaraModel()` is the explicit,
 * user-initiated restore that overwrites templates and CSS.
 */
import { ankiConnect } from './anki-connect';
import {
  buildKivaraModel,
  findKnownOfficialCss,
  findKnownOfficialTemplate,
  isCurrentCanonicalCss,
  isCurrentCanonicalTemplate,
  KIVARA_MODEL_FIELDS,
  KIVARA_MODEL_NAME,
} from '../shared/anki-model';
import type { KivaraFrontStyle } from '../shared/types';

export interface EnsureModelResponse {
  ok: boolean;
  /** True when this call actually installed the model. */
  created?: boolean;
  error?: string;
}

async function migrateExistingModel(
  url: string | undefined,
  apiKey: string | undefined,
  forceRestore: boolean,
  frontStyle: KivaraFrontStyle = 'word',
): Promise<EnsureModelResponse> {
  const canonical = buildKivaraModel(frontStyle);

  // --- Phase 1: READ everything first (fail-closed) ---------------------
  // A missing/erroring field, template or styling read must never leave a
  // partial migration behind (field adds happened before template reads in the
  // previous build). No write occurs until every required read succeeded.
  const safe = { ok: true, created: false } as const;
  let isOurs = false;
  let installedList: string[] = [];
  if (typeof ankiConnect.modelFieldNames !== 'function') {
    return { ...safe };
  }
  try {
    const installed = await ankiConnect.modelFieldNames(KIVARA_MODEL_NAME, url, apiKey);
    installedList = Array.isArray(installed) ? installed : [];
    const canonicalSet: Set<string> = new Set(KIVARA_MODEL_FIELDS);
    const genericFields = new Set(['word', 'sentence', 'translation', 'source']);
    const canonicalPresent = installedList.filter((field) => canonicalSet.has(field));
    const distinctivePresent = canonicalPresent.filter((field) => !genericFields.has(field));
    // At least 4 canonical fields and 2 distinctive ones (never generic only).
    isOurs = canonicalPresent.length >= 4 && distinctivePresent.length >= 2;
  } catch {
    return { ...safe }; // field read failed → touch nothing
  }
  if (!isOurs) return { ...safe };

  if (typeof ankiConnect.modelTemplates !== 'function') return { ...safe };
  let templates: Record<string, { Front?: string; Back?: string }> | null = null;
  try {
    templates = await ankiConnect.modelTemplates(KIVARA_MODEL_NAME, url, apiKey);
    if (!templates || typeof templates !== 'object') return { ...safe };
  } catch {
    return { ...safe }; // template read failed → no partial field/template/css writes
  }

  let css: string | undefined;
  if (typeof ankiConnect.modelStyling === 'function') {
    try {
      const styling = await ankiConnect.modelStyling(KIVARA_MODEL_NAME, url, apiKey);
      css = styling?.css;
    } catch {
      return { ...safe }; // styling read failed → never touch anything (fail-closed)
    }
  }

  const entries = Object.entries(templates);
  const singleTemplate = entries.length === 1 && entries[0]![0] === 'Card 1' ? entries[0]![1] : null;
  const knownTemplate = singleTemplate
    ? findKnownOfficialTemplate(singleTemplate.Front ?? '', singleTemplate.Back ?? '')
    : null;
  const templateCurrent = Boolean(
    singleTemplate
    && isCurrentCanonicalTemplate(singleTemplate.Front ?? '', singleTemplate.Back ?? '', frontStyle),
  );
  // Switching the Front style setting between the two official R4B variants is
  // an official migration (never touches a customized template).
  const otherStyle: KivaraFrontStyle = frontStyle === 'word' ? 'word-sentence' : 'word';
  const otherCanonical = buildKivaraModel(otherStyle).cardTemplates[0]!;
  const matchesOtherFrontStyle = Boolean(
    singleTemplate
    && singleTemplate.Front?.trim() === otherCanonical.Front.trim()
    && singleTemplate.Back?.trim() === otherCanonical.Back.trim(),
  );
  const templateLegacyOfficial = Boolean((knownTemplate && !templateCurrent) || matchesOtherFrontStyle);
  const cssCurrent = isCurrentCanonicalCss(css);
  const knownCss = css !== undefined ? findKnownOfficialCss(css) : null;
  const cssLegacyOfficial = Boolean(knownCss && !cssCurrent);

  // --- Phase 2: field migration (non-destructive) -----------------------
  // Only after every read succeeded; add missing canonical fields one by one
  // and abort before any template/CSS write if an add fails.
  const have = new Set(installedList);
  const missingFields = KIVARA_MODEL_FIELDS.filter((field) => !have.has(field));
  if (missingFields.length > 0) {
    if (typeof ankiConnect.modelFieldAdd !== 'function') return { ...safe };
    for (const field of missingFields) {
      try {
        await ankiConnect.modelFieldAdd(KIVARA_MODEL_NAME, field, url, apiKey);
      } catch {
        return { ...safe };
      }
    }
  }

  // --- Phase 3: template / CSS writes -----------------------------------
  const writeTemplates = async () => {
    const byName: Record<string, { Front: string; Back: string }> = {};
    for (const tpl of canonical.cardTemplates) byName[tpl.Name] = { Front: tpl.Front, Back: tpl.Back };
    await ankiConnect.updateModelTemplates(KIVARA_MODEL_NAME, byName, url, apiKey);
  };
  // Fail-closed CSS: only an explicitly read, exact known official stylesheet
  // may be replaced. Missing/unreadable/custom CSS is never overwritten.
  const writeStylingIfSafe = async () => {
    // Missing/unreadable CSS is never overwritten. Explicit restore may
    // overwrite custom CSS it successfully read; automatic migration only
    // replaces an exact known official stylesheet.
    if (css === undefined) return;
    if (!forceRestore && !knownCss) return;
    if (typeof ankiConnect.updateModelStyling !== 'function') return;
    await ankiConnect.updateModelStyling(KIVARA_MODEL_NAME, canonical.css, url, apiKey);
  };

  try {
    if (forceRestore) {
      await writeTemplates();
      await writeStylingIfSafe();
      return { ...safe };
    }
    if (templateLegacyOfficial && singleTemplate) {
      // Exact official known version → migrate template in place; CSS only if
      // it too is an exact known official version.
      await writeTemplates();
      await writeStylingIfSafe();
      return { ...safe };
    }
    if (templateCurrent && cssLegacyOfficial && knownCss) {
      await writeStylingIfSafe();
    }
    return { ...safe };
  } catch {
    // A write failure must not break the save path; no retry.
    return { ...safe };
  }
}

export async function ensureKivaraModel(
  url?: string,
  apiKey?: string,
  frontStyle: KivaraFrontStyle = 'word',
): Promise<EnsureModelResponse> {
  try {
    const names = await ankiConnect.modelNames(url, apiKey);
    if (!names.includes(KIVARA_MODEL_NAME)) {
      await ankiConnect.createModel(buildKivaraModel(frontStyle), url, apiKey);
      return { ok: true, created: true };
    }
    return migrateExistingModel(url, apiKey, false, frontStyle);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Explicit restoration: overwrite the model's templates and stylesheet with
 * the canonical build (and append missing canonical fields). This is the ONLY
 * path that may overwrite user customizations, and it exists so the user can
 * ask for it — `ensureKivaraModel` never does it on its own.
 */
export async function restoreKivaraModel(
  url?: string,
  apiKey?: string,
  frontStyle: KivaraFrontStyle = 'word',
): Promise<EnsureModelResponse> {
  try {
    const names = await ankiConnect.modelNames(url, apiKey);
    if (!names.includes(KIVARA_MODEL_NAME)) {
      await ankiConnect.createModel(buildKivaraModel(frontStyle), url, apiKey);
      return { ok: true, created: true };
    }
    return migrateExistingModel(url, apiKey, true, frontStyle);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
