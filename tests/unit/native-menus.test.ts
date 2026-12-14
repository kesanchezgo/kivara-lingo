/**
 * `native-menus.ts`: lectura y disparo de los menús nativos de mapple.fun.
 *
 * Los fixtures reproducen el DOM medido el 2026-12-13 (acortado, pero con las
 * clases y atributos que importan). El entorno es happy-dom
 * (`vitest.config.ts`), no jsdom, así que las aserciones se apoyan sólo en
 * `querySelector`, `textContent` y `click()`, que happy-dom soporta.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activateNativeMenuOption,
  nativeMenuTrigger,
  readNativeMenu,
  slugify,
} from '../../src/content/platform-adapters/native-menus';

/** Bandeja de FUENTES con tres filas (una marcada, con badges y reordenar). */
const SOURCES_HTML = `
  <div data-source-menu class="mapple-player-glass absolute right-0 top-full z-[80]">
    <div data-source-menu-heading><p>Fuentes de vídeo</p><span>3 sources</span></div>
    <input type="search" aria-label="Search sources" />
    <p data-source-menu-hint>Drag or use arrows to reorder. Top sources tried first.</p>
    <div role="menu" aria-label="Fuentes de vídeo">
      <div data-active="true">
        <button aria-label="Reorder Zeus">handle</button>
        <button role="menuitemradio" aria-checked="true" aria-label="Zeus, 4K">01Zeus4K</button>
        <button aria-label="Move Zeus up">up</button>
        <button aria-label="Move Zeus down">down</button>
      </div>
      <div data-active="false">
        <button aria-label="Reorder Athena">handle</button>
        <button role="menuitemradio" aria-checked="false" aria-label="Athena, 4K, Multi-audio">03Athena4KMulti-audio</button>
        <button aria-label="Move Athena up">up</button>
        <button aria-label="Move Athena down">down</button>
      </div>
      <div data-active="false">
        <button aria-label="Reorder Hera">handle</button>
        <button role="menuitemradio" aria-checked="false" aria-label="Hera">02HeraHD</button>
        <button aria-label="Move Hera up">up</button>
        <button aria-label="Move Hera down">down</button>
      </div>
    </div>
  </div>
`;

/** Panel de AJUSTES de primer nivel, con el botón de cerrar entre las filas. */
const SETTINGS_HTML = `
  <div data-player-settings="panel" role="dialog" aria-modal="true">
    <h2>Ajustes</h2>
    <button aria-label="Cerrar">×</button>
    <button>
      <span class="icon"><svg></svg></span>
      <span class="min-w-0 flex-1">Video &amp; playback</span>
      <span class="max-w-[45%] truncate">Auto · 1x</span>
      <svg class="chevron"></svg>
    </button>
    <button>
      <span class="icon"><svg></svg></span>
      <span class="min-w-0 flex-1">Subtítulos</span>
      <span class="max-w-[45%] truncate">Desactivado</span>
      <svg class="chevron"></svg>
    </button>
    <button>
      <span class="icon"><svg></svg></span>
      <span class="min-w-0 flex-1">Fuente</span>
      <span class="max-w-[45%] truncate">4K · Multi-audio · Athena</span>
      <svg class="chevron"></svg>
    </button>
    <button>
      <span class="icon"><svg></svg></span>
      <span class="min-w-0 flex-1">Color correct</span>
      <span class="max-w-[45%] truncate">Default</span>
      <svg class="chevron"></svg>
    </button>
  </div>
`;

/** Sub-panel de «Subtítulos»: mismo root, contenido sustituido + Back. */
const SETTINGS_SUBPANEL_HTML = `
  <div data-player-settings="panel" role="dialog">
    <button aria-label="Volver">Back</button>
    <button>
      <span class="icon"><svg></svg></span>
      <span class="min-w-0 flex-1">—Desactivado</span>
    </button>
    <button>
      <span class="icon"><svg></svg></span>
      <span class="min-w-0 flex-1">Estilos de subtítulos</span>
    </button>
    <button>
      <span class="icon"><svg></svg></span>
      <span class="min-w-0 flex-1">Ajuste de tiempo</span>
    </button>
    <button>
      <span class="icon"><svg></svg></span>
      <span class="min-w-0 flex-1">Subir subtítulo</span>
    </button>
  </div>
`;

