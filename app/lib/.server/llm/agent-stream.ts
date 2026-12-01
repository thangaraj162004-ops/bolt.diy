import {
  generateId,
  ToolChoiceViolationError,
  wrapLanguageModel,
  type LanguageModel,
  type StreamTextOnErrorRetryCallback,
} from 'ai';

const DEFAULT_ATTEMPT_LIMITS = { firstMs: 120_000, idleMs: 120_000, attemptMs: 300_000 };
const MAX_RECOVERY_ATTEMPTS = 2;
const MAX_RECOVERED_CALLS = 8;

/** Recover complete JSON calls to available tools or retry once. Effects still use normal validation and approvals. */
export function withAgentToolCallRecovery(model: LanguageModel, onRetry: () => void) {
  if (typeof model === 'string') {
    return model;
  }

  const normalized = wrapLanguageModel({ model, middleware: [] });

  const doStream = async (params: Parameters<typeof normalized.doStream>[0]) => {
    const choice = params.toolChoice;

    if (!choice || (choice.type !== 'required' && choice.type !== 'tool')) {
      return normalized.doStream(params);
    }

    const cancellation = new AbortController();

    const abortSignal = params.abortSignal
      ? AbortSignal.any([params.abortSignal, cancellation.signal])
      : cancellation.signal;

    const initial = await normalized.doStream({ ...params, abortSignal });
    type Part = Awaited<ReturnType<typeof normalized.doStream>>['stream'] extends ReadableStream<infer T> ? T : never;

    let reader: ReadableStreamDefaultReader<Part> | undefined;
    let cancelled = false;

    return {
      ...initial,
      stream: new ReadableStream<Part>({
        async start(controller) {
          try {
            for (let attempt = 0; attempt < MAX_RECOVERY_ATTEMPTS && !cancelled; attempt++) {
              const correction =
                'Your previous response did not call a required tool. Use the supplied native tools interface now. Do not print JSON or function calls as text. Follow the tool schema exactly.';
              const retryPrompt =
                params.prompt[0]?.role === 'system'
                  ? [
                      { ...params.prompt[0], content: `${params.prompt[0].content}\n\n${correction}` },
                      ...params.prompt.slice(1),
                    ]
                  : [{ role: 'system' as const, content: correction }, ...params.prompt];

              const result =
                attempt === 0 ? initial : await normalized.doStream({ ...params, prompt: retryPrompt, abortSignal });

              if (cancelled) {
                await result.stream.cancel();
                return;
              }

              reader = result.stream.getReader();

              const buffered: Part[] = [];

              let satisfied = false;
              let failed = false;
              let finished = false;

              while (!cancelled) {
                const { done, value } = await reader.read();

                if (done) {
                  break;
                }

                if (value.type === 'tool-call' && (choice.type === 'required' || value.toolName === choice.toolName)) {
                  satisfied = true;
                }

                if (satisfied) {
                  for (const part of buffered.splice(0)) {
                    controller.enqueue(part);
                  }
                  controller.enqueue(value);
                } else {
                  buffered.push(value);
                }

                failed ||= value.type === 'error';

                if (value.type === 'finish') {
                  finished = true;
                  void reader.cancel().catch(() => undefined);
                  break;
                }
              }

              reader.releaseLock();
              reader = undefined;

              if (cancelled) {
                return;
              }

              if (finished && !satisfied && !failed) {
                const text = buffered
                  .filter((part) => part.type === 'text-delta')
                  .map((part) => part.delta)
                  .join('');

                const calls = recoverJsonToolCalls(text, params.tools, choice);
                const finish = buffered.find((part) => part.type === 'finish');

                if (calls.length && finish?.type === 'finish') {
                  for (const part of buffered.filter(
                    (part) => !part.type.startsWith('text-') && part.type !== 'finish',
                  )) {
                    controller.enqueue(part);
                  }

                  for (const call of calls) {
                    controller.enqueue({
                      type: 'tool-call',
                      toolCallId: generateId(),
                      toolName: call.name,
                      input: JSON.stringify(call.input),
                      providerMetadata: { ca: { recoveredFromText: true } },
                    });
                  }
                  controller.enqueue({
                    ...finish,
                    finishReason: { unified: 'tool-calls', raw: 'recovered-tool-calls' },
                  });
                  controller.close();

                  return;
                }
              }

              if (attempt === 0 && finished && !satisfied && !failed) {
                onRetry();
                continue;
              }

              for (const part of buffered) {
                controller.enqueue(part);
              }
              controller.close();

              return;
            }
          } catch (error) {
            void reader?.cancel(error).catch(() => undefined);

            if (!cancelled) {
              controller.enqueue({ type: 'error', error });
              controller.close();
            }
          }
        },
        async cancel(reason) {
          cancelled = true;
          cancellation.abort(reason);
          await reader?.cancel(reason);
        },
      }),
    };
  };

  /*
   * wrapLanguageModel keeps the model's provider, modelId, supportedUrls and
   * doGenerate. A spread copy ({ ...model }) loses them: on SDK models they are
   * class getters and methods, so the copy had no `provider` and streamText
   * failed with "Cannot read properties of undefined (reading 'split')".
   */
  return wrapLanguageModel({ model: normalized, middleware: { wrapStream: ({ params }) => doStream(params) } });
}

