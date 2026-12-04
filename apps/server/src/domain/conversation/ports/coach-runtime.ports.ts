/**
 * Port of the agent runtime that answers one coach turn (claude-runtime-r1 T1).
 * The domain knows nothing about the SDK behind it: the MCP server the caller
 * hands over is opaque (`TMcpServer`), typed by the infra adapter.
 */

export interface CoachTurn<TMcpServer = unknown> {
  /** Agent session id: the id to create (`resume: false`) or the one to continue (`resume: true`). */
  sessionId: string;
  resume: boolean;
  systemPrompt: string;
  userMessage: string;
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
}

export interface CoachToolCall {
  id: string;
  name: string;
  input: unknown;
  /** Result text of the tool call. */
  result: string;
  isError: boolean;
}

/** Usage of one assistant message (one model call inside the turn). */
export interface CoachAssistantUsage extends CoachUsage {
  /** The assistant message's text, empty when it only carried tool calls. */
  text: string;
  model: string;
}

export interface CoachRateLimit {
  status: 'allowed' | 'allowed_warning' | 'rejected';
  rateLimitType?: string;
  resetsAt?: number;
  utilization?: number;
}

export interface CoachTurnResult {
  /** Agent session id reported by the runtime. */
  sessionId: string;
  replyText: string;
  toolCalls: CoachToolCall[];
  assistantUsage: CoachAssistantUsage[];
  totalUsage: CoachUsage;
  costUsd: number;
  durationMs: number;
  durationApiMs: number;
  numTurns: number;
  /** The last rate-limit event seen during the turn, null when none arrived. */
  rateLimit: CoachRateLimit | null;
}

export interface CoachRuntime<TMcpServer = unknown> {
  run(turn: CoachTurn<TMcpServer>): Promise<CoachTurnResult>;
}
