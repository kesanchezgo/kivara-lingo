/**
 * Block D gate: the delegated tooltip host inside a CLOSED shadow root.
 *
 * The content script's roots are `mode: 'closed'` (shadow-host.ts), so the
 * document never sees the controls and a document-level listener is
 * retargeted to the host. These tests mount the real TooltipHost inside a
 * closed root and pin the four behaviours the port could silently lose:
 *
 *   1. the initial sweep converts `title` → `data-kvl-tip` (and gives an
 *      icon-only control back its accessible name);
 *   2. a title added AFTER mount is caught by the root-scoped
 *      MutationObserver;
 *   3. `title={undefined}` (React calls `removeAttribute('title')`) clears the
 *      stored tip — no stale text, no native tooltip;
 *   4. shortcuts render as <kbd>, and an element outside the root is never
 *      touched (the host page's own titles stay native).
 */
import React, { useState } from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { TooltipHost, acquireRemoveAttributePatch } from '../../src/content/ui/TooltipHost';

interface MountedRoot {
  host: HTMLElement;
  root: ShadowRoot;
  /** React mount node inside the closed root. */
  mount: HTMLElement;
  /** The per-root portal container ShadowHost.mount() creates. */
  container: HTMLElement;
}

/** A real closed shadow root, mounted like the content script does. */
function mountClosedRoot(): MountedRoot {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: 'closed' });
  const mount = document.createElement('div');
  root.appendChild(mount);
  const container = document.createElement('div');
  container.id = 'kivara-lingo-portal-root';
  root.appendChild(container);
  return { host, root, mount, container };
}

/**
 * happy-dom has no layout engine: every rect is 0×0 and `getClientRects()`
 * is empty, which is exactly the "not rendered" state the host suppresses.
 * Give the trigger a real box so the show path runs.
 */
