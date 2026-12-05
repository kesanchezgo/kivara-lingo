import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from '../icons';
import { usePortalContainer } from '../portal';

/**
 * Form controls with the prototype's public API, implemented WITHOUT Radix
 * (docs/REDESIGN-V2.md §3 H1). Radix focus scopes and dismissable layers read
 * `document.activeElement` / document listeners, which break inside the
 * content script's CLOSED shadow root. A styled native `<select>` and a native
 * `<input type="range">` are painted by the browser and work anywhere.
 */

/* ── Text inputs ─────────────────────────────────────────────────────────── */
const fieldBase =
  'w-full rounded-full bg-black/[0.04] dark:bg-white/[0.055] ring-1 ring-inset ring-black/[0.10] dark:ring-white/[0.10] border-0 outline-none ' +
  'text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 ' +
  'hover:bg-black/[0.055] dark:hover:bg-white/[0.075] hover:ring-black/[0.18] dark:hover:ring-white/[0.16] ' +
  'focus-visible:ring-2 focus-visible:ring-indigo-500/45 focus-visible:bg-white dark:focus-visible:bg-[#181822] ' +
  'transition-[background-color,box-shadow,color] duration-150 disabled:opacity-50 disabled:cursor-not-allowed';
const mdSize = 'h-8 px-3.5 text-[12.5px]';
const lgSize = 'h-9 px-3.5 text-[13px]';

export const inputCls = `${fieldBase} ${mdSize}`;
export const inputLgCls = `${fieldBase} ${lgSize}`;

/* ── Select ──────────────────────────────────────────────────────────────── */

/** What Select and Slider hand to `onChange`: a native event shape
 * (`e.target.value`, always a string), a drop-in replacement for
 * `<select>` / `<input type="range">` without `any`. */
export interface ValueChange { target: { value: string } }

type OptionElement = React.ReactElement<{
  value?: string | number;
  label?: string;
  disabled?: boolean;
  hidden?: boolean;
  children?: React.ReactNode;
}>;

interface ParsedOption { value: string; label: string; disabled: boolean }
interface ParsedGroup { label?: string; options: ParsedOption[] }

/** Flatten the `<option>` / `<optgroup>` API every call site already uses. */
function parseChildren(children: React.ReactNode): ParsedGroup[] {
  const groups: ParsedGroup[] = [];
  const push = (group: ParsedGroup) => {
    if (group.options.length) groups.push(group);
  };
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    const el = child as OptionElement;
    if (el.type === 'option') {
      if (el.props.hidden) return;
      const raw = el.props.value;
      push({
        options: [{
          value: raw == null ? String(el.props.children ?? '') : String(raw),
          label: String(el.props.children ?? ''),
          disabled: !!el.props.disabled,
        }],
      });
    } else if (el.type === 'optgroup') {
      const parsed = parseChildren(el.props.children);
      push({
        label: typeof el.props.label === 'string' ? el.props.label : undefined,
        options: parsed.flatMap((g) => g.options),
      });
    } else if (el.type === React.Fragment) {
      const parsed = parseChildren(el.props.children);
      for (const g of parsed) push(g);
    }
  });
  return groups;
}

