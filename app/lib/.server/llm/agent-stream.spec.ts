import {
  APICallError,
  isStepCount,
  jsonSchema,
  streamText,
  tool,
  toUIMessageStream,
  type ToolSet,
  type TextStreamPart,
} from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUSY_RETRY_DELAYS_MS,
  busyRetriesWereUsed,
  createAgentStreamRecovery,
  isBusyError,
  withAgentStreamDeadlines,
  withAgentToolCallRecovery,
  withBusyRetries,
  withoutRateLimitRetries,
} from './agent-stream';
import { toSafeStreamErrorMessage } from '~/lib/.server/api/errors';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, reasoning: 0, text: 1 },
};

const finish = (controller: ReadableStreamDefaultController<any>, toolCalls = false) => {
  controller.enqueue({
    type: 'finish',
    finishReason: { unified: toolCalls ? 'tool-calls' : 'stop', raw: toolCalls ? 'tool_calls' : 'stop' },
    usage,
  });
  controller.close();
};
const collect = async <TOOLS extends ToolSet>(
  result: { stream: ReadableStream<TextStreamPart<TOOLS>> },
  mapError = toSafeStreamErrorMessage,
) => {
  const chunks = [];

  for await (const chunk of toUIMessageStream({ stream: result.stream, onError: mapError })) {
    chunks.push(chunk);
  }

  return chunks;
};
afterEach(() => vi.useRealTimers());

