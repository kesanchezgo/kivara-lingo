/**
 * The dark variant must survive a `.dark` subtree inside a `.light` document.
 *
 * The extension's light mode puts `.light` on <html>. The old
 * `&:where(.dark *):not(:where(.light, .light *))` therefore matched nothing
 * (every node is inside `.light *`), and a dark card/preview/popover nested in
 * the light page lost every `dark:*` utility. This compiles the REAL directive
 * from `src/styles/tailwind.css` with Tailwind itself and asserts the selector
 * keeps both escape hatches.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { compile } from 'tailwindcss';

const SOURCE = readFileSync(path.resolve(process.cwd(), 'src/styles/tailwind.css'), 'utf8');
const DIRECTIVE = SOURCE.match(/^@custom-variant dark .*;$/m)?.[0];

describe('the compiled dark variant', () => {
  it('keeps .dark (and :host(.dark)) inside a .light page and lets an inner .light opt out', async () => {
    expect(DIRECTIVE).toBeTruthy();
    const require = createRequire(import.meta.url);
    const loadStylesheet = async (id: string, base: string) => {
      const file = id === 'tailwindcss'
        ? require.resolve('tailwindcss/index.css')
        : id.startsWith('.')
          ? path.resolve(base, id)
          : require.resolve(id);
      return { path: file, base: path.dirname(file), content: readFileSync(file, 'utf8') };
    };
    const compiler = await compile(
      `@import 'tailwindcss' source(none);\n${DIRECTIVE}`,
      { base: process.cwd(), loadStylesheet },
    );
    const css = compiler.build(['dark:text-red-500', 'text-red-500']);
    const lines = css.split('\n');
    const index = lines.findIndex((line) => line.includes('.dark\\:text-red-500'));
    expect(index).toBeGreaterThan(-1);

    const selector = lines.slice(index, index + 2).join('\n');
    // `.dark` itself and a `.dark` nested inside `.light` both apply.
    expect(selector).toContain(':where(:host(.dark) *, .dark, .dark *)');
    expect(selector).toContain(':where(.light .dark, .light .dark *)');
    // A `.light` subtree opts back out, including the inner light branch.
    expect(selector).toContain(':not(:where(.light, .light *))');
    expect(selector).toContain(':not(:where(.light .dark .light, .light .dark .light *))');
    // The base utility is untouched (no variant leak).
    expect(lines.some((line) => line.trim() === '.text-red-500 {')).toBe(true);
  });
});
