import React, { useState, useRef, useLayoutEffect, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../shared/i18n';
import { Info } from '../../ui/icons';
import { fixedContainingBlock, usePortalContainer } from '../../ui/portal';
import { isDarkSurface } from '../../ui/surface-theme';

interface InfoHintProps {
  /** Text or node shown inside the tooltip. */
  text: React.ReactNode;
  /** Icon size in px. Default: 13. */
  size?: number;
  /** Tooltip max width. Default: 260 (same as the prototype's default). */
  maxWidth?: number;
  /** Extra class on the icon wrapper. */
  className?: string;
}

interface ResolvedPos {
  top: number;
  left: number;
  side: 'top' | 'bottom';
  align: 'start' | 'end';
}

const GAP = 6;
const VIEWPORT_PAD = 8;

/**
 * Info icon with a custom tooltip rendered through a portal.
 *
 * The portal target comes from `usePortalContainer()`: the content script's
 * shadow host supplies a node INSIDE its closed root (a portal to
 * `document.body` would be invisible and unreachable), while extension pages
 * fall back to `document.body`. Positioning is the repo's two-pass measurement
 * — a layout pass before paint and a rAF pass once the tooltip has real
 * dimensions — so it never flashes at an off-screen coordinate.
 */
export function InfoHint({ text, size = 13, maxWidth = 260, className = '' }: InfoHintProps) {
  const container = usePortalContainer();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<ResolvedPos | null>(null);
  const [isDark, setIsDark] = useState(false);

  const calcPos = useCallback(() => {
    if (!open || !triggerRef.current) return;
    const triggerEl = triggerRef.current;
    const rect = triggerEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // Dialog theme > cinema chrome > nearest `.dark/.light` > shadow host.
    setIsDark(isDarkSurface(triggerEl));

    const tipEl = tipRef.current;
    const tipW = (tipEl?.offsetWidth ?? 0) || Math.min(maxWidth, 220);
    const tipH = (tipEl?.offsetHeight ?? 0) || 48;

    const spaceBelow = vh - rect.bottom - VIEWPORT_PAD;
    const spaceAbove = rect.top - VIEWPORT_PAD;
    const side: 'top' | 'bottom' =
      spaceBelow >= tipH + GAP ? 'bottom'
      : spaceAbove >= tipH + GAP ? 'top'
      : spaceBelow >= spaceAbove ? 'bottom' : 'top';

    // Horizontal auto-flip — left edge to the trigger when there is room,
    // otherwise the right edge — keeping the tooltip inside the viewport and
    // the transform-origin on the corner closest to the trigger.
    const spaceRight = vw - rect.left - VIEWPORT_PAD;
    const align: 'start' | 'end' = spaceRight >= tipW + GAP ? 'start' : 'end';

    // Explicit viewport coordinates on BOTH axes. The old bottom/right pair
    // measured against `window.innerHeight - pos.top`; inside the content
    // host (`height: 0; contain: layout`) that sent top tips off-screen.
    let top = side === 'top' ? rect.top - tipH - GAP : rect.bottom + GAP;
    let left = align === 'end' ? rect.right - tipW : rect.left;
    top = Math.max(VIEWPORT_PAD, Math.min(vh - VIEWPORT_PAD - tipH, top));
    left = Math.max(VIEWPORT_PAD, Math.min(vw - VIEWPORT_PAD - tipW, left));

    // Fixed children of the shadow host live in the host's coordinate space.
    const cb = fixedContainingBlock(container);
    const cbRect = cb?.getBoundingClientRect();
    setPos({
      top: top - (cbRect?.top ?? 0),
      left: left - (cbRect?.left ?? 0),
      side,
      align,
    });
  }, [open, maxWidth, container]);

  // First measurement before paint — never at (-9999, -9999).
  useLayoutEffect(() => {
    if (open) calcPos();
    else setPos(null);
  }, [open, calcPos]);

  // Second pass once the tooltip is in the DOM with real dimensions.
  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => calcPos());
    return () => cancelAnimationFrame(id);
  }, [open, calcPos]);

  // Close on scroll/resize so the tooltip never floats out of place.
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const root = triggerRef.current?.getRootNode();
    // A `.kvl-scroll` inside a closed ShadowRoot is not composed: `window`
    // never hears it, so the owning root needs its own listener.
    if (root && root !== document) root.addEventListener('scroll', close, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      if (root && root !== document) root.removeEventListener('scroll', close, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const transformOrigin = pos
    ? `${pos.side === 'top' ? 'bottom' : 'top'} ${pos.align === 'end' ? 'right' : 'left'}`
    : undefined;

  return (
    <>
      <span
        ref={triggerRef}
        className={`kvl-hint relative inline-flex ${className}`}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        // Keyboard focus only (:focus-visible): a programmatic focus (opening a
        // window, restoring focus) must not open the help.
        onFocus={(e) => { if ((e.target as HTMLElement).matches?.(':focus-visible')) setOpen(true); }}
        onBlur={() => setOpen(false)}
        onClick={(e) => e.stopPropagation()}
      >
        <span
          tabIndex={0}
          role="button"
          aria-label={t('info.more')}
          className="inline-flex items-center text-zinc-500/80 dark:text-zinc-400/80 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-help outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 rounded-full"
        >
          <Info size={size} strokeWidth={1.75} />
        </span>
      </span>
      {open && createPortal(
        <div className={isDark ? 'dark' : 'light'}>
          <span
            ref={tipRef}
            role="tooltip"
            style={{
              position: 'fixed',
              top: pos?.top ?? undefined,
              left: pos?.left ?? undefined,
              maxWidth,
              transformOrigin,
              zIndex: 2147483647,
              pointerEvents: 'none',
              // The tooltip is portaled out of the React tree, so inheritance
              // does not reach it. Pin the stack here; var(--kvl-font-sans) is
              // defined in theme.css :root and in the shadow host :host rule.
              fontFamily: 'var(--kvl-font-sans)',
              opacity: pos ? 1 : 0,
              transition: 'opacity 100ms ease',
            }}
            className={`kvl-ui ${pos?.side === 'top' ? 'sl-animate-info-tip-up' : 'sl-animate-info-tip'} w-max px-3 py-2 rounded-xl ring-1 ring-black/[0.09] dark:ring-white/[0.12] bg-white dark:bg-[#181822] shadow-[0_14px_34px_-8px_rgba(0,0,0,.22)] dark:shadow-[0_18px_42px_-8px_rgba(0,0,0,.75)] text-[12px] leading-[1.45] font-normal normal-case tracking-normal text-zinc-700 dark:text-zinc-200 whitespace-normal`}
          >
            {text}
          </span>
        </div>,
        container,
      )}
    </>
  );
}
