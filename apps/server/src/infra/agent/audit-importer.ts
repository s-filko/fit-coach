import { type CoachTurnEvent, isCallEvent } from '@domain/conversation/ports';

import { db } from '@infra/db/drizzle';
import { storePromptBlob } from '@infra/db/prompt-blobs';
import { llmCalls } from '@infra/db/schema';

export type AgentJobKind = 'note' | 'facts';

export interface ImportAgentCallsInput {
  runId: string;
  userId: string;
  agentSessionId: string;
  /** Whether the call continued a stored agent session. */
  resume: boolean;
  systemPrompt: string;
  /**
   * The user message of the turn (or the job input): the input of the first call. A coach turn's message is its text
   * blocks, the `<context>` and the client's text (T8a).
   */
  userMessage: string | readonly string[];
  /** The runtime's events: one event per API call (completed or abandoned), tool results in between. */
  events: CoachTurnEvent[];
  /** Set for a session close job's calls (INV-LLM-008); null on the rows of a coach turn. */
  job?: AgentJobKind;
  /** The call that failed, audited as one more row after the calls that completed. */
  failure?: { model: string; errorClass: string; errorMessage: string; latencyMs: number };
}

type CallInput =
  | { type: 'text'; text: string }
  | { type: 'tool_result'; toolUseId: string; toolName: string; content: string; isError: boolean };

/**
 * Audit of the agent runtime's model calls (claude-runtime-r1 T12a, INV-LLM-008): one `llm_calls` row per API call. The
 * SDK does not expose the raw HTTP request, so a row stores what this server added to the session: the user message
 * for the first call, the tool results since the previous call for every later one. The system prompt is stored once
 * in `prompt_blobs` and referenced by hash. An attempt that never completed (the CLI abandoned and retried it, or it
 * was open when the turn ended or failed) is a row of its own (its input and cache tokens, output unknown, its message
 * id and the tool uses it delivered, no text); after a retry, the retry resent the same input, so that input stays on
 * the next row too. A failed call is one more row, with the error and no response.
 */
export async function importAgentCalls(input: ImportAgentCallsInput): Promise<void> {
  const { runId, userId, agentSessionId, resume, events, failure } = input;
  const calls = events.filter(isCallEvent);
  if (calls.length === 0 && failure === undefined) {
    return;
  }
  const promptHash = await storePromptBlob(input.systemPrompt);

  const rows: (typeof llmCalls.$inferInsert)[] = [];
  const blocks = typeof input.userMessage === 'string' ? [input.userMessage] : input.userMessage;
  let delta: CallInput[] = blocks.map(text => ({ type: 'text', text }));
  const row = (model: string, latencyMs: number) => ({
    runId,
    userId,
    callIndex: rows.length + 1,
    model,
    request: { agentSessionId, resume, input: [...delta] },
    promptHashes: [promptHash],
    latencyMs,
    job: input.job ?? null,
  });
  for (const event of events) {
    switch (event.kind) {
      case 'tool_result':
        delta.push({
          type: 'tool_result',
          toolUseId: event.toolUseId,
          toolName: event.toolName,
          content: event.result,
          isError: event.isError,
        });
        break;
      case 'abandoned_call':
        rows.push({
          ...row(event.model, event.abandonedAt.getTime() - event.startedAt.getTime()),
          response: { messageId: event.messageId, abandoned: true, toolUses: event.toolUses, usage: event.usage },
          inputTokens: event.usage.inputTokens,
          outputTokens: null,
          cacheReadTokens: event.usage.cacheReadInputTokens,
          cacheWriteTokens: event.usage.cacheCreationInputTokens,
        });
        break;
      case 'assistant': {
        const { usage } = event;
        rows.push({
          ...row(event.model, event.completedAt.getTime() - event.startedAt.getTime()),
          response: {
            messageId: event.messageId,
            requestId: event.requestId,
            text: event.text,
            toolUses: event.toolUses,
            stopReason: event.stopReason,
            usage,
          },
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: usage.cacheReadInputTokens,
          cacheWriteTokens: usage.cacheCreationInputTokens,
        });
        delta = [];
        break;
      }
    }
  }
  if (failure !== undefined) {
    rows.push({
      ...row(failure.model, failure.latencyMs),
      response: null,
      errorClass: failure.errorClass,
      errorMessage: failure.errorMessage,
    });
  }
  await db.insert(llmCalls).values(rows);
}
