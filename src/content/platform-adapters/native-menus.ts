/**
 * Menús nativos del reproductor → árbol normalizado y serializable.
 *
 * Algunos sitios de streaming pintan SUS propios menús (fuentes, ajustes,
 * acciones) y queremos volver a dibujar esas MISMAS opciones con nuestro
 * diseño, pero sin robarles la acción: el sitio sigue mandando. Este módulo es
 * la mitad de lectura —convierte su DOM en `NativeMenuLevel`— y la de disparo
 * —`activateNativeMenuOption` pulsa el nodo del sitio—. NUNCA pinta nada: ni
 * React, ni i18n, ni `src/content/ui`.
 *
 * Medido en mapple.fun el 2026-12-13 (Chrome), las formas reales:
 *   · SOURCES: `div[data-source-menu]` con cabecera `[data-source-menu-heading]`
 *     («Fuentes de vídeo» + «11 sources»), `input[aria-label="Search sources"]`,
 *     pista `p[data-source-menu-hint]` y lista `div[role="menu"]` cuyas filas
 *     `div[data-active="true|false"]` traen `button[role="menuitemradio"]` con
 *     `aria-label="Zeus, 4K"` (ahí está el nombre fiable; el `textContent` pega
 *     el índice: `"01Zeus4K"`) y dos `button[aria-label^="Move "]`.
 *   · SETTINGS: `div[data-player-settings="panel"]` con `h2` y filas `button`
 *     (icono, span de texto, span de valor, chevron svg).
 *   · ACTIONS: `nav.watch-options` con `button.watch-options-trigger` y, abierto,
 *     `div.watch-options-menu[role="group"]` con `a`/`button[aria-label]`.
 *   · EPISODES: `div[role="dialog"][aria-label="Episodios"]` con `h2` (título de
 *     la serie), `button[aria-label="Close episodes"]`, pestañas de temporada
 *     `button[role="tab"][aria-selected][title="9 episodios"]` (texto
 *     `"Miniseries9"`), buscador `input[type="search"]` y filas `button.group`
 *     cuyo texto empieza por `E1·42m` y trae título + sinopsis.
 *   · BREADCRUMB: `nav.watch-breadcrumb` con `ol > li`; medido `Home` (`<a
 *     href="/">`), `TV Shows` y el título, estos dos como texto sin href.
 */

/** Qué menú del sitio se lee. */
export type NativeMenuKind = 'settings' | 'sources' | 'actions' | 'episodes' | 'breadcrumb';

export interface NativeMenuOption {
  /** Identificador estable DENTRO del nivel, derivado del DOM (ver reglas). */
  id: string;
  /** Texto principal que ve el usuario. */
  label: string;
  /** Valor actual, a la derecha (p. ej. «Auto · 1x», «Desactivado»). */
  value?: string;
  /** Etiquetas cortas (p. ej. «4K», «Multi-audio»). */
  badges?: string[];
  /** Marcado como el elegido (aria-checked / [data-active="true"] / fila actual). */
  checked?: boolean;
  /** El sitio lo tiene deshabilitado. */
  disabled?: boolean;
  /** Es un enlace: a dónde lleva. */
  href?: string;
  /** `link` navega, `radio` elige, `action` hace algo, `drill` abre un sub-panel. */
  kind: 'link' | 'radio' | 'action' | 'drill';
  /** Sólo para el nivel de fuentes: sirve para subir/bajar en la lista. */
  move?: { upId?: string; downId?: string };
}

export interface NativeMenuLevel {
  kind: NativeMenuKind;
  /** Título del nivel (p. ej. «Fuentes de vídeo», «Ajustes»). */
  title: string;
  /** Texto de ayuda del sitio, si lo trae. */
  hint?: string;
  /** El sitio ofrece buscador en este nivel. */
  search: boolean;
  options: NativeMenuOption[];
}

/** Nivel ya recogido + mapa id→nodo nativo (para `activateNativeMenuOption`). */
interface CollectedMenu {
  level: NativeMenuLevel;
  elements: Map<string, HTMLElement>;
}

