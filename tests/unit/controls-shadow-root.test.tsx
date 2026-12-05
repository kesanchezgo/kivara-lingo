/**
 * F1 gate: `Select` and `Slider` must work inside a CLOSED shadow root.
 *
 * The old Radix-backed controls listened on `document` (focus scope, dismissable
 * layer) and broke inside the content script's closed root. `Select` is now
 * Kivara's own listbox: it mounts its panel in the portal container of the SAME
 * root, owns its keyboard handling, and never creates a native `<select>` (the
 * OS menu cannot carry the design). This mounts the real components into a
 * closed root and drives clicks, keys and the range through it.
 */
import React, { useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import { Select, Slider } from '../../src/ui/primitives/controls';
import { PortalContainerProvider } from '../../src/ui/portal';

function Harness({ onSelect, onSlide }: {
  onSelect: (v: string) => void;
  onSlide: (v: string) => void;
}) {
  const [word, setWord] = useState('a');
  const [size, setSize] = useState(20);
  return (
    <div>
      <Select
        value={word}
        aria-label="word"
        onChange={(e) => { setWord(e.target.value); onSelect(e.target.value); }}
      >
        <option value="a">A</option>
        <option value="b">B</option>
        <optgroup label="More">
          <option value="c">C</option>
        </optgroup>
      </Select>
      <Slider
        value={size}
        min={0}
        max={100}
        step={1}
        aria-label="size"
        onChange={(e) => { setSize(Number(e.target.value)); onSlide(e.target.value); }}
      />
    </div>
  );
}

/** Mounts into a fresh closed shadow root and hands back the root + mount. */
function mountInClosedRoot(onSelect: (v: string) => void, onSlide: (v: string) => void) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: 'closed' });
  const mount = document.createElement('div');
  root.appendChild(mount);
  render(
    <PortalContainerProvider container={mount}>
      <Harness onSelect={onSelect} onSlide={onSlide} />
    </PortalContainerProvider>,
    { container: mount },
  );
  return { root, host, mount };
}

describe('controls inside a closed shadow root', () => {
  it('renders the Kivara combobox and the range inside the closed root', () => {
    const { root } = mountInClosedRoot(() => {}, () => {});
    const combobox = root.querySelector<HTMLButtonElement>('[role="combobox"]');
    const range = root.querySelector<HTMLInputElement>('input[type="range"]');
    expect(combobox).not.toBeNull();
    expect(range).not.toBeNull();
    // No native select anywhere: its OS menu cannot carry the design.
    expect(root.querySelector('select')).toBeNull();
    expect(document.querySelector('select')).toBeNull();
    expect(document.querySelector('input[type="range"]')).toBeNull();
    cleanup();
  });

  it('opens the listbox in the SAME root and selects with a click', () => {
    const selected: string[] = [];
    const slid: string[] = [];
    const { root } = mountInClosedRoot((v) => selected.push(v), (v) => slid.push(v));
    const combobox = root.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    const range = root.querySelector<HTMLInputElement>('input[type="range"]')!;

    fireEvent.click(combobox);
    const listbox = root.querySelector<HTMLElement>('[role="listbox"]');
    expect(listbox, 'the panel lives inside the closed root').not.toBeNull();
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    const optionB = [...root.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((option) => option.textContent === 'B')!;
    fireEvent.click(optionB);
    expect(selected).toEqual(['b']);
    expect(combobox.value).toBe('b');

    fireEvent.change(range, { target: { value: '42' } });
    expect(slid).toEqual(['42']);
    expect(range.value).toBe('42');
    cleanup();
  });

  it('navigates and commits with the keyboard', () => {
    const selected: string[] = [];
    const { root } = mountInClosedRoot((v) => selected.push(v), () => {});
    const combobox = root.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    combobox.focus();

    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    expect(root.querySelector('[role="listbox"]')).not.toBeNull();
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    fireEvent.keyDown(combobox, { key: 'Enter' });
    expect(selected).toEqual(['b']);
    expect(root.querySelector('[role="listbox"]')).toBeNull();

    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    fireEvent.keyDown(combobox, { key: 'Escape' });
    expect(root.querySelector('[role="listbox"]')).toBeNull();
    cleanup();
  });
});

describe('Select scroll dismissal', () => {
  afterEach(() => {
    cleanup();
  });

  it('stays open while the user scrolls its own listbox and closes on an outside scroll', () => {
    render(
      <Select value="a" aria-label="word">
        <option value="a">A</option>
        <option value="b">B</option>
      </Select>,
    );
    const combobox = document.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    fireEvent.click(combobox);
    const listbox = document.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(listbox).not.toBeNull();

    fireEvent.scroll(listbox);
    expect(document.querySelector('[role="listbox"]'), 'the list itself scrolls on its own').not.toBeNull();

    const outside = document.createElement('div');
    document.body.appendChild(outside);
    fireEvent.scroll(outside);
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    outside.remove();
  });

  it('hears a `.kvl-scroll` inside a closed shadow root, whose scroll is not composed', () => {
    const { root } = mountInClosedRoot(() => {}, () => {});
    const combobox = root.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    fireEvent.click(combobox);
    expect(root.querySelector('[role="listbox"]')).not.toBeNull();

    const scroller = document.createElement('div');
    scroller.className = 'kvl-scroll';
    root.appendChild(scroller);
    fireEvent.scroll(scroller);
    expect(root.querySelector('[role="listbox"]')).toBeNull();
  });
});

describe('Select positioning over a scrolled light-DOM page', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('uses viewport coordinates when the portal container is document.body', () => {
    render(
      <Select value="a" aria-label="word">
        <option value="a">A</option>
        <option value="b">B</option>
      </Select>,
    );
    const combobox = document.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    // Trigger 300 px from the viewport top; the page is scrolled 500 px, so
    // `body.getBoundingClientRect().top` is -500. The old code subtracted that
    // offset and painted the menu 500 px below its button.
    vi.spyOn(combobox, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(10, 300, 180, 32));
    vi.spyOn(document.body, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, -500, 1024, 1800));

    fireEvent.click(combobox);

    const listbox = document.querySelector<HTMLElement>('[role="listbox"]');
    expect(listbox).not.toBeNull();
    const panel = listbox!.parentElement as HTMLElement;
    expect(panel.style.position).toBe('fixed');
    // r.bottom (332) + 4, no -500 offset from the scrolled body.
    expect(panel.style.top).toBe('336px');
    expect(panel.style.left).toBe('10px');
  });
});