/** Menú de ACCIONES de «Watch options» (dos enlaces y cinco botones). */
const ACTIONS_HTML = `
  <nav class="watch-options" aria-label="Watch actions">
    <button class="watch-options-trigger">Watch options</button>
    <div class="watch-options-menu" role="group" aria-label="Watch options">
      <p class="watch-options-heading">Watch &amp; connect</p>
      <a class="watch-options-item" aria-label="Volver a detalles" href="/tv/138501">details</a>
      <a class="watch-options-item" aria-label="Next: S1E2" href="/watch/tv/138501-1-2">next</a>
      <button class="watch-options-item" aria-label="Añadir a favoritos">fav</button>
      <button class="watch-options-item" aria-label="Ver juntos">together</button>
      <button class="watch-options-item" aria-label="Comentarios">comments</button>
      <button class="watch-options-item" aria-label="Cambiar servidor">server</button>
      <button class="watch-options-item" aria-label="Info">info</button>
    </div>
  </nav>
`;

/** Diálogo de EPISODIOS: título, cerrar, una pestaña, buscador y dos filas. */
const EPISODES_HTML = `
  <div role="dialog" aria-label="Episodios" class="absolute mapple-player-glass z-50 bottom-3 right-3">
    <h2>Agatha All Along</h2>
    <button aria-label="Close episodes">×</button>
    <div role="tablist">
      <button role="tab" aria-selected="true" title="9 episodios">Miniseries9</button>
    </div>
    <input type="search" aria-label="Buscar episodios..." />
    <button class="group">
      <div class="thumb"><svg></svg></div>
      <div class="text">
        <p>E1·42mEncontrad la Senda</p>
        <p>En Westview, la inspectora Agnes investiga un caso.</p>
      </div>
    </button>
    <button class="group" data-current="true">
      <div class="thumb"><svg></svg></div>
      <div class="text">
        <p>E2·38mNo te calles ni un detalle</p>
        <p>La doctora Hart llega al barrio.</p>
      </div>
    </button>
  </div>
`;

/** Rastro de navegación: sólo `Home` trae href; el resto es texto. */
const BREADCRUMB_HTML = `
  <nav class="watch-breadcrumb" aria-label="Breadcrumb">
    <ol>
      <li><a href="/">Home</a></li>
      <li>TV Shows</li>
      <li>Agatha All Along</li>
    </ol>
  </nav>
`;

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('slugify', () => {
  it('quita acentos y colapsa separadores, como usan los tres ids', () => {
    expect(slugify('Video & playback')).toBe('video-playback');
    expect(slugify('Subtítulos')).toBe('subtitulos');
    expect(slugify('Next: S1E2')).toBe('next-s1e2');
    expect(slugify('Añadir a favoritos')).toBe('anadir-a-favoritos');
  });
});

describe('readNativeMenu — sources', () => {
  it('lee las tres filas en orden, con label/badges/checked, buscador y pista', () => {
    document.body.innerHTML = SOURCES_HTML;
    const level = readNativeMenu('sources');
    expect(level).not.toBeNull();
    expect(level?.kind).toBe('sources');
    expect(level?.title).toBe('Fuentes de vídeo');
    expect(level?.search).toBe(true);
    expect(level?.hint).toBe('Drag or use arrows to reorder. Top sources tried first.');
    expect(level?.options.map((o) => o.id)).toEqual(['source:zeus', 'source:athena', 'source:hera']);
    expect(level?.options.map((o) => o.label)).toEqual(['Zeus', 'Athena', 'Hera']);
    expect(level?.options.map((o) => o.checked)).toEqual([true, false, false]);
    expect(level?.options.map((o) => o.kind)).toEqual(['radio', 'radio', 'radio']);
    expect(level?.options[0].badges).toEqual(['4K']);
    expect(level?.options[1].badges).toEqual(['4K', 'Multi-audio']);
    expect(level?.options[2].badges).toBeUndefined();
  });

  it('no filtra el prefijo numérico del textContent al label', () => {
    document.body.innerHTML = SOURCES_HTML;
    const level = readNativeMenu('sources');
    // El texto medido es `"01Zeus4K"`; el label fiable sale del aria-label.
    expect(level?.options[0].label).toBe('Zeus');
    for (const option of level?.options ?? []) expect(option.label).not.toMatch(/\d/);
  });

  it('expone los ids de subir/bajar de cada fila', () => {
    document.body.innerHTML = SOURCES_HTML;
    const level = readNativeMenu('sources');
    expect(level?.options[0].move).toEqual({ upId: 'move:zeus:up', downId: 'move:zeus:down' });
    expect(level?.options[2].move).toEqual({ upId: 'move:hera:up', downId: 'move:hera:down' });
  });

  it('desambigua ids cuando dos fuentes comparten nombre', () => {
    document.body.innerHTML = `
      <div data-source-menu>
        <div role="menu" aria-label="Fuentes de vídeo">
          <div data-active="false">
            <button role="menuitemradio" aria-checked="false" aria-label="Zeus, 4K">01Zeus4K</button>
          </div>
          <div data-active="false">
            <button role="menuitemradio" aria-checked="false" aria-label="Zeus, HD">02ZeusHD</button>
          </div>
        </div>
      </div>
    `;
    expect(readNativeMenu('sources')?.options.map((o) => o.id)).toEqual(['source:zeus', 'source:zeus-2']);
  });

  it('acepta un root distinto de document', () => {
    const host = document.createElement('div');
    host.innerHTML = SOURCES_HTML;
    expect(readNativeMenu('sources', host)?.options).toHaveLength(3);
  });
});

