/**
 * Compatibility re-export: the pure lemmatizer lives in `src/shared/lemma.ts`
 * so both content and background import the shared layer (never content ← background).
 */
export * from '../../shared/lemma';