function stubLayout(el: HTMLElement): void {
  const rect = new DOMRect(20, 20, 120, 20);
  vi.spyOn(el, 'getClientRects').mockReturnValue([rect] as unknown as DOMRectList);
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect);
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('TooltipHost inside a closed shadow root', () => {
  it('sweeps title attributes into data-kvl-tip and keeps an accessible name on icon-only controls', () => {
    const m = mountClosedRoot();
    render(
      <>
        <button type="button" title="Guardar (S)" data-testid="labelled">
          Guardar
        </button>
        <button type="button" title="Cerrar" data-testid="icon" />
        <TooltipHost roots={[m.container]} />
      </>,
      { container: m.mount },
    );

    const labelled = m.mount.querySelector<HTMLElement>('[data-testid="labelled"]')!;
    expect(labelled.hasAttribute('title')).toBe(false);
    expect(labelled.getAttribute('data-kvl-tip')).toBe('Guardar (S)');
    // It already has visible text: no aria-label invented.
    expect(labelled.hasAttribute('aria-label')).toBe(false);

    const icon = m.mount.querySelector<HTMLElement>('[data-testid="icon"]')!;
    expect(icon.hasAttribute('title')).toBe(false);
    expect(icon.getAttribute('data-kvl-tip')).toBe('Cerrar');
    expect(icon.getAttribute('aria-label')).toBe('Cerrar');
  });

  it('catches a title added after mount, and never touches an element outside the root', async () => {
    const m = mountClosedRoot();
    render(<TooltipHost roots={[m.container]} />, { container: m.mount });

    // Outside the managed root: the host page's own node.
    const outside = document.createElement('button');
    outside.setAttribute('title', 'Fuera del root');
    document.body.appendChild(outside);

    const late = document.createElement('button');
    late.type = 'button';
    late.setAttribute('title', 'Añadido tarde');
    m.root.appendChild(late);

    await waitFor(() => {
      expect(late.getAttribute('data-kvl-tip')).toBe('Añadido tarde');
    });
    expect(late.hasAttribute('title')).toBe(false);

    // A late title OUTSIDE the root must survive the observer untouched.
    const lateOutside = document.createElement('button');
    lateOutside.setAttribute('title', 'También fuera');
    document.body.appendChild(lateOutside);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(outside.getAttribute('title')).toBe('Fuera del root');
    expect(outside.hasAttribute('data-kvl-tip')).toBe(false);
    expect(lateOutside.getAttribute('title')).toBe('También fuera');
    expect(lateOutside.hasAttribute('data-kvl-tip')).toBe(false);
  });

  it('clears data-kvl-tip when React sets title={undefined}', () => {
    const m = mountClosedRoot();
    function Fixture() {
      const [label, setLabel] = useState<string | undefined>('Guardar');
      return (
        <>
          <button type="button" title={label} data-testid="toggle">
            Guardar
          </button>
          <button type="button" data-testid="clear" onClick={() => setLabel(undefined)}>
            limpiar
          </button>
          <TooltipHost roots={[m.container]} />
        </>
      );
    }
    render(<Fixture />, { container: m.mount });

    const toggle = m.mount.querySelector<HTMLElement>('[data-testid="toggle"]')!;
    expect(toggle.getAttribute('data-kvl-tip')).toBe('Guardar');

    fireEvent.click(m.mount.querySelector<HTMLElement>('[data-testid="clear"]')!);

    expect(toggle.hasAttribute('title')).toBe(false);
    expect(toggle.hasAttribute('data-kvl-tip')).toBe(false);
  });

  it('renders combos, parenthesised keys and whole-line shortcuts as <kbd>', async () => {
    const m = mountClosedRoot();
    render(
      <>
        <button type="button" title={'Transcripción · Alt+T\nGuardar (S)\nCtrl+Shift+S'}>
          Transcripción
        </button>
        <TooltipHost roots={[m.container]} />
      </>,
      { container: m.mount },
    );

    const trigger = m.mount.querySelector('button')!;
    stubLayout(trigger);
    fireEvent.pointerOver(trigger, { clientX: 30, clientY: 30 });

    const tip = await waitFor(() => {
      const el = m.container.querySelector<HTMLElement>('[role="tooltip"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });

    const keys = Array.from(tip.querySelectorAll('kbd')).map((kbd) => kbd.textContent);
    expect(keys).toEqual(['Alt+T', 'S', 'Ctrl+Shift+S']);
    // The tooltip lives in the same closed root as its trigger, never in the
    // page's body (where Kivara's shadow stylesheet cannot reach it).
    expect(tip.getRootNode()).toBe(m.root);
    expect(document.body.contains(tip)).toBe(false);
  });
});

describe('TooltipHost over a light-DOM container', () => {
  it('absorbs titles and paints the tip inside a plain element (Options / popup / onboarding)', async () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    render(
      <>
        <button type="button" title="Abrir ajustes" data-testid="page-btn">
          Ajustes
        </button>
        <TooltipHost roots={[root]} />
      </>,
      { container: root },
    );

    const trigger = root.querySelector<HTMLElement>('[data-testid="page-btn"]')!;
    expect(trigger.hasAttribute('title')).toBe(false);
    expect(trigger.getAttribute('data-kvl-tip')).toBe('Abrir ajustes');

    stubLayout(trigger);
    fireEvent.pointerOver(trigger, { clientX: 30, clientY: 30 });

    const tip = await waitFor(() => {
      const el = root.querySelector<HTMLElement>('[role="tooltip"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    // The portal target is the page's own root, not a detached body node: the
    // page stylesheet (and its `.dark` scope) must reach the tip.
    expect(root.contains(tip)).toBe(true);
    expect(tip.textContent).toContain('Abrir ajustes');
    root.remove();
  });
});

describe('removeAttribute patch', () => {
  it('stays installed until the LAST host releases it', () => {
    const original = Element.prototype.removeAttribute;
    const first = new WeakSet<HTMLElement>();
    const second = new WeakSet<HTMLElement>();
    const releaseFirst = acquireRemoveAttributePatch(first);
    const releaseSecond = acquireRemoveAttributePatch(second);

    expect(Element.prototype.removeAttribute).not.toBe(original);
    releaseFirst();
    expect(
      Element.prototype.removeAttribute,
      'the second host still owns the patch',
    ).not.toBe(original);
    releaseSecond();
    expect(Element.prototype.removeAttribute).toBe(original);
  });

  it('clears the stored tip only for the host that tracked the element', () => {
    const tracked = new WeakSet<HTMLElement>();
    const other = new WeakSet<HTMLElement>();
    const releaseTracked = acquireRemoveAttributePatch(tracked);
    const releaseOther = acquireRemoveAttributePatch(other);
    try {
      const el = document.createElement('button');
      el.setAttribute('data-kvl-tip', 'Guardar');
      tracked.add(el);
      el.removeAttribute('title');
      expect(el.hasAttribute('data-kvl-tip')).toBe(false);

      const foreign = document.createElement('button');
      foreign.setAttribute('data-kvl-tip', 'Ajeno');
      // Not tracked by either host: the patch must leave it alone.
      foreign.removeAttribute('title');
      expect(foreign.getAttribute('data-kvl-tip')).toBe('Ajeno');
    } finally {
      releaseTracked();
      releaseOther();
    }
  });
});
