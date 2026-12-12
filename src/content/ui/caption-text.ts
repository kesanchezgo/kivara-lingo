/**
 * The ONE text rule of the caption, shared by every surface that has to agree on
 * what a cue says: the plate renders it, the rail renders it, and it is the
 * exact key the translation cache is written and read with.
 *
 * It lives in its own module because the two halves must never drift: the warmer
 * that asks a provider for a cue's translation and the plate that reads it back
 * have to name the SAME text, or the warm answer sits under a key nobody reads
 * and the second line arrives a whole round trip late.
 */

/** A line that OPENS a speaker's turn: a dialogue dash or a `NAME:` tag. */
const TURN_LINE = /^[-–—][ \t]*\S|^[\p{Lu}\p{N}][\p{Lu}\p{M}\p{N} .'’&#-]{0,30}:/u;

/**
 * One text rule for BOTH caption surfaces, exactly as in the prototype.
 *
 * `keepNativeLineBreaks` off collapses the track's own wrapping — but a break
 * that starts a SECOND SPEAKER is not wrapping, it is who is talking. Measured
 * on Netflix, one cue holding two turns came out as
 *
 *   -Hands behind your back. You're okay. -Get down. Get down.
 *
 * i.e. two people glued into one sentence, which is also the phrase that got
 * saved. Only those breaks survive; every other one becomes a space.
 */
export function normalizeCaptionText(text: string, keepBreaks: boolean): string {
  if (keepBreaks) return text.replace(/\r\n?/g, '\n');
  return text
    .split(/\r?\n+/)
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .filter(Boolean)
    // The separator is the break itself when a turn opens, a space otherwise:
    // joining with a space first would leave one before the newline.
    .map((line, index) => (index === 0 ? line : `${TURN_LINE.test(line) ? '\n' : ' '}${line}`))
    .join('');
}

/**
 * The translation UNIT of a cue: the whole cue as the plate renders it, as ONE
 * text — never one unit per caption line.
 *
 * The prototype's secondary caption is `Cue.native`, a single string per cue: it
 * wraps by WIDTH, and its line breaks are the ones the subtitle file carries
 * (kept only with `keepNativeLineBreaks`). Asking a provider for "when all this
 * is over," and "you won't have to keep eating junk food" as two separate units
 * broke both promises at once — measured on the owner's Netflix: the answer came
 * back as two hard rows (the platform's wrap frozen into the translation, so the
 * line was two rows under a one-row primary) and each row cost its own round
 * trip, so the second one landed a full provider latency after the first (1.2 s
 * each in the QA provider's log).
 *
 * One cue, one text, one request, one row — the mock's shape.
 */
export function cueTranslationText(text: string): string {
  return normalizeCaptionText(text, false).trim();
}