/**
 * Slug para los ids: minúsculas, sin acentos y con los separadores colapsados.
 * `"Video & playback"` → `video-playback`; `"Subtítulos"` → `subtitulos`;
 * `"Next: S1E2"` → `next-s1e2`. Usado por los tres tipos para que un
 * re-render de React no cambie la key ni el id con el que se pulsa.
 */
export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // quita los diacríticos que separa NFD
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Texto visible sin colapsar, con los espacios normalizados. */
function cleanText(el: Element | null): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** El índice que el sitio pega delante del nombre (`"01Zeus4K"` → `01`). */
function stripLeadingNumber(text: string): string {
  return text.replace(/^\d+\s*/, '').trim();
}

/** El nodo está deshabilitado por atributo o `aria-disabled`. */
function isDisabled(el: Element): boolean {
  return el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true';
}

/** Id único dentro del nivel: ante nombres repetidos añade `-2`, `-3`… */
function uniqueId(base: string, used: Set<string>): string {
  let id = base;
  let n = 2;
  while (used.has(id)) {
    id = `${base}-${n}`;
    n += 1;
  }
  used.add(id);
  return id;
}

/**
 * ¿Es el botón de volver/cerrar del panel? Medido: `aria-label`/texto «Cerrar»
 * o «Volver». No puede colarse como fila.
 */
function isBackOrClose(el: Element): boolean {
  const aria = el.getAttribute('aria-label') ?? '';
  if (/(close|back|cerrar|volver)/i.test(aria)) return true;
  const text = cleanText(el);
  // Coincidencia por palabra completa: una fila «Volver a detalles» es una
  // acción, no el botón de volver (ese texto vive en el menú de acciones).
  return /^[^\p{L}]*(close|back|cerrar|volver)[^\p{L}]*$/iu.test(text);
}

/**
 * Filas de la lista de fuentes. Se prefieren los hijos con `data-active` (la
 * forma medida); si el sitio no lo pone, cualquier hijo que contenga un
 * `menuitemradio` sigue sirviendo.
 */
function sourceRows(list: Element): HTMLElement[] {
  const kids = Array.from(list.children).filter((el): el is HTMLElement => el instanceof HTMLElement);
  const marked = kids.filter(
    (el) => el.hasAttribute('data-active') || el.querySelector('[role="menuitemradio"]') !== null,
  );
  return marked.length > 0 ? marked : kids;
}

/**
 * Ids de los botones de reordenar de una fila (`move:<nombre>:up|down`). Se
 * reconocen por su `aria-label` («Move Zeus up»), también en español.
 */
function moveIds(row: Element, nameSlug: string): NativeMenuOption['move'] | undefined {
  const move: { upId?: string; downId?: string } = {};
  for (const btn of Array.from(row.querySelectorAll<HTMLElement>('button'))) {
    const aria = btn.getAttribute('aria-label') ?? '';
    if (!/^(move|mover|reorder|reordenar)\b/i.test(aria)) continue;
    if (/\b(up|arriba)$/i.test(aria)) move.upId = `move:${nameSlug}:up`;
    else if (/\b(down|abajo)$/i.test(aria)) move.downId = `move:${nameSlug}:down`;
  }
  return Object.keys(move).length > 0 ? move : undefined;
}

/** Botones de reordenar reales de una fila, indexados por su id. */
function moveButtons(row: Element, nameSlug: string): Array<[string, HTMLElement]> {
  const out: Array<[string, HTMLElement]> = [];
  for (const btn of Array.from(row.querySelectorAll<HTMLElement>('button'))) {
    const aria = btn.getAttribute('aria-label') ?? '';
    if (!/^(move|mover|reorder|reordenar)\b/i.test(aria)) continue;
    if (/\b(up|arriba)$/i.test(aria)) out.push([`move:${nameSlug}:up`, btn]);
    else if (/\b(down|abajo)$/i.test(aria)) out.push([`move:${nameSlug}:down`, btn]);
  }
  return out;
}

