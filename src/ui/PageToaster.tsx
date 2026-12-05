import type { CSSProperties } from 'react';
import { Toaster } from 'sonner';

/**
 * The one toast host for extension pages (popup, options, onboarding).
 *
 * The content script uses `StageToaster` (anchored to the video); these pages
 * have no stage, so the same styled toasts hang from the top centre of the
 * page. `dark`/`light` in `className` lets the Tailwind-themed card follow the
 * page theme exactly like the content surfaces.
 */
export function PageToaster({ theme }: { theme: 'light' | 'dark' }) {
  return (
    <Toaster
      position="top-center"
      theme={theme}
      offset={16}
      className={`${theme} kvl-page-toaster`}
      style={{ '--width': '372px' } as CSSProperties}
    />
  );
}
