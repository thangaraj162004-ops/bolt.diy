import { APICallError, streamText, toUIMessageStream, type UIMessageChunk } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import { describeErrorStop, describeSilentStop, withFinalStopMessage } from './stop-message';
import { isReplyChunk } from '~/lib/.server/credits';
import { StreamCutError, withBusyRetries } from '~/lib/.server/llm/agent-stream';
import { getAgentLoopProgress, MAX_AGENT_STEPS } from '~/lib/common/agentLoop';
import type { AnyMessage } from '~/lib/persistence/messageMigration';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, reasoning: 0, text: 1 },
};

const apiError = (statusCode: number) =>
  new APICallError({
    message: statusCode === 429 ? 'Resource has been exhausted' : 'The model is overloaded.',
    url: 'https://example.test',
    requestBodyValues: {},
    statusCode,
    isRetryable: true,
  });

type Progress = ReturnType<typeof getAgentLoopProgress>;

async function run(
  chunks: UIMessageChunk[],
  options: { error?: unknown; progress?: Partial<Progress>; aborted?: boolean } = {},
) {
  const source = new ReadableStream<UIMessageChunk>({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(chunk));
      controller.close();
    },
  });

  const out: UIMessageChunk[] = [];

  const stream = source.pipeThrough(
    withFinalStopMessage({
      getError: () => options.error,
      getProgress: () => options.progress as Progress | undefined,
      provider: 'Google',
      isAborted: () => options.aborted === true,
    }),
  );

  for await (const chunk of stream) {
    out.push(chunk);
  }

  return out;
}

const shownText = (chunks: UIMessageChunk[]) =>
  chunks
    .filter((chunk) => chunk.type === 'text-delta')
    .map((chunk) => (chunk as { delta: string }).delta)
    .join('');

const step = (...inner: UIMessageChunk[]): UIMessageChunk[] => [
  { type: 'start-step' },
  ...inner,
  { type: 'finish-step' },
];
const text = (value: string): UIMessageChunk[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: value },
  { type: 'text-end', id: 't' },
];

