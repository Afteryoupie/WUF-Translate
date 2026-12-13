import type { MergedAsrSentence } from './youtube-pipeline.ts';
import { computeSubtitleLookaheadMs, selectNextSubtitleSentence } from './subtitle-scheduler.ts';

export type SubtitleWorkerEngine = 'openai-compat-local' | 'google-translate';

export interface WorkerSentence extends MergedAsrSentence {
  id: string;
}

export interface SubtitleSession {
  generation: number;
  engine: SubtitleWorkerEngine;
  sentences: readonly WorkerSentence[];
  sourceLanguage?: string;
  targetLanguage?: string;
  modelOverride?: string;
}

export type WorkerResult =
  | { ok: true; translation: string; intentionalEmpty?: boolean }
  | { ok: false; error: { code: string; status?: number } };

export interface SubtitleDiagnosticEvent {
  type: 'dispatch' | 'success' | 'failure' | 'first-active-cue' | 'seek-first-cue';
  generation: number;
  sentenceId: string;
  startMs: number;
  attempt: number;
  elapsedMs?: number;
  outcome?: 'translated' | 'intentional-empty' | 'retryable-error' | 'terminal-error';
  errorCode?: string;
  activationToDisplayMs?: number;
  captionsToDisplayMs?: number;
}

export interface SubtitleWorkerDeps {
  getPlayback(): { nowMs: number; playbackRate: number };
  now(): number;
  setTimer(callback: () => void, delayMs: number): unknown;
  clearTimer(handle: unknown): void;
  capacity(engine: string): number;
  translate(sentence: WorkerSentence, session: SubtitleSession): Promise<WorkerResult>;
  onResult(
    sentence: WorkerSentence,
    result: Extract<WorkerResult, { ok: true }>,
    generation: number,
  ): void;
  onError(
    sentence: WorkerSentence,
    error: Extract<WorkerResult, { ok: false }>['error'],
    generation: number,
  ): void;
  onDiagnostic(event: SubtitleDiagnosticEvent): void;
}

export type WorkerSentenceStatus = 'pending' | 'in-flight' | 'done' | 'failed';

export interface SubtitleWorker {
  wake(): void;
  replaceSession(session: SubtitleSession): void;
  stop(): void;
  dispose(): void;
  getSentenceStatus(id: string): WorkerSentenceStatus | undefined;
}

interface InternalSentenceState {
  attempts: number;
  timeoutRetries: number;
  retryAtMs: number;
  status: 'pending' | 'done' | 'failed';
}

interface EngineRuntimeState {
  consecutiveFailures: number;
  backoffLevel: number;
  cooldownUntilMs: number;
  probeMode: boolean;
  breakerEpoch: number;
}

const MAX_SENTENCE_ATTEMPTS = 3;
const RETRY_DELAY_FIRST_MS = 1000;
const RETRY_DELAY_SECOND_MS = 3000;
const RATE_LIMIT_MIN_COOLDOWN_MS = 3000;
const BREAKER_BACKOFF_STEPS_MS = [5000, 10_000, 30_000] as const;

const UNRECOVERABLE_CODES = new Set([
  'CONFIG_ERROR',
  'SEND_MESSAGE_FAILED',
  'RUNTIME_UNAVAILABLE',
  'INTERNAL_ERROR',
]);

function isUnrecoverableError(error: { code: string; status?: number }): boolean {
  if (error.status === 401 || error.status === 403) return true;
  return UNRECOVERABLE_CODES.has(error.code);
}

function isBreakerEligibleError(error: { code: string; status?: number }): boolean {
  if (error.code === 'WATCHDOG_ERROR') return true;
  if (error.code === 'HTTP_ERROR') {
    if (error.status === undefined) return true;
    if (error.status >= 500 && error.status <= 599) return true;
  }
  return false;
}

function getBreakerBackoffMs(level: number): number {
  const idx = Math.max(0, Math.min(BREAKER_BACKOFF_STEPS_MS.length - 1, level - 1));
  return BREAKER_BACKOFF_STEPS_MS[idx];
}

function safeCall(fn: () => void): void {
  try {
    fn();
  } catch {
    // UI or diagnostic callback exceptions must never fail translation or leak slots
  }
}

