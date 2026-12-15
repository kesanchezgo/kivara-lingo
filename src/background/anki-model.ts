/**
 * ANKI_ENSURE_MODEL's engine: install the KivaraLingo note model when it is
 * missing, idempotently. Both the service worker handler and the save-path
 * rescue (a `model was not found` failure during addNote) call THIS function
 * — one definition, no diverging copies.
 */
import { ankiConnect } from './anki-connect';
import { buildKivaraModel, hasBrokenPictureTemplate, KIVARA_MODEL_NAME } from '../shared/anki-model';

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
      // Repair-in-place: a model installed by an older build may carry the
      // nested-`<img src="{{picture}}">` bug (broken picture markup on every
      // review). Rewrite templates + CSS from the canonical definition —
      // notes are untouched, only the model definition changes.
      try {
        const templates = await ankiConnect.modelTemplates(KIVARA_MODEL_NAME, url, apiKey);
        const broken = templates.find((tpl) => hasBrokenPictureTemplate(tpl.Back ?? ''));
        if (broken) {
          const canonical = buildKivaraModel();
          await ankiConnect.updateModelTemplates(KIVARA_MODEL_NAME, canonical.cardTemplates, url, apiKey);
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
