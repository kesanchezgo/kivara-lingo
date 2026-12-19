/**
 * ANKI_ENSURE_MODEL's engine: install the KivaraLingo note model when it is
 * missing, idempotently. Both the service worker handler and the save-path
 * rescue (a `model was not found` failure during addNote) call THIS function
 * — one definition, no diverging copies.
 */
import { ankiConnect } from './anki-connect';
import {
  buildKivaraModel,
  needsKivaraStylingRepair,
  needsKivaraTemplateRepair,
  KIVARA_MODEL_FIELDS,
  KIVARA_MODEL_NAME,
} from '../shared/anki-model';

export interface EnsureModelResponse {
  ok: boolean;
  /** True when this call actually installed the model. */
  created?: boolean;
  error?: string;
}

export async function ensureKivaraModel(url?: string, apiKey?: string): Promise<EnsureModelResponse> {
  try {
    const names = await ankiConnect.modelNames(url, apiKey);
    if (names.includes(KIVARA_MODEL_NAME)) {
      // Field migration (bloque 1): a model installed by an older build only
      // has the 9 base fields. Append any missing canonical field IN ORDER
      // via modelFieldAdd — non-destructive, existing notes keep their data.
      // Best-effort: a mock/older client without modelFieldNames must not
      // break the save path.
      try {
        if (typeof ankiConnect.modelFieldNames === 'function') {
          const installed = await ankiConnect.modelFieldNames(KIVARA_MODEL_NAME, url, apiKey);
          const have = new Set(installed ?? []);
          for (const field of KIVARA_MODEL_FIELDS) {
            if (have.has(field)) continue;
            if (typeof ankiConnect.modelFieldAdd === 'function') {
              await ankiConnect.modelFieldAdd(KIVARA_MODEL_NAME, field, url, apiKey);
              have.add(field);
            }
          }
        }
      } catch {
        // The field migration is best-effort: a read/add failure must not
        // turn a working save path into an error.
      }
      // Repair-in-place: a model installed by an older build may carry the
      // nested-`<img src="{{picture}}">` bug, the double-header variant, or
      // the pre-`.kvl-shell` template. Rewrite templates + CSS from the
      // canonical definition — notes are untouched, only the model definition
      // changes. `modelTemplates` returns an OBJECT keyed by template name
      // (real v6 shape). The stylesheet is checked SEPARATELY: a canonical
      // template with a foreign/empty CSS still renders as a bare note, and
      // that case must not rewrite templates the user may have edited.
      try {
        const templates = await ankiConnect.modelTemplates(KIVARA_MODEL_NAME, url, apiKey);
        const templateBroken = Object.values(templates ?? {}).some(
          (tpl) => needsKivaraTemplateRepair(tpl?.Back ?? '', tpl?.Front),
        );
        let stylingBroken = false;
        if (typeof ankiConnect.modelStyling === 'function') {
          const styling = await ankiConnect.modelStyling(KIVARA_MODEL_NAME, url, apiKey);
          stylingBroken = needsKivaraStylingRepair(styling?.css);
        }
        if (templateBroken || stylingBroken) {
          const canonical = buildKivaraModel();
          if (templateBroken) {
            const byName: Record<string, { Front: string; Back: string }> = {};
            for (const tpl of canonical.cardTemplates) byName[tpl.Name] = { Front: tpl.Front, Back: tpl.Back };
            await ankiConnect.updateModelTemplates(KIVARA_MODEL_NAME, byName, url, apiKey);
          }
          await ankiConnect.updateModelStyling(KIVARA_MODEL_NAME, canonical.css, url, apiKey);
        }
      } catch {
        // The repair is best-effort: a template read failure must not turn a
        // working save path into an error.
      }
      return { ok: true, created: false };
    }
    await ankiConnect.createModel(buildKivaraModel(), url, apiKey);
    return { ok: true, created: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
