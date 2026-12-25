/**
 * R4B.3 — pure projection helpers shared by SubtitleOverlay and App save.
 *
 * AI spans are UTF-16 offsets over the raw analyzed cue. They are only safe
 * while the rendered/saved text is byte-identical; otherwise strip BOTH MWE
 * and word spans (surface/lemma matching still works) and remap the save
 * target when possible instead of losing or misattributing the AI hint.
 */
import type { LexicalTarget } from '../../shared/types';
import type { SubtitleAiBlock, SubtitleAiMwe } from '../../shared/subtitle-ai';
import { remapTargetToSentence } from '../../shared/lexical-target';

export function stripBlockSpans(block: SubtitleAiBlock): SubtitleAiBlock {
  return {
    ...block,
    mwes: block.mwes.map(({ spans: _drop, ...rest }) => rest),
    words: block.words.map(({ spans: _drop, ...rest }) => rest),
  };
}

export function buildAiView(
  aiAnalysis: SubtitleAiBlock | null | undefined,
  sourceText: string,
  analyzedText: string,
): { mwes: SubtitleAiMwe[]; hintBlock: SubtitleAiBlock | null } {
  if (!aiAnalysis) return { mwes: [], hintBlock: null };
  if (sourceText === analyzedText) {
    return { mwes: aiAnalysis.mwes, hintBlock: aiAnalysis };
  }
  const stripped = stripBlockSpans(aiAnalysis);
  return { mwes: stripped.mwes, hintBlock: stripped };
}

export function alignAiBlockForSave(
  block: SubtitleAiBlock | null,
  cueText: string | undefined,
  saveSentence: string,
  target: LexicalTarget | undefined,
): { block: SubtitleAiBlock | null; offset?: { start: number; end: number } } {
  if (!block) return { block: null };
  const baseOffset = target ? { start: target.startOffset, end: target.endOffset } : undefined;
  const targetSentence = target?.sentence ?? saveSentence;
  if (
    cueText === undefined
    || (cueText === saveSentence && (!target || targetSentence === cueText))
  ) {
    return baseOffset ? { block, offset: baseOffset } : { block };
  }
  if (target) {
    const remapped = remapTargetToSentence(target, targetSentence, cueText);
    if (remapped) {
      return {
        block,
        offset: { start: remapped.startOffset, end: remapped.endOffset },
      };
    }
  }
  return { block: stripBlockSpans(block) };
}
