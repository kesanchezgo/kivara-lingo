/**
 * The Netflix household gate is a client-rendered full-screen modal. On the
 * live account it renders the same markup in Spanish and English — the text is
 * localized, the `data-uia="EBI_MOBILE_WATCH_TEMPORARILY"` hook is not — and
 * with it out of the DOM the `<video>` keeps playing (verified against the
 * real account before writing this).
 *
 * These cases pin the two things that make the hide safe:
 *   a) it is scoped to the household gate: another Netflix full-screen modal
 *      (profile transfer, billing…) is left alone;
 *   b) it survives the gate being mounted AFTER the setting is already on
 *      (the gate arrives with the profile-selection response, not at parse
 *      time), and it is fully reversible when the setting goes off.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createNetflixUnlock,
  installNetflixUnlock,
  isNetflixHost,
  HOUSEHOLD_HIDDEN_ATTR,
} from '../../src/content/netflix-unlock';
import { useKivaraStore } from '../../src/shared/use-kivara-store';

/** The gate exactly as the live page rendered it (Spanish session). */
function mountHouseholdGate(doc: Document, label = 'Ver temporalmente'): void {
  doc.body.innerHTML = `
    <main id="app"><h1>Inicio</h1></main>
    <div class="netflix-sans-font-loaded">
      <div class="nf-modal interstitial-full-screen">
        <div class="nf-modal-background css-0 modal-enter-done" data-uia="nf-modal-background"></div>
      </div>
      <div class="nf-modal interstitial-full-screen">
        <div class="css-1nym653 modal-enter-done" data-uia="nf-modal-background">
          <div data-uia="clcsModal">
            <div role="dialog">
              <p>Tu dispositivo no forma parte del Hogar con Netflix de esta cuenta</p>
              <button data-uia="EBI_BORROWER_CREATE_ACCOUNT_OR_SIGNOUT">Crear una cuenta</button>
              <button data-uia="EBI_MOBILE_WATCH_TEMPORARILY">${label}</button>
              <button data-uia="EBI_MOBILE_SIGNOUT">Cerrar sesión</button>
            </div>
          </div>
        </div>
      </div>
    </div>`;
}

function mountUnrelatedModal(doc: Document): Element {
  const parent = doc.querySelector('.netflix-sans-font-loaded')!;
  const modal = doc.createElement('div');
  modal.className = 'nf-modal interstitial-full-screen';
  modal.setAttribute('data-testid', 'unrelated');
  modal.innerHTML = '<div data-uia="nf-modal-background"><button data-uia="SOMETHING_ELSE">Continue</button></div>';
  parent.appendChild(modal);
  return modal;
}

const hidden = (el: Element | null): boolean =>
  !!el && el.getAttribute(HOUSEHOLD_HIDDEN_ATTR) !== null &&
  (el as HTMLElement).style.getPropertyValue('display') === 'none';

const visible = (el: Element | null): boolean =>
  !!el && el.getAttribute(HOUSEHOLD_HIDDEN_ATTR) === null &&
  (el as HTMLElement).style.getPropertyValue('display') !== 'none';

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('netflix unlock · host scope', () => {
  it('only runs on Netflix', () => {
    expect(isNetflixHost('netflix.com')).toBe(true);
    expect(isNetflixHost('www.netflix.com')).toBe(true);
    expect(isNetflixHost('youtube.com')).toBe(false);
    expect(isNetflixHost('notnetflix.com')).toBe(false);
    expect(isNetflixHost('netflix.com.example.org')).toBe(false);
  });
});

describe('netflix unlock · hiding the real gate', () => {
  it('does nothing while the setting is off', () => {
    mountHouseholdGate(document);
    const unlock = createNetflixUnlock(document);
    unlock.setEnabled(false);

    const cta = document.querySelector('[data-uia="EBI_MOBILE_WATCH_TEMPORARILY"]');
    const dialog = cta?.closest('.nf-modal');
    expect(visible(dialog ?? null), 'the gate stays as Netflix drew it').toBe(true);
    unlock.dispose();
  });

  it('hides the dialog and its backdrop, and leaves other modals alone', () => {
    mountHouseholdGate(document);
    const unrelated = mountUnrelatedModal(document);
    const unlock = createNetflixUnlock(document);
    unlock.setEnabled(true);

    const cta = document.querySelector('[data-uia="EBI_MOBILE_WATCH_TEMPORARILY"]');
    const dialog = cta?.closest('.nf-modal');
    const backdrop = document.querySelectorAll('.nf-modal.interstitial-full-screen')[0];

    expect(hidden(dialog ?? null), 'the household dialog is out of the way').toBe(true);
    expect(hidden(backdrop), 'its dimming backdrop goes with it').toBe(true);
    expect(visible(unrelated), 'a different Netflix modal is not ours to hide').toBe(true);
    unlock.dispose();
  });

  it('works with the Spanish CTA as well as the English one (same data-uia)', () => {
    mountHouseholdGate(document, 'Watch Temporarily');
    const unlock = createNetflixUnlock(document);
    unlock.setEnabled(true);
    const cta = document.querySelector('[data-uia="EBI_MOBILE_WATCH_TEMPORARILY"]');
    expect(hidden(cta?.closest('.nf-modal') ?? null)).toBe(true);
    unlock.dispose();
  });

  it('catches a gate that Netflix mounts after the setting is already on', async () => {
    const unlock = createNetflixUnlock(document);
    unlock.setEnabled(true);

    mountHouseholdGate(document);
    await vi.waitFor(() => {
      const cta = document.querySelector('[data-uia="EBI_MOBILE_WATCH_TEMPORARILY"]');
      expect(hidden(cta?.closest('.nf-modal') ?? null)).toBe(true);
    });
    unlock.dispose();
  });

  it('brings the gate back when the setting goes off', () => {
    mountHouseholdGate(document);
    const unlock = createNetflixUnlock(document);
    unlock.setEnabled(true);
    const cta = document.querySelector('[data-uia="EBI_MOBILE_WATCH_TEMPORARILY"]');
    const dialog = cta?.closest('.nf-modal');

    unlock.setEnabled(false);
    expect(visible(dialog ?? null)).toBe(true);
    unlock.dispose();
  });
});

describe('netflix unlock · wired to the setting', () => {
  it('follows the store live, on a Netflix host only', async () => {
    mountHouseholdGate(document);
    useKivaraStore.setState({ netflix: { unlockHousehold: false } });

    const stop = installNetflixUnlock({ doc: document, hostname: 'www.netflix.com' });
    const cta = document.querySelector('[data-uia="EBI_MOBILE_WATCH_TEMPORARILY"]');
    const dialog = cta?.closest('.nf-modal');
    expect(visible(dialog ?? null), 'off at boot').toBe(true);

    useKivaraStore.setState({ netflix: { unlockHousehold: true } });
    expect(hidden(dialog ?? null), 'the toggle applies in the same tick').toBe(true);

    useKivaraStore.setState({ netflix: { unlockHousehold: false } });
    expect(visible(dialog ?? null), 'and it is reversible').toBe(true);

    stop();
  });

  it('does not install on another host', () => {
    mountHouseholdGate(document);
    useKivaraStore.setState({ netflix: { unlockHousehold: true } });
    const stop = installNetflixUnlock({ doc: document, hostname: 'www.youtube.com' });
    const cta = document.querySelector('[data-uia="EBI_MOBILE_WATCH_TEMPORARILY"]');
    expect(visible(cta?.closest('.nf-modal') ?? null)).toBe(true);
    stop();
  });
});