describe('activateNativeMenuOption — sources', () => {
  it('pulsa sólo el menuitemradio pedido', () => {
    document.body.innerHTML = SOURCES_HTML;
    const zeus = document.querySelector<HTMLElement>('[aria-label="Zeus, 4K"]');
    const athena = document.querySelector<HTMLElement>('[aria-label="Athena, 4K, Multi-audio"]');
    const hera = document.querySelector<HTMLElement>('[aria-label="Hera"]');
    const onZeus = vi.fn();
    const onAthena = vi.fn();
    const onHera = vi.fn();
    zeus?.addEventListener('click', onZeus);
    athena?.addEventListener('click', onAthena);
    hera?.addEventListener('click', onHera);

    expect(activateNativeMenuOption('sources', 'source:athena')).toBe(true);
    expect(onAthena).toHaveBeenCalledTimes(1);
    expect(onZeus).not.toHaveBeenCalled();
    expect(onHera).not.toHaveBeenCalled();
  });

  it('pulsa el botón de subir con el id que expone `move`', () => {
    document.body.innerHTML = SOURCES_HTML;
    const up = document.querySelector<HTMLElement>('[aria-label="Move Zeus up"]');
    const down = document.querySelector<HTMLElement>('[aria-label="Move Zeus down"]');
    const onUp = vi.fn();
    const onDown = vi.fn();
    up?.addEventListener('click', onUp);
    down?.addEventListener('click', onDown);

    expect(activateNativeMenuOption('sources', 'move:zeus:up')).toBe(true);
    expect(onUp).toHaveBeenCalledTimes(1);
    expect(onDown).not.toHaveBeenCalled();
  });

  it('devuelve false para un id desconocido o un menú ausente', () => {
    document.body.innerHTML = SOURCES_HTML;
    expect(activateNativeMenuOption('sources', 'source:no-existe')).toBe(false);
    document.body.innerHTML = '';
    expect(activateNativeMenuOption('sources', 'source:zeus')).toBe(false);
  });
});

