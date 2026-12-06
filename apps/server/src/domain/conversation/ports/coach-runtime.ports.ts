/**
 * Port of the agent runtime that answers one coach turn (claude-runtime-r1 T1).
 * The domain knows nothing about the SDK behind it: the MCP server the caller
 * hands over is opaque (`TMcpServer`), typed by the infra adapter.
 */

import type { z } from 'zod';

export interface CoachTurn<TMcpServer = unknown> {
  /** Agent session id: the id to create (`resume: false`) or the one to continue (`resume: true`). */
  sessionId: string;
  resume: boolean;
  systemPrompt: string;
  /** The `<context>` block; sent with `userText` as two text blocks of one user message. */
  context: string;
  /** The client's text, verbatim. */
  userText: string;
  mcpServer: TMcpServer;
  /** Exact tool names the agent may call, e.g. `mcp__coach__log_sets`. */
  allowedTools: string[];
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  maxTurns: number;
}

export interface CoachUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  /** Part of `cacheCreationInputTokens` written with the 5-minute TTL. */
  cacheCreation5mInputTokens: number;
  /** Part of `cacheCreationInputTokens` written with the 1-hour TTL. */
  cacheCreation1hInputTokens: number;
}

export interface CoachToolCall {
  id: string;
  name: string;
  input: unknown;
  /** Result text of the tool call. */
  result: string;
  isError: boolean;
}

export interface CoachRateLimit {
  status: 'allowed' | 'allowed_warning' | 'rejected';
  rateLimitType?: string;
  resetsAt?: number;
  utilization?: number;
}

/** One model call: text and tool uses merged from its frames, usage and stop reason from its `message_delta`. */
export interface CoachAssistantEvent {
  kind: 'assistant';
  /** API message id, the grouping key of the streamed frames. */
  messageId: string;
  /** Request id of the API call, null when the stream did not carry one. */
  requestId: string | null;
  model: string;
  /** Text of the call, empty when it only carried tool calls. */
  text: string;
  toolUses: { id: string; name: string; input: unknown }[];
  usage: CoachUsage;
  stopReason: string | null;
  /** Arrival of the call's `message_start`. */
  startedAt: Date;
  /** Arrival of the first content delta (time to first token), null when the call streamed none. */
  firstContentAt: Date | null;
  /** Arrival of the call's `message_delta`. */
  completedAt: Date;
}

/** Usage of an abandoned API attempt: what its `message_start` reported; its output is unknown. */
export type CoachAbandonedUsage = Omit<CoachUsage, 'outputTokens'> & { outputTokens: null };

/**
 * An API attempt the CLI abandoned after its `message_start` (a mid-stream failure it retries under a new message id):
 * it never got a `message_delta`. Its input and cache tokens are billed and counted in the turn's result usage; its
 * text and tool uses are not the turn's.
 */
export interface CoachAbandonedCallEvent {
  kind: 'abandoned_call';
  messageId: string;
  model: string;
  usage: CoachAbandonedUsage;
  /** Arrival of the attempt's `message_start`. */
  startedAt: Date;
  /** Arrival of what ended it: its `message_stop`, the next `message_start` or the result. */
  abandonedAt: Date;
}

/** One API call of a turn or job: completed (or delivered whole, without streaming) or abandoned. */
export type CoachCallEvent = CoachAssistantEvent | CoachAbandonedCallEvent;

export interface CoachToolResultEvent {
  kind: 'tool_result';
  toolUseId: string;
  toolName: string;
  result: string;
  isError: boolean;
  receivedAt: Date;
}

export type CoachTurnEvent = CoachCallEvent | CoachToolResultEvent;

export interface CoachTurnResult {
  /** Agent session id reported by the runtime. */
  sessionId: string;
  replyText: string;
  toolCalls: CoachToolCall[];
  /** One event per API call and per tool result, in stream order. */
  events: CoachTurnEvent[];
  totalUsage: CoachUsage;
  costUsd: number;
  durationMs: number;
  durationApiMs: number;
  numTurns: number;
  /** The last rate-limit event seen during the turn, null when none arrived. */
  rateLimit: CoachRateLimit | null;
}

export interface CoachRuntime<TMcpServer = unknown> {
  /** Whether the runtime still holds the agent session `id`. Fails when the lookup itself fails. */
  hasSession(id: string): Promise<boolean>;
  run(turn: CoachTurn<TMcpServer>): Promise<CoachTurnResult>;
}

/** The subscription's usage limit stopped the turn; `events` is what happened before. */
export class AgentLimitError extends Error {
  constructor(
    message: string,
    readonly events: CoachTurnEvent[],
    readonly rateLimit: CoachRateLimit | null,
  ) {
    super(message);
    this.name = 'AgentLimitError';
  }
}

export type AgentUnavailableReason = 'authentication' | 'billing' | 'overloaded' | 'server' | 'timeout';

/** The agent or the API behind it is unusable right now; `events` is what happened before. */
export class AgentUnavailableError extends Error {
  constructor(
    message: string,
    readonly reason: AgentUnavailableReason,
    readonly events: CoachTurnEvent[],
  ) {
    super(message);
    this.name = 'AgentUnavailableError';
  }
}

/**
 * One structured background call (claude-runtime-r1 T12a, D24): no tools, no stored session. The runtime derives the
 * JSON schema it asks the model for from `schema`, and parses the answer with it - one source for both.
 */
export interface CoachJob<T> {
  systemPrompt: string;
  /** The user message: everything the model gets to see. */
  input: string;
  schema: z.ZodType<T>;
  model: string;
}

export interface CoachJobResult<T> {
  /** The structured answer, already parsed by the job's schema. */
  output: T;
  /** One event per API call, abandoned attempts included, for the audit (INV-LLM-008). */
  events: CoachCallEvent[];
  totalUsage: CoachUsage;
  costUsd: number;
  durationMs: number;
}

export interface CoachJobRunner {
  runJob<T>(job: CoachJob<T>): Promise<CoachJobResult<T>>;
}

/** A job failed for a reason of its own (error result, bad answer); `events` is what happened before. */
export class AgentJobError extends Error {
  constructor(
    message: string,
    readonly events: CoachTurnEvent[],
  ) {
    super(message);
    this.name = 'AgentJobError';
  }
}

/**
 * A turn failed for any reason that is not a limit, an outage or the timeout (error result, broken stream, CLI exit);
 * `events` is what completed before (INV-LLM-008).
 */
export class AgentRunError extends Error {
  constructor(
    message: string,
    readonly events: CoachTurnEvent[],
  ) {
    super(message);
    this.name = 'AgentRunError';
  }
}

/**
 * What a failed runtime call streamed before it failed: the `events` every runtime error carries (`AgentRunError`,
 * `AgentJobError`, `AgentLimitError`, `AgentUnavailableError`); an error raised outside the runtime streamed nothing.
 */
export function eventsOfFailure(err: unknown): CoachTurnEvent[] {
  const events = (err as { events?: unknown } | null)?.events;
  return Array.isArray(events) ? (events as CoachTurnEvent[]) : [];
}

/** The model calls (completed and abandoned) a failed runtime call made before it failed. */
export function callsOfFailure(err: unknown): CoachCallEvent[] {
  return eventsOfFailure(err).filter(isCallEvent);
}

/** Whether an event is an API call (completed or abandoned) rather than a tool result. */
export function isCallEvent(e: CoachTurnEvent): e is CoachCallEvent {
  switch (e.kind) {
    case 'assistant':
    case 'abandoned_call':
      return true;
    case 'tool_result':
      return false;
  }
}
