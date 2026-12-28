import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_TRACK_TEXT_BYTES,
  downloadDashSubtitleTrack,
  type DashSubtitleTrack,
} from '../../src/content/platform-adapters/dash-subtitle-loader';

const VTT = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello DASH\n';

function trackWith(urls: string[]): DashSubtitleTrack {
  return {
    id: '1',
    representationId: 't1',
    language: 'en',
    fullLanguage: 'en',
    role: 'subtitle',
    label: null,
    segmentUrls: urls,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('R4B.6 DASH subtitle loader network hardening', () => {
  it.each([
    'http://127.0.0.1:8765/sub.vtt',
    'http://192.168.1.1/sub.vtt',
    'file:///etc/passwd',
    'ftp://example.com/sub.vtt',
  ])('rejects non-HTTPS segment URLs without fetching: %s', async (badUrl) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(downloadDashSubtitleTrack(trackWith([badUrl]))).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('downloads HTTPS segments with a timeout signal and parses cues', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (typeof AbortSignal.timeout === 'function') expect(init?.signal).toBeDefined();
      return new Response(VTT, { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const cues = await downloadDashSubtitleTrack(trackWith(['https://cdn.example.com/sub.vtt']));
    expect(cues).toEqual([{ start: 1000, end: 2000, text: 'Hello DASH' }]);
  });

  it('discards a body larger than 8 MB', async () => {
    const huge = 'x'.repeat(MAX_TRACK_TEXT_BYTES + 1);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(huge, { status: 200 })));
    await expect(
      downloadDashSubtitleTrack(trackWith(['https://cdn.example.com/huge.vtt'])),
    ).resolves.toEqual([]);
  });
});