/** SOURCES: la bandeja `div[data-source-menu]`. */
function collectSources(scope: ParentNode): CollectedMenu | null {
  const tray = scope.querySelector('[data-source-menu]');
  if (!tray) return null;

  const heading = tray.querySelector('[data-source-menu-heading]');
  const list = tray.querySelector('[role="menu"]');
  const title =
    cleanText(heading?.querySelector('p') ?? null) ||
    (list?.getAttribute('aria-label') ?? '').trim() ||
    cleanText(heading);
  const hint = cleanText(tray.querySelector('[data-source-menu-hint]'));
  // El buscador medido es `input[aria-label="Search sources"]`: cualquier
  // `input` dentro de la bandeja basta para ofrecer el mismo campo.
  const search = tray.querySelector('input') !== null;

  const used = new Set<string>();
  const elements = new Map<string, HTMLElement>();
  const options: NativeMenuOption[] = [];

  for (const row of sourceRows(list ?? tray)) {
    const radio = row.querySelector<HTMLElement>('[role="menuitemradio"]');
    const node = radio ?? row;
    // `aria-label="Zeus, 4K"` es la fuente fiable de nombre + badges; el
    // `textContent` (`"01Zeus4K"`) pega el índice y no sirve para separar.
    const aria = (node.getAttribute('aria-label') ?? '').trim();
    const parts = aria
      .split(',')
      .map((part) => stripLeadingNumber(part))
      .filter(Boolean);
    const label = parts[0] ?? stripLeadingNumber(cleanText(node));
    const badges = parts.slice(1);
    const nameSlug = slugify(label) || 'source';
    const id = uniqueId(`source:${nameSlug}`, used);
    const checked =
      radio?.getAttribute('aria-checked') === 'true' || row.getAttribute('data-active') === 'true';
    const move = moveIds(row, nameSlug);

    const option: NativeMenuOption = { id, label, kind: 'radio', checked };
    if (badges.length > 0) option.badges = badges;
    if (move) option.move = move;
    if (isDisabled(node)) option.disabled = true;

    options.push(option);
    elements.set(id, node);
    // Los botones de subir/bajar se pulsan con los ids que expone `move`.
    for (const [moveId, btn] of moveButtons(row, nameSlug)) elements.set(moveId, btn);
  }

  const level: NativeMenuLevel = { kind: 'sources', title, search, options };
  if (hint) level.hint = hint;
  return { level, elements };
}

/**
 * SETTINGS: `div[data-player-settings="panel"]`.
 *
 * Heurística HONESTA sobre la forma medida: el DOM no dice qué fila abre un
 * sub-panel y qué fila es una opción. Se asume `drill` toda fila que no es
 * volver/cerrar y no lleva `aria-checked`; las opciones DENTRO de un sub-panel
 * (texto que empieza por «—» o con `aria-checked`) son `radio`. Es una
 * aproximación, no una certeza del sitio.
 */
function collectSettings(scope: ParentNode): CollectedMenu | null {
  const panel = scope.querySelector('[data-player-settings="panel"]');
  if (!panel) return null;

  const title = cleanText(panel.querySelector('h2'));
  const used = new Set<string>();
  const elements = new Map<string, HTMLElement>();
  const options: NativeMenuOption[] = [];

  for (const btn of Array.from(panel.querySelectorAll<HTMLElement>('button'))) {
    if (isBackOrClose(btn)) continue;
    // Sólo cuentan los span DIRECTOS con texto: el icono (svg sin texto) y el
    // chevron final quedan fuera, así que label = primer span, value = segundo.
    const spans = Array.from(btn.children).filter(
      (child): child is HTMLElement => child.tagName === 'SPAN' && cleanText(child).length > 0,
    );
    if (spans.length === 0) continue;

    const raw = cleanText(spans[0]);
    const isOffOption = /^[—–-]/.test(raw);
    const label = raw.replace(/^[—–-]\s*/, '').trim();
    const value = spans[1] ? cleanText(spans[1]) : '';
    const checkedAttr = btn.getAttribute('aria-checked');
    const kind: NativeMenuOption['kind'] = checkedAttr !== null || isOffOption ? 'radio' : 'drill';
    const id = uniqueId(`row:${slugify(label) || 'row'}`, used);

    const option: NativeMenuOption = { id, label, kind };
    if (value) option.value = value;
    if (checkedAttr !== null) option.checked = checkedAttr === 'true';
    if (isDisabled(btn)) option.disabled = true;

    options.push(option);
    elements.set(id, btn);
  }

  return { level: { kind: 'settings', title, search: false, options }, elements };
}