describe('the agent never stops silently (Task 9G)', () => {
  it('a normal reply passes through unchanged', async () => {
    const chunks: UIMessageChunk[] = [{ type: 'start' }, ...step(...text('Your page is ready.')), { type: 'finish' }];

    expect(await run(chunks, { progress: { status: 'ready' } })).toEqual(chunks);
  });

  it('a step that calls a tool is not silent (the browser goes on with the tool)', async () => {
    const chunks: UIMessageChunk[] = [
      ...step({ type: 'tool-input-available', toolCallId: 'x', toolName: 'project_read_file', input: {} }),
      { type: 'finish' },
    ];

    expect(await run(chunks, { progress: { status: 'pending' } })).toEqual(chunks);
  });

  it('Google 503 after the 2 retries: one short message, before the error', async () => {
    const error = apiError(503);
    Object.defineProperty(error, 'isRetryable', { value: false });

    // the busy middleware marks the error once its retries were used
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw error;
      },
    });

    const parts = streamText({ model: withBusyRetries(model, { onRetry: vi.fn(), delaysMs: [1, 1] }), prompt: 'x' });

    await parts.consumeStream();

    const out = await run([...step(), { type: 'error', errorText: 'The AI provider is having problems' }], { error });
    const message = shownText(out);

    expect(message).toContain('Google was busy (error 503)');
    expect(message).toContain('2 retries');
    expect(message).toContain('send "continue"');
    expect(out.findIndex((chunk) => chunk.type === 'text-delta')).toBeLessThan(
      out.findIndex((chunk) => chunk.type === 'error'),
    );
  });

  it.each([
    [apiError(429), 'usage limit was reached (error 429)'],
    [new StreamCutError(), 'stopped in the middle of the reply'],
    [new DOMException('slow', 'TimeoutError'), 'took too long to answer'],
    [new Error('boom'), 'Something went wrong'],
  ])('says why it stopped for %s', (error, expected) => {
    expect(describeErrorStop(error, 'Google')).toContain(expected);
  });

  it.each([
    [
      { status: 'stopped', stopReason: 'npm run lint cannot run in the browser preview, so I stopped here.' },
      'npm run lint cannot run',
    ],
    [
      {
        status: 'stopped',
        stopReason:
          'The edit to src/main.tsx failed twice because the file did not match what I expected (patch conflict), so I stopped here.',
      },
      'src/main.tsx failed twice',
    ],
    [{ status: 'limited' }, `${MAX_AGENT_STEPS}-step limit`],
    [{ status: 'blocked' }, 'could not finish'],
    [{ status: 'pending' }, 'send "continue"'],
  ] as const)('an empty last step gets a message: %o', async (progress, expected) => {
    const out = await run([{ type: 'start' }, ...step(), { type: 'finish' }], {
      progress: progress as Partial<Progress>,
    });

    expect(shownText(out)).toContain(expected);
    expect(out.at(-1)).toEqual({ type: 'finish' });
  });

  it('code 127 from a real message history reaches the final message', async () => {
    const user: AnyMessage = { role: 'user', content: 'Change the button' };

    const progress = getAgentLoopProgress(
      [
        user,
        {
          role: 'assistant',
          parts: [
            {
              type: 'tool-project_run_command',
              toolCallId: 'lint',
              state: 'output-available',
              input: { command: 'npm run lint' },
              output: { command: 'npm run lint', exitCode: 127, status: 'exited' },
            },
          ],
        },
      ],
      true,
    );

    expect(describeSilentStop(progress)).toContain('npm run lint cannot run in the browser preview');
  });

  it('adds nothing when the user pressed Stop', async () => {
    const chunks: UIMessageChunk[] = [...step(), { type: 'abort' }, { type: 'finish' }];

    expect(await run(chunks, { progress: { status: 'pending' } })).toEqual(chunks);
    expect(await run([...step(), { type: 'finish' }], { aborted: true })).toEqual([...step(), { type: 'finish' }]);
  });

  it('adds only one message when an error is followed by the finish', async () => {
    const out = await run([...step(), { type: 'error', errorText: 'x' }, { type: 'finish' }], {
      error: apiError(503),
      progress: { status: 'pending' },
    });

    expect(out.filter((chunk) => chunk.type === 'text-start')).toHaveLength(1);
  });

  it('the added message never counts as a reply: no refund once real text started, a refund when nothing did', async () => {
    const pipeline = async (stream: ReadableStream<any>) => {
      const refund = { replied: false, refunded: false };
      const model = new MockLanguageModelV4({ doStream: async () => ({ stream }) });

      const result = streamText({
        model,
        prompt: 'x',
        onChunk: ({ chunk }) => {
          if (isReplyChunk(chunk as { type?: string })) {
            refund.replied = true;
          }
        },
      });

      let lastError: unknown;

      const ui = toUIMessageStream({
        stream: result.stream,
        onError: (error) => {
          lastError = error;
          refund.refunded ||= !refund.replied;

          return 'failed';
        },
      }).pipeThrough(
        withFinalStopMessage({
          getError: () => lastError,
          getProgress: () => undefined,
          provider: 'Google',
          isAborted: () => false,
        }),
      );

      const out: UIMessageChunk[] = [];

      for await (const chunk of ui) {
        out.push(chunk);
      }

      return { refund, out };
    };

    // real text started, then Google failed: the message is shown, no refund
    const started = await pipeline(
      new ReadableStream({
        start(controller) {
          controller.enqueue({ type: 'text-start', id: 't' });
          controller.enqueue({ type: 'text-delta', id: 't', delta: 'Building your page' });
          controller.enqueue({ type: 'error', error: apiError(503) });
          controller.close();
        },
      }),
    );
    expect(shownText(started.out)).toContain('Google');
    expect(started.refund).toEqual({ replied: true, refunded: false });

    // failed before any reply: refunded, and the added message did not change that
    const nothing = await pipeline(
      new ReadableStream({
        start(controller) {
          controller.enqueue({ type: 'error', error: apiError(503) });
          controller.enqueue({ type: 'finish', finishReason: { unified: 'error', raw: 'error' }, usage });
          controller.close();
        },
      }),
    );
    expect(shownText(nothing.out)).toContain('Google');
    expect(nothing.refund).toEqual({ replied: false, refunded: true });
  });
});