export interface SelectProps {
  value?: string | number;
  onChange?: (e: ValueChange) => void;
  children?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  size?: 'md' | 'lg';
  disabled?: boolean;
  placeholder?: string;
  id?: string;
  /** Stable hook for behavior tests. */
  'data-testid'?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

/**
 * Kivara `Select` — the mock's popover, WITHOUT Radix.
 *
 * A native `<select>` is painted by the browser (impossible to style, its menu
 * is OS chrome), and Radix cannot live safely inside the content script's
 * closed shadow root. This keeps the `options`/`optgroup` API every call site
 * uses and renders its own listbox in the portal container that belongs to the
 * same root. Keyboard: ↓/↑/Home/End/Enter/Escape/Tab; dismissal on outside
 * pointerdown, scroll and resize.
 */
/**
 * The nearest ancestor that makes `position: fixed` relative to itself
 * (transform / perspective / filter / will-change / layout containment).
 * `document.body` has none, so a fixed portal there uses viewport coordinates;
 * the content script's shadow host uses `contain: layout`, so its portals must
 * subtract the host's viewport offset. Assuming the container is always a
 * containing block shifts the menu by the page's scroll offset in Onboarding
 * and Options, where the container is `document.body`.
 */
function fixedContainingBlock(node: HTMLElement): HTMLElement | null {
  let el: HTMLElement | null = node;
  while (el && el !== document.documentElement) {
    const cs = window.getComputedStyle(el);
    const contain = (cs.contain ?? '').split(/\s+/);
    const willChange = cs.willChange ?? '';
    const notNone = (value: string | undefined) => Boolean(value) && value !== 'none';
    if (
      notNone(cs.transform)
      || notNone(cs.perspective)
      || notNone(cs.filter)
      || willChange.includes('transform')
      || willChange.includes('perspective')
      || willChange.includes('filter')
      || contain.includes('layout')
      || contain.includes('paint')
      || contain.includes('strict')
      || contain.includes('content')
    ) {
      return el;
    }
    const root = el.getRootNode();
    el = el.parentElement ?? (root instanceof ShadowRoot ? (root.host as HTMLElement) : null);
  }
  return null;
}

export function Select({
  value, onChange, children, className = '', style, size, disabled, placeholder, id, ...aria
}: SelectProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const container = usePortalContainer();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>('light');

  const lg = size === 'lg' || /\bsl-lg\b/.test(className);
  const extra = className.split(/\s+/).filter((c) => c && !['sl-select', 'sl-lg', 'w-full'].includes(c)).join(' ');
  const groups = useMemo(() => parseChildren(children), [children]);
  const options = useMemo(() => groups.flatMap((g) => g.options), [groups]);
  const current = value == null ? '' : String(value);
  const selectedIndex = options.findIndex((o) => o.value === current);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const firstEnabled = options.findIndex((o) => !o.disabled);

  const measure = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const r = trigger.getBoundingClientRect();
    // `position: fixed` is viewport-relative unless an ancestor establishes a
    // containing block. Subtract its origin only in that case (see
    // `fixedContainingBlock`): with `document.body` the offset is zero even
    // when the page is scrolled.
    const cb = fixedContainingBlock(container);
    const cbRect = cb?.getBoundingClientRect();
    const originLeft = cbRect?.left ?? 0;
    const originTop = cbRect?.top ?? 0;
    const scopeWidth = cbRect?.width ?? window.innerWidth;
    const width = Math.max(120, r.width);
    const spaceBelow = window.innerHeight - r.bottom;
    const maxList = 280;
    const openAbove = spaceBelow < Math.min(maxList, 240) && r.top > spaceBelow;
    const left = Math.max(originLeft + 4, Math.min(r.left, originLeft + scopeWidth - width - 8)) - originLeft;
    const top = openAbove
      ? Math.max(originTop + 4, r.top - maxList - 4) - originTop
      : r.bottom + 4 - originTop;
    setPos({ left, top, width });
  };

  const openMenu = () => {
    if (disabled || open) return;
    const scope = triggerRef.current?.closest('.dark, .light');
    setTheme(
      scope
        ? (scope.classList.contains('dark') ? 'dark' : 'light')
        : (document.documentElement.classList.contains('dark') ? 'dark' : 'light'),
    );
    measure();
    setActive(selectedIndex >= 0 ? selectedIndex : firstEnabled);
    setOpen(true);
  };

  const close = (focus = true) => {
    setOpen(false);
    setActive(-1);
    if (focus) triggerRef.current?.focus();
  };

  const choose = (option: ParsedOption | undefined) => {
    if (!option || option.disabled) return;
    onChange?.({ target: { value: option.value } });
    close();
  };

  const step = (delta: 1 | -1) => {
    if (!options.length) return;
    let index = active;
    for (let i = 0; i < options.length; i += 1) {
      index = (index + delta + options.length) % options.length;
      if (!options[index].disabled) break;
    }
    setActive(index);
  };

