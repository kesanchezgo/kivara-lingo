/**
 * Light shadowing practice over the active cue (ported from the prototype):
 *
 *  1. Listen to the scene line.
 *  2. Record your repetition with MediaRecorder — or a simulated take when the
 *     environment exposes no microphone (restricted iframe, denied permission).
 *  3. Play the chain [original scene → your take] to compare rhythm and melody.
 *
 * The take lives in RAM only. Closing the bar, changing the cue or unmounting
 * stops timers, the recorder, every stream track, the audio element, the
 * object URL and any in-flight async sequence.
 *
 * Scene playback: when the caller hands in the platform `PlaybackController`
 * plus the cue bounds, the scene is the real video audio. Without them (the
 * content overlay currently exposes no controller to this surface) the scene
 * is spoken with the same `speechSynthesis` path the sentence toolbar uses.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Play, RotateCcw, Volume1, X } from '../../ui/icons';
import { speechText } from '../../shared/study/subtitleText';
import { t } from '../../shared/i18n';
import type { PlaybackController } from '../platform-adapters/types';
import { withDeadline } from './media-wait';

export type ShadowState = 'idle' | 'recording' | 'ready' | 'comparing-scene' | 'comparing-yours';

const WAVE_BARS = [0.45, 0.9, 0.65, 1, 0.55, 0.85];
const MAX_RECORD_MS = 8000;
const SIMULATED_RECORD_MS = 1800;
const SCENE_POLL_MS = 80;
const SCENE_TAIL_MS = 1200;

export interface ShadowingBarProps {
  sentence: string;
  volume?: number;
  /** Cue start in ms, used only with a real playback controller. */
  startMs?: number;
  /** Cue end in ms, used only with a real playback controller. */
  endMs?: number;
  /** The platform controller the overlay owns, when a caller supplies it. */
  playback?: PlaybackController | null;
  onClose: () => void;
}

function mediaRecorderAvailable(): boolean {
  return typeof navigator !== 'undefined'
    && typeof navigator.mediaDevices?.getUserMedia === 'function'
    && typeof MediaRecorder !== 'undefined';
}

