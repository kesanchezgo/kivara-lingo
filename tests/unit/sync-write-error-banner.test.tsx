/**
 * The «saved on this device only» banner must still say WHAT failed.
 *
 * The prototype renders the warning Callout with the short copy AND an InfoHint
 * carrying `storage.syncWriteFailed` (the cause: quota / sync off, and the way
 * out). The app had dropped the hint, so the long key was defined but never
 * shown — the notice told the user their settings were local-only without
 * telling them why or how to fix it.
 *
 * The component is driven through the sync-status store; the store is mocked so
 * the scenario is set without a real chrome.storage failure.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { t } from '../../src/shared/i18n';

const status = { failed: false, discarded: false, secretSaveRefused: false };

vi.mock('../../src/shared/store', () => ({
  getSyncWriteStatus: () => status,
  subscribeSyncWriteStatus: () => () => {},
  retrySyncWrite: async () => {},
  dismissSyncDiscarded: () => {},
  dismissSecretSaveRefused: () => {},
}));

import { SyncWriteErrorBanner } from '../../src/app/components/SyncWriteErrorBanner';

describe('SyncWriteErrorBanner', () => {
  beforeEach(() => {
    status.failed = false;
    status.discarded = false;
    status.secretSaveRefused = false;
  });

  it('hides the notice while the write is healthy', () => {
    const { container } = render(<SyncWriteErrorBanner />);
    expect(container.firstChild).toBeNull();
  });

  it('shows the short copy AND the explanation hint when a write failed', () => {
    status.failed = true;
    render(<SyncWriteErrorBanner />);
    expect(screen.getByText(t('storage.syncWriteFailedShort'))).not.toBeNull();
    // The InfoHint trigger (prototype parity): the cause/fix live behind it.
    expect(screen.getByRole('button', { name: t('info.more') })).not.toBeNull();
  });
});
