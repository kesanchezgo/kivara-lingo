/**
 * The word card's four close triggers, pinned to the prototype's behaviour
 * (`.mock/src/app/components/player/SubtitleOverlay.tsx`), measured on the
 * mock's own page with real mouse/focus events:
 *
 *   • the pointer leaves the word (or the card) → a PLAIN 80 ms timer closes
 *     it; re-entering the word or the card before it fires cancels it;
 *   • the keyboard focus leaves the word → the same 80 ms;
 *   • the focus moves INTO the card → the card stays open;
 *   • the pointer crossing the word↔card bridge → the card stays open.
 *
 * The owner's bug was the first one: the close was gated on the pointer's
 * cached position against a widened union of the card and the word boxes. A
 * hand that left the word and stopped 8 px away never produced a second
 * `mouseleave`, so nothing ever retried the close — and the blur path went
 * through the same veto, so removing the focus left the card on screen.
 * These tests fail on that implementation and pass on the plain timer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { SubtitleOverlay } from '../../src/content/ui/SubtitleOverlay';
import { t } from '../../src/shared/i18n';
import type { StudyBinding } from '../../src/content/ui/study';

const CUE = { id: 'c1', text: 'the quick fox jumps', start: 0, end: 3000, language: 'en' };

const study: StudyBinding = {
  statusOf: () => 'new',
  detailOf: () => ({ status: 'new' }) as never,
  setStatus: () => {},
  inAnki: () => false,
  userStatusOf: () => undefined,
};

/** The prototype's leave delay. Kept as a literal here on purpose: the tests
 *  assert the 79/81 ms boundary, so a drifting constant turns them red. */
const LEAVE_MS = 80;

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

function renderOverlay() {
  const onTokenHoverChange = vi.fn();
  render(
    <div data-popover-boundary>
      <SubtitleOverlay
        subtitleStyles={{ keepNativeLineBreaks: false } as never}
        cue={CUE}
        altCue={null}
        mode="learning"
        saveRequestKey={null}
        onSaveCard={vi.fn(async () => ({ ok: true }))}
        onTokenHoverChange={onTokenHoverChange}
        initialSavedWords={new Set()}
        playing={false}
        study={study}
      />
    </div>,
  );
  return { onTokenHoverChange };
}

const tokenEl = () => document.querySelector<HTMLElement>('[data-tok-idx="0"]')!;
const cardEl = () => document.querySelector<HTMLElement>('[role="dialog"]');
const saveButton = () => within(cardEl()!).getByRole('button', { name: t('wp.save') });

