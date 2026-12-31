/**
 * R4B.7h: the persisted `subtitlesVisible` flag is the single source of truth
 * for the "Off" checkmark in Audio & Subtitles, including after a cold load
 * where Netflix restores a real `current` track.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { useKivaraStore } from '../../src/shared/use-kivara-store';

const listAudioTracks = vi.fn(async () => ({ tracks: [], current: null }));
const listSubtitleTracks = vi.fn(async () => ({
  tracks: [{ trackId: 'T:en', bcp47: 'en', displayName: 'English', rawTrackType: 'SUBTITLES' }],
  current: { trackId: 'T:en', bcp47: 'en', displayName: 'English' },
}));
const selectSubtitleTrackByIdThroughMainWorld = vi.fn(async (_id?: string | null) => ({ applied: true }));

vi.mock('../../src/content/platform-adapters/netflix-main-bridge', () => ({
  listAudioTracks: () => listAudioTracks(),
  listSubtitleTracks: () => listSubtitleTracks(),
  selectSubtitleTrackByIdThroughMainWorld: (id: string | null) => selectSubtitleTrackByIdThroughMainWorld(id),
}));

import { PlayerTrackPopover } from '../../src/content/ui/PlayerTrackPopover';
import { t } from '../../src/shared/i18n';

beforeEach(() => {
  useKivaraStore.setState({ subtitlesVisible: false, enabled: true });
  listSubtitleTracks.mockResolvedValue({
    tracks: [{ trackId: 'T:en', bcp47: 'en', displayName: 'English', rawTrackType: 'SUBTITLES' }],
    current: { trackId: 'T:en', bcp47: 'en', displayName: 'English' },
  });
});
afterEach(() => { vi.clearAllMocks(); });

describe('R4B.7h Off checkmark source of truth', () => {
  it('marks Off after F5 even though Netflix reports a real current track', async () => {
    render(<PlayerTrackPopover onClose={() => {}} />);
    await waitFor(() => expect(screen.getByRole('radio', { name: t('player.subtitlesOff') }).getAttribute('aria-checked')).toBe('true'));
    expect(screen.getByRole('radio', { name: /English/ }).getAttribute('aria-checked')).toBe('false');
  });

  it('choosing a real track clears Off in the persisted store', async () => {
    render(<PlayerTrackPopover onClose={() => {}} />);
    await waitFor(() => expect(screen.getByRole('radio', { name: /English/ })).toBeTruthy());
    screen.getByRole('radio', { name: /English/ }).click();
    expect(useKivaraStore.getState().subtitlesVisible).toBe(true);
    expect(selectSubtitleTrackByIdThroughMainWorld).toHaveBeenCalledWith('T:en');
  });

  it('choosing Off writes false to the persisted store', async () => {
    useKivaraStore.setState({ subtitlesVisible: true });
    render(<PlayerTrackPopover onClose={() => {}} />);
    await waitFor(() => expect(screen.getByRole('radio', { name: t('player.subtitlesOff') })).toBeTruthy());
    screen.getByRole('radio', { name: t('player.subtitlesOff') }).click();
    expect(useKivaraStore.getState().subtitlesVisible).toBe(false);
    expect(selectSubtitleTrackByIdThroughMainWorld).toHaveBeenCalledWith(null);
  });
});
