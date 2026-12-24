import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DictStepRowStatus } from '../../src/onboarding/steps/DictStep';

afterEach(() => cleanup());

describe('R4A.2 DictStepRowStatus', () => {
  it('renders the error before a stale progress event (no infinite spinner)', () => {
    render(
      <DictStepRowStatus
        isInstalled={false}
        status={{
          status: 'error',
          error: 'Fallo de descarga',
          progress: { type: 'DICT_PACK_PROGRESS', url: 'https://cdn.example/pack.zip', stage: 'error', error: 'Fallo de descarga' },
        }}
      />,
    );
    expect(screen.getByText('Fallo de descarga')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.querySelector('.animate-spin')).toBeNull();
  });

  it('still shows progress with a spinner while downloading', () => {
    render(
      <DictStepRowStatus
        isInstalled={false}
        status={{
          status: 'downloading',
          progress: { type: 'DICT_PACK_PROGRESS', url: 'https://cdn.example/pack.zip', stage: 'downloading', received: 5, total: 10 },
        }}
      />,
    );
    expect(screen.getByRole('status')).toBeTruthy();
    expect(document.querySelector('.animate-spin')).not.toBeNull();
  });
});
