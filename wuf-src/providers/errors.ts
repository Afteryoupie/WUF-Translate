export type WufProviderErrorCode =
  | 'TIMEOUT'
  | 'ABORTED'
  | 'HTTP_ERROR'
  | 'CONTENT_REJECTED'
  | 'INVALID_RESPONSE'
  | 'CONFIG_ERROR'
  | 'WATCHDOG_ERROR';

export class WufProviderError extends Error {
  readonly code: WufProviderErrorCode;
  readonly status?: number;
  readonly provider: string;

  constructor(
    message: string,
    options: {
      code: WufProviderErrorCode;
      provider: string;
      status?: number;
      cause?: unknown;
    },
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'WufProviderError';
    this.code = options.code;
    this.provider = options.provider;
    this.status = options.status;
  }
}

export async function fetchWithTimeoutAndCancel(
  url: string,
  init: RequestInit,
  options: {
    timeoutMs: number;
    signal?: AbortSignal;
    provider: string;
  },
): Promise<Response> {
  const { timeoutMs, signal, provider } = options;
  const cancelled = () => new WufProviderError('Request was cancelled by caller', { code: 'ABORTED', provider });
  if (signal?.aborted) throw cancelled();

  const controller = new AbortController();
  let termination: WufProviderError | undefined;
  let rejectTermination!: (err: WufProviderError) => void;
  const stopped = new Promise<never>((_, reject) => { rejectTermination = reject; });
  // Cancellation can happen in the gap between headers and body consumption.
  stopped.catch(() => {});

  let cleaned = false;
  function cleanup() {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', onCallerAbort);
  }
  function stop(error: WufProviderError, reason: unknown) {
    if (termination) return;
    termination = error;
    cleanup();
    rejectTermination(error);
    controller.abort(reason);
  }
  const onCallerAbort = () => stop(cancelled(), signal?.reason);
  const timer = setTimeout(() => stop(
    new WufProviderError(`Request timed out after ${timeoutMs}ms`, { code: 'TIMEOUT', provider }),
    new DOMException('TimeoutError', 'TimeoutError'),
  ), timeoutMs);
  (timer as { unref?: () => void }).unref?.();
  signal?.addEventListener('abort', onCallerAbort, { once: true });

  let response: Response;
  try {
    response = await Promise.race([fetch(url, { ...init, signal: controller.signal }), stopped]);
  } catch (err) {
    cleanup();
    if (termination) throw termination;
    if (err instanceof WufProviderError) throw err;
    throw new WufProviderError(err instanceof Error ? err.message : String(err), {
      code: 'HTTP_ERROR', provider, cause: err,
    });
  }

  for (const name of ['json', 'text', 'arrayBuffer', 'blob', 'formData', 'bytes'] as const) {
    const read = response[name]?.bind(response);
    if (typeof read !== 'function') continue;
    Object.defineProperty(response, name, {
      configurable: true,
      value: async () => {
        try {
          if (termination) throw termination;
          if (signal?.aborted) throw cancelled();
          return await Promise.race([read(), stopped]);
        } finally {
          cleanup();
        }
      },
    });
  }
  if (response.body && typeof response.body.cancel === 'function') {
    const originalCancel = response.body.cancel.bind(response.body);
    Object.defineProperty(response.body, 'cancel', {
      value: (reason?: unknown) => {
        cleanup();
        return originalCancel(reason);
      },
      configurable: true,
    });
  }
  return response;
}

export async function extractHttpErrorMessage(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text.trim()) {
      return `HTTP ${response.status}`;
    }
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        const errField = parsed.error;
        if (typeof errField === 'string' && errField.trim()) {
          return errField.trim();
        }
        if (errField && typeof errField === 'object') {
          const msg = (errField as { message?: unknown }).message;
          if (typeof msg === 'string' && msg.trim()) {
            return msg.trim();
          }
        }
        if (typeof parsed.message === 'string' && parsed.message.trim()) {
          return parsed.message.trim();
        }
      }
    } catch {
      // Not JSON; fall through to plain text preview
    }
    return `HTTP ${response.status}: ${text.slice(0, 240).trim()}`;
  } catch (err) {
    if (err instanceof WufProviderError && (err.code === 'TIMEOUT' || err.code === 'ABORTED')) {
      throw err;
    }
    return `HTTP ${response.status}`;
  }
}