describe('word card close triggers match the prototype', () => {
  it('opens on hover, then closes only after the 80 ms leave delay', () => {
    vi.useFakeTimers();
    const { onTokenHoverChange } = renderOverlay();
    fireEvent.mouseEnter(tokenEl());
    expect(cardEl(), 'hovering the word opens the card').not.toBeNull();

    fireEvent.mouseLeave(tokenEl());
    act(() => { vi.advanceTimersByTime(LEAVE_MS - 1); });
    expect(cardEl(), 'still open one ms before the delay').not.toBeNull();

    act(() => { vi.advanceTimersByTime(2); });
    expect(cardEl(), 'closed once the 80 ms pass').toBeNull();
    expect(onTokenHoverChange).toHaveBeenLastCalledWith(false);
  });

  it('a re-enter inside the delay cancels the close (cursor jitter)', () => {
    vi.useFakeTimers();
    renderOverlay();
    fireEvent.mouseEnter(tokenEl());
    fireEvent.mouseLeave(tokenEl());
    act(() => { vi.advanceTimersByTime(50); });
    fireEvent.mouseEnter(tokenEl());
    act(() => { vi.advanceTimersByTime(400); });
    expect(cardEl(), 'the re-enter cancelled the pending close').not.toBeNull();
  });

  it('the card itself is part of the hover zone (the word↔card bridge)', () => {
    vi.useFakeTimers();
    renderOverlay();
    fireEvent.mouseEnter(tokenEl());
    // A hand leaving the word towards the card: the token's leave arms the
    // timer, entering the card (or its invisible bridge strip) cancels it.
    fireEvent.mouseLeave(tokenEl());
    act(() => { vi.advanceTimersByTime(50); });
    fireEvent.mouseEnter(cardEl()!);
    act(() => { vi.advanceTimersByTime(400); });
    expect(cardEl(), 'crossing the bridge must not drop the card').not.toBeNull();
  });

  it('stays open while the pointer travels inside the card', () => {
    vi.useFakeTimers();
    renderOverlay();
    fireEvent.mouseEnter(tokenEl());
    fireEvent.mouseEnter(cardEl()!);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(cardEl(), 'interacting inside the card keeps it open').not.toBeNull();
  });

  it('does NOT close when a blur lands INSIDE the card', () => {
    vi.useFakeTimers();
    renderOverlay();
    const token = tokenEl();
    fireEvent.mouseEnter(token);
    fireEvent.focus(token);
    act(() => {
      fireEvent.blur(token, { relatedTarget: saveButton() });
    });
    act(() => { vi.advanceTimersByTime(400); });
    expect(cardEl(), 'tabbing from the word into the card keeps the card').not.toBeNull();
  });

  it('closes 80 ms after the keyboard focus leaves the word', () => {
    vi.useFakeTimers();
    const { onTokenHoverChange } = renderOverlay();
    const token = tokenEl();
    fireEvent.focus(token);
    expect(cardEl(), 'focus opens the card').not.toBeNull();

    const outside = document.createElement('button');
    document.body.appendChild(outside);
    act(() => {
      fireEvent.blur(token, { relatedTarget: outside });
    });
    act(() => { vi.advanceTimersByTime(LEAVE_MS - 1); });
    expect(cardEl(), 'still open one ms before the delay').not.toBeNull();
    act(() => { vi.advanceTimersByTime(2); });
    expect(cardEl(), 'the lost focus closes the card').toBeNull();
    expect(onTokenHoverChange).toHaveBeenLastCalledWith(false);
  });

  it('keeps a focus-opened card while the pointer leaves but the focus is in the card', () => {
    vi.useFakeTimers();
    renderOverlay();
    const token = tokenEl();
    fireEvent.focus(token);
    saveButton().focus();
    // The pointer wanders off; the keyboard is still inside the card.
    fireEvent.mouseLeave(token);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(cardEl(), 'a focus-opened card is kept by the focus, not the pointer').not.toBeNull();
  });

  it('closes when the blur carries no relatedTarget (focus sent to <body>)', () => {
    vi.useFakeTimers();
    renderOverlay();
    const token = tokenEl();
    token.focus();
    fireEvent.focus(token);
    expect(cardEl(), 'focus opens the card').not.toBeNull();
    // A blur with no relatedTarget: the removed `?? activeElement` fallback
    // found the word still active and answered "still inside" — the card was
    // kept by a blur that had left the session for good.
    act(() => {
      fireEvent.blur(token);
    });
    act(() => { vi.advanceTimersByTime(400); });
    expect(cardEl(), 'a relatedTarget-less blur closes the card').toBeNull();
  });

  // ── The owner's bug, as a regression test ────────────────────────────────
  it('closes after leaving the word even with a stale pointer reading inside the box', () => {
    vi.useFakeTimers();
    const { onTokenHoverChange } = renderOverlay();
    fireEvent.mouseEnter(tokenEl());
    fireEvent.mouseLeave(tokenEl());
    // The removed implementation cached the last mousemove and vetoed the close
    // while it fell inside the (widened) union of the card and the word boxes.
    // With real rects that is the 8 px ring around the word a hand stops in —
    // and no further `mouseleave` ever retries, so the card froze open.
    act(() => {
      fireEvent.mouseMove(window, { clientX: 0, clientY: 0 });
    });
    act(() => { vi.advanceTimersByTime(400); });
    expect(cardEl(), 'the close must not be vetoed by the pointer').toBeNull();
    expect(onTokenHoverChange).toHaveBeenLastCalledWith(false);
  });

  it('closes when the focus is lost even with the pointer resting next to the word', () => {
    vi.useFakeTimers();
    renderOverlay();
    const token = tokenEl();
    fireEvent.focus(token);
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    act(() => {
      fireEvent.mouseMove(window, { clientX: 0, clientY: 0 });
      fireEvent.blur(token, { relatedTarget: outside });
    });
    act(() => { vi.advanceTimersByTime(400); });
    expect(cardEl(), 'blur closes regardless of where the pointer rests').toBeNull();
  });
});
