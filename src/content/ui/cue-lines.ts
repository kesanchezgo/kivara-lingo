/**
 * The per-line translation units of a cue, in the plate's order.
 *
 * The dual caption translates and caches PER MEMBER LINE, not per cue blob:
 * `SubtitleOverlay` reads the cache per member line during render, and
 * `translationCacheKey` collapses inner whitespace (and trims), so the keys
 * this helper writes are exactly the keys the overlay reads. A long cue the
 * platform split with `<br/>` (`"a\nb"`) must therefore be warmed as TWO
 * units — "a" and "b" — never as the joined "a b", or the prefetch lands under
 * a key the overlay never reads and the translation row arrives a whole round
 * trip late. Measured before the fix: 0/2 cache hits for a two-line cue.
 */
export function cueTranslationLines(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (line) out.push(line);
  }
  return out;
}
