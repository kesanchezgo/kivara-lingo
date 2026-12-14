/**
 * Espejo de un menú del SITIO, dibujado con NUESTRO diseño.
 *
 * Muchas plataformas tienen menús que el prototipo no dibuja (las fuentes de
 * vídeo de mapple, sus ajustes, sus acciones de visionado y su lista de
 * episodios). El dueño lo pidió explícito: «asegúrate que todas las opciones se
 * adapten y tengan el diseño de la app, aunque no tenga el prototipo soporte;
 * si podemos generar diseño para esos, con la misma consistencia».
 *
 * Cómo funciona, en una frase: el menú del sitio se ABRE (queda invisible: su
 * chrome está en la lista de ocultos, y sólo se exime mientras lo abrimos),
 * `native-menus.ts` lo LEE, esta capa lo DIBUJA con las clases del prototipo
 * (`kvl-obsidian-popover`, las filas del selector de velocidad) y, al elegir
 * una fila, la acción la ejecuta el nodo REAL del sitio — así no reimplementamos
 * ni la selección de fuente ni el cambio de audio, que viven en su reproductor.
 *
 * Los niveles con `search` (fuentes, episodios) traen su buscador: se filtra en
 * memoria sobre lo leído, porque el campo del sitio también filtra su propia
 * lista y no queremos dos estados peleándose.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronUp, Search } from '../../ui/icons';
import { t } from '../../shared/i18n';
import {
  activateNativeMenuOption, nativeMenuRoot, readNativeMenu,
  type NativeMenuKind, type NativeMenuLevel, type NativeMenuOption,
} from '../platform-adapters/native-menus';
import { MIRRORED_MENU_ATTR, MIRROR_OPEN_ATTR } from './cleanup-css';
import { platformMenu, platformMenuSelector } from './player-controls';
import type { MediaPlatform } from '../../shared/types';

export interface PlatformMenuPopoverProps {
  open: boolean;
  kind: NativeMenuKind;
  platform?: MediaPlatform;
  onClose: () => void;
  /** `below` cuelga del chip de la barra de arriba; `above` sube desde la fila. */
  placement?: 'below' | 'above';
}

/** Una fila, con la piel del selector de velocidad del prototipo. */
const ROW =
  'w-full min-h-8 px-2.5 py-1.5 rounded-xl flex items-center gap-2 text-left kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45';
const ICON_BTN =
  'grid size-6 shrink-0 place-items-center rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.08] kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45';
/** Cuántas veces se reintenta leer el menú recién abierto (se monta al pulsar). */
const READ_ATTEMPTS = 12;
const READ_DELAY_MS = 60;