export function createSubtitleWorker(deps: SubtitleWorkerDeps): SubtitleWorker {
  let currentSession: SubtitleSession | null = null;
  let highestGeneration = 0;
  let disposed = false;
  let haltedForSession = false;

  // Per-session sentence states
  let sentenceStates = new Map<string, InternalSentenceState>();

  // Long-lived across sessions: in-flight work keys (`${generation}:${sentenceId}`), per-engine active counts, and per-engine circuit breaker state
  const inFlightWorkKeys = new Set<string>();
  const activeCountByEngine = new Map<string, number>();
  const engineStates = new Map<string, EngineRuntimeState>();
  let orderedEndpoints = false;
  let timer: { handle: unknown } | undefined;

  let isWaking = false;
  let wakeRequested = false;

  const getEngineState = (engine: string): EngineRuntimeState => {
    let st = engineStates.get(engine);
    if (!st) {
      st = {
        consecutiveFailures: 0,
        backoffLevel: 0,
        cooldownUntilMs: 0,
        probeMode: false,
        breakerEpoch: 0,
      };
      engineStates.set(engine, st);
    }
    return st;
  };

  const clearWakeTimer = () => {
    if (!timer) return;
    const { handle } = timer;
    timer = undefined;
    safeCall(() => deps.clearTimer(handle));
  };

  const makeWorkKey = (generation: number, sentenceId: string): string =>
    `${generation}:${sentenceId}`;

  const getActiveCount = (engine: string): number =>
    activeCountByEngine.get(engine) ?? 0;

  const incrementActiveCount = (engine: string): void => {
    activeCountByEngine.set(engine, getActiveCount(engine) + 1);
  };

  const decrementActiveCount = (engine: string): void => {
    const next = Math.max(0, getActiveCount(engine) - 1);
    if (next === 0) {
      activeCountByEngine.delete(engine);
    } else {
      activeCountByEngine.set(engine, next);
    }
  };

  const isSessionActive = (generation: number): boolean =>
    !disposed &&
    !haltedForSession &&
    currentSession !== null &&
    currentSession.generation === generation;

  const getEffectiveCapacity = (engine: string): number => {
    const rawCap = Math.max(0, deps.capacity(engine));
    const engState = getEngineState(engine);
    return engState.probeMode ? Math.min(1, rawCap) : rawCap;
  };

  const dispatchOne = (session: SubtitleSession, sentence: WorkerSentence): void => {
    const gen = session.generation;
    const engine = session.engine;
    const workKey = makeWorkKey(gen, sentence.id);
    const state = sentenceStates.get(sentence.id);
    if (!state) return;

    const engState = getEngineState(engine);
    const dispatchEpoch = engState.breakerEpoch;
    const wasProbeDispatch = engState.probeMode;

    // Synchronously reserve slot, mark in-flight, and increment attempts BEFORE external calls
    incrementActiveCount(engine);
    inFlightWorkKeys.add(workKey);
    state.attempts += 1;
    const attemptNumber = state.attempts;
    const dispatchTimeMs = deps.now();

    safeCall(() =>
      deps.onDiagnostic({
        type: 'dispatch',
        generation: gen,
        sentenceId: sentence.id,
        startMs: sentence.startMs,
        attempt: attemptNumber,
      }),
    );

    const finishAttempt = (rawResult: WorkerResult) => {
      try {
        if (!isSessionActive(gen)) {
          return;
        }
        const clockNow = deps.now();
        const elapsedMs = Math.max(0, clockNow - dispatchTimeMs);
        const currentState = sentenceStates.get(sentence.id);
        if (!currentState) return;

        let normalizedResult: WorkerResult = rawResult;
        if (
          !rawResult ||
          typeof rawResult !== 'object' ||
          typeof rawResult.ok !== 'boolean'
        ) {
          normalizedResult = { ok: false, error: { code: 'INTERNAL_ERROR' } };
        } else if (rawResult.ok) {
          const trimmed = String(rawResult.translation ?? '').trim();
          if (!rawResult.intentionalEmpty && !trimmed) {
            normalizedResult = { ok: false, error: { code: 'INVALID_RESPONSE' } };
          }
        }

        if (normalizedResult.ok) {
          currentState.status = 'done';
          currentState.retryAtMs = 0;
          inFlightWorkKeys.delete(workKey);

          if (engState.probeMode) {
            if (wasProbeDispatch && dispatchEpoch === engState.breakerEpoch) {
              engState.probeMode = false;
              engState.consecutiveFailures = 0;
              engState.backoffLevel = 0;
            }
          } else if (dispatchEpoch === engState.breakerEpoch) {
            engState.consecutiveFailures = 0;
          }

          safeCall(() =>
            deps.onDiagnostic({
              type: 'success',
              generation: gen,
              sentenceId: sentence.id,
              startMs: sentence.startMs,
              attempt: attemptNumber,
              elapsedMs,
              outcome: normalizedResult.intentionalEmpty ? 'intentional-empty' : 'translated',
            }),
          );
          safeCall(() => deps.onResult(sentence, normalizedResult, gen));
          return;
        }

        const error = normalizedResult.error ?? { code: 'INTERNAL_ERROR' };
        inFlightWorkKeys.delete(workKey);

        if (isUnrecoverableError(error)) {
          currentState.status = 'failed';
          currentState.retryAtMs = 0;
          haltedForSession = true;
          clearWakeTimer();
          safeCall(() =>
            deps.onDiagnostic({
              type: 'failure',
              generation: gen,
              sentenceId: sentence.id,
              startMs: sentence.startMs,
              attempt: attemptNumber,
              elapsedMs,
              outcome: 'terminal-error',
              errorCode: error.code,
            }),
          );
          safeCall(() => deps.onError(sentence, error, gen));
          return;
        }

        // Engine-level rate-limit / circuit-breaker transitions
        const advanceBreakerBackoff = () => {
          engState.probeMode = true;
          engState.backoffLevel = Math.min(3, Math.max(1, engState.backoffLevel + 1));
          engState.breakerEpoch += 1;
          engState.cooldownUntilMs = Math.max(
            engState.cooldownUntilMs,
            clockNow + getBreakerBackoffMs(engState.backoffLevel),
          );
        };

        if (error.status === 429) {
          engState.probeMode = true;
          engState.breakerEpoch += 1;
          engState.cooldownUntilMs = Math.max(
            engState.cooldownUntilMs,
            clockNow + RATE_LIMIT_MIN_COOLDOWN_MS,
          );
        } else if (isBreakerEligibleError(error)) {
          if (engState.probeMode) {
            if (wasProbeDispatch && dispatchEpoch === engState.breakerEpoch) {
              advanceBreakerBackoff();
            }
          } else {
            engState.consecutiveFailures += 1;
            if (engState.consecutiveFailures >= 3) {
              advanceBreakerBackoff();
            }
          }
        }

        // Sentence-level retry state transition BEFORE calling onError
        let retry = currentState.attempts < MAX_SENTENCE_ATTEMPTS &&
          error.code !== 'ABORTED' && error.code !== 'CONTENT_REJECTED';
        if (retry && error.code === 'TIMEOUT' && engine === 'openai-compat-local') {
          const { nowMs, playbackRate } = deps.getPlayback();
          const currentMs = Number.isFinite(nowMs) ? nowMs : 0;
          retry = currentState.timeoutRetries === 0 && sentence.endMs > currentMs &&
            sentence.startMs <= currentMs + computeSubtitleLookaheadMs(playbackRate);
          if (retry) currentState.timeoutRetries++;
        }
        currentState.status = retry ? 'pending' : 'failed';
        currentState.retryAtMs = retry
          ? clockNow + (currentState.attempts === 1 ? RETRY_DELAY_FIRST_MS : RETRY_DELAY_SECOND_MS)
          : 0;

        safeCall(() =>
          deps.onDiagnostic({
            type: 'failure',
            generation: gen,
            sentenceId: sentence.id,
            startMs: sentence.startMs,
            attempt: attemptNumber,
            elapsedMs,
            outcome: currentState.status === 'failed' ? 'terminal-error' : 'retryable-error',
            errorCode: error.code,
          }),
        );
        safeCall(() => deps.onError(sentence, error, gen));
      } finally {
        inFlightWorkKeys.delete(makeWorkKey(gen, sentence.id));
        decrementActiveCount(engine);
        if (!disposed && !haltedForSession && currentSession !== null) {
          wake();
        }
      }
    };

    try {
      const maybePromise = deps.translate(sentence, session);
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(
          (res) => finishAttempt(res),
          () => finishAttempt({ ok: false, error: { code: 'INTERNAL_ERROR' } }),
        );
      } else {
        Promise.resolve().then(() =>
          finishAttempt({ ok: false, error: { code: 'INTERNAL_ERROR' } }),
        );
      }
    } catch {
      Promise.resolve().then(() =>
        finishAttempt({ ok: false, error: { code: 'INTERNAL_ERROR' } }),
      );
    }
  };

  const evaluateLoop = (): void => {
    while (!disposed && !haltedForSession && currentSession !== null) {
      wakeRequested = false;
      const session = currentSession;
      const engine = session.engine;
      clearWakeTimer();
      if (getActiveCount(engine) >= getEffectiveCapacity(engine)) break;

      const { nowMs, playbackRate } = deps.getPlayback();
      const clockNow = deps.now();
      const { cooldownUntilMs } = getEngineState(engine);
      let earliest = Infinity;
      const next = selectNextSubtitleSentence(session.sentences, nowMs, playbackRate, candidate => {
        const state = sentenceStates.get(candidate.id);
        if (state?.status !== 'pending' || inFlightWorkKeys.has(makeWorkKey(session.generation, candidate.id))) {
          return false;
        }
        const ready = Math.max(state.retryAtMs, cooldownUntilMs);
        earliest = Math.min(earliest, ready);
        return ready <= clockNow;
      }, orderedEndpoints);

      if (!next) {
        if (Number.isFinite(earliest) && earliest > clockNow) {
          const scheduled = { handle: deps.setTimer(() => {
            if (timer !== scheduled) return;
            timer = undefined;
            wake();
          }, earliest - clockNow) };
          timer = scheduled;
        }
        break;
      }
      dispatchOne(session, next);
    }
  };

  const wake = (): void => {
    if (disposed || haltedForSession || currentSession === null) return;
    if (isWaking) {
      wakeRequested = true;
      return;
    }
    isWaking = true;
    try {
      do {
        wakeRequested = false;
        evaluateLoop();
      } while (wakeRequested && !disposed && !haltedForSession && currentSession !== null);
    } finally {
      isWaking = false;
    }
  };

  const replaceSession = (session: SubtitleSession): void => {
    if (disposed) return;
    if (!session || !Number.isFinite(session.generation)) return;
    if (session.generation <= highestGeneration) return;

    highestGeneration = session.generation;
    clearWakeTimer();
    currentSession = {
      ...session,
      sentences: [...session.sentences],
    };
    haltedForSession = false;
    sentenceStates = new Map<string, InternalSentenceState>();
    orderedEndpoints = true;
    let previous: WorkerSentence | undefined;
    for (const s of currentSession.sentences) {
      orderedEndpoints &&= s.startMs < s.endMs && (!previous ||
        (previous.startMs <= s.startMs && previous.endMs <= s.endMs));
      previous = s;
      sentenceStates.set(s.id, {
        attempts: 0,
        timeoutRetries: 0,
        retryAtMs: 0,
        status: 'pending',
      });
    }
    wake();
  };

  const stop = (): void => {
    if (disposed) return;
    clearWakeTimer();
    currentSession = null;
    haltedForSession = false;
    sentenceStates.clear();
  };

  const dispose = (): void => {
    if (disposed) return;
    clearWakeTimer();
    currentSession = null;
    haltedForSession = true;
    sentenceStates.clear();
    disposed = true;
  };

  const getSentenceStatus = (id: string): WorkerSentenceStatus | undefined => {
    if (disposed || currentSession === null) return undefined;
    const st = sentenceStates.get(id);
    if (!st) return undefined;
    if (inFlightWorkKeys.has(makeWorkKey(currentSession.generation, id))) {
      return 'in-flight';
    }
    return st.status;
  };

  return {
    wake,
    replaceSession,
    stop,
    dispose,
    getSentenceStatus,
  };
}
