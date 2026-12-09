/**
 * Shared plumbing of the agent MCP tool files: the reply shape, outcome rendering, the `# Today` snapshot, and the
 * log-and-rethrow wrapper (claude-runtime-r1 T5, T11).
 */
import type { ToolOutcome } from '@domain/conversation/tool-outcome';
import type { ITrainingService } from '@domain/training/ports';

import { renderTodaySnapshot } from '@infra/ai/prompts/blocks/today-snapshot';

import type { createLogger } from '@shared/logger';

export interface ToolReply {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

export const reply = (text: string, isError = false): ToolReply => ({
  content: [{ type: 'text', text }],
  ...(isError && { isError: true }),
});

export function outcomeText(outcome: ToolOutcome): string {
  if (outcome.ok) {
    return outcome.summary;
  }
  return outcome.hint === undefined ? outcome.message : `${outcome.message} ${outcome.hint}`;
}

/** An outcome as a reply: any failure kind is an error reply. */
export const outcomeReply = (outcome: ToolOutcome): ToolReply => reply(outcomeText(outcome), !outcome.ok);

/** The `# Today` snapshot of a workout; a missing workout is a loud failure, not an empty reply. */
export async function todaySnapshot(trainingService: ITrainingService, sessionId: string): Promise<string> {
  const session = await trainingService.getSessionDetails(sessionId);
  if (!session) {
    throw new Error(`Workout session ${sessionId} not found while rendering the snapshot`);
  }
  return renderTodaySnapshot(session);
}

/** Runs a handler; an exception is logged with the tool name and rethrown (the SDK reports it to the model). */
export async function guarded(
  log: ReturnType<typeof createLogger>,
  fields: Record<string, unknown>,
  name: string,
  fn: () => Promise<ToolReply>,
): Promise<ToolReply> {
  try {
    return await fn();
  } catch (err) {
    log.error({ err, ...fields, tool: name }, 'agent tool failed');
    throw err;
  }
}