describe('readNativeMenu — settings', () => {
  it('lee las cuatro filas con su valor y excluye el botón de cerrar', () => {
    document.body.innerHTML = SETTINGS_HTML;
    const level = readNativeMenu('settings');
    expect(level?.kind).toBe('settings');
    expect(level?.title).toBe('Ajustes');
    expect(level?.search).toBe(false);
    expect(level?.options.map((o) => o.id)).toEqual([
      'row:video-playback',
      'row:subtitulos',
      'row:fuente',
      'row:color-correct',
    ]);
    expect(level?.options.map((o) => o.value)).toEqual([
      'Auto · 1x',
      'Desactivado',
      '4K · Multi-audio · Athena',
      'Default',
    ]);
    // Ninguna fila lleva aria-checked ni empieza por «—» en el primer nivel:
    // la heurística las marca todas como `drill` (abren sub-panel).
    expect(level?.options.map((o) => o.kind)).toEqual(['drill', 'drill', 'drill', 'drill']);
    // El botón de cerrar («Cerrar») no se lista.
    expect(level?.options.some((o) => /cerrar|close/i.test(o.label))).toBe(false);
    expect(level?.options.some((o) => o.id.includes('cerrar'))).toBe(false);
  });

  it('no duplica filas tras pulsar dos veces una opción', () => {
    document.body.innerHTML = SETTINGS_HTML;
    const before = readNativeMenu('settings');
    expect(activateNativeMenuOption('settings', 'row:fuente')).toBe(true);
    expect(activateNativeMenuOption('settings', 'row:fuente')).toBe(true);
    const after = readNativeMenu('settings');
    expect(after?.options).toHaveLength(4);
    expect(after?.options.map((o) => o.id)).toEqual(before?.options.map((o) => o.id));
  });

  it('lee el sub-panel tras sustituir el contenido y no lista el Back', () => {
    document.body.innerHTML = SETTINGS_SUBPANEL_HTML;
    const level = readNativeMenu('settings');
    expect(level?.options.map((o) => o.id)).toEqual([
      'row:desactivado',
      'row:estilos-de-subtitulos',
      'row:ajuste-de-tiempo',
      'row:subir-subtitulo',
    ]);
    // La opción «off» empieza por «—» → `radio`, y su label no lleva el guion.
    expect(level?.options[0].kind).toBe('radio');
    expect(level?.options[0].label).toBe('Desactivado');
    // El botón de volver existe en el DOM pero NO entra como opción.
    expect(document.querySelector('[aria-label="Volver"]')).not.toBeNull();
    expect(level?.options.some((o) => o.label === 'Back' || o.label === 'Volver')).toBe(false);
  });
});

describe('readNativeMenu — actions', () => {
  it('devuelve los dos enlaces como `link` y los cinco botones como `action`', () => {
    document.body.innerHTML = ACTIONS_HTML;
    const level = readNativeMenu('actions');
    expect(level?.kind).toBe('actions');
    expect(level?.title).toBe('Watch & connect');
    expect(level?.options).toHaveLength(7);
    expect(level?.options.map((o) => o.id)).toEqual([
      'action:volver-a-detalles',
      'action:next-s1e2',
      'action:anadir-a-favoritos',
      'action:ver-juntos',
      'action:comentarios',
      'action:cambiar-servidor',
      'action:info',
    ]);
    expect(level?.options.slice(0, 2).map((o) => [o.kind, o.href])).toEqual([
      ['link', '/tv/138501'],
      ['link', '/watch/tv/138501-1-2'],
    ]);
    expect(level?.options.slice(2).map((o) => o.kind)).toEqual([
      'action',
      'action',
      'action',
      'action',
      'action',
    ]);
  });

  it('nativeMenuTrigger encuentra el disparador del nav', () => {
    document.body.innerHTML = ACTIONS_HTML;
    expect(nativeMenuTrigger('actions')).toBe(document.querySelector('button.watch-options-trigger'));
  });
});

