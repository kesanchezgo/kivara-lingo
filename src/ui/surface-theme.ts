/**
 * "Is this surface dark?" — one rule for InfoHint and TooltipHost.
 *
 * An explicit dialog theme wins over the cinema chrome, the nearest
 * `.dark` / `.light` scope wins over the document, and inside a closed shadow
 * root the host carries the class because `closest()` stops at the boundary.
 *
 * The dialog check comes first so a light SessionHarvestCard paints a light
 * tooltip on its X even though its outer scrim/backdrop is `data-chrome`.
 */
export function isDarkSurface(el: HTMLElement): boolean {
  const dialog = el.closest('[role="dialog"].dark, [role="dialog"].light');
  if (dialog) return dialog.classList.contains('dark');
  if (el.closest('[data-chrome], .kvl-cinema-pill, [data-tok-idx]')) return true;
  const themed = el.closest('.dark, .light');
  if (themed) return themed.classList.contains('dark');
  const node = el.getRootNode();
  if (node instanceof ShadowRoot) {
    return node.host instanceof HTMLElement && node.host.classList.contains('dark');
  }
  return document.documentElement.classList.contains('dark');
}
