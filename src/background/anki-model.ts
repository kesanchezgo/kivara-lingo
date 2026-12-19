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
 *  - a known legacy official shape (`.kvl-card`, nested `<img src="{{picture}}">`,
 *    double-header `{{FrontSide}}<hr id="answer">{{word}}`, legacy `.kvl-card`
 *    stylesheet) — migrated in place, notes untouched.
 * A stylesheet or template the user customized is PRESERVED; a model with an
 * unrelated field set that merely shares the name is never touched. Missing
 * canonical fields are appended non-destructively (extra user fields and
 * renamed fields keep their data). `restoreKivaraModel()` is the explicit,
 * user-initiated restore that overwrites templates and CSS.
 */
import { ankiConnect } from './anki-connect';
import {
  buildKivaraModel,
  KIVARA_MODEL_FIELDS,
  KIVARA_MODEL_NAME,
} from '../shared/anki-model';

export interface EnsureModelResponse {
  ok: boolean;
  /** True when this call actually installed the model. */
  created?: boolean;
  error?: string;
}

/** Known legacy official template shapes (pre-`.kvl-shell` builds and the two
 * bugs fixed in the previous rounds). */
function isLegacyOfficialTemplate(tpl: { Front?: string; Back?: string } | undefined): boolean {
  const back = tpl?.Back ?? '';
  const front = tpl?.Front ?? '';
  if (!back) return false;
  if (back.includes('kvl-card') || front.includes('kvl-card')) return true;
  if (back.includes('src="{{picture}}"')) return true;
  if (back.includes('{{FrontSide}}<hr id="answer">{{word}}')) return true;
  return false;
}

function isCanonicalTemplate(
  templates: Record<string, { Front: string; Back: string }> | undefined,
  canonical: ReturnType<typeof buildKivaraModel>,
): boolean {
  const entries = Object.values(templates ?? {});
  if (entries.length === 0) return false;
  return entries.every((tpl) => {
    const expected = canonical.cardTemplates.find((c) => c.Front === tpl.Front && c.Back === tpl.Back);
    return Boolean(expected);
  });
}

function isLegacyOfficialCss(css: string | undefined): boolean {
  return Boolean(css && css.includes('kvl-card'));
}

function sameCss(a: string | undefined, b: string): boolean {
  return (a ?? '').trim() === b.trim();
}

async function migrateExistingModel(
  url: string | undefined,
  apiKey: string | undefined,
  forceRestore: boolean,
): Promise<EnsureModelResponse> {
  const canonical = buildKivaraModel();

  // --- Field migration (non-destructive) -------------------------------
  // Only a model that already carries at least one canonical field is ours
  // (possibly a legacy build, possibly with extra/renamed user fields). A
  // model whose fields are unrelated merely shares the name: never touch it.
  let isOurs = true;
  try {
    if (typeof ankiConnect.modelFieldNames === 'function') {
      const installed = await ankiConnect.modelFieldNames(KIVARA_MODEL_NAME, url, apiKey);
      const installedList = installed ?? [];
      const canonicalSet: Set<string> = new Set(KIVARA_MODEL_FIELDS);
      const hasCanonical = installedList.some((field) => canonicalSet.has(field));
      if (!hasCanonical) {
        isOurs = false;
      } else if (typeof ankiConnect.modelFieldAdd === 'function') {
        const have = new Set(installedList);
        for (const field of KIVARA_MODEL_FIELDS) {
          if (have.has(field)) continue;
          await ankiConnect.modelFieldAdd(KIVARA_MODEL_NAME, field, url, apiKey);
          have.add(field);
        }
      }
    }
  } catch {
    // Best-effort: a field read/add failure must not break the save path.
  }
  if (!isOurs) return { ok: true, created: false };

  // --- Template / stylesheet classification ----------------------------
  try {
    const templates = await ankiConnect.modelTemplates(KIVARA_MODEL_NAME, url, apiKey);
    const styling = typeof ankiConnect.modelStyling === 'function'
      ? await ankiConnect.modelStyling(KIVARA_MODEL_NAME, url, apiKey)
      : null;
    const css = styling?.css;

    const templateCanonical = isCanonicalTemplate(templates, canonical);
    const templateLegacy = Object.values(templates ?? {}).some((tpl) => isLegacyOfficialTemplate(tpl));
    const cssCanonical = sameCss(css, canonical.css);
    const cssLegacy = isLegacyOfficialCss(css);

    if (forceRestore) {
      const byName: Record<string, { Front: string; Back: string }> = {};
      for (const tpl of canonical.cardTemplates) byName[tpl.Name] = { Front: tpl.Front, Back: tpl.Back };
      await ankiConnect.updateModelTemplates(KIVARA_MODEL_NAME, byName, url, apiKey);
      await ankiConnect.updateModelStyling(KIVARA_MODEL_NAME, canonical.css, url, apiKey);
      return { ok: true, created: false };
    }

    if (templateLegacy && !templateCanonical) {
      const byName: Record<string, { Front: string; Back: string }> = {};
      for (const tpl of canonical.cardTemplates) byName[tpl.Name] = { Front: tpl.Front, Back: tpl.Back };
      await ankiConnect.updateModelTemplates(KIVARA_MODEL_NAME, byName, url, apiKey);
      // The stylesheet follows the template migration ONLY when it is the
      // matching legacy official stylesheet, already canonical, or unreadable
      // (an older client without modelStyling). A user's custom CSS is
      // preserved.
      if (cssLegacy || cssCanonical || css === undefined) {
        await ankiConnect.updateModelStyling(KIVARA_MODEL_NAME, canonical.css, url, apiKey);
      }
      return { ok: true, created: false };
    }

    // Canonical template + legacy official CSS → migrate CSS only.
    if (templateCanonical && cssLegacy) {
      await ankiConnect.updateModelStyling(KIVARA_MODEL_NAME, canonical.css, url, apiKey);
    }
    // Canonical template + custom CSS → preserve. Custom template → preserve.
  } catch {
    // Best-effort: a template read failure must not turn a working save path
    // into an error.
  }
  return { ok: true, created: false };
}

export async function ensureKivaraModel(url?: string, apiKey?: string): Promise<EnsureModelResponse> {
  try {
    const names = await ankiConnect.modelNames(url, apiKey);
    if (!names.includes(KIVARA_MODEL_NAME)) {
      await ankiConnect.createModel(buildKivaraModel(), url, apiKey);
      return { ok: true, created: true };
    }
    return migrateExistingModel(url, apiKey, false);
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
export async function restoreKivaraModel(url?: string, apiKey?: string): Promise<EnsureModelResponse> {
  try {
    const names = await ankiConnect.modelNames(url, apiKey);
    if (!names.includes(KIVARA_MODEL_NAME)) {
      await ankiConnect.createModel(buildKivaraModel(), url, apiKey);
      return { ok: true, created: true };
    }
    return migrateExistingModel(url, apiKey, true);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
