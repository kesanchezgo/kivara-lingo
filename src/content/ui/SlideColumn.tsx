/**
 * Study column that slides in/out from the right edge of the player (ported
 * from .mock/src/app/components/ui/SlideColumn.tsx). The inner width is
 * FROZEN during the transition so the panel tabs never reflow, and the child
 * stays mounted (aria-hidden + data-kvl-closing) until width's transitionend
 * or a timeout fallback for hidden tabs / happy-dom.
 *
 * R4B.8: motion starts in the opening layout effect (mock parity): commit the
 * collapsed frame, force the style flush (`offsetWidth`) and set `shown` in the
 * SAME commit — no double-rAF dead frame, and an initially open column mounts
 * at its target width (the first reservation is not animated).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface SlideColumnProps {
  open: boolean;
  widthPx: number;
  children: React.ReactNode;
  hostRef?: React.MutableRefObject<HTMLDivElement | null> | ((node: HTMLDivElement | null) => void);
  className?: string;
  /**
   * PR #170: swap WITHOUT animating the width.
   *
   * The rail and the docked panel share one slot and one width. Alternating
   * them with the 300 ms width animation would, for the length of the
   * transition, reserve neither of them (or both) and re-letterbox the video.
   * With `instant` the column takes — or gives up — its slot in the same frame
   * and the CONTENT carries the transition; the width animation stays for
   * opening from closed and for closing the last column.
   */
  instant?: boolean;
}

export function SlideColumn({ open, widthPx, children, hostRef, className = '', instant = false }: SlideColumnProps) {
  const [mounted, setMounted] = useState(open);
  // Mock parity: an initially open column is already in place (the boot rule
  // in columns-css.ts is un-eased too, so the player and the column agree).
  const [shown, setShown] = useState(open);
  const outer = useRef<HTMLDivElement | null>(null);
  const inner = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    // Fallback: a hidden tab never delivers transitionend; unmount anyway.
    const timer = setTimeout(() => setMounted(false), 340);
    return () => clearTimeout(timer);
  }, [open]);

  useLayoutEffect(() => {
    if (open) {
      if (shown) return;
      if (inner.current) inner.current.style.width = `${widthPx}px`;
      if (instant) {
        // No width animation to wait for: the column is at its width now.
        setShown(true);
        return;
      }
      // Match the mock: the collapsed frame is already committed, force its
      // style flush and reveal in this same layout effect so the 300 ms slide
      // starts on the first frame instead of after two dead rAFs.
      void outer.current?.offsetWidth;
      setShown(true);
      return;
    }
    if (!shown) return;
    // Closing: freeze the inner width before the outer column collapses.
    if (inner.current) inner.current.style.width = `${inner.current.offsetWidth}px`;
    setShown(false);
  }, [open, shown, widthPx, instant]);

  const onEnd = (event: React.TransitionEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.propertyName !== 'width') return;
    if (!open) setMounted(false);
    else if (inner.current) inner.current.style.width = '';
  };

  // `open` renders on the very first commit of a reopen (no passive effect in
  // between); `mounted` only keeps the node alive through the exit transition.
  if (!open && !mounted) return null;
  return (
    <div
      ref={(node) => {
        outer.current = node;
        if (typeof hostRef === 'function') hostRef(node);
        else if (hostRef && typeof hostRef === 'object') Object.assign(hostRef, { current: node });
      }}
      onTransitionEnd={onEnd}
      data-kvl-slide=""
      data-kvl-closing={!open ? '' : undefined}
      aria-hidden={!open || undefined}
      className={`${className} shrink-0 h-full flex justify-end overflow-hidden ${instant ? 'transition-opacity duration-150' : 'transition-[width,opacity] duration-300'} ease-[cubic-bezier(.32,.72,0,1)] motion-reduce:transition-none ${
        shown ? 'opacity-100' : 'w-0 opacity-0'
      } ${!open ? 'pointer-events-none' : ''}`}
      style={shown ? { width: `${widthPx}px` } : undefined}
    >
      <div
        ref={inner}
        className="h-full w-full shrink-0 [&>*]:!w-full [&>*]:!animate-none [&>.contents>*]:!w-full [&>.contents>*]:!animate-none"
        style={{ width: `${widthPx}px` }}
      >
        {children}
      </div>
    </div>
  );
}
