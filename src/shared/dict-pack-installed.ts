/**
 * Shared installed-pack matching for the curated dictionary catalogue.
 *
 * Onboarding and Settings must agree on whether a recommended ZIP is already
 * installed: matching only on the translated catalogue title failed when the
 * installed pack kept the ZIP basename (`kty-en-es`) or a slightly different
 * title from index.json.
 */
import type { DictPackRow } from './dict-types';

export interface RecommendedPackLike {
  title: string;
  url: string;
}

export type InstalledPackLike = Pick<DictPackRow, 'title'> & Partial<Pick<DictPackRow, 'id'>>;

function norm(value: string): string {
  return value.trim().toLowerCase();
}

/** `https://…/kty-en-es.zip?x=1` → `kty-en-es`. */
export function recommendedPackBasename(url: string): string {
  const withoutQuery = url.split(/[?#]/, 1)[0] ?? url;
  const last = withoutQuery.split('/').pop() ?? '';
  return norm(last.replace(/\.zip$/i, ''));
}

/**
 * Exact normalized match by recommended title OR ZIP basename, against the
 * installed pack's title or id. No substring matching: an imported list named
 * "EN" must never mark the whole catalogue as installed.
 */
export function isRecommendedPackInstalled(
  pack: RecommendedPackLike,
  installedPacks: readonly InstalledPackLike[],
): boolean {
  const title = norm(pack.title);
  const basename = recommendedPackBasename(pack.url);
  if (!title && !basename) return false;
  return installedPacks.some((installed) => {
    const installedTitle = norm(installed.title ?? '');
    const installedId = norm(installed.id ?? '');
    const keys = [installedTitle, installedId].filter(Boolean);
    return keys.some((key) => key === title || (basename !== '' && key === basename));
  });
}
