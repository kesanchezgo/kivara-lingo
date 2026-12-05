/**
 * Extension pages must carry the same tooltip and toast hosts as the content
 * script. Without them every `title` in Options, the popup or onboarding fell
 * back to the browser's native tooltip, and any `toast(...)` queued there had
 * no renderer at all.
 *
 * The pages use a light-DOM root (an element, not a ShadowRoot), which the
 * host resolves to the element itself: listeners and the MutationObserver run
 * on that container, and the tip keeps viewport coordinates because `hostEl`
 * is null. No `document.body` observation ever happens.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const PAGES = ['src/popup/Popup.tsx', 'src/options/Options.tsx', 'src/onboarding/Onboarding.tsx'];

describe('extension pages mount the shared overlay hosts', () => {
  for (const page of PAGES) {
    it(`${page} mounts TooltipHost over its light-DOM root and a themed Toaster`, () => {
      const source = readFileSync(path.resolve(process.cwd(), page), 'utf8');
      expect(source).toContain('<TooltipHost roots={[rootEl]} />');
      expect(source).toContain('<PageToaster theme={isDarkMode ? \'dark\' : \'light\'} />');
      // The ref must be a callback into state, not `useRef.current`: the host
      // gets its first real root only after the page mounts.
      expect(source).toMatch(/const \[rootEl, setRootEl\] = useState<HTMLDivElement \| null>\(null\)/);
      expect(source).toContain('ref={setRootEl}');
    });
  }

  it('TooltipHost treats a plain element as its own scope and portal', () => {
    const source = readFileSync(path.resolve(process.cwd(), 'src/content/ui/TooltipHost.tsx'), 'utf8');
    // An element outside a shadow root keeps `scope = item`, `hostEl = null`.
    expect(source).toContain('out.push({ scope, container: item, hostEl })');
    expect(source).toContain('const hostRect = active.managed.hostEl?.getBoundingClientRect() ?? null');
    expect(source).toContain('left - (hostRect?.left ?? 0)');
  });
});