describe('readNativeMenu — episodes', () => {
  it('lee la pestaña de temporada y las filas sin filtrar la sinopsis', () => {
    document.body.innerHTML = EPISODES_HTML;
    const level = readNativeMenu('episodes');
    expect(level?.kind).toBe('episodes');
    expect(level?.title).toBe('Agatha All Along');
    expect(level?.search).toBe(true);
    expect(level?.options.map((o) => o.id)).toEqual(['season:miniseries', 'episode:1', 'episode:2']);
    // Una sola pestaña se conserva: sigue siendo la sección del nivel.
    expect(level?.options[0].label).toBe('Miniseries');
    expect(level?.options[0].kind).toBe('radio');
    expect(level?.options[0].checked).toBe(true);
    expect(level?.options[1].label).toBe('Encontrad la Senda');
    expect(level?.options[1].value).toBe('E1 · 42 min');
    expect(level?.options[1].kind).toBe('action');
    expect(level?.options[1].badges).toBeUndefined();
    // La sinopsis (segundo <p>) no puede colarse en label ni value.
    expect(level?.options[1].label).not.toContain('Westview');
    expect(level?.options[1].value).not.toContain('Westview');
    expect(level?.options[1].label).not.toMatch(/E1|42m/);
  });

  it('marca checked sólo la fila que el sitio señala como actual', () => {
    document.body.innerHTML = EPISODES_HTML;
    const level = readNativeMenu('episodes');
    expect(level?.options[1].checked).toBeUndefined();
    expect(level?.options[2].checked).toBe(true);
  });

  it('excluye el botón de cerrar', () => {
    document.body.innerHTML = EPISODES_HTML;
    const level = readNativeMenu('episodes');
    expect(document.querySelector('[aria-label="Close episodes"]')).not.toBeNull();
    expect(level?.options.some((o) => /close|cerrar/i.test(o.label))).toBe(false);
    expect(level?.options.some((o) => o.id.includes('close'))).toBe(false);
  });

  it('usa el prefijo como respaldo cuando falta el segundo <p>', () => {
    document.body.innerHTML = `
      <div role="dialog" aria-label="Episodios">
        <h2>Serie</h2>
        <button class="group"><p>E3·30mSolo el titulo aqui</p></button>
      </div>
    `;
    const option = readNativeMenu('episodes')?.options[0];
    expect(option?.label).toBe('Solo el titulo aqui');
    expect(option?.value).toBe('E3 · 30 min');
  });

  it('pulsa sólo la fila pedida', () => {
    document.body.innerHTML = EPISODES_HTML;
    const first = document.querySelector<HTMLElement>('button.group');
    const second = document.querySelector<HTMLElement>('button.group[data-current="true"]');
    const onFirst = vi.fn();
    const onSecond = vi.fn();
    first?.addEventListener('click', onFirst);
    second?.addEventListener('click', onSecond);

    expect(activateNativeMenuOption('episodes', 'episode:2')).toBe(true);
    expect(onSecond).toHaveBeenCalledTimes(1);
    expect(onFirst).not.toHaveBeenCalled();
  });

  it('nativeMenuTrigger encuentra el botón de episodios', () => {
    document.body.innerHTML = '<button aria-label="Episodios">Eps</button>';
    expect(nativeMenuTrigger('episodes')).toBe(document.querySelector('[aria-label="Episodios"]'));
  });
});

describe('readNativeMenu — breadcrumb', () => {
  it('devuelve un item por li, con href sólo donde el sitio lo trae', () => {
    document.body.innerHTML = BREADCRUMB_HTML;
    const level = readNativeMenu('breadcrumb');
    expect(level?.kind).toBe('breadcrumb');
    expect(level?.title).toBe('');
    expect(level?.search).toBe(false);
    expect(level?.options.map((o) => o.id)).toEqual([
      'crumb:home',
      'crumb:tv-shows',
      'crumb:agatha-all-along',
    ]);
    expect(level?.options.map((o) => o.label)).toEqual(['Home', 'TV Shows', 'Agatha All Along']);
    expect(level?.options[0].kind).toBe('link');
    expect(level?.options[0].href).toBe('/');
    expect(level?.options[1].kind).toBe('action');
    expect(level?.options[1].href).toBeUndefined();
    expect(level?.options[2].kind).toBe('action');
    expect(level?.options[2].href).toBeUndefined();
  });

  it('pulsa el enlace del item', () => {
    document.body.innerHTML = BREADCRUMB_HTML;
    const home = document.querySelector('a[href="/"]');
    // preventDefault porque happy-dom navegaría al pulsar un <a href>.
    const onClick = vi.fn((event: Event) => event.preventDefault());
    home?.addEventListener('click', onClick);

    expect(activateNativeMenuOption('breadcrumb', 'crumb:home')).toBe(true);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('readNativeMenu — ausencia', () => {
  it('devuelve null y no lanza cuando el menú no está en el DOM', () => {
    document.body.innerHTML = '';
    expect(readNativeMenu('settings')).toBeNull();
    expect(readNativeMenu('sources')).toBeNull();
    expect(readNativeMenu('actions')).toBeNull();
    expect(readNativeMenu('episodes')).toBeNull();
    expect(readNativeMenu('breadcrumb')).toBeNull();
    expect(activateNativeMenuOption('actions', 'action:info')).toBe(false);
    expect(nativeMenuTrigger('actions')).toBeNull();
    expect(nativeMenuTrigger('sources')).toBeNull();
    expect(nativeMenuTrigger('settings')).toBeNull();
    expect(nativeMenuTrigger('episodes')).toBeNull();
    expect(nativeMenuTrigger('breadcrumb')).toBeNull();
  });
});
