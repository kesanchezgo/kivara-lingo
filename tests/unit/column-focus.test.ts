/**
 * Focus hand-off between the two right-hand columns (#38).
 *
 * The rail and the panel are independent DOM subtrees; these helpers are what
 * moves the keyboard from one to the other instead of leaving it on the page.
 */
import { describe, it, expect } from 'vitest';
import { focusFirstIn } from '../../src/content/ui/column-focus';
import { __registerShadowRootForTests } from '../../src/content/shadow-host';

describe('focusFirstIn', () => {
  it('focuses the first real control and ignores a -1 tabindex', () => {
    const container = document.createElement('div');
    container.innerHTML = `
      <button id="skip" tabindex="-1">skip</button>
      <button id="first">first</button>
      <button id="second">second</button>
    `;
    document.body.appendChild(container);
    expect(focusFirstIn(container)).toBe(true);
    expect(document.activeElement?.id).toBe('first');
    container.remove();
  });

  it('returns false for an empty or null column', () => {
    expect(focusFirstIn(null)).toBe(false);
    const empty = document.createElement('div');
    document.body.appendChild(empty);
    expect(focusFirstIn(empty)).toBe(false);
    empty.remove();
  });

  it('works inside a closed shadow root, where document.activeElement is the host', () => {
    // The panel (side panel, docked card) lives in a CLOSED root: the walk used
    // to leave focus on the LAST candidate and report false, because
    // `ownerDocument.activeElement` is the shadow host there, never a candidate.
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'closed' });
    __registerShadowRootForTests(host, root);
    const column = document.createElement('div');
    column.innerHTML = '<button id="a">a</button><button id="b">b</button>';
    root.appendChild(column);
    try {
      expect(focusFirstIn(column)).toBe(true);
      expect((root.activeElement as HTMLElement | null)?.id).toBe('a');
      // The trap the fix removes: the document sees only the host.
      expect(document.activeElement).toBe(host);
    } finally {
      host.remove();
    }
  });
});