export function ShadowingBar({
  sentence,
  volume = 1,
  startMs,
  endMs,
  playback = null,
  onClose,
}: ShadowingBarProps) {
  const [phase, setPhase] = useState<ShadowState>('idle');
  const [simulated, setSimulated] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const playerRef = useRef<HTMLAudioElement | null>(null);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  /** Resolvers of awaits that cleanup must release (sleep, speech, playback). */
  const pendingRef = useRef<Set<() => void>>(new Set());
  const mountedRef = useRef(true);
  const opSeqRef = useRef(0);
  const playbackRef = useRef<PlaybackController | null>(playback);
  playbackRef.current = playback;
  /** TRUE while the controller is playing because of this bar. */
  const ownsSceneRef = useRef(false);

  const cleanSentence = speechText(sentence);
  const safeVol = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1;

  const clearTimers = useCallback(() => {
    timersRef.current.forEach(clearTimeout);
    timersRef.current.clear();
  }, []);

  const releasePending = useCallback(() => {
    const pending = pendingRef.current;
    pendingRef.current = new Set();
    pending.forEach((resolve) => resolve());
  }, []);

  const stopStream = useCallback(() => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null;
      recorder.ondataavailable = null;
      try {
        recorder.stop();
      } catch {
        /* already stopped by the platform */
      }
    }
    recorderRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  const stopPlayback = useCallback(() => {
    const audio = playerRef.current;
    if (audio) {
      try {
        audio.pause();
      } catch {
        /* a detached element throws; nothing to pause */
      }
      audio.onended = null;
      audio.onerror = null;
      playerRef.current = null;
    }
    if (ownsSceneRef.current) {
      ownsSceneRef.current = false;
      try {
        playbackRef.current?.pause();
      } catch {
        /* the platform may already be gone */
      }
    }
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    } catch {
      /* no speech synthesis: nothing to cancel */
    }
  }, []);

  const revokeAudio = useCallback(() => {
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
  }, []);

  const teardown = useCallback(() => {
    opSeqRef.current += 1;
    clearTimers();
    releasePending();
    stopStream();
    stopPlayback();
    revokeAudio();
  }, [clearTimers, releasePending, stopStream, stopPlayback, revokeAudio]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      teardown();
    };
  }, [teardown]);

  // A new cue while the bar stays mounted starts from a clean slate: the old
  // take and the old recording belong to the previous line.
  useEffect(() => {
    teardown();
    setPhase('idle');
    setSimulated(false);
  }, [sentence, teardown]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      teardown();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, teardown]);

  const sleep = useCallback((ms: number): Promise<void> => new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      pendingRef.current.delete(done);
      resolve();
    };
    const id = setTimeout(() => {
      timersRef.current.delete(id);
      done();
    }, ms);
    timersRef.current.add(id);
    pendingRef.current.add(done);
  }), []);

  const speakLine = useCallback((rate = 1, pitch = 1): Promise<void> => {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        pendingRef.current.delete(done);
        resolve();
      };
      pendingRef.current.add(done);
      try {
        if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
          const id = setTimeout(() => {
            timersRef.current.delete(id);
            done();
          }, 1300);
          timersRef.current.add(id);
          return;
        }
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(cleanSentence);
        utter.lang = 'en-US';
        utter.rate = rate;
        utter.pitch = pitch;
        utter.volume = safeVol;
        utter.onend = done;
        utter.onerror = done;
        const fallback = setTimeout(() => {
          timersRef.current.delete(fallback);
          done();
        }, Math.max(1800, cleanSentence.length * 95));
        timersRef.current.add(fallback);
        window.speechSynthesis.speak(utter);
      } catch {
        done();
      }
    });
  }, [cleanSentence, safeVol]);

  /** Play the scene: real cue bounds when a controller exists, voice otherwise. */
  const playScene = useCallback(async (seq: number): Promise<void> => {
    const controller = playbackRef.current;
    const hasBounds = typeof startMs === 'number' && Number.isFinite(startMs)
      && typeof endMs === 'number' && Number.isFinite(endMs)
      && endMs > startMs;
    if (!controller || !hasBounds) {
      await speakLine(1, 1);
      return;
    }
    const from = startMs as number;
    const to = endMs as number;
    // El presupuesto de la escena: lo que duraría (más la cola) es lo máximo
    // que puede tardar en arrancar sin que la práctica se quede esperando.
    const sceneBudgetMs = Math.max(1_000, to - from) + SCENE_TAIL_MS;
    try {
      stopPlayback();
      ownsSceneRef.current = true;
      await controller.seek(from);
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      try {
        // El arranque va ACOTADO: `play()` no resuelve hasta que el vídeo
        // reproduce de verdad, así que una fuente atascada lo deja pendiente
        // para siempre y la barra se quedaba ocupada («comparando…») sin salida
        // (mismo mecanismo que el guardado, ver media-wait.ts).
        await withDeadline(controller.play(), sceneBudgetMs, 'la escena no arrancó');
      } catch (err) {
        // Un arranque tardío del sitio no debe sonar encima de la voz del
        // respaldo; en el caso del seek rechazado no se toca la reproducción.
        try {
          controller.pause();
        } catch {
          /* nothing to pause */
        }
        throw err;
      }
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      const deadline = Date.now() + sceneBudgetMs;
      for (;;) {
        if (!mountedRef.current || opSeqRef.current !== seq) return;
        if (Date.now() > deadline) break;
        let now = Number.NaN;
        try {
          now = controller.currentTimeMs();
        } catch {
          break;
        }
        if (!Number.isFinite(now) || now >= to) break;
        await sleep(SCENE_POLL_MS);
      }
    } catch {
      // The platform refused the seek (Netflix without its player API), or the
      // player never started: fall back to the voice so the practice stays
      // usable instead of leaving the bar busy forever.
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      ownsSceneRef.current = false;
      await speakLine(1, 1);
    } finally {
      if (ownsSceneRef.current) {
        ownsSceneRef.current = false;
        try {
          playbackRef.current?.pause();
        } catch {
          /* nothing to pause */
        }
      }
    }
  }, [endMs, sleep, speakLine, startMs, stopPlayback]);

  const playRecording = useCallback((vol: number): Promise<void> => {
    return new Promise((resolve) => {
      const url = audioUrlRef.current;
      if (!url) {
        resolve();
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        pendingRef.current.delete(done);
        playerRef.current = null;
        resolve();
      };
      pendingRef.current.add(done);
      try {
        const audio = new Audio(url);
        audio.volume = vol;
        audio.onended = done;
        audio.onerror = done;
        playerRef.current = audio;
        void audio.play().catch(done);
      } catch {
        done();
      }
    });
  }, []);

  const startRecording = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const seq = ++opSeqRef.current;
    clearTimers();
    releasePending();
    stopPlayback();
    stopStream();
    revokeAudio();
    setSimulated(false);

    if (mediaRecorderAvailable()) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!mountedRef.current || opSeqRef.current !== seq) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        const chunks: BlobPart[] = [];
        const recorder = new MediaRecorder(stream);
        recorderRef.current = recorder;
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onstop = () => {
          stream.getTracks().forEach((track) => track.stop());
          if (streamRef.current === stream) streamRef.current = null;
          if (!mountedRef.current || opSeqRef.current !== seq) return;
          if (chunks.length > 0) {
            const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
            audioUrlRef.current = URL.createObjectURL(blob);
          }
          setPhase('ready');
        };
        recorder.start();
        setPhase('recording');
        const capId = setTimeout(() => {
          timersRef.current.delete(capId);
          if (recorder.state !== 'inactive') {
            try {
              recorder.stop();
            } catch {
              /* already stopped */
            }
          }
        }, MAX_RECORD_MS);
        timersRef.current.add(capId);
        return;
      } catch {
        // Permission denied, no device or a restricted iframe: fall through to
        // the simulated take instead of leaving the practice dead.
        stopStream();
        if (!mountedRef.current || opSeqRef.current !== seq) return;
      }
    }

    setSimulated(true);
    setPhase('recording');
    const simId = setTimeout(() => {
      timersRef.current.delete(simId);
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      setPhase('ready');
    }, SIMULATED_RECORD_MS);
    timersRef.current.add(simId);
  };

  const stopRecordingNow = (e: React.MouseEvent) => {
    e.stopPropagation();
    clearTimers();
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
        return;
      } catch {
        // The recorder refused to stop: drop the stream so no mic stays hot.
        stopStream();
      }
    }
    opSeqRef.current += 1;
    setPhase('ready');
  };

  const compareTake = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const seq = ++opSeqRef.current;
    clearTimers();
    releasePending();
    stopPlayback();
    setPhase('comparing-scene');
    await playScene(seq);
    if (!mountedRef.current || opSeqRef.current !== seq) return;
    setPhase('comparing-yours');

    if (audioUrlRef.current) {
      await playRecording(safeVol);
    } else {
      await speakLine(0.94, 0.92);
    }
    if (!mountedRef.current || opSeqRef.current !== seq) return;
    setPhase('ready');
  };

  const listenScene = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const seq = ++opSeqRef.current;
    clearTimers();
    releasePending();
    stopPlayback();
    await playScene(seq);
  };

  const handleClose = (e: React.MouseEvent) => {
    e.stopPropagation();
    teardown();
    onClose();
  };

  const busy = phase === 'recording' || phase === 'comparing-scene' || phase === 'comparing-yours';

  return (
    <div
      role="region"
      aria-label={t('shadow.label')}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      data-chrome=""
      className="kvl-cinema-pill kvl-pop-up-center absolute -top-12 z-20 flex max-w-[calc(100vw-32px)] items-center gap-1.5 overflow-x-auto whitespace-nowrap !border-indigo-400/40 px-2 py-1 rounded-full"
    >
      <span className="kvl-control-text inline-flex items-center gap-1.5 pl-1.5 pr-1 text-[11.5px] font-semibold text-indigo-300">
        <Mic size={13} />
        <span>{t('shadow.label')}</span>
      </span>
      <div className="h-3.5 w-px bg-white/[0.12]" />

      <button
        type="button"
        onClick={(e) => void listenScene(e)}
        disabled={busy}
        className="kvl-control-text flex h-7 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium text-zinc-200 outline-none kvl-press hover:bg-white/[0.08] hover:text-white disabled:opacity-45 focus-visible:ring-2 focus-visible:ring-indigo-500/50"
        title={t('overlay.playSentenceTitle')}
      >
        <Volume1 size={13} />
        <span>{t('shadow.listenScene')}</span>
      </button>

      <span key={phase} className="kvl-stage-swap inline-flex items-center gap-1.5">
        {phase === 'idle' && (
          <button
            type="button"
            onClick={(e) => void startRecording(e)}
            className="kvl-control-text flex h-7 items-center gap-1.5 rounded-full bg-indigo-600 px-3 text-[12px] font-semibold text-white shadow-[0_1px_2px_rgba(0,0,0,0.38)] outline-none ring-1 ring-inset ring-indigo-400/25 kvl-press hover:bg-indigo-500 focus-visible:ring-2 focus-visible:ring-indigo-400/70"
          >
            <Mic size={12.5} weight="fill" />
            <span>{t('shadow.record')}</span>
          </button>
        )}

        {phase === 'recording' && (
          <>
            <span className="inline-flex items-center gap-2 px-2 text-[11.5px] font-medium text-rose-200">
              <span aria-hidden="true" className="inline-flex h-3 items-end gap-[2.5px]">
                {WAVE_BARS.map((height, index) => (
                  <span
                    key={index}
                    className="w-[2px] animate-pulse rounded-full bg-rose-400"
                    style={{
                      height: `${height * 11}px`,
                      animationDuration: `${0.7 + (index % 3) * 0.15}s`,
                      animationDelay: `${index * 55}ms`,
                    }}
                  />
                ))}
              </span>
              <span>{t('shadow.recording')}</span>
            </span>
            {simulated && (
              <span className="text-[11px] font-medium text-amber-200/90">{t('shadow.simNote')}</span>
            )}
            <button
              type="button"
              onClick={stopRecordingNow}
              className="kvl-control-text h-7 rounded-full bg-rose-500/20 px-2.5 text-[11.5px] font-semibold text-rose-200 outline-none ring-1 ring-inset ring-rose-400/40 kvl-press hover:bg-rose-500/30 hover:text-white focus-visible:ring-2 focus-visible:ring-indigo-500/50"
            >
              {t('shadow.stop')}
            </button>
          </>
        )}

        {(phase === 'comparing-scene' || phase === 'comparing-yours') && (
          <span className="kvl-control-text inline-flex h-7 items-center gap-1.5 rounded-full bg-indigo-500/20 px-2.5 text-[11.5px] font-semibold text-indigo-200 ring-1 ring-inset ring-indigo-400/35">
            <Play size={11} fill="currentColor" />
            <span>{phase === 'comparing-scene' ? t('shadow.playingScene') : t('shadow.playingYours')}</span>
          </span>
        )}

        {phase === 'ready' && (
          <>
            <button
              type="button"
              onClick={(e) => void compareTake(e)}
              title={simulated ? t('shadow.simNote') : undefined}
              className="kvl-control-text flex h-7 items-center gap-1.5 rounded-full bg-indigo-600 px-3 text-[12px] font-semibold text-white shadow-[0_1px_2px_rgba(0,0,0,0.38)] outline-none ring-1 ring-inset ring-indigo-400/25 kvl-press hover:bg-indigo-500 focus-visible:ring-2 focus-visible:ring-indigo-400/70"
            >
              <Play size={11.5} fill="currentColor" />
              <span>{t('shadow.compare')}</span>
            </button>
            {simulated && (
              <span className="text-[11px] font-medium text-amber-200/90">{t('shadow.simNote')}</span>
            )}
            <button
              type="button"
              onClick={(e) => void startRecording(e)}
              title={t('shadow.rerecord')}
              aria-label={t('shadow.rerecord')}
              className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-300 outline-none kvl-press hover:bg-white/[0.08] hover:text-white focus-visible:ring-2 focus-visible:ring-indigo-500/50"
            >
              <RotateCcw size={13} />
            </button>
          </>
        )}
      </span>

      <button
        type="button"
        onClick={handleClose}
        title={t('shadow.close')}
        aria-label={t('shadow.close')}
        className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 outline-none kvl-press hover:bg-white/[0.08] hover:text-white focus-visible:ring-2 focus-visible:ring-indigo-500/50"
      >
        <X size={12} weight="bold" />
      </button>
    </div>
  );
}
