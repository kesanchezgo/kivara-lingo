/**
 * KeyCaptureButton's outside-click guard inside a CLOSED shadow root.
 *
 * Capture is a modal state: a click anywhere else cancels it. The guard used a
 * single page-level `mousedown` and `btnRef.contains(e.target)`; inside the
 * panel's closed root the click on the button ITSELF arrives retargeted to the
 * host, so it read "outside" — cancelling on mousedown and re-opening on the
 * following click (the button toggled instead of capturing).
 *
 * The fix is the double-listener pattern PlayerBar/TranscriptRail use: the root
 * sees the real targets, the page listener ignores both shapes of
 * "inside our chrome" (retargeted host, or the inner node when the root is
 * open) and cancels for real page clicks.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import { __registerShadowRootForTests } from '../../src/content/shadow-host';
import { ShortcutEditor } from '../../src/app/components/ShortcutEditor';
import { t } from '../../src/shared/i18n';

function mountClosedRoot(): { host: HTMLElement; root: ShadowRoot; mount: HTMLElement } {
  const host = document.createElement('div');
  host.id = 'kivara-lingo-host';
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: 'closed' });
  __registerShadowRootForTests(host, root);
  const mount = document.createElement('div');
  root.appendChild(mount);
  return { host, root, mount };
}

/** Is any row in capture mode? Its button swaps its combo for "press now". */
function capturing(root: ShadowRoot): boolean {
  return [...root.querySelectorAll('button')]
    .some((b) => b.textContent?.includes(t('sc.pressCombo')));
}

/** The listeners are attached one macrotask after capture starts. */
async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

/** A real mousedown, dispatched on `target` and flushed through React. */
function mouseDown(target: EventTarget): void {
  act(() => {
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: () => {}, lastError: null },
    storage: {
      sync: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    },
    i18n: { getUILanguage: () => 'es' },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.textContent = '';
});

describe('cancel-on-outside-click, inside a closed shadow root', () => {
  it('keeps capturing when the click lands on the capture button itself', async () => {
    const { host, root, mount } = mountClosedRoot();
    render(<ShortcutEditor compact />, { container: mount });
    const button = root.querySelector<HTMLButtonElement>('button')!;

    act(() => { button.click(); });
    expect(capturing(root), 'the row entered capture mode').toBe(true);
    await settle();

    // Chromium's shape for a click on the button: the page-side listener gets
    // it retargeted to the HOST, which is what made `contains(e.target)` read
    // "outside" — cancelling on mousedown and re-opening on the click.
    mouseDown(host);
    expect(capturing(root), 'clicking the recording button must not cancel it').toBe(true);

    // A click on another row's control is still "outside" the button.
    const other = [...root.querySelectorAll<HTMLButtonElement>('button')][1];
    mouseDown(other);
    expect(capturing(root), 'a click on another control cancels').toBe(false);
  });

  it('cancels on a genuine page click', async () => {
    const { root, mount } = mountClosedRoot();
    render(<ShortcutEditor compact />, { container: mount });
    const button = root.querySelector<HTMLButtonElement>('button')!;

    act(() => { button.click(); });
    expect(capturing(root)).toBe(true);
    await settle();

    mouseDown(document.body);
    expect(capturing(root), 'the page is outside the panel').toBe(false);
  });

  it('cancels on Escape', async () => {
    const { root, mount } = mountClosedRoot();
    render(<ShortcutEditor compact />, { container: mount });
    const button = root.querySelector<HTMLButtonElement>('button')!;

    act(() => { button.click(); });
    expect(capturing(root)).toBe(true);
    await settle();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(capturing(root)).toBe(false);
  });
});
