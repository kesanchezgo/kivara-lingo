/**
 * Scroll ONE element inside the panel's own scroller.
 *
 * `Element.scrollIntoView` walks every scrollable ancestor on the way up —
 * including the HOST page. On YouTube/Netflix that means opening a deep link
 * or "Add key" can move the site under the user's video, which is exactly the
 * jump the owner reported. The panel already marks its scroll area
 * `.kvl-scroll`, so the move is bounded there and nowhere else; with no such
 * ancestor this is a no-op by design.
 */
export function scrollInsidePanel(
  el: HTMLElement | null,
  block: 'start' | 'center' | 'nearest' = 'start',
): void {
  if (!el) return;
  const scroller = el.closest<HTMLElement>('.kvl-scroll');
  if (!scroller) return;

  const er = el.getBoundingClientRect();
  const sr = scroller.getBoundingClientRect();
  // The sticky search bar would otherwise cover the row we just scrolled to.
  const stickyH = scroller.querySelector<HTMLElement>('[role="search"]')?.offsetHeight ?? 0;

  if (block === 'nearest') {
    const minTop = sr.top + stickyH + 8;
    const maxBottom = sr.bottom - 12;
    if (er.top >= minTop && er.bottom <= maxBottom) return;
    const delta = er.top < minTop ? er.top - minTop : er.bottom - maxBottom;
    scroller.scrollTo({ top: Math.max(0, scroller.scrollTop + delta), behavior: 'smooth' });
    return;
  }

  const offset = block === 'center' ? (sr.height - er.height) / 2 : stickyH + 12;
  const target = scroller.scrollTop + (er.top - sr.top) - offset;
  scroller.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
}
