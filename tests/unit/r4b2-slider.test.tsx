import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { Slider } from '../../src/ui/primitives/controls';

describe('R4B.2 Slider partial snapshot safety', () => {
  it('does not emit NaN for a missing/non-finite value', () => {
    const { container } = render(
      <Slider value={Number.NaN} min={10} max={20} step={1} onChange={vi.fn()} />,
    );
    const input = container.querySelector<HTMLInputElement>('input[type="range"]')!;
    expect(input.value).toBe('10');
    expect(input.style.getPropertyValue('--sl-fill')).toBe('0%');
  });
});
