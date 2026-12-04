import { getShadowRoot } from '../shadow-host';
import { CAPTION_BOX_ATTR, onCaptionGeometryChange } from './overlay-geometry';

/**
 * E2E hit-map for controls inside a CLOSED shadow root (test-only).
 *
 * The panel and the video overlay attach `mode: 'closed'` roots, so Playwright
 * locators cannot reach their buttons, and an E2E handle stored on `window`
 * would not help either: a content script runs in an ISOLATED world, so its
 * globals are not the page's `window`. DOM ATTRIBUTES are the one thing both
 * worlds share.
 *
 * This module writes each control's CENTER (viewport coordinates, where the
 * host page can click) into an attribute on the shadow host. The Playwright
 * suite reads that attribute and clicks the coordinates with the mouse: a real
 * gesture on the real button.
 *
 * Ship safety: `App` mounts this inside `if (__E2E__)` (and the badge markers in
 * `SubtitleOverlay` are written under the same constant), and the production
 * build compiles that branch out — rollup then drops the module and
 * `dist-artifacts.test.ts` forbids the attribute names in `dist/`.
 */
const E2E_HITMAP_ATTR = 'data-kivara-e2e-hits';

/**
 * Second channel: the BAR's own box, the corner icons' boxes and every subtitle
 * token's box, in viewport coordinates. The e2e suite asserts the bar and the
 * icons never cover a token by comparing rectangles — it cannot call
 * `elementFromPoint` on a token, because a closed root answers with the host
 * for anything inside it.
 */
const E2E_BOXES_ATTR = 'data-kivara-e2e-boxes';

/**
 * Third channel: the parts of the UI that are READ, not clicked.
 *
 * The rail's transcript rows, the translated line under each row and the
 * overlay's translated caption carry no accessible name, so the hit map above
 * cannot see them, and Playwright cannot read a closed root. This attribute
 * publishes them as data — presence, text and whether the blur filter is on —
 * so the suite can assert what the user sees without poking at internals.
 */
const E2E_STATE_ATTR = 'data-kivara-e2e-state';

export interface E2EBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One transcript row, as the rail rendered it. */
export interface E2ERow extends E2EBox {
  /** Cue index (`data-kvl-cue`). */
  index: number;
  /** The source line's text. */
  text: string;
  /** The platform's translated line under it, or '' when none is rendered. */
  native: string;
  /** The translated line is blurred (translation mode `blur`, or listen-first). */
  nativeFiltered: boolean;
}

/** The overlay's translated caption under the source line. */
export interface E2ETranslation {
  text: string;
  /** The caption is blurred right now (`translation: 'blur'`, listen-first). */
  filtered: boolean;
}

export interface E2EState {
  /** Lines of the open transcript, in rail order. */
  rows: E2ERow[];
  /** Overlay's translated caption, or null while none is rendered. */
  translation: E2ETranslation | null;
  /** The caption plate's text (source lines, `
` collapsed to spaces). */
  caption: string;
  /** Every `[aria-live]` region's text (search count, status announcements). */
  live: string[];
  /** Text of the VISIBLE tab panels only (the rail and the open panel tab). */
  text: string;
  /** Point 2: the no-subtitles notice's text, when rendered in this root. */
  noSubs: string | null;
  /** Diagnostic: the visible tab panels (id + text sample). */
  panels: Array<{ id: string; text: string }>;
  /** P3: status radiogroup diagnostics inside the open word card (E2E only). */
  cardRadiogroups: number;
  cardRadios: number;
  bodyRadios: number;
  barRadios: number;
  radiogroupInBar: boolean;
  /** Visible sonner toasts (card-saved / reused / error notices), P1. */
  toasts: string[];
}

export interface E2EHit {
  /** Accessible name of the control (aria-label, else title, else its text). */
  label: string;
  /** Visible text inside the control ('' when it renders icon-only). */
  text: string;
  /** Viewport coordinates of its center. */
  x: number;
  y: number;
  /** aria-pressed / aria-checked, when the control carries one. */
  pressed?: string;
}

