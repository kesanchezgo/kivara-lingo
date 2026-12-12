/**
 * "This is not a translation, it is the source text handed back."
 *
 * A provider that has no answer for a text — a quota spent, an untranslatable
 * token, a stub endpoint — often returns the input unchanged, sometimes with
 * the target language glued in front as a label. Measured in the owner's
 * profile: the second caption line read
 *
 *   «es» when all this is over, you won't have to keep eating junk food
 *
 * i.e. the ENGLISH source with an `es` tag in front of it, in two rows. The
 * plate's own guard (`normalized !== line`) only caught the bare echo, so the
 * labelled one was cached and served for the rest of the session.
 *
 * Two rules, one module, used by the provider chain (reject the step and fall
 * through to the next provider) and by the caption cache (never store it, never
 * serve it): a translation identical to its source is not a translation.
 */

/** A language tag a provider glues in front of the text: `«es»`, `[es]`, `(en)`, `es:`. */
const LANGUAGE_TAG = /^\s*(?:[«"“[(]\s*[a-z]{2,3}(?:[-_][a-z0-9]{2,4})*\s*[»"”\])]|[a-z]{2,3}\s*[:=]\s*)/i;

/** Drop the leading language label(s) — providers can stack one per attempt. */
export function stripLanguageTag(text: string): string {
  let out = text.trim();
  for (let pass = 0; pass < 3; pass += 1) {
    const next = out.replace(LANGUAGE_TAG, '').trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Case, whitespace and edge punctuation are not information. */
function comparable(text: string): string {
  return stripLanguageTag(text)
    .toLowerCase()
    .replace(/[\s\u00a0]+/g, ' ')
    .replace(/^[\s.,;:!?¡¿…—–-]+/, '')
    .replace(/[\s.,;:!?¡¿…—–-]+$/, '')
    .trim();
}

/**
 * True when the "translation" is the source text (labelled or not). An empty
 * answer is NOT an echo: that case has its own (empty-answer) handling.
 */
export function isEchoTranslation(
  translated: string | null | undefined,
  source: string,
): boolean {
  const answer = comparable(translated ?? '');
  if (!answer) return false;
  return answer === comparable(source);
}