describe('agent provider recovery', () => {
  it.each([
    '[[{"name":"project_read_file","parameters":{"path":"src/index.css"}}]]',
    '```json\n[{"name":"project_read_file","parameters":{"path":"src/index.css"}}]\n```',
  ])('recovers complete tool JSON through the real tool validator and execution pipeline: %s', async (text) => {
    const execute = vi.fn(async () => ({ content: 'body { margin: 0; }' }));

    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            controller.enqueue({ type: 'text-start', id: 'json' });
            controller.enqueue({ type: 'text-delta', id: 'json', delta: text });
            controller.enqueue({ type: 'text-end', id: 'json' });
            finish(controller);
          },
        }),
      }),
    });
    const result = await streamText({
      model: withAgentToolCallRecovery(withAgentStreamDeadlines(model), vi.fn()),
      prompt: 'Read the project stylesheet.',
      toolChoice: 'required',
      tools: {
        project_read_file: tool({
          inputSchema: jsonSchema({
            type: 'object',
            properties: { path: { type: 'string' } },
            required: ['path'],
            additionalProperties: false,
          }),
          execute,
        }),
      },
      streamRetries: 0,
    });

    const chunks = await collect(result);
    expect(model.doStreamCalls).toHaveLength(1);
    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith(
      { path: 'src/index.css' },
      expect.objectContaining({ toolCallId: expect.any(String) }),
    );
    expect(chunks.some((chunk) => chunk.type === 'error')).toBe(false);
    expect(chunks.some((chunk) => chunk.type === 'text-delta')).toBe(false);
  });

  it.each([
    '[{"name":"unavailable_tool","parameters":{}}]',
    'Example only: [{"name":"project_read_file","parameters":{"path":"src/index.css"}}]',
    '[{"name":"project_read_file","parameters":{},"extra":"unexpected"}]',
  ])('does not execute unavailable tools or incidental JSON: %s', async (text) => {
    const execute = vi.fn();

    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            controller.enqueue({ type: 'text-start', id: 'json' });
            controller.enqueue({ type: 'text-delta', id: 'json', delta: text });
            controller.enqueue({ type: 'text-end', id: 'json' });
            finish(controller);
          },
        }),
      }),
    });
    const result = await streamText({
      model: withAgentToolCallRecovery(withAgentStreamDeadlines(model), vi.fn()),
      prompt: 'Read a file.',
      toolChoice: 'required',
      tools: { project_read_file: tool({ inputSchema: jsonSchema({ type: 'object', properties: {} }), execute }) },
      streamRetries: 0,
    });

    const chunks = await collect(result);
    expect(execute).not.toHaveBeenCalled();
    expect(chunks.some((chunk) => chunk.type === 'error')).toBe(true);
  });

  it('retries a text-only required-tool response and accepts the recovered real tool call once', async () => {
    const execute = vi.fn(async () => ({ plan: 'recorded' }));

    let attempts = 0;

    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });

            if (attempts++ === 0) {
              controller.enqueue({ type: 'text-start', id: 'invalid' });
              controller.enqueue({ type: 'text-delta', id: 'invalid', delta: '[{"name":"agent_plan"}]' });
              controller.enqueue({ type: 'text-end', id: 'invalid' });
              finish(controller);
            } else {
              controller.enqueue({ type: 'tool-call', toolCallId: 'plan', toolName: 'agent_plan', input: '{}' });
              finish(controller, true);
            }
          },
        }),
      }),
    });

    const onRetry = vi.fn();
    const recovery = createAgentStreamRecovery(onRetry);

    const result = await streamText({
      model: withAgentToolCallRecovery(withAgentStreamDeadlines(model), () => onRetry('tool-call')),
      prompt: 'Build the page.',
      toolChoice: 'required',
      tools: { agent_plan: tool({ inputSchema: jsonSchema({ type: 'object', properties: {} }), execute }) },
      streamRetries: 0,
      onError: recovery.onError,
    });

    const chunks = await collect(result);
    expect(onRetry).toHaveBeenCalledExactlyOnceWith('tool-call');
    expect(model.doStreamCalls).toHaveLength(2);
    expect(execute).toHaveBeenCalledOnce();
    expect(chunks.some((chunk) => chunk.type === 'error')).toBe(false);
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'tool-output-available', toolCallId: 'plan' }));
  });

  it('stops after one unsuccessful tool-call retry and never executes printed JSON', async () => {
    const execute = vi.fn();

    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            controller.enqueue({ type: 'text-start', id: 'invalid' });
            controller.enqueue({ type: 'text-delta', id: 'invalid', delta: '[{"name":"agent_plan"}]' });
            controller.enqueue({ type: 'text-end', id: 'invalid' });
            finish(controller);
          },
        }),
      }),
    });

    const onRetry = vi.fn();
    const recovery = createAgentStreamRecovery(vi.fn());

    const result = await streamText({
      model: withAgentToolCallRecovery(withAgentStreamDeadlines(model), onRetry),
      prompt: 'Build the page.',
      toolChoice: 'required',
      tools: { agent_plan: tool({ inputSchema: jsonSchema({ type: 'object', properties: {} }), execute }) },
      streamRetries: 0,
      onError: recovery.onError,
    });

    const chunks = await collect(result);
    expect(onRetry).toHaveBeenCalledOnce();
    expect(model.doStreamCalls).toHaveLength(2);
    expect(execute).not.toHaveBeenCalled();
    expect(chunks).toContainEqual(
      expect.objectContaining({ type: 'error', errorText: expect.stringContaining('required tool call') }),
    );
  });

  it('waits beyond 45 seconds and retries only the stalled step, preserving the recorded plan', async () => {
    vi.useFakeTimers();

    const recordPlan = vi.fn(async () => ({ plan: 'recorded' }));

    let call = 0;

    const model = new MockLanguageModelV4({
      doStream: async () => {
        const attempt = call++;
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'stream-start', warnings: [] });

              if (attempt === 0) {
                controller.enqueue({ type: 'tool-call', toolCallId: 'plan', toolName: 'agent_plan', input: '{}' });
                finish(controller, true);
              } else if (attempt === 1) {
                controller.enqueue({ type: 'reasoning-start', id: 'thinking' });
                controller.enqueue({
                  type: 'reasoning-delta',
                  id: 'thinking',
                  delta: 'Now let me install dependencies first.',
                });

                // Reproduce the user's provider silence before command/tool output.
              } else {
                controller.enqueue({
                  type: 'tool-call',
                  toolCallId: 'install',
                  toolName: 'project_run_command',
                  input: '{"command":"npm install","purpose":"install"}',
                });
                finish(controller, true);
              }
            },
          }),
        };
      },
    });

    const onRetry = vi.fn();
    const recovery = createAgentStreamRecovery(onRetry);

    const result = await streamText({
      model: withAgentStreamDeadlines(model),
      prompt: 'Build the page.',
      toolChoice: 'required',
      tools: {
        agent_plan: tool({ inputSchema: jsonSchema({ type: 'object', properties: {} }), execute: recordPlan }),
        project_run_command: {
          inputSchema: jsonSchema({
            type: 'object',
            properties: { command: { type: 'string' }, purpose: { type: 'string' } },
            required: ['command', 'purpose'],
          }),
        },
      },
      streamRetries: 0,
      onError: recovery.onError,
      stopWhen: isStepCount(5),
    });

    const collected = collect(result, (error) => toSafeStreamErrorMessage(recovery.getError(error)));
    await vi.advanceTimersByTimeAsync(45_000);
    expect(model.doStreamCalls).toHaveLength(2);
    expect(onRetry).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(75_001);

    const chunks = await collected;
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(recordPlan).toHaveBeenCalledTimes(1);
    expect(model.doStreamCalls).toHaveLength(3);
    expect(chunks.some((chunk) => chunk.type === 'error')).toBe(false);
    expect(chunks).toContainEqual(
      expect.objectContaining({ type: 'tool-input-available', toolName: 'project_run_command', toolCallId: 'install' }),
    );
    expect(model.doStreamCalls[2].prompt).toEqual(model.doStreamCalls[1].prompt);
  });

  it('buffers incomplete failed tool attempts so effects are executed only once', async () => {
    const execute = vi.fn(async () => ({ written: true }));

    let call = 0;

    const model = new MockLanguageModelV4({
      doStream: async () => {
        const fail = call++ === 0;
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'stream-start', warnings: [] });
              controller.enqueue({
                type: 'tool-call',
                toolCallId: fail ? 'discarded' : 'kept',
                toolName: 'project_write_file',
                input: '{}',
              });

              if (fail) {
                controller.enqueue({ type: 'error', error: new Error('Network connection lost') });
                controller.close();
              } else {
                finish(controller, true);
              }
            },
          }),
        };
      },
    });

    const recovery = createAgentStreamRecovery(vi.fn());

    const result = await streamText({
      model: withAgentStreamDeadlines(model),
      prompt: 'Edit the page.',
      tools: { project_write_file: tool({ inputSchema: jsonSchema({ type: 'object', properties: {} }), execute }) },
      streamRetries: 0,
      onError: recovery.onError,
    });

    const chunks = await collect(result);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(chunks).not.toContainEqual(expect.objectContaining({ toolCallId: 'discarded' }));
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'tool-output-available', toolCallId: 'kept' }));
  });

  it('stops after one failed recovery and reports the timeout without a misleading tool error', async () => {
    vi.useFakeTimers();

    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
          },
        }),
      }),
    });

    const onRetry = vi.fn();
    const recovery = createAgentStreamRecovery(onRetry);

    const result = await streamText({
      model: withAgentStreamDeadlines(model, { firstMs: 20, idleMs: 20, attemptMs: 100 }),
      prompt: 'Continue.',
      toolChoice: 'required',
      tools: { project_list_paths: { inputSchema: jsonSchema({ type: 'object', properties: {} }) } },
      streamRetries: 0,
      onError: recovery.onError,
    });

    const collected = collect(result, (error) => toSafeStreamErrorMessage(recovery.getError(error)));
    await vi.advanceTimersByTimeAsync(41);

    const chunks = await collected;
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(model.doStreamCalls).toHaveLength(2);
    expect(chunks).toContainEqual(
      expect.objectContaining({ type: 'error', errorText: expect.stringContaining('provider stopped responding') }),
    );
    expect(JSON.stringify(chunks)).not.toContain('text instead of the required tool call');
  });

  it('respects cancellation and does not retry authentication or rate-limit errors', () => {
    const onRetry = vi.fn();

    for (const error of [
      new DOMException('Network connection cancelled', 'AbortError'),
      Object.assign(new Error('Unauthorized network request'), { statusCode: 401 }),
      Object.assign(new Error('Network rate limit'), { statusCode: 429 }),
    ]) {
      const recovery = createAgentStreamRecovery(onRetry);
      expect(recovery.onError({ error })).toBeUndefined();
    }
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('aborts a silent initial provider request and retries with a fresh signal', async () => {
    vi.useFakeTimers();

    const signals: AbortSignal[] = [];

    const model = new MockLanguageModelV4({
      doStream: async ({ abortSignal }) => {
        signals.push(abortSignal!);

        if (signals.length === 1) {
          return await new Promise<never>((_, reject) =>
            abortSignal!.addEventListener('abort', () => reject(abortSignal!.reason), { once: true }),
          );
        }

        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'stream-start', warnings: [] });
              controller.enqueue({ type: 'text-start', id: 'ok' });
              controller.enqueue({ type: 'text-delta', id: 'ok', delta: 'Recovered.' });
              controller.enqueue({ type: 'text-end', id: 'ok' });
              finish(controller);
            },
          }),
        };
      },
    });

    const onRetry = vi.fn();
    const recovery = createAgentStreamRecovery(onRetry);

    const result = await streamText({
      model: withAgentStreamDeadlines(model, { firstMs: 20, idleMs: 20, attemptMs: 100 }),
      prompt: 'Continue.',
      streamRetries: 0,
      onError: recovery.onError,
    });

    const collected = collect(result);
    await vi.advanceTimersByTimeAsync(21);

    const chunks = await collected;
    expect(signals).toHaveLength(2);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', delta: 'Recovered.' }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not replay an accepted tool call when the transport closes badly after finish', async () => {
    const execute = vi.fn(async () => ({ written: true }));

    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            controller.enqueue({ type: 'tool-call', toolCallId: 'write', toolName: 'project_write_file', input: '{}' });
            controller.enqueue({ type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage });
            controller.enqueue({ type: 'error', error: new Error('Network connection failed after completion') });
            controller.close();
          },
        }),
      }),
    });

    const onRetry = vi.fn();
    const recovery = createAgentStreamRecovery(onRetry);

    const result = await streamText({
      model: withAgentStreamDeadlines(model),
      prompt: 'Edit.',
      tools: { project_write_file: tool({ inputSchema: jsonSchema({ type: 'object', properties: {} }), execute }) },
      streamRetries: 0,
      onError: recovery.onError,
    });

    const chunks = await collect(result);
    expect(onRetry).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(chunks.some((chunk) => chunk.type === 'error')).toBe(false);
  });
});

