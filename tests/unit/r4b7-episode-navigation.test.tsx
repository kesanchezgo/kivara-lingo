/**
 * R4B.7: chapter navigation goes through the SPA bridge first and keeps
 * window.location.assign only as a last-resort fallback.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { PlayerEpisodesPopover } from '../../src/content/ui/PlayerEpisodesPopover';

const navigate = vi.fn(async (_id?: string) => {});
vi.mock('../../src/content/platform-adapters/netflix-main-bridge', () => ({
  navigateEpisodeThroughMainWorld: (id: string) => navigate(id),
}));

const CATALOG = {
  currentVideoId: '80077375',
  seasons: [{
    id: '1', number: 1, title: 'Temporada 1',
    episodes: [
      { id: '80077375', number: 1, title: 'Ep 1', current: true },
      { id: '80077376', number: 2, title: 'Ep 2', current: false },
    ],
  }],
};

beforeEach(() => {
  navigate.mockReset();
  navigate.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('R4B.7 Netflix episode navigation', () => {
  it('uses the SPA bridge and does not reload the document when it succeeds', () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    render(<PlayerEpisodesPopover catalog={CATALOG} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /Ep 2/ }));
    expect(navigate).toHaveBeenCalledWith('80077376');
    expect(assign).not.toHaveBeenCalled();
  });

  it('falls back to location.assign only when the SPA bridge rejects', async () => {
    navigate.mockRejectedValueOnce(new Error('no SPA route'));
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    render(<PlayerEpisodesPopover catalog={CATALOG} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /Ep 2/ }));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('https://www.netflix.com/watch/80077376'));
  });
});
