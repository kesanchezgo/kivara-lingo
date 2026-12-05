/**
 * Global keydown guards inside a CLOSED shadow root.
 *
 * The panel mounts with `mode: 'closed'` (content/shadow-host.ts), so a
 * page-side listener receives `event.target` retargeted to the HOST. Any guard
 * written as `target.tagName === 'INPUT'` reads "not typing" there, and two
 * shortcuts then fire while the user is editing a field:
 *
 *   · Settings' "/" (focus the search) — it swallowed the key in an API-key /
 *     endpoint field (typing a URL with "/" was impossible) and stole focus;
 *   · WordPopover's 1/2/3/P — they changed the word status or spoke the word
 *     from the rail search, the quick card editor or a modal dialog.
 *
 * Both now resolve the focused node through `eventPathIsEditable` /
 * `eventClosedRoot`, pinned here through the closed root's registry. Every case
 * is dispatched in both shapes that exist in the wild: from the inner control
 * (happy-dom delivers it) and from the HOST (Chromium's retargeting).
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { sendMessage } from 'webext-bridge/content-script';
import { __registerShadowRootForTests } from '../../src/content/shadow-host';
import { SettingsTab } from '../../src/app/components/tabs/SettingsTab';
import { WordPopover, type WordPopoverProps } from '../../src/content/ui/WordPopover';

/** A host carrying a closed root, mounted and registered as production does. */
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

/** Cancelable, composed keydown exactly as a browser delivers one. */
function keydown(target: EventTarget, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true });
  target.dispatchEvent(event);
  return event;
}

/** `TTS_SPEAK` messages — what `speakSynthesized` ends up sending. */
function ttsCalls(): number {
  return vi.mocked(sendMessage).mock.calls.filter(([type]) => type === 'TTS_SPEAK').length;
}

/**
 * Focusable field with `placeholder`, opening the collapsed accordions that
 * hold it (a closed `Collapse` is `inert`, so its fields cannot take focus).
 */
function openUntilFocusable(
  root: ShadowRoot,
  panel: Element,
  placeholder: string,
): HTMLInputElement {
  const find = () => [...panel.querySelectorAll<HTMLInputElement>('input')]
    .find((input) => input.placeholder === placeholder && !input.closest('[inert]'));
  let field = find();
  for (let round = 0; round < 4 && !field; round += 1) {
    const collapsed = [...panel.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]')];
    if (!collapsed.length) break;
    act(() => { collapsed.forEach((header) => header.click()); });
    field = find();
  }
  expect(field, `no focusable input[placeholder="${placeholder}"] under ${panel.id}`).toBeTruthy();
  field!.focus();
  expect(root.activeElement).toBe(field);
  return field!;
}

beforeEach(() => {
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: () => {}, lastError: null },
    storage: {
      session: { get: async () => ({}), remove: async () => {} },
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    },
    i18n: { getUILanguage: () => 'es' },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.textContent = '';
});

describe('Settings "/" inside a closed shadow root', () => {
  it('lets the character through while a field is focused, and does not steal focus', () => {
    const { host, root, mount } = mountClosedRoot();
    render(<SettingsTab initialSection="translate" initialNonce={1} />, { container: mount });

    const search = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    // A URL field of the tab (VipSection's key rows need the VIP master switch;
    // a URL field needs its own nested accordion open — as the user has it when
    // they are typing into it). Everything a closed Collapse holds is `inert`
    // and cannot take focus, which is what this walk resolves.
    const panel = root.querySelector('#kivara-section-translate-panel')!;
    const field = openUntilFocusable(root, panel, 'https://lingva.lunar.icu');
    expect(field, 'the endpoint field must be reachable').toBeTruthy();
    expect(root.activeElement).toBe(field);

    // Chromium shape: the keydown reaches window retargeted to the host.
    expect(keydown(host, '/').defaultPrevented, 'retargeted to the host, still typing').toBe(false);
    expect(root.activeElement, 'focus must stay in the field').toBe(field);

    // And the same event delivered natively from the field (happy-dom shape).
    expect(keydown(field, '/').defaultPrevented).toBe(false);
    expect(root.activeElement).toBe(field);
    expect(search).not.toBe(root.activeElement);
  });

  it('focuses the search when "/" is pressed outside an editable control', () => {
    const { root, mount } = mountClosedRoot();
    render(<SettingsTab />, { container: mount });

    const search = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(root.activeElement).toBeNull();

    const event = keydown(root.querySelector('div')!, '/');
    expect(event.defaultPrevented).toBe(true);
    expect(root.activeElement).toBe(search);
  });

  it('does not intercept "/" typed in the search box itself', () => {
    const { root, mount } = mountClosedRoot();
    render(<SettingsTab />, { container: mount });

    const search = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.focus();
    expect(keydown(search, '/').defaultPrevented).toBe(false);
    expect(root.activeElement).toBe(search);
  });
});

