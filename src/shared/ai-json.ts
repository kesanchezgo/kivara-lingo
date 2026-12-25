/**
 * Pure helpers for AI JSON payloads.
 *
 * Kept in `shared` so both the service-worker provider calls and the
 * lookahead parser use the SAME extraction rules without a background import
 * leaking into shared/content code.
 */

/**
 * Return the first balanced `{...}` object found in `text`, respecting quoted
 * strings and escapes. Trailing commentary (even with braces) or a second JSON
 * object no longer corrupts the slice.
 */
function firstBalancedObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Strip reasoning blocks (` thinking…</think>`, common in DeepSeek/R1-style
 * models) and ```json fences, then return the JSON object slice.
 */
export function extractJsonBlock(text: string): string {
  const withoutThinking = String(text ?? '')
    .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '')
    .trim();
  const fence = withoutThinking.match(/```(?:json)?\s*([\s\S]+?)\s*```/i);
  const source = fence ? fence[1]!.trim() : withoutThinking;
  const balanced = firstBalancedObject(source);
  if (balanced) return balanced;
  const first = source.indexOf('{');
  const last = source.lastIndexOf('}');
  if (first !== -1 && last !== -1 && last > first) {
    return source.slice(first, last + 1);
  }
  return source;
}