describe('agent model wrappers keep the model (Task 9E)', () => {
  /*
   * Like the real SDK models (for example @ai-sdk/google): `provider` and
   * `supportedUrls` are class getters and `doGenerate` a class method. A spread
   * copy of such a model loses them, and streamText then failed with
   * "Cannot read properties of undefined (reading 'split')" on `provider`.
   */
  class ClassModel {
    readonly specificationVersion = 'v4' as const;
    readonly modelId = 'gemini-3.5-flash-lite';

    get provider() {
      return 'google.generative-ai';
    }

    get supportedUrls() {
      return {};
    }

    async doGenerate(): Promise<never> {
      throw new Error('not used');
    }

    async doStream() {
      return {
        stream: new ReadableStream<any>({
          start(controller) {
            controller.enqueue({ type: 'text-start', id: 't' });
            controller.enqueue({ type: 'text-delta', id: 't', delta: 'Hello' });
            controller.enqueue({ type: 'text-end', id: 't' });
            finish(controller);
          },
        }),
      };
    }
  }

  it.each([
    ['withAgentStreamDeadlines', (model: ClassModel) => withAgentStreamDeadlines(model as any)],
    ['withAgentToolCallRecovery', (model: ClassModel) => withAgentToolCallRecovery(model as any, () => undefined)],
  ])('%s keeps provider, modelId, supportedUrls and doGenerate', async (_name, wrap) => {
    const model = new ClassModel();
    expect(Object.keys(model)).not.toContain('provider');
    expect({ ...model }).not.toHaveProperty('provider');

    const wrapped = wrap(model) as Exclude<ReturnType<typeof wrap>, string>;

    expect(wrapped.provider).toBe('google.generative-ai');
    expect(wrapped.modelId).toBe('gemini-3.5-flash-lite');
    expect(typeof wrapped.doGenerate).toBe('function');
    expect(await wrapped.supportedUrls).toEqual(await model.supportedUrls);

    const result = streamText({ model: wrapped, prompt: 'hi' });

    let text = '';

    for await (const part of result.stream) {
      if (part.type === 'error') {
        throw part.error;
      }

      if (part.type === 'text-delta') {
        text += part.text;
      }
    }

    expect(text).toBe('Hello');
  });
});

