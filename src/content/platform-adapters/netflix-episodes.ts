/**
 * PR #172 — the episode catalog, read from the page's own Falcor graph.
 *
 * `window.netflix.falcorCache` lives in the MAIN world, so this runs there (the
 * interceptor calls it) and must be as forgiving as the page is undocumented:
 * atoms, refs, several generations of field names and a structure that changes
 * between builds. The rules are simple and absolute:
 *
 *   • never throw (a getter that throws is a normal case, not an exception);
 *   • never hang (a hard node budget and a depth cap, so a cyclic or gigantic
 *     graph cannot block the main thread);
 *   • never guess (a film, an unknown shape or an empty graph answers `null`).
 */

export interface NetflixEpisodeItem {
  id: string;
  number: number;
  title: string;
  durationSec?: number;
  /**
   * How far into this episode the profile got, 0–100 (the prototype's
   * `ep.progress`): the popover paints its bar and the «Reproduciendo» label
   * from it. Absent when the graph has no bookmark — the bar then does not
   * render at all, exactly like the mock's `(ep.progress ?? 0) > 0` gate.
   */
  progress?: number;
  synopsis?: string;
  current: boolean;
}

export interface NetflixSeasonItem {
  id: string;
  number: number;
  title: string;
  episodes: NetflixEpisodeItem[];
}

export interface NetflixEpisodesCatalog {
  currentVideoId?: string;
  seasons: NetflixSeasonItem[];
}

/** Hard caps: a graph walk on the page's main thread owes the user these. */
const MAX_NODES = 2_500;
const MAX_DEPTH = 8;

interface WalkState {
  budget: number;
}

