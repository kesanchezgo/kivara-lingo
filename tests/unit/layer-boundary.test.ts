/**
 * R4A.3 architecture boundary: content scripts and the shared layer must not
 * value-import the background layer (and shared/ must not go up into content/).
 * Type-only imports are erased at compile time and stay allowed.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd().replace(/\\/g, '/');

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) sourceFiles(rel, acc);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) acc.push(rel);
  }
  return acc;
}

function prepare(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

const STATEMENT = /(^|\n)[ \t]*(import|export)[ \t]+(type[ \t]+)?([\s\S]*?)from[ \t]*['"]([^'"]+)['"]/g;
const SIDE_EFFECT = /(^|\n)[ \t]*import[ \t]*['"]([^'"]+)['"]/g;

function resolveSpec(file: string, spec: string): string | null {
  let target: string;
  if (spec.startsWith('.')) {
    target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
  } else if (spec.startsWith('@/')) {
    target = `src/${spec.slice(2)}`;
  } else {
    return null;
  }
  return target;
}

function scanForbidden(scannedDirs: string[], forbiddenPrefixes: string[]): string[] {
  const offenders: string[] = [];
  for (const dir of scannedDirs) {
    for (const file of sourceFiles(dir)) {
      const text = prepare(readFileSync(path.join(ROOT, file), 'utf8'));
      const specs: string[] = [];
      for (const m of text.matchAll(STATEMENT)) {
        if (m[3]) continue; // import type / export type
        specs.push(m[5]!);
      }
      for (const m of text.matchAll(SIDE_EFFECT)) specs.push(m[2]!);
      for (const spec of specs) {
        const target = resolveSpec(file, spec);
        if (!target) continue;
        if (forbiddenPrefixes.some((prefix) => target === prefix || target.startsWith(prefix + '/'))) {
          offenders.push(`${file} -> ${spec} (${target})`);
        }
      }
    }
  }
  return offenders;
}

describe('R4A.3 layer boundary', () => {
  it('src/content and src/shared never value-import src/background', () => {
    const offenders = scanForbidden(['src/content', 'src/shared'], ['src/background']);
    expect(offenders, `background imports leaked into content/shared:\n${offenders.join('\n')}`).toEqual([]);
  });

  it('src/shared never value-imports src/content', () => {
    const offenders = scanForbidden(['src/shared'], ['src/content']);
    expect(offenders, `content imports leaked into shared:\n${offenders.join('\n')}`).toEqual([]);
  });
});