describe('HTTP 429 is never retried (Task 9F)', () => {
  it('stops at once on a rate limit, but still retries a 503', async () => {
    const failingModel = (statusCode: number) => {
      let calls = 0;

      const model = new MockLanguageModelV4({
        doStream: async () => {
          calls++;
          throw new APICallError({
            message: statusCode === 429 ? 'Resource has been exhausted' : 'Service Unavailable',
            url: 'https://example.test',
            requestBodyValues: {},
            statusCode,
            isRetryable: true,
          });
        },
      });

      return { model: withoutRateLimitRetries(model), calls: () => calls };
    };

    for (const [statusCode, expectedCalls] of [
      [429, 1],
      [503, 3],
    ] as const) {
      const { model, calls } = failingModel(statusCode);
      const result = streamText({ model, prompt: 'hi', maxRetries: 2 });
      const errors: unknown[] = [];

      for await (const part of result.stream) {
        if (part.type === 'error') {
          errors.push(part.error);
        }
      }

      expect(errors).toHaveLength(1);
      expect(calls()).toBe(expectedCalls);
    }
  }, 20_000);
});

describe('Google busy (503) or a cut stream: 2 retries after 5 s and 15 s (Task 9G)', () => {
  const apiError = (statusCode: number) =>
    new APICallError({
      message: statusCode === 429 ? 'Resource has been exhausted' : 'The model is overloaded.',
      url: 'https://example.test',
      requestBodyValues: {},
      statusCode,
      isRetryable: true,
    });

  const textStream = (text: string) =>
    new ReadableStream({
      start(controller) {
        controller.enqueue({ type: 'stream-start', warnings: [] });
        controller.enqueue({ type: 'text-start', id: 't' });
        controller.enqueue({ type: 'text-delta', id: 't', delta: text });
        controller.enqueue({ type: 'text-end', id: 't' });
        finish(controller);
      },
    });

  const readAll = async (result: { stream: AsyncIterable<TextStreamPart<ToolSet>> }) => {
    const parts: TextStreamPart<ToolSet>[] = [];

    for await (const part of result.stream) {
      parts.push(part);
    }

    return parts;
  };

  it('waits 5 s, then 15 s', () => {
    expect(BUSY_RETRY_DELAYS_MS).toEqual([5_000, 15_000]);
  });

  it('knows which errors are worth waiting for', () => {
    expect(isBusyError(apiError(503))).toBe(true);
    expect(isBusyError(apiError(500))).toBe(true);
    expect(isBusyError(new TypeError('fetch failed'))).toBe(true);
    expect(isBusyError(apiError(429))).toBe(false);
    expect(isBusyError(apiError(400))).toBe(false);
    expect(isBusyError(new DOMException('stopped', 'AbortError'))).toBe(false);
    expect(isBusyError(new DOMException('slow', 'TimeoutError'))).toBe(false);
  });

  it('retries a 503 twice with the 5 s and 15 s waits and then answers, with the "busy" notice each time', async () => {
    vi.useFakeTimers();

    let calls = 0;

    const model = new MockLanguageModelV4({
      doStream: async () => {
        if (calls++ < 2) {
          throw apiError(503);
        }

        return { stream: textStream('Done.') };
      },
    });

    const onRetry = vi.fn();
    const result = streamText({ model: withBusyRetries(model, { onRetry }), prompt: 'hi', maxRetries: 2 });
    const parts = readAll(result);

    await vi.advanceTimersByTimeAsync(4_999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(15_000);

    const all = await parts;
    expect(calls).toBe(3);
    expect(onRetry.mock.calls).toEqual([
      [1, 5_000],
      [2, 15_000],
    ]);
    expect(all.filter((part) => part.type === 'text-delta').map((part) => part.text)).toEqual(['Done.']);
    expect(all.some((part) => part.type === 'error')).toBe(false);
  });

  it('stops after 2 retries, and the SDK does not retry the same 503 again', async () => {
    let calls = 0;

    const model = new MockLanguageModelV4({
      doStream: async () => {
        calls++;
        throw apiError(503);
      },
    });
    const result = streamText({
      model: withBusyRetries(model, { onRetry: vi.fn(), delaysMs: [1, 1] }),
      prompt: 'hi',
      maxRetries: 2,
    });

    const errors = (await readAll(result)).filter((part) => part.type === 'error');

    expect(calls).toBe(3);
    expect(errors).toHaveLength(1);
    expect(busyRetriesWereUsed((errors[0] as { error: unknown }).error)).toBe(true);
  });

  it('never retries a 429 (usage limit)', async () => {
    let calls = 0;

    const model = new MockLanguageModelV4({
      doStream: async () => {
        calls++;
        throw apiError(429);
      },
    });

    const onRetry = vi.fn();

    const result = streamText({
      model: withBusyRetries(withoutRateLimitRetries(model), { onRetry, delaysMs: [1, 1] }),
      prompt: 'hi',
      maxRetries: 2,
    });
    await readAll(result);

    expect(calls).toBe(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('replays a step that was cut in the middle, and keeps the earlier steps (the files already made)', async () => {
    const writeFile = vi.fn(async (_input: { path?: string }) => ({ written: true }));

    let calls = 0;

    const model = new MockLanguageModelV4({
      doStream: async () => {
        const attempt = calls++;

        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'stream-start', warnings: [] });

              if (attempt === 0) {
                // step 1: one file is written
                controller.enqueue({
                  type: 'tool-call',
                  toolCallId: 'file-1',
                  toolName: 'write',
                  input: '{"path":"src/a.ts"}',
                });
                finish(controller, true);
              } else if (attempt === 1) {
                // step 2: the connection breaks halfway through the next file
                controller.enqueue({ type: 'tool-input-start', id: 'file-2', toolName: 'write' });
                controller.enqueue({ type: 'tool-input-delta', id: 'file-2', delta: '{"path":"src/b' });
                controller.error(new TypeError('terminated'));
              } else if (attempt === 2) {
                controller.enqueue({
                  type: 'tool-call',
                  toolCallId: 'file-2',
                  toolName: 'write',
                  input: '{"path":"src/b.ts"}',
                });
                finish(controller, true);
              } else {
                controller.enqueue({ type: 'text-start', id: 't' });
                controller.enqueue({ type: 'text-delta', id: 't', delta: 'Both files are ready.' });
                controller.enqueue({ type: 'text-end', id: 't' });
                finish(controller);
              }
            },
          }),
        };
      },
    });

    const onRetry = vi.fn();

    const result = streamText({
      model: withBusyRetries(model, { onRetry, holdUntilFinished: true, delaysMs: [1, 1] }),
      prompt: 'Build it.',
      tools: {
        write: tool({
          inputSchema: jsonSchema({ type: 'object', properties: { path: { type: 'string' } } }),
          execute: writeFile,
        }),
      },
      stopWhen: isStepCount(5),
    });

    const parts = await readAll(result);

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(calls).toBe(4);
    expect(writeFile.mock.calls.map(([input]) => input.path)).toEqual(['src/a.ts', 'src/b.ts']);

    // the retried step is the same request as the step that broke: step 1 is not started over
    expect(model.doStreamCalls[2].prompt).toEqual(model.doStreamCalls[1].prompt);
    expect(JSON.stringify(model.doStreamCalls[2].prompt)).toContain('src/a.ts');
    expect(parts.some((part) => part.type === 'error')).toBe(false);
    expect(parts.filter((part) => part.type === 'tool-call')).toHaveLength(2);

    // the half-written file of the broken attempt never reached the chat
    expect(parts.some((part) => part.type === 'tool-input-start')).toBe(false);
  });

  it('does not replay a reply that was already partly shown (it would repeat it), and reports the error', async () => {
    let calls = 0;

    const model = new MockLanguageModelV4({
      doStream: async () => {
        calls++;

        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'text-start', id: 't' });
              controller.enqueue({ type: 'text-delta', id: 't', delta: 'Here is the first half' });
              controller.close();
            },
          }),
        };
      },
    });

    const onRetry = vi.fn();

    const result = streamText({
      model: withBusyRetries(model, { onRetry, delaysMs: [1, 1] }),
      prompt: 'hi',
    });

    const parts = await readAll(result);

    expect(calls).toBe(1);
    expect(onRetry).not.toHaveBeenCalled();
    expect(parts.find((part) => part.type === 'error')).toMatchObject({ error: { name: 'StreamCutError' } });
  });
});
