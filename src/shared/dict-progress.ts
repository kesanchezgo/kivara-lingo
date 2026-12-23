/**
 * R4A.1 — dictionary pack install progress + permission helpers shared by the
 * onboarding step and the Settings tab.
 */
export interface DictPackProgressEvent {
  type: 'DICT_PACK_PROGRESS';
  url: string;
  stage: 'downloading' | 'unzipping' | 'parsing' | 'writing' | 'done' | 'error' | string;
  received?: number;
  total?: number;
  filesDone?: number;
  filesTotal?: number;
  termsParsed?: number;
  fileName?: string;
  error?: string;
}

/** Subscribe to SW progress messages in content panels and extension pages. */
export function subscribeDictPackProgress(
  handler: (event: DictPackProgressEvent) => void,
): () => void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage?.addListener) {
    return () => {};
  }
  const listener = (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as Partial<DictPackProgressEvent>;
    if (msg.type !== 'DICT_PACK_PROGRESS' || typeof msg.url !== 'string') return;
    handler(msg as DictPackProgressEvent);
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => {
    chrome.runtime.onMessage.removeListener?.(listener);
  };
}

/** True when the optional `https://*.r2.dev/*` origin is granted. */
export function isPacksCdnGranted(grantedOrigins: readonly string[]): boolean {
  return grantedOrigins.some((origin) => (
    origin === 'https://*.r2.dev/*'
    || /^https:\/\/[^/]+\.r2\.dev\/\*$/i.test(origin)
  ));
}

/** Human-readable stage line used by both dictionary surfaces. */
export function dictProgressText(
  event: DictPackProgressEvent | null | undefined,
  translate: (key: string, vars?: Record<string, string | number>) => string,
): string {
  if (!event) return '';
  switch (event.stage) {
    case 'downloading': {
      const total = Number(event.total ?? 0);
      const received = Number(event.received ?? 0);
      if (total > 0) {
        const pct = Math.max(0, Math.min(100, Math.round((received / total) * 100)));
        return translate('dict.progressDownloadingPct', { pct });
      }
      return translate('dict.progressDownloading');
    }
    case 'unzipping':
      return translate('dict.progressUnzipping');
    case 'parsing':
      return translate('dict.progressParsing', {
        file: event.fileName ?? '',
        done: Number(event.filesDone ?? 0),
        total: Number(event.filesTotal ?? 0),
      });
    case 'writing':
      return translate('dict.progressWriting', {
        terms: Number(event.termsParsed ?? 0),
      });
    case 'done':
      return translate('dict.progressDone');
    default:
      return event.error ?? '';
  }
}
