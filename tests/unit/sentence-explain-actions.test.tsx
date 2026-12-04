/**
 * "Explain sentence" actions (docs/REDESIGN-V2.md §5.1, §7 F6/F7).
 *
 * The card carries two optional behaviours the rail wires: a + per detected
 * expression (saved through the rail's own save path, with an in-deck mark
 * afterwards) and two listen buttons in «Cómo suena» that replay the cue at
 * 1× and the study slow rate. Without the handlers it stays read-only.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { SentenceExplain } from '../../src/content/ui/SentenceExplain';
import { SLOW_REPLAY_RATE } from '../../src/content/platform-adapters/playback';
import type { AiPort } from '../../src/ui/ports/ai';
import type { SubtitleCue } from '../../src/content/platform-adapters/types';
import type { SentenceExplanation } from '../../src/shared/types';
import { t } from '../../src/shared/i18n';

const CUE: SubtitleCue = {
  id: 'c1',
  start: 1000,
  end: 3000,
  text: 'It keeps her sane.',
  language: 'en',
};

const EXPR = { text: 'keeps her sane', gloss: 'la mantiene cuerda' };

const EXPLANATION: SentenceExplanation = {
  meaning: 'It is what keeps her stable.',
  grammar: 'keep + object + adjective',
  expressions: [EXPR],
  sound: [{ phrase: 'keeps her', sounds: 'kips-er · KEEP-ser', note: 'The /h/ drops.' }],
};

function readyAi(): AiPort {
  return { explainSentence: vi.fn().mockResolvedValue(EXPLANATION) };
}

/** The slow title interpolates the rate the card prints (SLOW_REPLAY_RATE). */
const SLOW_TITLE = t('explain.listenSlowTitle', { speed: `${SLOW_REPLAY_RATE}×` });

afterEach(() => cleanup());

describe('SentenceExplain actions', () => {
  it('saves a detected expression once, with its gloss', async () => {
    const onSaveExpr = vi.fn();
    render(
      <SentenceExplain
        id="explain-1"
        cue={CUE}
        lang="en"
        uiLang="es"
        nativeLang="es"
        ai={readyAi()}
        onClose={() => {}}
        onSaveExpr={onSaveExpr}
      />,
    );

    const save = await screen.findByRole('button', { name: t('explain.saveExpr') });
    fireEvent.click(save);

    expect(onSaveExpr).toHaveBeenCalledTimes(1);
    expect(onSaveExpr).toHaveBeenCalledWith(EXPR.text, EXPR.gloss);
  });

  it('replays the cue at normal and at slow speed from «Cómo suena»', async () => {
    const onPlayCue = vi.fn();
    const onPlayCueSlow = vi.fn();
    render(
      <SentenceExplain
        id="explain-2"
        cue={CUE}
        lang="en"
        uiLang="es"
        nativeLang="es"
        ai={readyAi()}
        onClose={() => {}}
        onPlayCue={onPlayCue}
        onPlayCueSlow={onPlayCueSlow}
      />,
    );

    fireEvent.click(
      await screen.findByRole('button', { name: t('explain.listenNormalTitle') }),
    );
    fireEvent.click(screen.getByRole('button', { name: SLOW_TITLE }));

    expect(onPlayCue).toHaveBeenCalledTimes(1);
    expect(onPlayCueSlow).toHaveBeenCalledTimes(1);
  });

  it('shows the in-deck state instead of the save button for a saved expression', async () => {
    render(
      <SentenceExplain
        id="explain-3"
        cue={CUE}
        lang="en"
        uiLang="es"
        nativeLang="es"
        ai={readyAi()}
        onClose={() => {}}
        onSaveExpr={vi.fn()}
        isExprSaved={() => true}
      />,
    );

    expect(await screen.findByText(t('explain.inDeck'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('explain.saveExpr') })).toBeNull();
  });

  it('stays read-only when the handlers are absent', async () => {
    render(
      <SentenceExplain
        id="explain-4"
        cue={CUE}
        lang="en"
        uiLang="es"
        nativeLang="es"
        ai={readyAi()}
        onClose={() => {}}
      />,
    );

    await screen.findByText(EXPR.gloss);
    expect(screen.queryByRole('button', { name: t('explain.saveExpr') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('explain.listenNormalTitle') })).toBeNull();
    expect(screen.queryByRole('button', { name: SLOW_TITLE })).toBeNull();
  });
});