const POPOVER_PROPS = {
  visible: true,
  onMouseEnter: () => {},
  onMouseLeave: () => {},
  token: 'able',
  lookupToken: 'able',
  sentence: 'She is able to swim.',
  sourceLang: 'en',
  includeAi: false,
  kind: 'word',
  lemma: 'able',
  isExpanded: false,
  isSaved: false,
  parentMWE: null,
  onToggleExpand: () => {},
  onRejoinParent: () => {},
  onSave: () => {},
} as unknown as WordPopoverProps;

describe('WordPopover quick keys inside a closed shadow root', () => {
  it('stays quiet while a field — or a modal dialog — holds focus', () => {
    const { host, root, mount } = mountClosedRoot();
    const onStatusChange = vi.fn();
    // The card lives in the rail/overlay, NOT in this root: the listener has to
    // resolve the closed root of the EVENT to see what is focused there.
    render(<WordPopover {...POPOVER_PROPS} onStatusChange={onStatusChange} />, { container: mount });
    const ttsBefore = ttsCalls();

    const field = document.createElement('input');
    field.type = 'text';
    root.appendChild(field);
    field.focus();

    for (const key of ['1', '2', '3', 'p', 'P']) {
      expect(keydown(host, key).defaultPrevented, `${key} retargeted to the host`).toBe(false);
      expect(keydown(field, key).defaultPrevented, `${key} from the field`).toBe(false);
    }
    expect(onStatusChange).not.toHaveBeenCalled();
    expect(ttsCalls()).toBe(ttsBefore);

    // A modal dialog inside the root: a BUTTON holds focus, so only the
    // resolved modal guard can stop the shortcut (the host itself is not inside
    // the `[aria-modal]` subtree, which is why `closest` on `e.target` misses).
    field.remove();
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    const inModal = document.createElement('button');
    modal.appendChild(inModal);
    root.appendChild(modal);
    inModal.focus();

    for (const key of ['1', 'p']) {
      expect(keydown(host, key).defaultPrevented, `${key} inside a modal`).toBe(false);
      expect(keydown(inModal, key).defaultPrevented, `${key} from the modal button`).toBe(false);
    }
    expect(onStatusChange).not.toHaveBeenCalled();
    expect(ttsCalls()).toBe(ttsBefore);
  });

  it('still fires when the keystroke is genuine (control)', () => {
    const { host, mount } = mountClosedRoot();
    const onStatusChange = vi.fn();
    render(<WordPopover {...POPOVER_PROPS} onStatusChange={onStatusChange} />, { container: mount });

    // Nothing editable focused: the quick keys are the card's own.
    for (const input of mount.querySelectorAll('input')) (input as HTMLInputElement).blur();
    const ttsBefore = ttsCalls();

    expect(keydown(host, '1').defaultPrevented).toBe(true);
    expect(onStatusChange).toHaveBeenCalledWith('new');

    expect(keydown(host, 'p').defaultPrevented).toBe(true);
    expect(ttsCalls()).toBe(ttsBefore + 1);
  });
});
