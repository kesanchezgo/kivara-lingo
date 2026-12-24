import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeLexicalTarget, remapTargetToSentence, validateTarget, validateTargetSpans, targetFromToken } from '../../src/content/nlp/lexical-target';
import { tokenizeSentence } from '../../src/content/nlp/tokenize';
import { decisionMatchesTarget, remapDecisionToSentence } from '../../src/shared/context-decision';
import { WordPopover, type WordPopoverProps } from '../../src/content/ui/WordPopover';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

const sentence = 'Can you turn it off?';
const turnTok = tokenizeSentence(sentence).find((t) => t.text === 'turn')!;

describe('R4A.1 Bloque E — spans, remapeo y nueva acepción', () => {
  it('E4 validateTargetSpans rejects unordered/overlapping/wrong lexical pieces', () => {
    const valid = [{ start: 8, end: 12 }, { start: 16, end: 19 }];
    expect(validateTargetSpans(sentence, valid, 8, 12, 'turn off', 'turn off')).toBe(true);
    expect(makeLexicalTarget({
      sentence, surface: 'turn', lookupKey: 'turn off', lemma: 'turn off', lexicalUnit: 'turn off',
      start: 8, end: 12, spans: valid,
    })).not.toBeNull();

    // Turn + it (wrong second piece)
    expect(validateTargetSpans(sentence, [{ start: 8, end: 12 }, { start: 13, end: 15 }], 8, 12, 'turn off', 'turn off')).toBe(false);
    // Turn + of (short token must not prefix-match "off")
    expect(validateTargetSpans('Can you turn of it?', [{ start: 8, end: 12 }, { start: 13, end: 15 }], 8, 12, 'turn off', 'turn off')).toBe(false);
    // Turn + off + it (too many spans)
    expect(validateTargetSpans(sentence, [{ start: 8, end: 12 }, { start: 16, end: 19 }, { start: 13, end: 15 }], 8, 12, 'turn off', 'turn off')).toBe(false);
    // Turn + off + off (duplicate / wrong order)
    expect(validateTargetSpans(sentence, [{ start: 8, end: 12 }, { start: 16, end: 19 }, { start: 16, end: 19 }], 8, 12, 'turn off', 'turn off')).toBe(false);
    // unordered / overlapping
    expect(validateTargetSpans(sentence, [{ start: 8, end: 12 }, { start: 8, end: 12 }], 8, 12, 'turn off', 'turn off')).toBe(false);
    expect(validateTargetSpans(sentence, [{ start: 16, end: 19 }, { start: 8, end: 12 }], 16, 19, 'turn off', 'turn off')).toBe(false);
    expect(makeLexicalTarget({
      sentence, surface: 'turn', lookupKey: 'turn off', lexicalUnit: 'turn off',
      lemma: 'turn off', start: 8, end: 12,
      spans: [{ start: 8, end: 12 }, { start: 13, end: 15 }],
    })).toBeNull();
  });

  it('E3 remap anchors by exact surface + local context and returns null when ambiguous', () => {
    const composite = 'Well, turn it off now. Next line.';
    const raw = makeLexicalTarget({
      sentence: composite, surface: 'turn', lookupKey: 'turn off', lemma: 'turn off',
      lexicalUnit: 'turn off', start: composite.indexOf('turn'), end: composite.indexOf('turn') + 4,
      spans: [{ start: composite.indexOf('turn'), end: composite.indexOf('turn') + 4 },
        { start: composite.indexOf('off'), end: composite.indexOf('off') + 3 }],
    })!;
    const line = 'turn it off now.';
    const remapped = remapTargetToSentence(raw, composite, line)!;
    expect(remapped).not.toBeNull();
    expect(remapped.startOffset).toBe(0);
    expect(remapped.endOffset).toBe(4);
    expect(remapped.spans).toEqual([{ start: 0, end: 4 }, { start: 8, end: 11 }]);
    expect(remapped.occurrenceIndex).toBe(1);
    expect(validateTarget(remapped, line).valid).toBe(true);

    // 2nd occurrence of a composite plate becomes the 1st of its member line.
    const plate = 'First line. Runs every morning.';
    const second = makeLexicalTarget({
      sentence: plate, surface: 'Runs', lookupKey: 'run', lemma: 'run', lexicalUnit: 'run',
      start: plate.lastIndexOf('Runs'), end: plate.lastIndexOf('Runs') + 4,
    })!;
    const member = 'Runs every morning.';
    const mapped = remapTargetToSentence(second, plate, member)!;
    expect(mapped.startOffset).toBe(0);
    expect(mapped.occurrenceIndex).toBe(1);
    expect(member.slice(mapped.startOffset, mapped.endOffset)).toBe('Runs');

    // Ambiguous destination with identical local context returns null.
    const from = makeLexicalTarget({
      sentence: 'run y', surface: 'run', lookupKey: 'run', lemma: 'run', lexicalUnit: 'run',
      start: 0, end: 3,
    })!;
    expect(remapTargetToSentence(from, 'run y', 'run y run y')).toBeNull();
  });

  it('E3/E4 decisionMatchesTarget checks spans and remaps decision target synchronously', () => {
    const composite = 'Well, turn it off now.';
    const raw = makeLexicalTarget({
      sentence: composite, surface: 'turn', lookupKey: 'turn off', lemma: 'turn off',
      lexicalUnit: 'turn off', start: composite.indexOf('turn'), end: composite.indexOf('turn') + 4,
      spans: [{ start: composite.indexOf('turn'), end: composite.indexOf('turn') + 4 },
        { start: composite.indexOf('off'), end: composite.indexOf('off') + 3 }],
    })!;
    const decision = {
      version: 1 as const, target: raw, senseId: 'turn off::device', pos: 'verb',
      mainGloss: 'apagar', compatibleTranslations: ['apagar'], alternativeTranslations: [],
      confidence: 'high' as const, provenance: [], provisional: false,
    };
    const line = 'turn it off now.';
    const remappedDecision = remapDecisionToSentence(decision, composite, line)!;
    const remappedTarget = remapTargetToSentence(raw, composite, line)!;
    expect(decisionMatchesTarget(remappedDecision, remappedTarget, line)).toBe(true);
    expect(decisionMatchesTarget(decision, remappedTarget, line)).toBe(false);
    const badSpansTarget = { ...remappedTarget, spans: [{ start: 0, end: 4 }] };
    expect(decisionMatchesTarget(remappedDecision, badSpansTarget, line)).toBe(false);
  });

  it('allow saving another sense when the lemma is already saved (target+decision + forceNewSense)', async () => {
    const onSave = vi.fn();
    const props = {
      visible: true, onMouseEnter: () => {}, onMouseLeave: () => {}, token: 'able',
      lookupToken: 'able', sentence: 'She is able to swim.', sourceLang: 'en', includeAi: false,
      kind: 'word', lemma: 'able', isExpanded: false, isSaved: true, parentMWE: null,
      onToggleExpand: () => {}, onRejoinParent: () => {}, onSave,
      onSeeInAnki: vi.fn(), onAddContext: vi.fn(),
      target: makeLexicalTarget({
        sentence: 'She is able to swim.', surface: 'able', lookupKey: 'able', lemma: 'able',
        lexicalUnit: 'able', start: 7, end: 11,
      }),
    } as unknown as WordPopoverProps;
    render(<WordPopover {...props} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /Guardar otra acepción/i })).toBeTruthy());
    expect(screen.getByText(/Ver en Anki/i)).toBeTruthy();
    const other = screen.getByRole('button', { name: /Guardar otra acepción/i });
    fireEvent.click(other);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const call = onSave.mock.calls[0]!;
    expect(call[1]).toBe('able');
    expect(call[5]).toBe(true);
    if (call[4]) {
      expect(call[4].version).toBe(1);
      expect(call[4].target.startOffset).toBe(7);
    }
  });
});
