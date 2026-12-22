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
      const genericFields = new Set(['word', 'sentence', 'translation', 'source']);
      const canonicalPresent = installedList.filter((field) => canonicalSet.has(field));
      const distinctivePresent = canonicalPresent.filter((field) => !genericFields.has(field));
      // R4A Bloque 8: no basta con compartir un campo genérico (`word`/
      // `sentence`): el modelo debe mostrar la huella de campos de Kivara
      // (varios canónicos + al menos dos distintivos) para considerarlo propio.
      if (canonicalPresent.length < 4 || distinctivePresent.length < 2) {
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

    const entries = Object.entries(templates ?? {});
    const singleTemplate = entries.length === 1 && entries[0]![0] === 'Card 1' ? entries[0]![1] : null;
    const knownTemplate = singleTemplate
      ? findKnownOfficialTemplate(singleTemplate.Front ?? '', singleTemplate.Back ?? '')
      : null;
    const templateCurrent = Boolean(
      singleTemplate
      && isCurrentCanonicalTemplate(singleTemplate.Front ?? '', singleTemplate.Back ?? ''),
    );
    const templateLegacyOfficial = Boolean(knownTemplate && !templateCurrent);
    const cssCurrent = isCurrentCanonicalCss(css);
    const knownCss = findKnownOfficialCss(css);
    const cssLegacyOfficial = Boolean(knownCss && !cssCurrent);

    if (forceRestore) {
      const byName: Record<string, { Front: string; Back: string }> = {};
      for (const tpl of canonical.cardTemplates) byName[tpl.Name] = { Front: tpl.Front, Back: tpl.Back };
      await ankiConnect.updateModelTemplates(KIVARA_MODEL_NAME, byName, url, apiKey);
      await ankiConnect.updateModelStyling(KIVARA_MODEL_NAME, canonical.css, url, apiKey);
      return { ok: true, created: false };
    }

    if (templateLegacyOfficial && singleTemplate) {
      // Versión oficial conocida (firma exacta): migrar plantilla en sitio.
      const byName: Record<string, { Front: string; Back: string }> = {};
      for (const tpl of canonical.cardTemplates) byName[tpl.Name] = { Front: tpl.Front, Back: tpl.Back };
      await ankiConnect.updateModelTemplates(KIVARA_MODEL_NAME, byName, url, apiKey);
      // El CSS solo sigue si es una versión oficial conocida (o ilegible). Un
      // CSS personalizado se preserva.
      if (css === undefined || knownCss) {
        await ankiConnect.updateModelStyling(KIVARA_MODEL_NAME, canonical.css, url, apiKey);
      }
      return { ok: true, created: false };
    }

    // Plantilla canónica actual + CSS oficial antiguo conocido → solo CSS.
    if (templateCurrent && cssLegacyOfficial && knownCss) {
      await ankiConnect.updateModelStyling(KIVARA_MODEL_NAME, canonical.css, url, apiKey);
    }
    // Plantilla personalizada/desconocida → se preserva TODO (y se ofrece
    // actualización explícita con restoreKivaraModel). CSS personalizado con
    // plantilla canónica → se preserva.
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
