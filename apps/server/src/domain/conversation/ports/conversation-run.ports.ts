import type { CoachMode } from '../mode';

import type { CoachRateLimit } from './coach-runtime.ports';

export type ConversationRunOutcome = 'ok' | 'llm_unavailable' | 'limit_reached' | 'core_error';

/**
 * One coach turn of the agent runtime (claude-runtime-r1 T8a), recorded in `conversation_runs`. Tokens are the turn's
 * totals over its API calls (null when no call completed); cost and turns come from the runtime's result (null for a
 * failed turn). `createdAt` is the run clock at the start of the turn (INV-CONV-010).
 */
export interface AgentRunRecord {
  runId: string;
  userId: string;
  mode: CoachMode;
  /** Null when the turn failed before its agent session was resolved. */
  agentSessionId: string | null;
  /** Model of the turn's API calls; null when none completed. */
  model: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  tokensCached: number | null;
  tokensCacheWrite: number | null;
  costUsd: number | null;
  numTurns: number | null;
  rateLimit: CoachRateLimit | null;
  latencyMs: number;
  /** Every tool call that ran, short tool name, in order. */
  toolCalls: Array<{ name: string; isError: boolean }>;
  outcome: ConversationRunOutcome;
  errorClass: string | null;
  errorMessage: string | null;
  createdAt: Date;
}

export const CONVERSATION_RUN_SERVICE_TOKEN = Symbol('ConversationRunService');

export interface IConversationRunService {
  recordAgentRun(record: AgentRunRecord): Promise<void>;
}

/**
 * ConversationRunPort (ADR-0013 §11): what the app layer calls to run one
 * conversation turn. The route talks to this port, never to the runtime.
 */
export interface RunInput {
  userId: string;
  text: string;
  client?: 'telegram' | 'webapp';
  trigger?: 'user_message' | 'system';
}

export interface RunResult {
  text: string;
  runId: string;
  /** The coach mode of the turn (claude-runtime-r1 T8a). */
  mode: CoachMode;
}

/**
 * What a manual `/compact` did: `compacted` — the open agent session was
 * closed (its episode note job runs); `nothing_to_compact` — there was no open
 * session, nothing was touched.
 */
export type CompactOutcome = 'compacted' | 'nothing_to_compact';

export const CONVERSATION_RUN_PORT_TOKEN = Symbol('ConversationRunPort');

export interface ConversationRunPort {
  run(input: RunInput): Promise<RunResult>;
  /**
   * `/clear_context` (claude-runtime-r1 D15): closes the open agent session
   * without an episode note and leaves a system note in the transcript.
   */
  clearContext(userId: string): Promise<void>;
  /**
   * `/compact` (claude-runtime-r1 D15): closes the open agent session; the
   * session close jobs write its episode note and run the facts job. No reply,
   * no transcript rows.
   */
  compact(userId: string): Promise<CompactOutcome>;
}
