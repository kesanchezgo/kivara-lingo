/**
 * Dynamic toast placement, ported from the mock:
 *
 *  1. `StageToaster` writes `--kvl-toast-x` / `--kvl-toast-top` from the
 *     video element's LIVE box (not the viewport), and follows a resize.
 *  2. An open docked column that floats OVER the video shortens the visible
 *     stage; a `ResizeObserver` on the video triggers the same recompute.
 *  3. Native fullscreen parks the toast 18 px from the picture's top.
 *  4. The saved-card toast carries the `.kvl-toast-bar` countdown with the
 *     same duration as its auto-dismiss, inside a `group/toast` +
 *     `overflow-hidden` surface, and keeps Undo/close.
 *
 * The DOM environment is happy-dom (the repo's vitest environment); sonner is
 * rendered for real so the assertions run against the markup the product
 * paints, not a mock of it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, act, cleanup, screen, within } from '@testing-library/react';
import { toast } from 'sonner';
import { StageToaster } from '../../src/content/ui/App';
import { showSavedToast } from '../../src/content/ui/CardToasts';
import { t } from '../../src/shared/i18n';

function setViewportWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
}

function stageRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

function fakeVideo(getRect: () => DOMRect): HTMLVideoElement {
  const video = document.createElement('video');
  video.getBoundingClientRect = () => getRect();
  return video;
}

type ObserverCallback = (entries: ResizeObserverEntry[], observer: ResizeObserver) => void;

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];

  readonly observe = vi.fn();

  readonly unobserve = vi.fn();

  readonly disconnect = vi.fn();

  constructor(readonly callback: ObserverCallback) {
    MockResizeObserver.instances.push(this);
  }

  trigger(): void {
    this.callback([], this as unknown as ResizeObserver);
  }
}

/** The `<ol data-sonner-toaster>` sonner paints once at least one toast exists. */
async function toasterElement(): Promise<HTMLElement> {
  return waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-sonner-toaster]');
    expect(el).not.toBeNull();
    return el!;
  });
}

function toastVar(el: HTMLElement, name: string): string {
  return el.style.getPropertyValue(name);
}

beforeEach(() => {
  MockResizeObserver.instances = [];
  setViewportWidth(1200);
  vi.stubGlobal('ResizeObserver', MockResizeObserver);
  // rAF machinery mocked: the anchor recompute is coalesced per frame, so the
  // tests run the same scheduler the browser does, one macrotask later.
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
    window.setTimeout(() => cb(0), 0) as unknown as number);
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  MockResizeObserver.instances = [];
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
  document.body.innerHTML = '';
});

describe('StageToaster anchor', () => {
  it('centres on the video box, not the viewport, and follows a resize', async () => {
    let rect = stageRect(100, 80, 800, 500);
    const video = fakeVideo(() => rect);

    render(<StageToaster video={video} theme="light" />);
    act(() => { toast.message('stage'); });

    const toaster = await toasterElement();
    expect(toaster.className).toContain('kvl-stage-toaster');
    // Stage centre 100 + 800/2 = 500; top = 80 + 14.
    expect(toastVar(toaster, '--kvl-toast-x')).toBe('500px');
    expect(toastVar(toaster, '--kvl-toast-top')).toBe('94px');

    rect = stageRect(200, 120, 800, 500);
    act(() => { window.dispatchEvent(new Event('resize')); });
    await waitFor(() => expect(toastVar(toaster, '--kvl-toast-x')).toBe('600px'));
    expect(toastVar(toaster, '--kvl-toast-top')).toBe('134px');
  });

  it('shortens the stage by a docked column and watches it with a ResizeObserver', async () => {
    let rect = stageRect(0, 60, 1200, 600);
    const video = fakeVideo(() => rect);

    const { rerender, unmount } = render(<StageToaster video={video} theme="light" />);
    act(() => { toast.message('rail'); });
    const toaster = await toasterElement();
    expect(toastVar(toaster, '--kvl-toast-x')).toBe('600px');

    // The rail (420 px) floats over the video: the visible stage ends at 780.
    rerender(<StageToaster video={video} theme="light" reservedRight={420} />);
    await waitFor(() => expect(toastVar(toaster, '--kvl-toast-x')).toBe('390px'));

    const observer = MockResizeObserver.instances[0];
    expect(observer.observe).toHaveBeenCalledWith(video);

    rect = stageRect(0, 0, 500, 400);
    act(() => { observer.trigger(); });
    await waitFor(() => expect(toastVar(toaster, '--kvl-toast-x')).toBe('250px'));
    expect(toastVar(toaster, '--kvl-toast-top')).toBe('56px');

    unmount();
    expect(observer.disconnect).toHaveBeenCalled();
  });

  it('clears the picture by 18 px in native fullscreen', async () => {
    const video = fakeVideo(() => stageRect(0, 0, 1200, 675));
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => video });

    render(<StageToaster video={video} theme="dark" />);
    act(() => { toast.message('fullscreen'); });

    const toaster = await toasterElement();
    expect(toastVar(toaster, '--kvl-toast-top')).toBe('18px');
    expect(toastVar(toaster, '--kvl-toast-x')).toBe('600px');
  });

  it('falls back to the viewport centre while there is no video', async () => {
    render(<StageToaster video={null} theme="light" />);
    act(() => { toast.message('no stage'); });

    const toaster = await toasterElement();
    expect(toastVar(toaster, '--kvl-toast-x')).toBe('600px');
    expect(toastVar(toaster, '--kvl-toast-top')).toBe('58px');
  });
});

describe('saved-card toast countdown', () => {
  /** The countdown bar inside the saved toast that shows `cardText`. */
  async function barFor(cardText: string): Promise<{ bar: HTMLElement; surface: HTMLElement }> {
    const text = await screen.findByText(cardText);
    const surface = text.closest<HTMLElement>('[class*="group/toast"]');
    expect(surface).not.toBeNull();
    const bar = surface!.querySelector<HTMLElement>('.kvl-toast-bar');
    expect(bar).not.toBeNull();
    return { bar: bar!, surface: surface! };
  }

  it('renders group/toast + overflow-hidden and a bar lasting the toast duration', async () => {
    render(<StageToaster video={null} theme="light" />);
    act(() => { showSavedToast({ id: 'card-9', text: 'hola', deck: 'Spanish' }, vi.fn()); });

    const { bar, surface } = await barFor('hola');
    expect(bar.style.animationDuration).toBe('5000ms');
    expect(bar.getAttribute('aria-hidden')).toBe('true');
    expect(bar.className).toContain('pointer-events-none');
    expect(surface.className).toContain('overflow-hidden');

    // Behaviour kept: Undo (note id known) and close.
    expect(within(surface).getByRole('button', { name: new RegExp(t('recent.undo')) })).not.toBeNull();
    expect(within(surface).getByRole('button', { name: t('common.close') })).not.toBeNull();
  });

  it('lengthens the bar when the save carries media notes', async () => {
    render(<StageToaster video={null} theme="light" />);
    act(() => { showSavedToast({ id: 'card-10', text: 'adiós', deck: 'Spanish' }, undefined, ['no frame']); });

    const { bar, surface } = await barFor('adiós');
    expect(bar.style.animationDuration).toBe('7000ms');
    // No note id → no Undo, but the toast still renders and closes.
    expect(within(surface).queryByRole('button', { name: new RegExp(t('recent.undo')) })).toBeNull();
    expect(within(surface).getByRole('button', { name: t('common.close') })).not.toBeNull();
  });
});