  useLayoutEffect(() => {
    if (!open) return;
    measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const root = triggerRef.current?.getRootNode();
    const onPointerDown = (event: Event) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || listRef.current?.contains(target)) return;
      close(false);
    };
    const dismiss = () => close(false);
    root?.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      root?.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [open]);

  // Form-style compatibility: some callers/tests drive a synthetic `change`
  // on the closed combobox. Real users open the listbox; this bridge keeps the
  // same `{ target: { value } }` contract without a native control.
  useEffect(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const onNativeChange = (event: Event) => {
      const next = (event.target as HTMLButtonElement).value;
      if (next !== current) onChange?.({ target: { value: next } });
    };
    trigger.addEventListener('change', onNativeChange);
    return () => trigger.removeEventListener('change', onNativeChange);
  }, [current, onChange]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        step(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        step(-1);
        break;
      case 'Home':
        event.preventDefault();
        setActive(firstEnabled);
        break;
      case 'End': {
        event.preventDefault();
        let index = options.length - 1;
        while (index > 0 && options[index].disabled) index -= 1;
        setActive(index);
        break;
      }
      case 'Enter':
      case ' ':
        event.preventDefault();
        choose(options[active]);
        break;
      case 'Escape':
        event.preventDefault();
        close();
        break;
      case 'Tab':
        close(false);
        break;
      default:
        break;
    }
  };

  const list = open && pos && createPortal(
    <div
      className={`kvl-ui ${theme} z-[150]`}
      style={{ position: 'fixed', left: pos.left, top: pos.top, width: pos.width }}
      onKeyDown={onKeyDown}
    >
      <div
        ref={listRef}
        role="listbox"
        aria-label={aria['aria-label']}
        tabIndex={-1}
        className="max-h-[280px] overflow-y-auto kvl-scroll rounded-2xl bg-white dark:bg-[#14141b] ring-1 ring-black/[0.09] dark:ring-white/[0.10] shadow-[0_20px_48px_-10px_rgba(0,0,0,.28)] dark:shadow-[0_24px_54px_-10px_rgba(0,0,0,.84)] p-1.5"
      >
        {groups.map((group, groupIndex) => (
          <React.Fragment key={`g-${groupIndex}`}>
            {group.label && (
              <div className="px-2 pt-2 pb-1 text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                {group.label}
              </div>
            )}
            {group.options.map((option) => {
              const index = options.indexOf(option);
              const isSelected = option.value === current;
              return (
                <div
                  key={option.value}
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={option.disabled || undefined}
                  data-active={index === active || undefined}
                  onMouseEnter={() => { if (!option.disabled) setActive(index); }}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(option)}
                  className={`relative flex items-center h-8 px-2.5 pr-7 rounded-xl text-[12.5px] cursor-pointer select-none ${
                    option.disabled
                      ? 'opacity-40 cursor-not-allowed'
                      : index === active
                        ? 'bg-black/[0.05] dark:bg-white/[0.08]'
                        : ''
                  } ${isSelected ? 'font-semibold text-zinc-950 dark:text-white' : 'text-zinc-800 dark:text-zinc-200'}`}
                >
                  <span className="truncate">{option.label}</span>
                  {isSelected && (
                    <Check size={14} className="absolute right-2 text-indigo-600 dark:text-indigo-400" />
                  )}
                </div>
              );
            })}
          </React.Fragment>
        ))}
      </div>
    </div>,
    container,
  );

  return (
    <span className="relative block w-full min-w-0">
      <button
        ref={triggerRef}
        type="button"
        id={id}
        disabled={disabled}
        role="combobox"
        value={current}
        data-state={open ? 'open' : 'closed'}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={aria['aria-label']}
        aria-labelledby={aria['aria-labelledby']}
        data-testid={aria['data-testid']}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={onKeyDown}
        style={style}
        className={`${fieldBase} ${lg ? lgSize : mdSize} w-full inline-flex items-center justify-between gap-1.5 text-left cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${extra}`}
      >
        <span className={`truncate min-w-0 ${selected ? '' : 'text-zinc-400 dark:text-zinc-500'}`}>
          {selected ? selected.label : (placeholder ?? '')}
        </span>
        <ChevronDown
          size={14}
          aria-hidden="true"
          className="kvl-chevron shrink-0 inline-flex text-zinc-500 dark:text-zinc-400"
        />
      </button>
      {list}
    </span>
  );
}

/* ── Slider ──────────────────────────────────────────────────────────────── */
export interface SliderProps {
  value: number | string;
  min?: number | string;
  max?: number | string;
  step?: number | string;
  onChange?: (e: ValueChange) => void;
  className?: string;
  disabled?: boolean;
  type?: string; // ignored (drop-in for <input type="range">)
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

/** Native `<input type="range">`, styled by theme.css `.sl-range`. */
export function Slider({ value, min = 0, max = 100, step = 1, onChange, className = '', disabled, id, ...aria }: SliderProps) {
  const extra = className.split(/\s+/).filter((c) => c && c !== 'sl-range' && c !== 'w-full').join(' ');
  return (
    <input
      id={id}
      type="range"
      value={Number(value)}
      min={Number(min)}
      max={Number(max)}
      step={Number(step)}
      disabled={disabled}
      onChange={(e) => onChange?.({ target: { value: e.target.value } })}
      className={`sl-range w-full ${extra}`}
      {...aria}
    />
  );
}
