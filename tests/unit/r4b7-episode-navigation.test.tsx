/**
 * R4B.7b: chapter navigation uses a real document navigation, never a
 * guessed SPA route that changes the URL while Cadmium keeps the old stream.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { PlayerEpisodesPopover } from '../../src/content/ui/PlayerEpisodesPopover';

const CATALOG = {
  currentVideoId: '80077375',
  seasons: [{
    id: '1', number: 1, title: 'Temporada 1',
    episodes: [
      { id: '80077375', number: 1, title: 'Ep 1', current: true },
      { id: '80077376', number: 2, title: 'Ep 2', current: false },
      { id: '../evil', number: 3, title: 'Malicioso', current: false },
    ],
  }],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('R4B.7 Netflix episode navigation', () => {
  it('closes and navigates to https://www.netflix.com/watch/<id> without pushState', () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const pushState = vi.spyOn(window.history, 'pushState');
    const onClose = vi.fn();
    render(<PlayerEpisodesPopover catalog={CATALOG} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: /Ep 2/ }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('https://www.netflix.com/watch/80077376');
    expect(pushState).not.toHaveBeenCalled();
  });

  it('never navigates for a non-numeric id', () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const onClose = vi.fn();
    render(<PlayerEpisodesPopover catalog={CATALOG} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: /Malicioso/ }));
    expect(assign).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