/** ACTIONS: `div.watch-options-menu` dentro de `nav.watch-options`. */
function collectActions(scope: ParentNode): CollectedMenu | null {
  const group =
    scope.querySelector('.watch-options-menu') ??
    scope.querySelector('[role="group"][aria-label="Watch options"]');
  if (!group) return null;

  const title =
    cleanText(group.querySelector('.watch-options-heading')) ||
    (group.getAttribute('aria-label') ?? '').trim();

  const used = new Set<string>();
  const elements = new Map<string, HTMLElement>();
  const options: NativeMenuOption[] = [];

  for (const node of Array.from(group.querySelectorAll<HTMLElement>('a, button'))) {
    // El `aria-label` manda (es el nombre accesible real); el texto es respaldo.
    const label = (node.getAttribute('aria-label') ?? '').trim() || cleanText(node);
    if (!label) continue;
    const id = uniqueId(`action:${slugify(label) || 'action'}`, used);
    const isLink = node.tagName === 'A';
    const option: NativeMenuOption = { id, label, kind: isLink ? 'link' : 'action' };
    const href = isLink ? (node.getAttribute('href') ?? '').trim() : '';
    if (href) option.href = href;
    if (isDisabled(node)) option.disabled = true;

    options.push(option);
    elements.set(id, node);
  }

  return { level: { kind: 'actions', title, search: false, options }, elements };
}

/** El prefijo medido de una fila de episodio: `E1·42m`, sin separadores. */
const EPISODE_PREFIX = /^E\s*(\d+)\s*·\s*(\d+)\s*m/i;

/** Quita el prefijo `E<n>·<dur>m` del principio de un texto. */
function stripEpisodePrefix(text: string): string {
  return text.replace(/^E\s*\d+\s*·\s*\d+\s*m\s*/i, '').trim();
}

/**
 * ¿La fila es el episodio en curso según el sitio? Se acepta `[data-current]`,
 * `aria-current` (con valor distinto de `"false"`) o un texto «Reproduciendo» /
 * «Playing». Si no hay señal, `false`: no se inventa el estado.
 */
function isCurrentEpisode(row: HTMLElement): boolean {
  if (row.querySelector('[data-current]:not([data-current="false"]), [aria-current]:not([aria-current="false"])')) {
    return true;
  }
  const own = row.getAttribute('data-current') ?? row.getAttribute('aria-current');
  if (own !== null && own !== 'false') return true;
  return /(reproduciendo|playing)/i.test(cleanText(row));
}

/**
 * EPISODES: `div[role="dialog"][aria-label="Episodios"]`.
 *
 * La fila trae la sinopsis pegada al título sin separadores, así que el título
 * se prefiere del PRIMER `<p>` del contenedor de texto (el segundo es la
 * sinopsis). Respaldo documentado: sin los dos `<p>`, se recorta el prefijo y
 * lo que quede es el label — la sinopsis no se puede separar del título ahí.
 */