export function PlatformMenuPopover({
  open, kind, platform, onClose, placement = 'above',
}: PlatformMenuPopoverProps) {
  const menu = platformMenu(platform, kind);
  const [level, setLevel] = useState<NativeMenuLevel | null>(null);
  /** Falso mientras la lista del sitio todavía no está completa. */
  const [ready, setReady] = useState(false);
  const [drilled, setDrilled] = useState(false);
  const [query, setQuery] = useState('');
  const timers = useRef<number[]>([]);
  const mounted = useRef(true);
  const boxRef = useRef<HTMLDivElement | null>(null);

  const clearTimers = useCallback(() => {
    timers.current.forEach((handle) => window.clearTimeout(handle));
    timers.current = [];
  }, []);

  /**
   * Marca el menú del sitio como NUESTRO mientras lo tenemos abierto: así el
   * detector de popups nativos de la app no retira nuestra chrome (y con ella,
   * este menú, que se cerraría solo).
   */
  const markMirror = useCallback(() => {
    nativeMenuRoot(kind)?.setAttribute(MIRRORED_MENU_ATTR, kind);
  }, [kind]);

  /**
   * Lee el nivel actual.
   *
   * Dos comportamientos a la vez, los dos medidos en mapple:
   *  - mientras el menú del sitio no está montado, se reintenta;
   *  - y aunque ya haya opciones, se vuelve a leer UNA vez más tarde: la lista
   *    de episodios monta su filas un turno después de abrirse (medido: la
   *    primera lectura devolvía sólo la pestaña de temporada), así que la
   *    segunda lectura puede traer más y sustituye a la primera.
   */
  /**
   * Lee la lista y la da por buena cuando NO CRECE entre dos lecturas.
   *
   * Medido en mapple: la lista de episodios monta sus filas después de abrirse
   * (la primera lectura traía 1 fila, la siguiente 10). Antes se pintaba la
   * primera y la segunda la sustituía — la lista «crecía» a la vista, que es el
   * funcionamiento raro que reportó el dueño. Ahora se enseña un estado de
   * carga y sólo se pinta cuando el tamaño se repite.
   */
  const sync = useCallback((attempt = 0, previous = -1, phase: 0 | 1 = 0) => {
    markMirror();
    const next = readNativeMenu(kind);
    const count = next?.options.length ?? 0;
    if (next && count > 0 && count === previous) {
      setLevel(next);
      setReady(true);
      return;
    }
    if (next && count > 0) {
      // Crece: se guarda ya (por si el usuario pulsa enseguida) y se confirma
      // con una lectura más.
      setLevel(next);
      timers.current.push(window.setTimeout(() => {
        if (mounted.current) sync(attempt + 1, count, phase);
      }, READ_DELAY_MS));
      return;
    }
    if (attempt < READ_ATTEMPTS) {
      timers.current.push(window.setTimeout(() => {
        if (mounted.current) sync(attempt + 1, previous, phase);
      }, READ_DELAY_MS));
      return;
    }
    if (phase === 0) {
      // Ni una opción: el estado del sitio puede estar al revés (su menú se cree
      // abierto y nuestro primer clic lo CERRÓ). Se vuelve a pulsar y se
      // reintenta una vez; medido: así se recupera.
      document.querySelector<HTMLElement>(platformMenuSelector(menu!))?.click();
      timers.current.push(window.setTimeout(() => {
        if (mounted.current) sync(0, -1, 1);
      }, READ_DELAY_MS));
      return;
    }
    setReady(true);
  }, [kind, markMirror, menu]);

  const closeSiteMenu = useCallback(() => {
    if (!menu) return;
    const root = nativeMenuRoot(kind);
    // Primero su PROPIO botón de cerrar: medido, «Close settings» («Close
    // episodes», «Close sources») desmonta el panel. Los ajustes y los episodios
    // no exponen `aria-expanded`, así que la palanca del disparador no bastaba y
    // el panel se quedaba montado — con su `role="dialog"` contando como popup
    // nativo y retirando nuestra chrome.
    const closer = root?.querySelector<HTMLElement>(
      'button[aria-label*="Close" i], button[aria-label*="Cerrar" i], .mapple-menu-close',
    );
    if (closer) closer.click();
    else {
      const trigger = document.querySelector<HTMLElement>(platformMenuSelector(menu));
      if (trigger && trigger.getAttribute('aria-expanded') === 'true') trigger.click();
    }
    nativeMenuRoot(kind)?.removeAttribute(MIRRORED_MENU_ATTR);
  }, [menu, kind]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimers();
    };
  }, [clearTimers]);

  useEffect(() => {
    if (!open || !menu) return;
    // Marca GLOBAL desde el primer momento: el panel del sitio monta un turno
    // después, y sin esto el detector de popups nativos nos retiraría la chrome
    // (y con ella este menú) antes de que llegara la marca de su nodo.
    document.documentElement.setAttribute(MIRROR_OPEN_ATTR, kind);
    setLevel(null);
    setReady(false);
    setDrilled(false);
    setQuery('');
    document.querySelector<HTMLElement>(platformMenuSelector(menu))?.click();
    sync();
    return () => {
      document.documentElement.removeAttribute(MIRROR_OPEN_ATTR);
      clearTimers();
      closeSiteMenu();
    };
  }, [open, menu, kind, sync, clearTimers, closeSiteMenu]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    /**
     * Cerrar al pulsar FUERA. Faltaba: sólo cerraban con Escape o con su propio
     * chip, así que para el usuario «no se cierran». La pulsación de fuera se
     * escucha en captura y se descarta la que cae dentro del popover (que ya se
     * queda con sus clics) — y también la que cae en el propio disparador, que
     * ya se encarga de alternar.
     */
    const onOutside = (event: Event) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (boxRef.current?.contains(target)) return;
      if ((target as HTMLElement).closest?.('[data-kvl-platform-menu-trigger]')) return;
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onOutside, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onOutside, true);
    };
  }, [open, onClose]);

  /** El sitio vuelve de un sub-panel con su propio botón «Volver». */
  const drillBack = useCallback(() => {
    const back = document.querySelector<HTMLElement>(
      '[data-player-settings="panel"] button[aria-label*="Back" i], [data-player-settings="panel"] button[aria-label*="Volver" i], [role="dialog"] button[aria-label*="Close" i]',
    );
    back?.click();
    setDrilled(false);
    clearTimers();
    sync();
  }, [sync, clearTimers]);

  const activate = useCallback((option: NativeMenuOption) => {
    if (option.kind === 'drill') {
      activateNativeMenuOption(kind, option.id);
      setDrilled(true);
      clearTimers();
      sync();
      return;
    }
    if (option.kind === 'link') {
      // El enlace del sitio navega en su SPA: se pulsa el suyo, no se navega a mano.
      activateNativeMenuOption(kind, option.id);
      onClose();
      return;
    }
    activateNativeMenuOption(kind, option.id);
    clearTimers();
    // Un `radio` refresca el estado (y suele cerrar el menú): se re-lee; si el
    // sitio lo desmontó, no queda nada que enseñar y el popover se cierra.
    timers.current.push(window.setTimeout(() => {
      if (!mounted.current) return;
      const next = readNativeMenu(kind);
      if (next && next.options.length > 0) setLevel(next);
      else onClose();
    }, READ_DELAY_MS * 2));
  }, [kind, onClose, sync, clearTimers]);

  /**
   * Las migas del sitio (Home › Series › Título) son su navegación, y su
   * último tramo es la página actual. Se añaden al menú de ACCIONES como filas
   * nuestras: enlaces con destino, sin repetir el título en el que ya estamos.
   */
  const crumbs = useMemo(() => {
    if (kind !== 'actions') return [] as NativeMenuOption[];
    const trail = readNativeMenu('breadcrumb')?.options ?? [];
    // El último tramo es la página en la que YA estamos: fuera. De lo que
    // queda, sólo los que llevan a algún sitio (en mapple «Home» es el único
    // enlace; «TV Shows» y el título son texto).
    return trail.slice(0, Math.max(0, trail.length - 1)).filter((option) => option.kind === 'link' && !!option.href);
  }, [kind]);

  const options = useMemo(() => {
    const all = level?.options ?? [];
    const needle = query.trim().toLowerCase();
    if (!needle) return all;
    return all.filter((option) =>
      `${option.label} ${option.value ?? ''} ${(option.badges ?? []).join(' ')}`.toLowerCase().includes(needle));
  }, [level, query]);

  const shown = useMemo(() => [...crumbs, ...options], [crumbs, options]);

  if (!open || !menu) return null;

  return (
    <div
      ref={boxRef}
      role="dialog"
      aria-label={t(menu.labelKey)}
      data-kvl-platform-menu={kind}
      onClick={(event) => event.stopPropagation()}
      className={`kvl-ui dark kvl-obsidian-popover absolute w-[min(23rem,calc(100vw-2rem))] rounded-2xl p-1.5 text-zinc-100 z-[40] ${
        placement === 'below' ? 'top-full right-0 mt-3 kvl-pop-down-end' : 'bottom-full right-0 mb-3 kvl-pop-up-end'
      }`}
    >
      <div className="flex items-center justify-between gap-2 px-2.5 pt-1.5 pb-2 border-b border-white/[0.07]">
        <span className="kvl-control-text flex min-w-0 items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          <span className="truncate">{level?.title || t(menu.labelKey)}</span>
        </span>
        {level?.search && (
          <span className="kvl-num shrink-0 text-[10.5px] text-zinc-500">{options.length}</span>
        )}
      </div>

      {level?.hint && (
        <p className="px-2.5 pt-1.5 text-[10.5px] leading-snug text-zinc-500">{level.hint}</p>
      )}

      {level?.search && (
        <div className="mx-1.5 mt-1.5 flex items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 py-1.5 text-zinc-400 focus-within:border-white/25">
          <Search size={13} />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={t('player.platformSearch')}
            data-kvl-platform-menu-search=""
            className="w-full min-w-0 bg-transparent text-[12px] text-white outline-none placeholder:text-zinc-500"
          />
        </div>
      )}

      {drilled && (
        <button type="button" onClick={drillBack} data-kvl-platform-menu-back=""
          className={`${ROW} mt-1 text-zinc-300 hover:bg-white/[0.06] hover:text-white`}>
          <ChevronLeft size={14} />
          <span className="text-[12px] font-medium">{t('player.platformBack')}</span>
        </button>
      )}

      <div className="pt-1 max-h-[min(60vh,26rem)] overflow-y-auto overscroll-contain [overflow-anchor:none]">
        {!ready ? (
          <p data-kvl-platform-menu-loading="" className="px-2.5 py-3 text-[11.5px] text-zinc-500">
            {t('player.platformLoading')}
          </p>
        ) : shown.length === 0 ? (
          <p className="px-2.5 py-3 text-[11.5px] text-zinc-500">{t('player.platformEmpty')}</p>
        ) : shown.map((option) => (
          <div key={option.id} className="flex items-center gap-0.5">
            <button
              type="button"
              role={option.kind === 'radio' ? 'radio' : undefined}
              aria-checked={option.kind === 'radio' ? Boolean(option.checked) : undefined}
              disabled={option.disabled}
              onClick={() => activate(option)}
              data-kvl-platform-menu-row={option.id}
              className={`${ROW} ${
                option.checked
                  ? 'bg-indigo-500/[0.18] text-white ring-1 ring-inset ring-indigo-400/35'
                  : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white'
              } ${option.disabled ? 'opacity-45 pointer-events-none' : ''}`}
            >
              <span className="w-3.5 h-3.5 shrink-0 flex items-center justify-center">
                {option.checked && <Check size={12} weight="bold" className="text-indigo-400" />}
              </span>
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{option.label}</span>
              {(option.badges ?? []).map((badge) => (
                <span key={badge}
                  className="shrink-0 rounded-full bg-white/[0.08] px-1.5 text-[10px] font-medium leading-5 text-zinc-300">
                  {badge}
                </span>
              ))}
              {option.value && <span className="kvl-num shrink-0 text-[11px] text-zinc-400">{option.value}</span>}
              {option.kind === 'drill' && <ChevronDown size={13} className="shrink-0 -rotate-90" />}
            </button>
            {option.move && (
              <span className="flex shrink-0 flex-col">
                <button type="button" aria-label={t('player.platformMoveUp', { name: option.label })}
                  data-kvl-platform-menu-move={`${option.id}:up`}
                  disabled={!option.move.upId}
                  onClick={() => { if (option.move?.upId) { activateNativeMenuOption(kind, option.move.upId); clearTimers(); sync(); } }}
                  className={`${ICON_BTN} ${option.move.upId ? '' : 'opacity-40 pointer-events-none'}`}>
                  <ChevronUp size={12} />
                </button>
                <button type="button" aria-label={t('player.platformMoveDown', { name: option.label })}
                  data-kvl-platform-menu-move={`${option.id}:down`}
                  disabled={!option.move.downId}
                  onClick={() => { if (option.move?.downId) { activateNativeMenuOption(kind, option.move.downId); clearTimers(); sync(); } }}
                  className={`${ICON_BTN} ${option.move.downId ? '' : 'opacity-40 pointer-events-none'}`}>
                  <ChevronDown size={12} />
                </button>
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
