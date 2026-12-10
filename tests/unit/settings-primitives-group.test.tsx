/**
 * The collapsible `Group` header.
 *
 * The prototype draws ONE row that toggles wherever you click, with the ⓘ right
 * after the title — but it does so with a `role="button"` div that CONTAINS the
 * hint (a focusable control), which is the axe `nested-interactive` violation.
 * The repo's fix must keep the hint beside the title, keep the whole row as the
 * hit area, and never nest an interactive element inside the button.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Group } from '../../src/ui/primitives/settings-primitives';

beforeEach(() => {
  vi.stubGlobal('chrome', {
    runtime: { getURL: (p: string) => p, id: 'test', lastError: null, sendMessage: async () => ({}), onMessage: { addListener() {}, removeListener() {} } },
    i18n: { getUILanguage: () => 'es' },
    storage: { sync: { get: async () => ({}), set: async () => {} }, local: { get: async () => ({}), set: async () => {} } },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Group (collapsible) header', () => {
  it('keeps the ⓘ out of the button, beside the title, with the whole row as the hit area', () => {
    const onToggle = vi.fn();
    const { container } = render(
      <Group icon={<span>i</span>} title="Conexión" hint="Detalle del grupo" collapsible open onToggle={onToggle}>
        <p>cuerpo</p>
      </Group>,
    );

    // The row is reachable BY NAME (aria-labelledby resolves to the title).
    const headerButton = screen.getByRole('button', { name: 'Conexión' });
    expect(headerButton.getAttribute('aria-expanded')).toBe('true');
    expect(headerButton.getAttribute('aria-labelledby'), 'the name comes from the title').toBeTruthy();

    // NO interactive element nested in the button (the mock's nested-interactive).
    expect(headerButton.querySelector('button, a, input, select, textarea, [role="button"], [tabindex]')).toBeNull();

    const hint = container.querySelector<HTMLElement>('.kvl-hint');
    expect(hint, 'the ⓘ renders').not.toBeNull();
    expect(headerButton.contains(hint!), 'the hint is NOT inside the button').toBe(false);
    expect(hint!.className, 'the hint keeps its own pointer').toContain('pointer-events-auto');

    // The button is an invisible layer that covers the WHOLE row: the hit area
    // grows, it never shrinks (the content stays out of the pointer).
    expect(headerButton.className).toContain('absolute');
    expect(headerButton.className).toContain('inset-0');
    expect(hint!.closest('.pointer-events-none'), 'the title row paints over the button').not.toBeNull();

    // Clicking the row toggles once; clicking the hint does not toggle at all
    // (it is a sibling, not a descendant, of the button).
    fireEvent.click(headerButton);
    expect(onToggle).toHaveBeenCalledTimes(1);
    fireEvent.click(hint!);
    expect(onToggle, 'the hint never toggles the group').toHaveBeenCalledTimes(1);
  });
});
