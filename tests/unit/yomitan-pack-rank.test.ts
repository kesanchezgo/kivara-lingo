/**
 * Bloque 3 — Yomitan packs participate in contextual ranking instead of
 * short-circuiting it: the chain's context-ranked gloss wins when it
 * exists; the pack's own translation is the immediate fallback.
 */
import { describe, expect, it } from 'vitest';
import { pickPackAwareGloss } from '../../src/background/resolve-word';

describe('pickPackAwareGloss', () => {
  it('with a Yomitan pack and a ranked chain gloss, the chain wins', () => {
    const out = pickPackAwareGloss({
      localTranslation: 'correr',
      isYomitanPack: true,
      chainTranslation: 'dirigir',
    });
    expect(out).toBe('dirigir');
  });

  it('with a Yomitan pack and NO chain gloss, the pack is the fallback', () => {
    const out = pickPackAwareGloss({
      localTranslation: 'correr',
      isYomitanPack: true,
      chainTranslation: '',
    });
    expect(out).toBe('correr');
  });

  it('placeholder chain values never win', () => {
    expect(pickPackAwareGloss({ localTranslation: 'correr', isYomitanPack: true, chainTranslation: '—' })).toBe('correr');
    expect(pickPackAwareGloss({ localTranslation: 'correr', isYomitanPack: false, chainTranslation: '—' })).toBe('correr');
  });

  it('without a pack, the ranked chain still wins (existing contract)', () => {
    expect(pickPackAwareGloss({ localTranslation: 'correr', isYomitanPack: false, chainTranslation: 'dirigir' })).toBe('dirigir');
  });
});
