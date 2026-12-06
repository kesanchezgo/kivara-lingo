/**
 * Curated AI provider presets surfaced in Settings → "IA premium".
 *
 * The underlying `AiProvider` type already supports the three real backends
 * (`openai`, `anthropic`, `google-ai`); this module simply attaches the
 * human-friendly metadata the BYOK card needs:
 *
 *  - Display name + tagline so users know what they're picking.
 *  - The model id we default to when the user toggles the preset on, so they
 *    don't have to know that "gpt-4o-mini" is the cheap-and-fast OpenAI
 *    model right now.
 *  - A "free tier" hint so a user without budget can pick the right backend
 *    in one glance (Gemini AI Studio is the obvious choice).
 *  - The official URL to obtain a key.
 *
 * Keeping this as a separate module means the React Settings tab and tests
 * both consume the same source of truth.
 */
import type { AiProvider } from './types';
import { t } from './i18n/core';

export type ConfigurableAiProvider = Exclude<AiProvider, 'disabled'>;

export interface AiPreset {
  /** Internal id — matches `AiSettings.provider`. */
  provider: ConfigurableAiProvider;
  /** Display name shown on the card. */
  label: string;
  /** Compact tagline shown under the label. */
  tagline: string;
  /**
   * Model identifier we default to when the user activates this preset.
   * The user can still override it from the Settings input.
   */
  defaultModel: string;
  /**
   * Public URL where the user obtains an API key. We open it in a new tab
   * when the user clicks "Obtener key".
   */
  getKeyUrl: string;
  /**
   * Freeform copy describing the cost. Used as a small caption — keep it
   * factual and short.
   */
  pricingNote: string;
  /**
   * Whether the provider has a free tier the user can realistically rely on
   * for daily learning sessions. Surfaced as a green "Gratis" badge.
   */
  hasFreeTier: boolean;
  /**
   * Recommended for users with no budget. Used to surface a single
   * "Recomendado" highlight so users aren't paralysed by choice.
   */
  recommended: boolean;
}

/** One provider preset with LIVE copy: label/tagline/pricing resolve on every
 * read, so a locale change after import is honoured. */
function preset(
  provider: AiPreset['provider'],
  label: string,
  taglineKey: string,
  defaultModel: string,
  getKeyUrl: string,
  pricingKey: string,
  hasFreeTier: boolean,
  recommended: boolean,
  /** Set only when the NAME itself is translated (the compatible tile). */
  labelKey?: string,
): AiPreset {
  return {
    provider,
    get label() { return labelKey ? t(labelKey) : label; },
    get tagline() { return t(taglineKey); },
    defaultModel,
    getKeyUrl,
    get pricingNote() { return t(pricingKey); },
    hasFreeTier,
    recommended,
  };
}

export const AI_PRESETS: AiPreset[] = [
  preset('google-ai', 'Google Gemini', 'aipreset.geminiTagline', 'gemini-2.5-flash', 'https://aistudio.google.com/apikey', 'aipreset.geminiPricing', true, true),
  preset('anthropic', 'Anthropic Claude', 'aipreset.claudeTagline', 'claude-haiku-4-5', 'https://console.anthropic.com/settings/keys', 'aipreset.claudePricing', true, false),
  preset('openai', 'OpenAI', 'aipreset.openaiTagline', 'gpt-4o-mini', 'https://platform.openai.com/api-keys', 'aipreset.openaiPricing', false, false),
  // F7 (H13/D7): the curated endpoint list. The tile fills `baseUrl` and
  // `apiFormat` from `OPENAI_COMPATIBLE_PRESETS`; the key is optional on
  // loopback servers.
  preset('openai-compatible', '', 'aipreset.compatibleTagline', '', '', 'aipreset.compatiblePricing', true, false, 'aipreset.compatibleLabel'),
];
/**
 * Lookup helper used by the Settings tab and tests. Returns `undefined`
 * for the `disabled` provider since there's no preset for that case.
 */
export function getAiPreset(provider: AiProvider): AiPreset | undefined {
  if (provider === 'disabled') return undefined;
  return AI_PRESETS.find((p) => p.provider === provider);
}

/**
 * Decide which model id to write into `AiSettings.model` when the user
 * switches to a different provider preset.
 *
 * Rule:
 *  - If the current value already looks like a valid id for the new provider
 *    (i.e. matches its naming convention), keep it.
 *  - Otherwise, fall back to the preset's recommended default.
 *
 * The naming convention is intentionally loose — model ids change often,
 * we only filter the obvious mismatches (e.g. "gpt-*" when switching to
 * Gemini).
 */
export function pickModelForProvider(
  provider: ConfigurableAiProvider,
  currentModel: string,
): string {
  const trimmed = currentModel.trim();
  if (!trimmed) return providerDefaultModel(provider);
  if (provider === 'openai' && /^(gpt|o1|o3|chatgpt)/i.test(trimmed)) return trimmed;
  if (provider === 'anthropic' && /^claude/i.test(trimmed)) return trimmed;
  if (provider === 'google-ai' && /^(gemini|models\/gemini)/i.test(trimmed)) return trimmed;
  // Every curated endpoint names its own models: whatever the user typed is
  // what they mean, and there is no default to fall back to.
  if (provider === 'openai-compatible') return trimmed;
  return providerDefaultModel(provider);
}

function providerDefaultModel(provider: ConfigurableAiProvider): string {
  return AI_PRESETS.find((p) => p.provider === provider)?.defaultModel ?? '';
}
