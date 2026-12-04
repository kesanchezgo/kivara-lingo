/**
 * One place where `cardTheme: 'auto'` becomes a concrete palette.
 *
 * The mock resolves it on every floating surface; the real surfaces had the
 * same ternary copy-pasted (overlay, App, harvest, onboarding). Keeping it in
 * a shared module guarantees they can never disagree when the global theme
 * flips, and keeps the bundles smaller than four literals.
 */
export type CardThemeChoice = 'dark' | 'light' | 'auto';

export function resolveCardTheme(
  choice: CardThemeChoice | undefined,
  isDarkMode: boolean,
): 'dark' | 'light' {
  const value = choice ?? 'auto';
  return value === 'auto' ? (isDarkMode ? 'dark' : 'light') : value;
}
