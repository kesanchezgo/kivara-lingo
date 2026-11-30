/**
 * An extension page must not drag in the CONTENT-SCRIPT transport.
 *
 * `webext-bridge`'s content-script entry opens its persistent port with an
 * EMPTY endpoint name (`createPersistentPort()` — `dist/content-script.js:16`),
 * and the library's background listener only falls back to the sender's tab
 * when that name is empty:
 *
 *   connArgs.endpointName ||= formatEndpoint({
 *     context: 'content-script',
 *     tabId: incomingPort.sender.tab.id,   // ← a popup has no tab
 *   })
 *
 * A popup therefore crashes the worker on connect ("Error in event handler ...
 * reading 'id'", PR #179) as soon as a shared component pulls that entry into
 * its bundle. The library already has the right answer for extension pages —
 * `webext-bridge/popup` connects as `createPersistentPort('popup')`, so the
 * fallback is never taken — so the rule is structural: the popup's import graph
 * must not reach `webext-bridge/content-script` at all.
 *
 * This walks the popup's RELATIVE imports (the edges that decide what ships in
 * its chunk) and names the module that leaks it. Options and onboarding share
 * the same wart through the settings components; they are listed as the next
 * entries once their transport is injected.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const FORBIDDEN = 'webext-bridge/content-script';

/** Entries that must stay free of the content-script transport. */
const ENTRIES = ['src/popup/Popup.tsx'];

function resolve(from: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(from), specifier);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ]) {
    // A bare directory is not a module: `../ui/icons` is a folder with an index.
    if (!existsSync(candidate) || !statSync(candidate).isFile()) continue;
    if (candidate.endsWith('.css')) continue;
    return candidate;
  }
  return null;
}

/** Every relative module import reachable from `entry`, with the edge that got there. */
function reachable(entry: string): Map<string, string> {
  const root = path.resolve(ROOT, entry);
  const seen = new Map<string, string>([[root, '<entry>']]);
  const queue = [root];
  while (queue.length) {
    const file = queue.shift()!;
    const source = readFileSync(file, 'utf8');
    for (const line of source.split('\n')) {
      const trimmed = line.trim();
      // Type-only imports are erased, so they ship nothing.
      if (/^import\s+type\b/.test(trimmed)) continue;
      const match = /^import\s[^'"]*from\s*['"](\.[^'"]+)['"]/.exec(trimmed);
      if (!match) continue;
      const next = resolve(file, match[1]);
      if (!next || seen.has(next)) continue;
      seen.set(next, file);
      queue.push(next);
    }
  }
  return seen;
}

describe('the popup ships no content-script transport', () => {
  /** A real import of the entry — prose about it in a comment is not an edge. */
  const importsForbidden = (source: string) =>
    new RegExp(`from\\s+['"]${FORBIDDEN.replace('/', '\\/')}['"]`).test(source);

  it('does not reach webext-bridge/content-script from any relative import', () => {
    const offenders: string[] = [];
    for (const entry of ENTRIES) {
      for (const [file, importer] of reachable(entry)) {
        const source = readFileSync(file, 'utf8');
        if (!importsForbidden(source)) continue;
        offenders.push(
          `${path.relative(ROOT, file)} imports it, reached from ${entry} via ${path.relative(ROOT, importer)}`,
        );
      }
    }
    expect(offenders, 'the popup would open a tab-less bridge port').toEqual([]);
  });
});