function collectEpisodes(scope: ParentNode): CollectedMenu | null {
  const dialog =
    scope.querySelector('[role="dialog"][aria-label="Episodios"]') ??
    scope.querySelector('[role="dialog"][aria-label="Episodes"]') ??
    scope.querySelector('[role="dialog"] button[role="tab"]')?.closest('[role="dialog"]');
  if (!dialog) return null;

  const title = cleanText(dialog.querySelector('h2'));
  const search = dialog.querySelector('input') !== null;
  const used = new Set<string>();
  const elements = new Map<string, HTMLElement>();
  const options: NativeMenuOption[] = [];

  // Pestañas de temporada (selector de temporada). Se conservan aunque sólo
  // haya una: sigue siendo la sección del nivel.
  for (const tab of Array.from(dialog.querySelectorAll<HTMLElement>('button[role="tab"]'))) {
    if (isBackOrClose(tab)) continue;
    const raw = cleanText(tab);
    // El texto pega el nombre y el recuento («Miniseries9»); el `title`
    // («9 episodios») dice cuál es el número que hay que recortar.
    const count = /(\d+)/.exec(tab.getAttribute('title') ?? '')?.[1];
    const label = (count ? raw.replace(new RegExp(`${count}$`), '') : raw.replace(/\d+$/, '')).trim() || raw;
    const id = uniqueId(`season:${slugify(label) || 'season'}`, used);
    const option: NativeMenuOption = {
      id,
      label,
      kind: 'radio',
      checked: tab.getAttribute('aria-selected') === 'true',
    };
    if (isDisabled(tab)) option.disabled = true;
    options.push(option);
    elements.set(id, tab);
  }

  for (const row of Array.from(dialog.querySelectorAll<HTMLElement>('button.group'))) {
    const text = cleanText(row);
    const prefix = EPISODE_PREFIX.exec(text);
    if (!prefix) continue; // no es una fila de episodio
    const [, number, minutes] = prefix;
    // El primer `<p>` es el título y el segundo la sinopsis (medido); el
    // prefijo puede venir pegado al título, así que se recorta también.
    const paragraphs = Array.from(row.querySelectorAll('p'))
      .map((p) => cleanText(p))
      .filter(Boolean);
    const label = stripEpisodePrefix(paragraphs[0] ?? '') || stripEpisodePrefix(text);
    if (!label) continue;
    const id = uniqueId(`episode:${number}`, used);
    const option: NativeMenuOption = { id, label, value: `E${number} · ${minutes} min`, kind: 'action' };
    if (isCurrentEpisode(row)) option.checked = true;
    if (isDisabled(row)) option.disabled = true;
    options.push(option);
    elements.set(id, row);
  }

  return { level: { kind: 'episodes', title, search, options }, elements };
}

/**
 * BREADCRUMB: `nav.watch-breadcrumb` con `ol > li`. Sólo `Home` medido traía
 * `<a href="/">`; los demás son texto sin href → `action` sin href para que
 * quien llame decida no hacer nada. El nav aparece y desaparece con el chrome
 * del sitio, así que sin él se devuelve `null`.
 */
function collectBreadcrumb(scope: ParentNode): CollectedMenu | null {
  const nav = scope.querySelector('nav.watch-breadcrumb');
  if (!nav) return null;

  const used = new Set<string>();
  const elements = new Map<string, HTMLElement>();
  const options: NativeMenuOption[] = [];

  for (const item of Array.from(nav.querySelectorAll<HTMLElement>('ol > li'))) {
    const label = cleanText(item);
    if (!label) continue;
    const id = uniqueId(`crumb:${slugify(label) || 'crumb'}`, used);
    const link = item.querySelector<HTMLAnchorElement>('a[href]');
    const href = (link?.getAttribute('href') ?? '').trim();
    const kind: NativeMenuOption['kind'] = href ? 'link' : 'action';
    const option: NativeMenuOption = { id, label, kind };
    if (href) option.href = href;
    options.push(option);
    elements.set(id, link ?? item);
  }

  // No hay cabecera en el rastro; el nivel no ofrece buscador.
  return { level: { kind: 'breadcrumb', title: '', search: false, options }, elements };
}

/** Despacho por tipo; `null` cuando ese menú no está montado. */
function collectMenu(kind: NativeMenuKind, scope: ParentNode): CollectedMenu | null {
  switch (kind) {
    case 'sources':
      return collectSources(scope);
    case 'settings':
      return collectSettings(scope);
    case 'actions':
      return collectActions(scope);
    case 'episodes':
      return collectEpisodes(scope);
    case 'breadcrumb':
      return collectBreadcrumb(scope);
  }
}