/** Reads a property without letting a hostile getter escape. */
function safeRead(node: unknown, key: string): unknown {
  if (!node || typeof node !== 'object') return undefined;
  try {
    return (node as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

/**
 * Unwraps Falcor's wrappers: `{ $type: 'atom', value }` is a value, and
 * `{ $type: 'ref', value: ['videos', id, 'summary'] }` is a path into the cache.
 * Plain objects are returned as they are.
 */
function resolve(cache: unknown, node: unknown, state: WalkState, depth = 0): unknown {
  if (state.budget <= 0 || depth > MAX_DEPTH) return undefined;
  state.budget -= 1;
  if (!node || typeof node !== 'object') return node;
  const type = safeRead(node, '$type');
  if (type === 'atom') return safeRead(node, 'value');
  if (type === 'ref') {
    const path = safeRead(node, 'value');
    if (!Array.isArray(path)) return undefined;
    let cursor: unknown = cache;
    for (const segment of path) {
      cursor = safeRead(cursor, String(segment));
      if (cursor === undefined) return undefined;
    }
    return resolve(cache, cursor, state, depth + 1);
  }
  return node;
}

/** A maybe-wrapped `{ id, type: 'episode', seasonId, episodeNumber, title }`. */
interface EpisodeFacts {
  id: string;
  seasonId?: string;
  seriesId?: string;
  number: number;
  title: string;
  durationSec?: number;
  progress?: number;
  synopsis?: string;
}

function numberFrom(...values: unknown[]): number | undefined {
  for (const value of values) {
    const numeric = typeof value === 'string' ? Number(value) : value;
    if (typeof numeric === 'number' && Number.isFinite(numeric)) return numeric;
  }
  return undefined;
}

function stringFrom(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

/** `{ summary: { ... } }` (or the bare object) reduced to the facts we need. */
function readEpisodeFacts(cache: unknown, node: unknown, state: WalkState): EpisodeFacts | null {
  const unwrapped = resolve(cache, node, state);
  if (!unwrapped || typeof unwrapped !== 'object') return null;
  const summary = resolve(cache, safeRead(unwrapped, 'summary') ?? unwrapped, state);
  if (!summary || typeof summary !== 'object') return null;

  const id = stringFrom(safeRead(summary, 'id'), safeRead(summary, 'videoId'), safeRead(summary, 'episodeId'));
  if (!id) return null;
  const type = stringFrom(safeRead(summary, 'type'), safeRead(summary, 'videoType'));
  const episodeNumber = numberFrom(
    safeRead(summary, 'episodeNumber'),
    safeRead(summary, 'episodeSeq'),
    safeRead(summary, 'number'),
    safeRead(summary, 'seq'),
  );
  const seasonId = stringFrom(safeRead(summary, 'seasonId'), safeRead(summary, 'season'));
  // An episode is a node that HAS an episode number inside a season. A film
  // answers `type: 'movie'` and has neither, and guessing would show nonsense.
  if (type && type !== 'episode') return null;
  if (episodeNumber === undefined || seasonId === undefined) return null;

  const runtime = numberFrom(safeRead(summary, 'runtime'), safeRead(summary, 'duration'), safeRead(summary, 'durationSec'));
  return {
    id,
    seasonId,
    seriesId: stringFrom(safeRead(summary, 'seriesId'), safeRead(summary, 'series')),
    number: episodeNumber,
    title: stringFrom(safeRead(summary, 'title'), safeRead(summary, 'name')) ?? `E${episodeNumber}`,
    // Netflix stores the runtime in seconds; some builds in milliseconds.
    durationSec: runtime === undefined ? undefined : (runtime > 36_000 ? Math.round(runtime / 1_000) : Math.round(runtime)),
    synopsis: stringFrom(safeRead(summary, 'synopsis'), safeRead(summary, 'shortSynopsis')),
    progress: readProgress(summary, runtime === undefined ? undefined : (runtime > 36_000 ? Math.round(runtime / 1_000) : Math.round(runtime))),
  };
}

/**
 * The watched fraction of an episode, 0–100, from the graph's own bookmark.
 *
 * Netflix stores the position in the video's summary under a few names across
 * builds, in seconds AND in milliseconds (the same ambiguity `runtime` has), so
 * it is normalised against the runtime we already read. No bookmark, no
 * runtime, or a nonsensical pair → undefined, and the popover draws nothing.
 */
export function readProgress(summary: unknown, durationSec: number | undefined): number | undefined {
  if (!durationSec || durationSec <= 0) return undefined;
  /**
   * Measured on a live page (2026-12-13): the API metadata carries the watched
   * position per episode as a NESTED object in SECONDS —
   *
   *   show.seasons[0].episodes[1].bookmark = { offset: 3368 }   // a 56-min episode
   *   show.seasons[1].episodes[2].bookmark = {}                 // never watched
   *
   * `{}` is the "no bookmark" answer, so the bar does not render (the mock's
   * own `(ep.progress ?? 0) > 0`). The scalar names are kept as fallbacks for
   * other builds; only the nested `offset` is known to be SECONDS, so the
   * scalar path keeps the seconds-or-milliseconds guess.
   */
  const nested = safeRead(safeRead(summary, 'bookmark'), 'offset')
    ?? safeRead(safeRead(summary, 'bookmark'), 'position')
    ?? safeRead(safeRead(summary, 'bookmark'), 'seconds');
  const nestedSec = numberFrom(nested);
  const scalar = numberFrom(
    safeRead(summary, 'bookmarkPosition'),
    safeRead(summary, 'viewableBookmark'),
    safeRead(summary, 'currentBookmark'),
  );
  const positionSec = nestedSec !== undefined
    ? nestedSec
    : scalar === undefined
      ? undefined
      : scalar > durationSec * 36
        ? scalar / 1_000
        : scalar;
  if (positionSec === undefined || positionSec <= 0) return undefined;
  const pct = Math.round((positionSec / durationSec) * 100);
  if (!Number.isFinite(pct) || pct <= 0) return undefined;
  return Math.min(100, pct);
}

/** The season's own label, when the graph carries one. */
function readSeasonLabel(cache: unknown, node: unknown, state: WalkState): { title?: string; number?: number } {
  const unwrapped = resolve(cache, node, state);
  if (!unwrapped || typeof unwrapped !== 'object') return {};
  const summary = resolve(cache, safeRead(unwrapped, 'summary') ?? unwrapped, state);
  if (!summary || typeof summary !== 'object') return {};
  return {
    title: stringFrom(safeRead(summary, 'title'), safeRead(summary, 'name')),
    number: numberFrom(safeRead(summary, 'seq'), safeRead(summary, 'number'), safeRead(summary, 'seasonNumber')),
  };
}

/**
 * PR #173: a real `falcorCache` accumulates EVERY video the /browse rows ever
 * fetched — thousands of entries on a long session. The walk never touches
 * more than this many video keys, and each key costs budget even when the
 * node turns out to be a stranger's video, so the seasons walk keeps its share.
 */
const MAX_VIDEO_KEYS = 600;

/** Every node directly under `videos`, bounded by the walk budget and the cap. */
function videoNodes(cache: unknown, videos: unknown, state: WalkState): unknown[] {
  if (!videos || typeof videos !== 'object') return [];
  const out: unknown[] = [];
  let keys: string[] = [];
  try {
    keys = Object.keys(videos as Record<string, unknown>);
  } catch {
    return [];
  }
  for (const key of keys.slice(0, MAX_VIDEO_KEYS)) {
    if (state.budget <= 0) break;
    state.budget -= 1;
    const node = safeRead(videos, key);
    if (node !== undefined) out.push(node);
    void cache;
  }
  return out;
}

/* ── PR #176: the RELATIONAL graph ────────────────────────────────────────
 *
 * Real Netflix does not duplicate an episode's facts into its own summary:
 * `videos[epId].summary` carries `{ type: 'episode', id }`, the season list
 * hangs off `videos[showId].seasonList` ("0","1",… refs into `seasons`), and
 * each `seasons[sId].episodes` indexes its episodes "0","1",… as refs back
 * into `videos`. Titles, runtimes and synopses are node-level atoms. Every
 * read below stays inside the same budgets as the flat walk and never throws.
 */

/** A season lists at most this many episodes; a 200-episode season is real. */
const MAX_EPISODES_PER_SEASON = 200;

/** The id a Falcor ref points at (its LAST path segment). */
function refTargetId(node: unknown): string | null {
  if (!node || typeof node !== 'object') return null;
  if (safeRead(node, '$type') !== 'ref') return null;
  const path = safeRead(node, 'value');
  if (!Array.isArray(path) || path.length === 0) return null;
  return String(path[path.length - 1]);
}

/** The keys of an index node ("0","1",…), safely. */
function orderedKeys(node: unknown): string[] {
  if (!node || typeof node !== 'object') return [];
  try {
    return Object.keys(node as Record<string, unknown>);
  } catch {
    return [];
  }
}

function relationalSeason(cache: unknown, videos: unknown, seasonId: string, currentVideoId: string, state: WalkState): NetflixSeasonItem | null {
  const seasonNode = safeRead(safeRead(cache, 'seasons'), seasonId);
  if (!seasonNode) return null;
  const label = readSeasonLabel(cache, seasonNode, state);
  const episodesNode = safeRead(seasonNode, 'episodes');
  const items: NetflixEpisodeItem[] = [];
  const keys = orderedKeys(episodesNode).slice(0, MAX_EPISODES_PER_SEASON);
  for (let index = 0; index < keys.length; index += 1) {
    if (state.budget <= 0) break;
    const epId = refTargetId(safeRead(episodesNode, keys[index]));
    if (!epId) continue;
    const epNode = safeRead(videos, epId);
    if (!epNode) continue;
    state.budget -= 1;
    const epSummary = resolve(cache, safeRead(epNode, 'summary') ?? epNode, state);
    const title = stringFrom(
      resolve(cache, safeRead(epNode, 'title'), state),
      safeRead(epSummary, 'title'),
      safeRead(epSummary, 'name'),
    ) ?? `E${index + 1}`;
    const runtime = numberFrom(
      resolve(cache, safeRead(epNode, 'runtime'), state),
      safeRead(epSummary, 'runtime'),
      safeRead(epSummary, 'duration'),
    );
    const synopsis = stringFrom(
      safeRead(resolve(cache, safeRead(epNode, 'contextualSynopsis'), state), 'text'),
      safeRead(epSummary, 'synopsis'),
      safeRead(epSummary, 'shortSynopsis'),
    );
    const number = numberFrom(safeRead(epSummary, 'number'), safeRead(epSummary, 'episodeNumber')) ?? index + 1;
    const durationSec = runtime === undefined
      ? undefined
      : (runtime > 36_000 ? Math.round(runtime / 1_000) : Math.round(runtime));
    items.push({
      id: epId,
      number,
      title,
      durationSec,
      progress: readProgress(epSummary, durationSec) ?? readProgress(epNode, durationSec),
      synopsis,
      current: epId === currentVideoId,
    });
  }
  if (items.length === 0) return null;
  return {
    id: seasonId,
    number: label.number ?? (Number.isFinite(Number(seasonId)) ? Number(seasonId) : 1),
    title: label.title ?? '',
    episodes: items.sort((a, b) => a.number - b.number),
  };
}

/**
 * The catalog through the relational walk, or `null`. The season list comes
 * from the show's own `seasonList` when the episode names its `ancestor`;
 * without one, the season that references the current video is found and only
 * the seasons sharing its series/ancestor answer.
 */
function readRelationalCatalog(cache: unknown, videos: unknown, currentVideoId: string, state: WalkState): NetflixEpisodesCatalog | null {
  if (state.budget <= 0) return null;
  const own = safeRead(videos, currentVideoId);
  if (!own) return null;

  const seasonIds: string[] = [];
  const ancestorId = refTargetId(safeRead(own, 'ancestor'));
  if (ancestorId !== null) {
    const showNode = safeRead(videos, ancestorId);
    const seasonList = resolve(cache, safeRead(showNode, 'seasonList'), state);
    for (const key of orderedKeys(seasonList)) {
      if (state.budget <= 0) break;
      const id = refTargetId(safeRead(seasonList, key));
      if (id) seasonIds.push(id);
    }
  } else {
    // No ancestor on the episode: find the season whose episode list
    // references THIS video, then keep only the seasons sharing its series
    // link (or that one season when no link exists).
    const seasonsNode = safeRead(cache, 'seasons');
    let groupKey: string | null = null;
    for (const seasonId of orderedKeys(seasonsNode)) {
      if (state.budget <= 0) break;
      state.budget -= 1;
      const seasonNode = safeRead(seasonsNode, seasonId);
      const episodesNode = safeRead(seasonNode, 'episodes');
      const referencesCurrent = orderedKeys(episodesNode)
        .some((key) => refTargetId(safeRead(episodesNode, key)) === currentVideoId);
      if (!referencesCurrent) continue;
      const seasonSummary = resolve(cache, safeRead(seasonNode, 'summary') ?? seasonNode, state);
      groupKey = stringFrom(safeRead(seasonSummary, 'seriesId'), safeRead(seasonSummary, 'ancestor'))
        ?? refTargetId(safeRead(seasonNode, 'ancestor'))
        ?? seasonId;
      seasonIds.push(seasonId);
    }
    if (seasonIds.length > 0) {
      for (const seasonId of orderedKeys(seasonsNode)) {
        if (seasonIds.includes(seasonId)) continue;
        const seasonNode = safeRead(seasonsNode, seasonId);
        const seasonSummary = resolve(cache, safeRead(seasonNode, 'summary') ?? seasonNode, state);
        const key = stringFrom(safeRead(seasonSummary, 'seriesId'), safeRead(seasonSummary, 'ancestor'))
          ?? refTargetId(safeRead(seasonNode, 'ancestor'))
          ?? seasonId;
        if (key === groupKey) seasonIds.push(seasonId);
      }
    }
  }

  const seasons: NetflixSeasonItem[] = [];
  for (const seasonId of seasonIds) {
    if (state.budget <= 0) break;
    const season = relationalSeason(cache, videos, seasonId, currentVideoId, state);
    if (season) seasons.push(season);
  }
  if (seasons.length === 0) return null;
  seasons.sort((a, b) => a.number - b.number);
  return { currentVideoId, seasons };
}

/* ── PR #179: the PLAYER-API source ───────────────────────────────────────
 *
 * Current Netflix builds stopped filling `falcorCache.videos`/`seasons` (a real
 * cache now carries only the profile/session branches), so the Falcor walk
 * below answers `null` on the page the owner is watching. The catalog did NOT
 * disappear — it moved to the player API the MAIN world already talks to:
 * `playerApp.getAPI().getVideoMetadataByVideoId(currentId)` answers a
 * materialised object whose `_video._video` is the SHOW
 * (`{ id, type: 'show', currentEpisode, seasons }`) and where each season is
 * `{ id, seq, title, year, episodes: [{ id, episodeId, title, seq, runtime,
 * synopsis }] }`. Some builds wrap it as `_seasons: [{ _season, _episodes }]`.
 * Both are read here, bounded, and anything unrecognised answers `null` so the
 * legacy walk can still try.
 */

/** A season lists at most this many episodes through the API source too. */
const MAX_API_EPISODES_PER_SEASON = 300;
/** A show lists at most this many seasons; every Netflix series is far below. */
const MAX_API_SEASONS = 60;

/** `netflix.appContext.state.playerApp.getAPI()`, or `null`. */
function playerApiRoot(win: unknown): Record<string, unknown> | null {
  const playerApp = safeRead(safeRead(safeRead(safeRead(win, 'netflix'), 'appContext'), 'state'), 'playerApp');
  const getAPI = safeRead(playerApp, 'getAPI');
  if (typeof getAPI !== 'function') return null;
  try {
    const api = (getAPI as () => unknown).call(playerApp);
    return api && typeof api === 'object' ? (api as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * One season from the API source: `infoNode` carries `{ id, seq, title }` (or
 * `{ _season: {...} }`) and `episodesNode` the episode list (each entry a bare
 * episode, or `{ _video: {...} }`). Answers `null` when the season has no
 * usable episode.
 */
function apiSeason(
  cache: unknown,
  infoNode: unknown,
  episodesNode: unknown,
  currentEpisodeId: string,
  fallbackNumber: number,
  state: WalkState,
): NetflixSeasonItem | null {
  const info = resolve(cache, safeRead(infoNode, '_season') ?? infoNode, state);
  const list = Array.isArray(episodesNode) ? episodesNode : [];
  const items: NetflixEpisodeItem[] = [];
  for (const raw of list.slice(0, MAX_API_EPISODES_PER_SEASON)) {
    if (state.budget <= 0) break;
    state.budget -= 1;
    const episode = resolve(cache, safeRead(raw, '_video') ?? raw, state);
    if (!episode || typeof episode !== 'object') continue;
    const id = stringFrom(safeRead(episode, 'id'), safeRead(episode, 'episodeId'));
    if (!id) continue;
    const runtime = numberFrom(safeRead(episode, 'runtime'), safeRead(episode, 'duration'), safeRead(episode, 'durationSec'));
    items.push({
      id,
      number: numberFrom(safeRead(episode, 'seq'), safeRead(episode, 'episodeNumber'), safeRead(episode, 'number')) ?? items.length + 1,
      title: stringFrom(safeRead(episode, 'title'), safeRead(episode, 'name')) ?? `E${items.length + 1}`,
      // Netflix stores the runtime in seconds; some builds in milliseconds.
      durationSec: runtime === undefined ? undefined : (runtime > 36_000 ? Math.round(runtime / 1_000) : Math.round(runtime)),
      // The API metadata keeps the watched position ON the episode node
      // (`bookmark: { offset }`), which is where the popover's bar comes from.
      progress: readProgress(
        episode,
        runtime === undefined ? undefined : (runtime > 36_000 ? Math.round(runtime / 1_000) : Math.round(runtime)),
      ),
      synopsis: stringFrom(safeRead(episode, 'synopsis'), safeRead(episode, 'shortSynopsis')),
      current: id === currentEpisodeId,
    });
  }
  if (items.length === 0) return null;
  const id = stringFrom(safeRead(info, 'id'), safeRead(info, 'seasonId'));
  const number = numberFrom(safeRead(info, 'seq'), safeRead(info, 'seasonNumber'), safeRead(info, 'number')) ?? fallbackNumber;
  return {
    id: id ?? String(fallbackNumber),
    number,
    // The UI localises "Temporada {n}" itself (the prototype's season pills
    // never print the graph's own label); the header carries the series name.
    title: '',
    episodes: items.sort((a, b) => a.number - b.number),
  };
}

/** The catalog through the player API, or `null` when it is not there. */
function readApiCatalog(win: unknown, currentVideoId: string | undefined, state: WalkState): NetflixEpisodesCatalog | null {
  if (!currentVideoId || state.budget <= 0) return null;
  const api = playerApiRoot(win);
  if (!api) return null;
  const getMeta = safeRead(api, 'getVideoMetadataByVideoId');
  if (typeof getMeta !== 'function') return null;
  let metadata: unknown;
  try {
    metadata = (getMeta as (id: string) => unknown).call(api, currentVideoId);
  } catch {
    return null;
  }
  if (!metadata || typeof metadata !== 'object') return null;

  // The SHOW node: `_video._video` when the player wraps it (`md._video._video`),
  // else whatever `_video` is. A film carries no seasons and answers `null`.
  const wrapper = safeRead(metadata, '_video');
  const show = resolve(metadata, safeRead(wrapper, '_video') ?? wrapper ?? metadata, state);
  if (!show || typeof show !== 'object') return null;
  const currentEpisodeId = stringFrom(safeRead(show, 'currentEpisode'), currentVideoId) ?? currentVideoId;

  // Preferred shape: the show's own `seasons` array. Fallback: `md._seasons`.
  const direct = resolve(metadata, safeRead(show, 'seasons'), state);
  const wrapped = safeRead(metadata, '_seasons');
  const rawSeasons = (Array.isArray(direct) ? direct : Array.isArray(wrapped) ? wrapped : []).slice(0, MAX_API_SEASONS);

  const seasons: NetflixSeasonItem[] = [];
  for (let index = 0; index < rawSeasons.length; index += 1) {
    if (state.budget <= 0) break;
    const raw = rawSeasons[index];
    const infoNode = safeRead(raw, '_season') ?? raw;
    const episodesNode = safeRead(raw, '_episodes') ?? safeRead(resolve(metadata, raw, state), 'episodes');
    const season = apiSeason(metadata, infoNode, episodesNode, currentEpisodeId, index + 1, state);
    if (season) seasons.push(season);
  }
  if (seasons.length === 0) return null;
  seasons.sort((a, b) => a.number - b.number);
  return { currentVideoId, seasons };
}

/**
 * The catalog of the series the CURRENT video belongs to, or `null`.
 *
 * The graph lists episodes as siblings under `videos`; the series link is what
 * separates them, and the season labels come from `seasons` when they exist.
 */
export function extractNetflixEpisodesCatalog(
  win: unknown,
  currentVideoId?: string,
): NetflixEpisodesCatalog | null {
  try {
    const state: WalkState = { budget: MAX_NODES };
    // PR #179: the player API first (the shape current builds carry); the
    // legacy Falcor walk below is the fallback for older ones.
    const viaApi = readApiCatalog(win, currentVideoId, state);
    if (viaApi) return viaApi;

    const cache = safeRead(safeRead(win, 'netflix'), 'falcorCache');
    if (!cache || typeof cache !== 'object') return null;

    const videos = safeRead(cache, 'videos');
    // PR #173: the current video's OWN node decides film-or-episode in ONE
    // read. A real cache lists thousands of videos; walking them all to learn
    // that this one is a film was time paid on the video's first frame.
    // PR #176: the REAL Netflix graph keeps a relational episode's facts in
    // the SEASON's episode list — `summary` carries only `{ type, id }`. A
    // bare episode must fall through to the relational walk below, not abort.
    if (currentVideoId !== undefined) {
      const own = safeRead(videos, currentVideoId);
      if (own !== undefined) {
        const ownSummary = resolve(cache, safeRead(own, 'summary') ?? own, state);
        const ownType = stringFrom(safeRead(ownSummary, 'type'), safeRead(ownSummary, 'videoType'));
        if (ownType === 'movie' || ownType === 'supplemental') return null;
      }
    }
    const facts: EpisodeFacts[] = [];
    for (const node of videoNodes(cache, videos, state)) {
      if (state.budget <= 0) break;
      const episode = readEpisodeFacts(cache, node, state);
      if (episode) facts.push(episode);
    }
    const current = currentVideoId ? facts.find((episode) => episode.id === currentVideoId) : undefined;
    if (currentVideoId !== undefined && safeRead(videos, currentVideoId) !== undefined && !current) {
      // PR #176: a RELATIONAL episode — its facts live in the season's episode
      // list, not in its own summary. The relational walk answers, or null.
      return readRelationalCatalog(cache, videos, currentVideoId, state);
    }
    if (facts.length === 0) {
      return currentVideoId !== undefined
        ? readRelationalCatalog(cache, videos, currentVideoId, state)
        : null;
    }
    let seriesId = current?.seriesId;
    if (!seriesId) {
      const counts = new Map<string, number>();
      for (const episode of facts) {
        if (!episode.seriesId) continue;
        counts.set(episode.seriesId, (counts.get(episode.seriesId) ?? 0) + 1);
      }
      seriesId = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    }
    const selected = seriesId
      ? facts.filter((episode) => episode.seriesId === seriesId)
      : current
        ? [current]
        : facts;
    if (selected.length === 0) return null;
    // A single episode with no season data is not a catalog: it is a film-like
    // page, and offering "Episodes" there would be a lie.
    if (selected.length === 1 && selected[0].seasonId === undefined) return null;

    const seasonsNode = safeRead(cache, 'seasons');
    const bySeason = new Map<string, NetflixEpisodeItem[]>();
    for (const episode of selected) {
      const seasonKey = episode.seasonId ?? '1';
      const list = bySeason.get(seasonKey) ?? [];
      list.push({
        id: episode.id,
        number: episode.number,
        title: episode.title,
        durationSec: episode.durationSec,
        synopsis: episode.synopsis,
        current: episode.id === currentVideoId,
      });
      bySeason.set(seasonKey, list);
    }

    const seasons: NetflixSeasonItem[] = [];
    for (const [seasonKey, episodes] of bySeason) {
      const label = seasonsNode ? readSeasonLabel(cache, safeRead(seasonsNode, seasonKey), state) : {};
      const fallbackNumber = episodes.reduce((min, episode) => Math.min(min, episode.number), Number.POSITIVE_INFINITY);
      const number = label.number ?? (Number.isFinite(Number(seasonKey)) ? Number(seasonKey) : fallbackNumber);
      seasons.push({
        id: seasonKey,
        number: Number.isFinite(number) ? number : seasons.length + 1,
        // No label in the graph: the UI localises "Temporada {n}" itself.
        title: label.title ?? '',
        episodes: episodes.sort((a, b) => a.number - b.number),
      });
    }
    if (seasons.length === 0) return null;
    seasons.sort((a, b) => a.number - b.number);
    return currentVideoId ? { currentVideoId, seasons } : { seasons };
  } catch {
    // A hostile graph is not an error worth printing: the caller falls back to
    // the site's own menu, which is exactly what the user would have used.
    return null;
  }
}

/** The site's own route for an episode id, or null when the id is not numeric.
 *  Lives here, beside the catalogue it belongs to: the episodes menu imports it
 *  too, and a static import of the MENU would pull it (and its whole chunk)
 *  back into the bar. */
export function episodeWatchUrl(id: string): string | null {
  return /^\d+$/.test(id) ? `https://www.netflix.com/watch/${id}` : null;
}
