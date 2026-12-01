/**
 * Task 9G: the agent never ends silently. When a reply ends with an error, or
 * with nothing to show (no text and no tool call), one short chat message says
 * why it stopped and what the user can do next.
 *
 * The message is added to the stream the browser reads; it is not a model
 * reply, so it never counts as "the reply started" for the credit refund.
 */
import { generateId, type UIMessageChunk } from 'ai';
import { classifyProviderError, extractProviderError } from './provider-errors';
import { busyRetriesWereUsed, BUSY_RETRY_DELAYS_MS } from '~/lib/.server/llm/agent-stream';
import { MAX_AGENT_STEPS, type getAgentLoopProgress } from '~/lib/common/agentLoop';

type AgentProgress = ReturnType<typeof getAgentLoopProgress>;

const KEPT = 'The files made so far are kept: send "continue" to go on from here.';

function errorName(error: unknown): string {
  return error && typeof error === 'object' && typeof (error as { name?: unknown }).name === 'string'
    ? (error as { name: string }).name
    : '';
}

/** Why the reply failed, in one or two short sentences, with the next step. */
export function describeErrorStop(error: unknown, provider = 'The AI provider'): string {
  const name = errorName(error);

  if (name === 'TimeoutError') {
    return `${provider} took too long to answer, so I stopped. ${KEPT}`;
  }

  const details = extractProviderError(error);
  const kind = name === 'StreamCutError' ? 'network' : classifyProviderError(details);
  const code = details.status ? ` (error ${details.status})` : '';

  switch (kind) {
    case 'rate_limit':
      return `${provider} said its usage limit was reached (error 429), so I stopped. Wait a minute and send "continue", or pick another model.`;
    case 'auth':
      return `${provider} did not accept the API key${code}, so I stopped. Check the key in Settings, then send "continue".`;
    case 'context_limit':
      return 'This chat is too long for the selected model, so I stopped. Start a new chat, or pick a model with a larger context.';
    case 'model_not_found':
      return `The selected model is not available${code}, so I stopped. Pick another model, then send "continue".`;
    case 'server':
    case 'network':
      return busyRetriesWereUsed(error)
        ? `${provider} was busy${code} and still failed after ${BUSY_RETRY_DELAYS_MS.length} retries, so I stopped. ${KEPT}`
        : `${provider} stopped in the middle of the reply${code}, so I stopped. ${KEPT}`;
    default:
      return `Something went wrong while ${provider === 'The AI provider' ? 'the AI' : provider} was answering, so I stopped. ${KEPT}`;
  }
}

/** Why the agent ended without a word (no text, no tool call), with the next step. */
export function describeSilentStop(progress: AgentProgress | undefined): string {
  switch (progress?.status) {
    case 'stopped':
      return `${progress.stopReason ?? 'I stopped here.'} Tell me what to change, or send your request again to try once more.`;
    case 'limited':
      return `I reached the ${MAX_AGENT_STEPS}-step limit for one request, so I stopped. The files made so far are kept: send "continue" to keep going.`;
    case 'blocked':
      return 'I could not finish this task, so I stopped. Tell me how you want to go on.';
    case 'ready':
      return 'The task is finished and the preview works. Tell me if you want any change.';
    case undefined:
    case 'inactive':
      return 'The AI sent an empty reply, so nothing was done. Send your message again.';
    default:
      return `The AI stopped without an answer, so the task is not finished. ${KEPT}`;
  }
}

function textChunks(text: string): UIMessageChunk[] {
  const id = `stop-${generateId()}`;

  return [
    { type: 'text-start', id },
    { type: 'text-delta', id, delta: text },
    { type: 'text-end', id },
  ];
}

export interface FinalStopMessageOptions {
  /** The raw error behind the latest "error" chunk (the chunk itself only has safe text). */
  getError: () => unknown;

  /** The agent's state at its last step (undefined outside the agent). */
  getProgress: () => AgentProgress | undefined;

  /** For example "Google". */
  provider?: string;

  /** True when the user pressed Stop: then nothing is added. */
  isAborted: () => boolean;
}

/**
 * Adds one short final message when the reply ends with an error, or ends with
 * a last step that showed nothing. A normal reply passes through unchanged.
 */
export function withFinalStopMessage(options: FinalStopMessageOptions) {
  let stepShowedSomething = false;
  let added = false;
  let aborted = false;

  const add = (controller: TransformStreamDefaultController<UIMessageChunk>, text: string) => {
    added = true;

    for (const chunk of textChunks(text)) {
      controller.enqueue(chunk);
    }
  };

  return new TransformStream<UIMessageChunk, UIMessageChunk>({
    transform(chunk, controller) {
      switch (chunk.type) {
        case 'start-step':
          stepShowedSomething = false;
          break;
        case 'text-delta':
          if (chunk.delta.trim()) {
            stepShowedSomething = true;
          }

          break;
        case 'tool-input-start':
        case 'tool-input-available':
        case 'tool-approval-request':
          stepShowedSomething = true;
          break;
        case 'abort':
          aborted = true;
          break;
        case 'error':
          if (!added && !aborted && !options.isAborted()) {
            add(controller, describeErrorStop(options.getError(), options.provider));
          }

          break;
        case 'finish':
          if (!added && !aborted && !options.isAborted() && !stepShowedSomething) {
            add(controller, describeSilentStop(options.getProgress()));
          }

          break;
      }

      controller.enqueue(chunk);
    },
  });
}