/**
 * El nodo RAÍZ del menú del sitio que está montado, o `null`.
 *
 * Lo necesita el espejo para MARCARLO: mientras lo tenemos abierto (invisible,
 * sólo para leerlo y pulsarlo) el detector de «popup nativo» de la app no debe
 * contar su `[role="dialog"]`, o nuestra propia chrome se retiraría y el menú
 * que acabamos de abrir se cerraría solo.
 */
export function nativeMenuRoot(kind: NativeMenuKind, root: ParentNode = document): HTMLElement | null {
  try {
    const scope = root ?? document;
    switch (kind) {
      case 'sources':
        return scope.querySelector<HTMLElement>('[data-source-menu]');
      case 'settings':
        return scope.querySelector<HTMLElement>('[data-player-settings="panel"]');
      case 'actions':
        return scope.querySelector<HTMLElement>('.watch-options-menu')
          ?? scope.querySelector<HTMLElement>('[role="group"][aria-label="Watch options"]');
      case 'episodes':
        return scope.querySelector<HTMLElement>('[role="dialog"][aria-label="Episodios"]')
          ?? scope.querySelector<HTMLElement>('[role="dialog"][aria-label="Episodes"]')
          ?? scope.querySelector<HTMLElement>('[role="dialog"] button[role="tab"]')?.closest<HTMLElement>('[role="dialog"]')
          ?? null;
      case 'breadcrumb':
        return scope.querySelector<HTMLElement>('nav.watch-breadcrumb');
    }
  } catch {
    // Nunca lanza: un DOM inesperado se lee como «no está montado».
    return null;
  }
}

/** Lee el menú ABIERTO del sitio. `root` por defecto es `document`. */
export function readNativeMenu(kind: NativeMenuKind, root: ParentNode = document): NativeMenuLevel | null {
  try {
    // Nunca lanza: un root ausente o un DOM inesperado devuelven `null`.
    return collectMenu(kind, root ?? document)?.level ?? null;
  } catch {
    return null;
  }
}

/** Pulsa la opción `id` del menú abierto (el sitio hace el resto). Devuelve si la encontró. */
export function activateNativeMenuOption(
  kind: NativeMenuKind,
  id: string,
  root: ParentNode = document,
): boolean {
  try {
    const element = collectMenu(kind, root ?? document)?.elements.get(id);
    if (!element) return false;
    element.click();
    return true;
  } catch {
    return false;
  }
}

/**
 * El nodo del disparador de cada menú (para abrirlo), o null.
 *
 * ACTIONS (`button.watch-options-trigger`) se midió en la primera pasada;
 * SOURCES, SETTINGS y EPISODES se midieron después sobre el sitio, así que sus
 * selectores son los reales (el segundo de cada lista es la variante en inglés).
 * BREADCRUMB no tiene disparador propio: su `nav` aparece con el chrome, así
 * que devuelve `null` y se lee directo.
 */
export function nativeMenuTrigger(kind: NativeMenuKind, root: ParentNode = document): HTMLElement | null {
  try {
    const scope = root ?? document;
    if (kind === 'actions') {
      const nav = scope.querySelector('nav.watch-options') ?? scope;
      return nav.querySelector<HTMLElement>('button.watch-options-trigger');
    }
    if (kind === 'sources') {
      return scope.querySelector<HTMLElement>(
        '[aria-label^="Seleccionar fuente"], [aria-label^="Select video source"]',
      );
    }
    if (kind === 'settings') {
      return scope.querySelector<HTMLElement>(
        '.mapple-controls [aria-label="Settings"], .mapple-controls [aria-label="Ajustes"]',
      );
    }
    if (kind === 'episodes') {
      return scope.querySelector<HTMLElement>(
        '[aria-label^="Episodes"], [aria-label^="Episodios"]',
      );
    }
    return null;
  } catch {
    return null;
  }
}
