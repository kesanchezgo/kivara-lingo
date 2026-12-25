/**
 * R4B — which enrichment buckets a save / hover actually needs.
 *
 * The orchestrator used to fan out to every enabled source even when the
 * user's Anki model mapped none of the fields a source fills (YouGlish,
 * etymology, images…). This pure mapper turns the field mapping into a small
 * bucket set the orchestrator can filter by.
 */
import type { AnkiMapping, CreateCardRequest } from '../../shared/types';

export type EnrichmentBucket =
  | 'core'
  | 'image'
  | 'synonyms'
  | 'antonyms'
  | 'collocations'
  | 'etymology'
  | 'youglish'
  | 'audio'
  | 'examples'
  | 'video'
  | 'frequency';

/**
 * The popover renders core + examples + the lexical extras, never images,
 * YouGlish or the heavy Etymonline scraper (local packs/AI may still supply
 * etymology; the hover profile just does not request that network bucket).
 */
export const POPOVER_BUCKETS: ReadonlySet<EnrichmentBucket> = new Set<EnrichmentBucket>([
  'core', 'synonyms', 'antonyms', 'collocations', 'audio', 'examples', 'frequency',
]);

/**
 * Buckets required by a note mapping. `hasFrame` is true when the save already
 * carries a real captured video frame (then no web-image search is needed).
 */
export function neededBucketsForMapping(
  mapping: AnkiMapping | null | undefined,
  opts: { hasFrame?: boolean; token?: string; pos?: string } = {},
): Set<EnrichmentBucket> {
  const buckets = new Set<EnrichmentBucket>(['core']);
  for (const source of Object.values(mapping?.fieldSources ?? {})) {
    switch (source) {
      case 'image':
        // Explicit image field: always honour it.
        buckets.add('image');
        break;
      case 'frame':
        // Frame fallback is only useful when no real frame arrived and the
        // token is concrete enough (see shouldUseWebImageFallback below).
        if (!opts.hasFrame && shouldUseWebImageFallback({ token: opts.token ?? '', pos: opts.pos })) {
          buckets.add('image');
        }
        break;
      case 'synonyms':
      case 'ai-synonyms':
        buckets.add('synonyms');
        break;
      case 'antonyms':
        buckets.add('antonyms');
        break;
      case 'collocations':
      case 'ai-collocations':
        buckets.add('collocations');
        break;
      case 'etymology':
        buckets.add('etymology');
        break;
      case 'video-link':
        buckets.add('youglish');
        buckets.add('video');
        break;
      case 'word-audio':
      case 'sentence-audio':
      case 'tabCapture':
      case 'tts':
        buckets.add('audio');
        break;
      case 'examples':
        buckets.add('examples');
        break;
      case 'frequency':
        buckets.add('frequency');
        break;
      default:
        break;
    }
  }
  return buckets;
}

const FUNCTION_WORDS = new Set([
  'i', 'me', 'my', 'mine', 'myself', 'you', 'your', 'yours', 'yourself', 'yourselves',
  'he', 'him', 'his', 'himself', 'she', 'her', 'hers', 'herself', 'it', 'its', 'itself',
  'we', 'us', 'our', 'ours', 'ourselves', 'they', 'them', 'their', 'theirs', 'themselves',
  'this', 'that', 'these', 'those', 'who', 'whom', 'whose', 'which', 'what', 'that',
  'a', 'an', 'the', 'some', 'any', 'no', 'every', 'each', 'both', 'either', 'neither',
  'all', 'none', 'many', 'much', 'few', 'several', 'other', 'another', 'such',
  'and', 'or', 'but', 'nor', 'for', 'yet', 'so', 'because', 'although', 'though', 'while',
  'if', 'unless', 'since', 'until', 'when', 'where', 'whether', 'than', 'as',
  'in', 'on', 'at', 'to', 'of', 'by', 'with', 'from', 'into', 'onto', 'upon', 'about',
  'over', 'under', 'between', 'among', 'through', 'during', 'before', 'after', 'against',
  'without', 'within', 'across', 'along', 'around', 'behind', 'beyond', 'beside', 'besides',
  'am', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did', 'done',
  'have', 'has', 'had', 'having', 'will', 'would', 'shall', 'should', 'can', 'could',
  'may', 'might', 'must', 'ought', 'not', 'no', 'never', 'ever', 'just', 'only', 'very',
  'too', 'also', 'still', 'already', 'yet', 'even', 'quite', 'rather', 'almost', 'enough',
  'here', 'there', 'now', 'then', 'always', 'sometimes', 'often', 'usually', 'really',
  'anything', 'anybody', 'anyone', 'everything', 'everybody', 'everyone',
  'something', 'somebody', 'someone', 'nothing', 'nobody', 'none', 'whatever', 'whichever',
]);
const ABSTRACT_ADVERB_RE = /^[a-z]{4,}ly$/i;
const FUNCTION_POS_RE = /^(pron|det|prep|conj|aux|article|particle|interj|modal)$/i;
const NOUN_POS_RE = /^(noun|sustantiv|sustantivo|n\b)/i;

/**
 * Web-image fallback filter: a frame-field fallback must not attach a generic
 * stock photo to function words / abstract adverbs. Explicit `image` fields
 * bypass this check (the mapper only calls it for the frame path).
 */
export function shouldUseWebImageFallback(req: {
  token: string;
  pos?: string;
  surface?: string;
}): boolean {
  const token = (req.token ?? '').trim();
  if (!token) return false;
  // Multi-word expressions are treated as concrete/idiomatic by default.
  if (/\s/.test(token)) return true;
  const pos = (req.pos ?? '').trim();
  if (pos && FUNCTION_POS_RE.test(pos)) return false;
  if (pos && NOUN_POS_RE.test(pos)) return true;
  const lower = token.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  if (!lower) return false;
  if (FUNCTION_WORDS.has(lower)) return false;
  if (ABSTRACT_ADVERB_RE.test(lower)) return false;
  return true;
}

/** Buckets for a save request from the live mapping. */
export function neededBucketsForRequest(
  mapping: AnkiMapping | null | undefined,
  request: CreateCardRequest,
): Set<EnrichmentBucket> {
  return neededBucketsForMapping(mapping, {
    hasFrame: Boolean(request.frame?.trim()),
    token: request.token,
    pos: request.pos,
  });
}