/**
 * Attempts to recover tool calls from JSON text when the AI prints JSON instead of calling tools.
 *
 * @param text - The text response from the AI that may contain JSON tool calls
 * @param tools - Available tool definitions to validate against
 * @param choice - The tool choice constraint (required or specific tool)
 * @returns Array of recovered tool calls with name and input, or empty array if recovery fails
 *
 * @example
 * // Input text: '[{"name": "project_read_file", "parameters": {"path": "src/App.tsx"}}]'
 * // Returns: [{ name: "project_read_file", input: { path: "src/App.tsx" } }]
 */
function recoverJsonToolCalls(
  text: string,
  tools: Parameters<Exclude<LanguageModel, string>['doStream']>[0]['tools'],
  choice: { type: 'required' } | { type: 'tool'; toolName: string },
): Array<{ name: string; input: Record<string, unknown> }> {
  try {
    const trimmed = text.trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n```$/, '$1');

    let parsed: unknown = JSON.parse(trimmed);

    for (
      let depth = 0;
      depth < 2 && Array.isArray(parsed) && parsed.length === 1 && Array.isArray(parsed[0]);
      depth++
    ) {
      parsed = parsed[0];
    }

    const candidates = Array.isArray(parsed) ? parsed : [parsed];
    const available = new Set(tools?.filter((tool) => tool.type === 'function').map((tool) => tool.name));

    if (!candidates.length || candidates.length > MAX_RECOVERED_CALLS) {
      return [];
    }

    const calls: Array<{ name: string; input: Record<string, unknown> }> = [];

    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
        return [];
      }

      const entry = candidate as Record<string, unknown>;
      const name = entry.name;
      const input = entry.parameters;

      if (
        typeof name !== 'string' ||
        !available.has(name) ||
        !input ||
        typeof input !== 'object' ||
        Array.isArray(input) ||
        Object.keys(entry).some((key) => key !== 'name' && key !== 'parameters')
      ) {
        return [];
      }

      calls.push({ name, input: input as Record<string, unknown> });
    }

    return choice.type === 'required' || calls.some((call) => call.name === choice.toolName) ? calls : [];
  } catch {
    return [];
  }
}

/** Each model attempt has its own deadline, so a timeout can be retried with a fresh signal. */
export function withAgentStreamDeadlines(model: LanguageModel, limits = DEFAULT_ATTEMPT_LIMITS) {
  if (typeof model === 'string') {
    return model;
  }

  const normalized = wrapLanguageModel({ model, middleware: [] });

  const doStream = async (params: Parameters<typeof normalized.doStream>[0]) => {
    const attempt = new AbortController();
    const signal = params.abortSignal ? AbortSignal.any([params.abortSignal, attempt.signal]) : attempt.signal;
    const timeout = () => attempt.abort(new DOMException('Agent model response timed out.', 'TimeoutError'));

    let idleTimer = setTimeout(timeout, limits.firstMs);

    const attemptTimer = setTimeout(timeout, limits.attemptMs);

    const cleanup = () => {
      clearTimeout(idleTimer);
      clearTimeout(attemptTimer);
    };

    let abortHandler: () => void = () => undefined;

    const aborted = new Promise<never>((_, reject) => {
      abortHandler = () => reject(signal.reason);

      if (signal.aborted) {
        abortHandler();
      } else {
        signal.addEventListener('abort', abortHandler, { once: true });
      }
    });
    const release = () => {
      cleanup();
      signal.removeEventListener('abort', abortHandler);
    };

    try {
      const result = await Promise.race([normalized.doStream({ ...params, abortSignal: signal }), aborted]);
      const reader = result.stream.getReader();

      let finished = false;

      return {
        ...result,
        stream: new ReadableStream<
          Awaited<ReturnType<typeof normalized.doStream>>['stream'] extends ReadableStream<infer T> ? T : never
        >({
          async pull(controller) {
            if (finished) {
              return;
            }

            try {
              const { done, value } = await Promise.race([reader.read(), aborted]);

              if (done) {
                finished = true;
                release();
                reader.releaseLock();
                controller.close();

                return;
              }

              // A completed attempt must not be replayed because its transport fails afterward.
              if (value.type === 'finish') {
                finished = true;
                release();
                controller.enqueue(value);
                controller.close();
                void reader.cancel().catch(() => undefined);

                return;
              }

              if (
                ['text-delta', 'reasoning-delta', 'tool-input-start', 'tool-input-delta', 'tool-call'].includes(
                  value.type,
                )
              ) {
                clearTimeout(idleTimer);
                idleTimer = setTimeout(timeout, limits.idleMs);
              }

              controller.enqueue(value);
            } catch (error) {
              finished = true;
              release();
              void reader.cancel(error).catch(() => undefined);
              controller.enqueue({ type: 'error', error });
              controller.close();
            }
          },
          async cancel(reason) {
            finished = true;
            attempt.abort(reason);
            release();
            await reader.cancel(reason);
          },
        }),
      };
    } catch (error) {
      release();
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'error' as const, error });
            controller.close();
          },
        }),
      };
    }
  };

  /*
   * wrapLanguageModel keeps the model's provider, modelId, supportedUrls and
   * doGenerate. A spread copy ({ ...model }) loses them: on SDK models they are
   * class getters and methods, so the copy had no `provider` and streamText
   * failed with "Cannot read properties of undefined (reading 'split')".
   */
  return wrapLanguageModel({ model: normalized, middleware: { wrapStream: ({ params }) => doStream(params) } });
}

/** The SDK buffers tool inputs until an attempt succeeds, preserving earlier steps on retry. */
export function createAgentStreamRecovery(onRetry: (reason: 'tool-call' | 'provider') => void) {
  let retried = false;
  let firstError: unknown;

  const onError: StreamTextOnErrorRetryCallback = ({ error }) => {
    firstError ??= error;

    // a busy error already had its 2 waits and retries (withBusyRetries)
    if (retried || ToolChoiceViolationError.isInstance(error) || busyRetriesWereUsed(error)) {
      return undefined;
    }

    const message = error instanceof Error ? error.message.toLowerCase() : '';
    const status = error && typeof error === 'object' && 'statusCode' in error ? error.statusCode : undefined;

    if (
      (error instanceof Error && error.name === 'AbortError') ||
      (typeof status === 'number' && status >= 400 && status < 500)
    ) {
      return undefined;
    }

    const retryable =
      (error instanceof Error && error.name === 'TimeoutError') ||
      /network|fetch failed|connection|timed?\s*out|timeout/.test(message) ||
      (typeof status === 'number' && status >= 500);

    if (!retryable) {
      return undefined;
    }

    retried = true;
    onRetry('provider');

    return { retry: true };
  };

  return {
    onError,
    getError: (error: unknown) => firstError ?? error,
    stepSucceeded: () => {
      firstError = undefined;
    },
  };
}

/** True for an HTTP 429 (rate limit or free-tier quota) from the provider. */
function isRateLimit(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { statusCode?: unknown }).statusCode === 429;
}

/**
 * A 429 (rate limit or quota) is never retried: retrying only spends more of
 * the quota, and the user gets a clear "limit reached" message at once. Other
 * errors (for example a 503) keep the SDK's normal retries.
 */
export function withoutRateLimitRetries(model: LanguageModel): LanguageModel {
  if (typeof model === 'string') {
    return model;
  }

  const noRetry = (error: unknown): never => {
    if (isRateLimit(error)) {
      Object.defineProperty(error, 'isRetryable', { value: false, configurable: true });
    }

    throw error;
  };

  return wrapLanguageModel({
    model,
    middleware: {
      wrapGenerate: ({ doGenerate }) => Promise.resolve(doGenerate()).catch(noRetry),
      wrapStream: ({ doStream }) => Promise.resolve(doStream()).catch(noRetry),
    },
  });
}

/** Waits before the 1st and 2nd automatic retry when the provider is busy (Task 9G). */
export const BUSY_RETRY_DELAYS_MS = [5_000, 15_000] as const;

/** Set on an error after the busy retries were used up, so nothing retries it again. */
const busyRetriesUsed = new WeakSet<object>();

export function busyRetriesWereUsed(error: unknown): boolean {
  return typeof error === 'object' && error !== null && busyRetriesUsed.has(error);
}

/** The provider's stream ended (or broke) before it said it was finished. */
export class StreamCutError extends Error {
  constructor(cause?: unknown) {
    super('The AI stream was cut off before the reply finished.', { cause });
    this.name = 'StreamCutError';
  }
}

/**
 * True for "busy" errors that are worth waiting for: HTTP 5xx (503 "overloaded"),
 * a network failure, or a stream cut in the middle. Never a 429 (limit), any
 * other 4xx, a timeout (handled elsewhere), or the user pressing Stop.
 */
export function isBusyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const name = (error as { name?: unknown }).name;
  const status = (error as { statusCode?: unknown }).statusCode;

  if (name === 'AbortError' || name === 'TimeoutError' || busyRetriesUsed.has(error)) {
    return false;
  }

  if (typeof status === 'number') {
    return status >= 500 && status < 600;
  }

  if (error instanceof StreamCutError) {
    return true;
  }

  const message = error instanceof Error ? error.message : '';

  return /fetch failed|network|terminated|socket hang up|econnreset|econnrefused|overloaded|unavailable|\b50[0-4]\b/i.test(
    message,
  );
}

function markRetriesUsed(error: unknown) {
  if (error && typeof error === 'object') {
    busyRetriesUsed.add(error);

    // the SDK's own call retries must not repeat it a third time
    try {
      Object.defineProperty(error, 'isRetryable', { value: false, configurable: true });
    } catch {
      // frozen error: the SDK may retry it, which is harmless
    }
  }

  return error;
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface BusyRetryOptions {
  /** Called just before each wait: attempt 1 or 2, and the wait in ms. */
  onRetry: (attempt: number, delayMs: number) => void;

  /**
   * Hold each model step back until it finished, so a step that breaks in the
   * middle is replayed cleanly (agent steps). Without it, a step that broke
   * after part of the reply was shown is not replayed (it would repeat text).
   */
  holdUntilFinished?: boolean;
  delaysMs?: readonly number[];
}

/**
 * Google 503 or a stream cut: wait 5 s, then 15 s, and try the same step again
 * (at most 2 retries per step). Earlier steps, and the files they created, are
 * kept: only the step that failed is asked again. A 429 is never retried.
 */
export function withBusyRetries(model: LanguageModel, options: BusyRetryOptions): LanguageModel {
  if (typeof model === 'string') {
    return model;
  }

  const delays = options.delaysMs ?? BUSY_RETRY_DELAYS_MS;
  const normalized = wrapLanguageModel({ model, middleware: [] });
  type StreamResult = Awaited<ReturnType<typeof normalized.doStream>>;
  type Part = StreamResult['stream'] extends ReadableStream<infer T> ? T : never;

  const doStream = async (params: Parameters<typeof normalized.doStream>[0]): Promise<StreamResult> => {
    const signal = params.abortSignal;

    let retries = 0;

    /** Waits before the next retry; false when the error must not (or can no longer) be retried. */
    const waitForRetry = async (error: unknown) => {
      if (retries >= delays.length || !isBusyError(error) || signal?.aborted) {
        return false;
      }

      const delay = delays[retries++];
      options.onRetry(retries, delay);
      await sleep(delay, signal);

      return true;
    };

    const call = async (): Promise<StreamResult> => {
      for (;;) {
        try {
          return await normalized.doStream(params);
        } catch (error) {
          if (!(await waitForRetry(error))) {
            throw retries > 0 && isBusyError(error) ? markRetriesUsed(error) : error;
          }
        }
      }
    };

    const first = await call();

    let reader: ReadableStreamDefaultReader<Part> | undefined = first.stream.getReader();
    let cancelled = false;

    return {
      ...first,
      stream: new ReadableStream<Part>({
        async start(controller) {
          const openText = new Set<string>();
          const openReasoning = new Set<string>();

          let held: Part[] = [];
          let shown = false;
          let attempt = 0;

          const show = (part: Part) => {
            if (part.type === 'text-start') {
              openText.add(part.id);
            } else if (part.type === 'text-end') {
              openText.delete(part.id);
            } else if (part.type === 'reasoning-start') {
              openReasoning.add(part.id);
            } else if (part.type === 'reasoning-end') {
              openReasoning.delete(part.id);
            }

            if (!['stream-start', 'response-metadata', 'raw'].includes(part.type)) {
              shown = true;
            }

            controller.enqueue(part);
          };

          const giveUp = (error: unknown) => {
            for (const part of held) {
              show(part);
            }

            held = [];
            controller.enqueue({ type: 'error', error: retries > 0 ? markRetriesUsed(error) : error } as Part);
            controller.close();
          };

          try {
            for (;;) {
              let failure: unknown;
              let finished = false;

              try {
                for (;;) {
                  const { done, value } = await reader!.read();

                  if (done) {
                    break;
                  }

                  // a retried step must not repeat its stream-start (warnings)
                  if (attempt > 0 && value.type === 'stream-start') {
                    continue;
                  }

                  if (value.type === 'error') {
                    failure = value.error;
                    break;
                  }

                  if (value.type === 'finish') {
                    finished = true;

                    for (const part of held) {
                      show(part);
                    }

                    held = [];
                    show(value);
                    break;
                  }

                  if (options.holdUntilFinished) {
                    held.push(value);
                  } else {
                    show(value);
                  }
                }
              } catch (error) {
                failure = new StreamCutError(error);
              }

              if (cancelled) {
                return;
              }

              if (finished) {
                void reader!.cancel().catch(() => undefined);
                controller.close();

                return;
              }

              failure ??= new StreamCutError();
              void reader!.cancel(failure).catch(() => undefined);

              // part of this step is already on screen: replaying it would repeat it
              if (shown || !(await waitForRetry(failure))) {
                giveUp(failure);
                return;
              }

              held = [];

              for (const id of openText) {
                controller.enqueue({ type: 'text-end', id } as Part);
              }

              for (const id of openReasoning) {
                controller.enqueue({ type: 'reasoning-end', id } as Part);
              }

              openText.clear();
              openReasoning.clear();
              attempt++;

              let next: StreamResult;

              try {
                next = await call();
              } catch (error) {
                giveUp(error);
                return;
              }

              if (cancelled) {
                await next.stream.cancel().catch(() => undefined);
                return;
              }

              reader = next.stream.getReader();
            }
          } catch (error) {
            // aborted while waiting (the user pressed Stop)
            if (!cancelled) {
              controller.enqueue({ type: 'error', error } as Part);
              controller.close();
            }
          }
        },
        async cancel(reason) {
          cancelled = true;
          await reader?.cancel(reason).catch(() => undefined);
          reader = undefined;
        },
      }),
    };
  };

  return wrapLanguageModel({ model: normalized, middleware: { wrapStream: ({ params }) => doStream(params) } });
}
