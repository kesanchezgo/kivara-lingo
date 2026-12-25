/**
 * R4B.1 — compose the visible `nuance` field from REAL extra information only.
 *
 * Never repeats the bilingual gloss, never exposes the raw provider id or an
 * underscore category token: the category is rendered through the localized
 * dictionary labels instead.
 */
import { t } from './i18n/sw';

const CATEGORY_KEYS: Record<string, string> = {
  phrasal_verb: 'nuance.catPv',
  idiom: 'nuance.catIdiom',
  collocation: 'nuance.catColl',
  slang: 'nuance.catSlang',
  figurative: 'nuance.catFig',
};

function dedupeKey(value: string): string {
  return value.trim().toLowerCase().normalize('NFD')
    .replace(/\p{M}+/gu, '').replace(/\s+/g, ' ');
}

export interface AiNuanceInput {
  bilingual?: string;
  nuancedTranslation?: string;
  appropriateness?: string;
  register?: string;
  category?: string;
}

export function buildAiNuance(input: AiNuanceInput): string {
  const bilingual = new Set(
    (input.bilingual ?? '').split(/\s*[·;,]\s*/).map(dedupeKey).filter(Boolean),
  );
  const extra = (value?: string): string => {
    const text = (value ?? '').trim();
    return text && !bilingual.has(dedupeKey(text)) ? text : '';
  };
  const parts = [
    extra(input.nuancedTranslation) || extra(input.appropriateness),
  ];
  const register = (input.register ?? '').trim();
  if (register && register.toLowerCase() !== 'neutral') parts.push(register);
  const category = (input.category ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const key = category ? CATEGORY_KEYS[category] : undefined;
  if (key) parts.push(t(key));
  return parts.filter(Boolean).join(' — ');
}
