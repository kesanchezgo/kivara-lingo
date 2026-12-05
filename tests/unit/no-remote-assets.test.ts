/**
 * No UI surface may fetch a third-party image.
 *
 * The card preview used to point its scene image at
 * `https://images.unsplash.com/photo-…`: `SidePanel` mounts every tab (hidden),
 * so merely opening the panel — on YouTube, Netflix, anywhere — fired an
 * external request and the image stayed blank offline. The bundled
 * `player-scene-cinema.png` replaces it.
 *
 * `src/shared/provider-hosts.ts` is the ONE place that legitimately names the
 * host: it is the `host_permissions`/origin allow-list for the optional VIP
 * image sources, not a fetch. Everything else must stay clean.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.join(process.cwd(), 'src');
/** Origin allow-list for the optional VIP sources — not a request. */
const ALLOWED = new Set(['shared/provider-hosts.ts']);

function sourceFiles(dir = SRC, rel = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const full = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...sourceFiles(abs, full));
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('bundled UI assets', () => {
  it('never reaches for images.unsplash.com', () => {
    const offenders = sourceFiles()
      .filter((rel) => !ALLOWED.has(rel))
      .filter((rel) => readFileSync(path.join(SRC, rel), 'utf8').includes('images.unsplash.com'));
    expect(offenders).toEqual([]);
  });

  it('draws the card scene from the bundled asset, not a URL', () => {
    const preview = readFileSync(
      path.join(SRC, 'app/components/tabs/CardPreview.tsx'),
      'utf8',
    );
    expect(preview).toContain("from '../../../assets/player-scene-cinema.png'");
    expect(preview).not.toMatch(/src=\{?"https?:/);
  });
});