/** Longest text payload published; the panel can hold a lot of copy. */
const TEXT_CAP = 20_000;

/**
 * Snapshot every `[aria-label]`, `[role="radio"]` and `button` inside
 * `container`, in viewport coordinates. A hidden container (opacity
 * transition) still reports rects; the caller decides whether the bar is worth
 * publishing.
 *
 * Buttons without an aria-label are included (the word card's «Guardar» and
 * the selection toolbar's save action are text-only): the name falls back to
 * `title` and then to the visible text, so every control the suite clicks is
 * reachable by the same name a user would read.
 */
/** A column mid-transition has a full layout subtree inside a 0px clipped
 * ancestor: its coordinates are not clickable, so it must not be published. */
function isClippedByColumn(el: Element): boolean {
  const column = el.closest('[data-kvl-slide]');
  return !!column && column.getBoundingClientRect().width === 0;
}

function collectHits(container: ParentNode): E2EHit[] {
  const hits: E2EHit[] = [];
  const nodes = container.querySelectorAll<HTMLElement>(
    '[aria-label], [role="radio"], [role="tab"], button',
  );
  for (const el of nodes) {
    if (el.closest('[data-kvl-closing]')) continue;
    // A hidden owned bar keeps its DOM (the site's listeners live on it) but
    // publishes nothing: a click there would land on invisible chrome.
    // Either chrome bar can be faded out (the top one follows the tray): a
    // click at those coordinates would land on invisible controls.
    if (el.closest('[data-kvl-bar-hidden], [data-kvl-top-hidden]')) continue;
    if (isClippedByColumn(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    const pressed = el.getAttribute('aria-pressed') ?? el.getAttribute('aria-checked');
    const label = el.getAttribute('aria-label')
      ?? el.getAttribute('title')?.split('\n')[0]
      // TooltipHost absorbs `title` into `data-kvl-tip`; the accessible name
      // must not degrade to the shorter button text when that happens.
      ?? el.getAttribute('data-kvl-tip')?.split('\n')[0]
      ?? el.textContent?.trim()
      ?? '';
    if (!label) continue;
    hits.push({
      label,
      text: el.textContent?.trim() ?? '',
      x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2,
      ...(pressed === null ? {} : { pressed }),
    });
  }
  return hits;
}

/** `true` when `el` carries a CSS filter (the translation blur). */
function isFiltered(el: Element): boolean {
  try {
    const filter = window.getComputedStyle(el).filter;
    return filter !== '' && filter !== 'none';
  } catch {
    return false;
  }
}

/**
 * The read-only surface of one root: rail rows (source + translated line),
 * the overlay's translated caption and every live region.
 */
function collectState(root: ParentNode): E2EState {
  const rows: E2ERow[] = [];
  for (const row of root.querySelectorAll<HTMLElement>('[data-kvl-cue]')) {
    // A closing column is still in the DOM for the width transition, but it
    // is no longer on screen: publishing its rows would lie to the E2E suite.
    if (row.closest('[data-kvl-closing]')) continue;
    if (isClippedByColumn(row)) continue;
    const raw = row.getAttribute('data-kvl-cue');
    const index = raw === null ? Number.NaN : Number.parseInt(raw, 10);
    if (!Number.isFinite(index)) continue;
    // The clickable row body carries the source text; the translated line is
    // a SIBLING of it, exactly the structure `alignNativeLines` feeds. The
    // body also holds the timestamp chip — the LINE is its paragraph.
    const body = row.querySelector<HTMLElement>('[role="button"]') ?? row;
    const source = body.querySelector<HTMLElement>('p') ?? body;
    const rect = body.getBoundingClientRect();
    const fallback = row.getBoundingClientRect();
    const native = row.querySelector<HTMLElement>('[data-kvl-native]');
    rows.push({
      index,
      text: source.textContent?.trim() ?? '',
      native: native?.textContent?.trim() ?? '',
      nativeFiltered: native ? isFiltered(native) : false,
      x: rect.width > 0 ? rect.x : fallback.x,
      y: rect.height > 0 ? rect.y : fallback.y,
      width: rect.width > 0 ? rect.width : fallback.width,
      height: rect.height > 0 ? rect.height : fallback.height,
    });
  }

  // The overlay caption plate: the token span is the first child, the
  // translated line (when rendered) is the second. A caption with no
  // translation has no second element — that absence is the `hidden` state.
  const plate = root.querySelector<HTMLElement>('[data-kivara-caption-box]');
  const translationEl = plate?.querySelector<HTMLElement>(':scope > div');
  const translationText = translationEl?.textContent?.trim() ?? '';
  const translation: E2ETranslation | null = translationEl && translationText
    ? { text: translationText, filtered: isFiltered(translationEl) }
    : null;

  // The plate as the user reads it: overlapping cues are combined with a
  // newline, so the e2e can tell "both lines" from "only one".
  const caption = (plate?.textContent ?? '').replace(/\s+/g, ' ').trim();

  const live = [...root.querySelectorAll<HTMLElement>('[aria-live]')]
    .map((el) => el.textContent?.trim() ?? '')
    .filter(Boolean);

  // Visible tab panels only: the rail's lines body and the panel tab the user
  // is looking at. Inactive panel tabs stay mounted (`hidden`), so their copy
  // must not be mistaken for what is on screen.
  const visibleText: string[] = [];
  for (const el of root.querySelectorAll<HTMLElement>('[role="tabpanel"]:not([hidden])')) {
    if (el.closest('[data-kvl-closing]')) continue;
    // A hidden owned bar keeps its DOM (the site's listeners live on it) but
    // publishes nothing: a click there would land on invisible chrome.
    // Either chrome bar can be faded out (the top one follows the tray): a
    // click at those coordinates would land on invisible controls.
    if (el.closest('[data-kvl-bar-hidden], [data-kvl-top-hidden]')) continue;
    if (isClippedByColumn(el)) continue;
    const value = el.textContent?.trim() ?? '';
    if (value) visibleText.push(value);
  }
  const text = visibleText.join('\n').slice(0, TEXT_CAP);

  const noSubsEl = root.querySelector<HTMLElement>('[data-kvl-no-subs]');
  const noSubs = noSubsEl?.textContent?.trim() ?? null;

  // Diagnostic: every visible tab panel with its id and a text sample —
  // tells the suite WHICH panel published the text it is reading.
  const panels: Array<{ id: string; text: string }> = [];
  for (const el of root.querySelectorAll<HTMLElement>('[role="tabpanel"]:not([hidden])')) {
    if (el.closest('[data-kvl-closing]')) continue;
    // A hidden owned bar keeps its DOM (the site's listeners live on it) but
    // publishes nothing: a click there would land on invisible chrome.
    // Either chrome bar can be faded out (the top one follows the tray): a
    // click at those coordinates would land on invisible controls.
    if (el.closest('[data-kvl-bar-hidden], [data-kvl-top-hidden]')) continue;
    if (isClippedByColumn(el)) continue;
    panels.push({ id: el.id || el.getAttribute('aria-labelledby') || '?', text: (el.textContent ?? '').slice(0, 60) });
  }

  // P3: one status radiogroup, in the pinned bar; the body is informational.
  const dialog = root.querySelector<HTMLElement>('[role="dialog"]');
  const bar = dialog?.querySelector<HTMLElement>('[data-kvl-card-actions]') ?? null;
  const body = dialog?.querySelector<HTMLElement>('[data-kvl-card-body]') ?? null;
  const cardRadiogroups = dialog?.querySelectorAll('[role="radiogroup"]').length ?? 0;
  const cardRadios = dialog?.querySelectorAll('[role="radio"]').length ?? 0;
  const bodyRadios = body?.querySelectorAll('[role="radio"]').length ?? 0;
  const barRadios = bar?.querySelectorAll('[role="radio"]').length ?? 0;
  const radiogroupInBar = !!bar?.querySelector('[role="radiogroup"]');

  return {
    rows, translation, caption, live, text, noSubs, panels,
    cardRadiogroups, cardRadios, bodyRadios, barRadios, radiogroupInBar,
    toasts: [...root.querySelectorAll<HTMLElement>('[data-sonner-toast]')]
      .map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
      .filter(Boolean),
  };
}

function boxOf(el: Element | null): E2EBox | null {
  const rect = el?.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return null;
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

/**
 * Mount the map for BOTH hosts (video overlay and panel).
 *
 * The two hosts mount at different times (the video overlay appears with the
 * player, the panel with the first pointer move), so host discovery is a
 * `MutationObserver` on the document — the DOM already fires the event the old
 * 200 ms watcher was polling for.
 *
 * Returns the cleanup that stops every observer and removes the attributes.
 */
export function publishAllRoots(): () => void {
  const cleanups: Array<() => void> = [];
  const started = new Set<string>();
  const HOST_IDS = ['kivara-lingo-video-host', 'kivara-lingo-host'];
  const attach = () => {
    for (const id of HOST_IDS) {
      if (started.has(id)) continue;
      const host = document.getElementById(id);
      if (host) {
        started.add(id);
        cleanups.push(publishHost(host));
      }
    }
  };
  const watcher = new MutationObserver(attach);
  watcher.observe(document.documentElement, { childList: true, subtree: true });
  attach();
  return () => {
    watcher.disconnect();
    cleanups.forEach((fn) => fn());
  };
}

/**
 * One host's writer.
 *
 * Nothing here polls. The three things that move a box are three events:
 *
 *   • the player resizes          → ResizeObserver on the host;
 *   • the plate resizes           → ResizeObserver on the plate;
 *   • a cue swaps / text changes  → `SubtitleOverlay`'s geometry notification
 *                                   (the plate can MOVE without resizing) plus
 *                                   a MutationObserver on the root for token
 *                                   text and `aria-pressed` flips, which are
 *                                   attribute/character writes, not geometry.
 *
 * Writes are coalesced into one microtask so a cue that mutates twenty token
 * nodes publishes once.
 */
function publishHost(host: HTMLElement): () => void {
  const root = getShadowRoot(host);
  if (!root) return () => {};

  let queued = false;
  const write = () => {
    try {
      // Native player bar: the toolbar can live in the inline slot's closed
      // root, registered by ShadowHost when the site exposes a control row.
      // Only VIDEO_HOST owns the study bar's hit surface. PANEL_HOST must
      // never publish a native slot's buttons as its own.
      const isVideoHost = host.id === 'kivara-lingo-video-host';
      const slotHost = isVideoHost ? document.getElementById('kivara-lingo-bar-slot') : null;
      const slotRoot = slotHost ? getShadowRoot(slotHost) : null;
      const slotHits = slotRoot ? collectHits(slotRoot) : [];
      // A bar the user cannot see or click is not published: the specs must
      // never click coordinates that belong to an `opacity: 0` layer.
      const visibleToolbar = (scope: ParentNode) => {
        const el = scope.querySelector<HTMLElement>('[role="toolbar"]');
        if (!el || el.closest('[data-kvl-bar-hidden]') || el.hasAttribute('data-kvl-bar-hidden')) return null;
        return boxOf(el);
      };
      const bar = visibleToolbar(root) ?? (slotRoot ? visibleToolbar(slotRoot) : null);
      // The seek surface, so a spec can click the track instead of guessing.
      const seekEl = root.querySelector<HTMLElement>('[data-kvl-seek-hit]');
      const seek = seekEl && !seekEl.closest('[data-kvl-bar-hidden]') ? boxOf(seekEl) : null;
      // ── The hit tests the page cannot run ─────────────────────────────
      // A CLOSED root retargets `document.elementFromPoint` to the HOST, so
      // from outside, "our surface owns the pixel" and "an invisible row
      // swallows it" look identical. The root answers it from the inside, and
      // that answer is the contract the audit measured: does the pointer reach
      // our chrome, or the page (the `<video>`) behind it?
      //
      // The probe point stays inside the element but OUTSIDE the caption
      // plate, so a token never answers for the bar.
      const plateRect = root.querySelector<HTMLElement>('[data-kivara-caption-box]')?.getBoundingClientRect() ?? null;
      const plateCovers = (x: number, y: number) => !!plateRect
        && x >= plateRect.left && x <= plateRect.right && y >= plateRect.top && y <= plateRect.bottom;
      const describeHit = (
        el: HTMLElement | null,
        extra: (node: Element | null) => Record<string, unknown>,
      ): (E2EBox & { tag: string | null; own: boolean } & Record<string, unknown>) | null => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const y = r.top + r.height / 2;
        // Near 80% of the width: far enough along the track that the click
        // seeks forward by more than the spec's margin, and clear of the
        // caption plate that sits over the middle of the player.
        const wanted = r.left + r.width * 0.8;
        let x = r.left + r.width / 2;
        let bestDistance = Infinity;
        for (let candidate = r.left + 8; candidate <= r.right - 8; candidate += 8) {
          if (plateCovers(candidate, y)) continue;
          const distance = Math.abs(candidate - wanted);
          if (distance < bestDistance) { bestDistance = distance; x = candidate; }
        }
        const node = root.elementFromPoint(x, y);
        return {
          x, y, width: 0, height: 0,
          tag: node?.tagName ?? null,
          own: !!node && node.getRootNode() === root,
          ...extra(node),
        };
      };
      const seekHit = describeHit(seek && seekEl ? seekEl : null, (node) => ({
        inSeek: !!node?.closest?.('[data-kvl-seek-hit]'),
      }));
      const rowHit = describeHit(root.querySelector<HTMLElement>('[data-kvl-player-row]'), (node) => ({
        inBar: !!node?.closest?.('[data-kvl-player-bar]'),
      }));
      host.setAttribute(E2E_HITMAP_ATTR, JSON.stringify([...collectHits(root), ...slotHits]));
      const badges = [...root.querySelectorAll<HTMLElement>('[data-kivara-badge]')]
        // A badge inside a faded-out bar is not on screen.
        .filter((el) => !el.closest('[data-kvl-top-hidden], [data-kvl-bar-hidden]'))
        .map((el) => boxOf(el))
        .filter((box): box is E2EBox => box !== null);
      const tokens = [...root.querySelectorAll<HTMLElement>('[data-tok-idx]')].map((el) => {
        const r = el.getBoundingClientRect();
        // The text rides along so the suite can assert WHAT the line says
        // (the translated caption) without reading a closed root; `data-ws`
        // is the word mark, which is how a status change becomes observable.
        return {
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          text: el.textContent?.trim() ?? '',
          status: el.getAttribute('data-ws') ?? '',
        };
      });
      // The native-language line (the dual caption) rides along: the specs
      // assert the translated text, which lives in the same closed root as
      // the tokens.
      // The word card's own box: the stability spec needs to know whether the
      // card moved or the button moved INSIDE the card.
      const cardEl = root.querySelector('[role="dialog"]');
      const card = boxOf(cardEl);
      // The word card's full text rides along so the suite can wait for the
      // gloss to resolve before clicking a save action.
      const cardText = cardEl?.textContent?.trim() ?? '';
      const dual = root.querySelector<HTMLElement>('[data-kivara-dual]')
        ?.textContent?.trim() ?? '';
      // The caption plate itself. Its WIDTH is the contract for the intrinsic
      // plate (`w-fit`): a one-word cue must not paint a full-player band.
      const plate = boxOf(root.querySelector('[data-kivara-caption-box]'));
      host.setAttribute(E2E_BOXES_ATTR, JSON.stringify({ bar, badges, tokens, dual, card, cardText, plate, seek, seekHit, rowHit }));
      host.setAttribute(E2E_STATE_ATTR, JSON.stringify(collectState(root)));
      watchToasts();
      watchDialog();
    } catch {
      /* a detached root: nothing to publish */
    }
  };

  /**
   * A toast enters with a CSS transition: it MOVES for 400 ms without a
   * mutation and without a resize, so no observer sees the settled position
   * and a click would use the coordinates from the first frame. While one is
   * on screen, publish on a short tick — the same honesty the rects demand,
   * bounded to the animation's lifetime.
   */
  // The word card's content is DYNAMIC while it fills: the settle of the
  // enrichment moves the action row. While a dialog is open, publish on a
  // short tick — the same honesty the toasts demand.
  let dialogTimer: number | null = null;
  const watchDialog = () => {
    const present = root.querySelector('[role="dialog"]') !== null;
    if (present && dialogTimer === null) {
      dialogTimer = window.setInterval(schedule, 150);
    } else if (!present && dialogTimer !== null) {
      window.clearInterval(dialogTimer);
      dialogTimer = null;
    }
  };
  let toastTimer: number | null = null;
  const watchToasts = () => {
    const present = root.querySelector('[data-sonner-toast]') !== null;
    if (present && toastTimer === null) {
      toastTimer = window.setInterval(schedule, 100);
    } else if (!present && toastTimer !== null) {
      window.clearInterval(toastTimer);
      toastTimer = null;
    }
  };
  const schedule = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      write();
    });
  };

  write();

  const resize = typeof ResizeObserver === 'undefined'
    ? null
    : new ResizeObserver(schedule);
  if (resize) resize.observe(host);
  const observePlate = () => {
    if (!resize) return;
    const plate = root.querySelector<HTMLElement>(`[${CAPTION_BOX_ATTR}]`);
    if (plate) resize.observe(plate);
  };
  observePlate();

  const offGeometry = onCaptionGeometryChange(() => {
    observePlate();
    schedule();
  });

  // SlideColumn animates its width: the last republished coordinates before
  // `transitionend` are mid-flight. Republish at the end so clicks use the
  // settled geometry.
  const onColumnEnd = (event: Event) => {
    if ((event as TransitionEvent).propertyName === 'width') schedule();
  };
  root.addEventListener('transitionend', onColumnEnd, true);

  const mutations = new MutationObserver(schedule);
  mutations.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      'data-kvl-closing',
      // The card's pin writes inline styles (top/left/height) — the buttons
      // move with them and the hit map must follow or clicks land stale.
      'style',
      'aria-pressed', 'aria-checked', 'aria-label', 'data-tok-idx',
      // Word status (the "know the rest" marks) and the mobile blur filter
      // are attribute writes; the panel tab the user just opened flips
      // `hidden`. `style` covers the StudyBar choosing its side and the word
      // card clamping itself: both MOVE without resizing, and a click must
      // never use the coordinates from before that move.
      'data-ws', 'data-kvl-native', 'hidden', 'style',
      // The two chrome bars publish whether they are on screen, and the tray's
      // menu buttons publish whether their panel is open (PR #172): all three
      // are attribute writes that change what a click would hit.
      'data-kvl-bar-hidden', 'data-kvl-top-hidden', 'aria-expanded',
    ],
  });
  let lastSlotRoot: ShadowRoot | null = null;
  const slotWatch = () => {
    if (host.id !== 'kivara-lingo-video-host') return;
    const slot = document.getElementById('kivara-lingo-bar-slot');
    const slotRoot = slot ? getShadowRoot(slot) : null;
    if (slotRoot !== lastSlotRoot) {
      lastSlotRoot = slotRoot;
      if (slotRoot) mutations.observe(slotRoot, { childList: true, subtree: true, attributes: true });
      schedule(); // publish mount AND teardown in the same frame
    }
  };
  slotWatch();
  const slotPoll = window.setInterval(slotWatch, 500);

  return () => {
    window.clearInterval(slotPoll);
    offGeometry();
    root.removeEventListener('transitionend', onColumnEnd, true);
    resize?.disconnect();
    mutations.disconnect();
    if (toastTimer !== null) window.clearInterval(toastTimer);
    host.removeAttribute(E2E_HITMAP_ATTR);
    host.removeAttribute(E2E_BOXES_ATTR);
    host.removeAttribute(E2E_STATE_ATTR);
  };
}
