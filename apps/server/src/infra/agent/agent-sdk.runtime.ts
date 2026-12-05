import * as fs from 'node:fs';
import * as path from 'node:path';

import type {
  getSessionInfo,
  McpSdkServerConfigWithInstance,
  Options,
  query,
  SDKAssistantMessage,
  SDKPartialAssistantMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';

import {
  AgentLimitError,
  AgentUnavailableError,
  type AgentUnavailableReason,
  type CoachAssistantEvent,
  type CoachRateLimit,
  type CoachRuntime,
  type CoachToolCall,
  type CoachTurn,
  type CoachTurnEvent,
  type CoachTurnResult,
  type CoachUsage,
} from '@domain/conversation/ports';

/** The SDK `query` function; tests inject a fake async generator instead. */
export type AgentQueryFn = typeof query;

/** The SDK `getSessionInfo` function; tests inject a fake. */
export type AgentSessionInfoFn = typeof getSessionInfo;

export type AgentTurn = CoachTurn<McpSdkServerConfigWithInstance>;

export interface AgentRuntimeEnv {
  /** Personal-subscription token (`claude setup-token`). */
  oauthToken: string;
  /** Dedicated Claude config dir, never logged in (claude-runtime-r1 D1). */
  configDir: string;
}

export interface AgentSdkRuntimeDeps {
  query: AgentQueryFn;
  getSessionInfo: AgentSessionInfoFn;
  env: AgentRuntimeEnv;
  /** Environment the child process inherits (minus the Claude/Anthropic variables). */
  processEnv: NodeJS.ProcessEnv;
  now: () => Date;
}

/** Turn limit, below the 420 s request timeout (FI-API-18). */
export const AGENT_TURN_TIMEOUT_MS = 400_000;

export const MCP_SERVER_NAME = 'coach';
const STRIPPED_ENV = /^(CLAUDE_CODE_|ANTHROPIC_|CLAUDECODE$)/;

/** Assistant `error` values that mean the agent or the API is unusable, by the reason they are reported under. */
const UNAVAILABLE_REASONS: Record<string, AgentUnavailableReason> = {
  authentication_failed: 'authentication',
  billing_error: 'billing',
  overloaded: 'overloaded',
  server_error: 'server',
};

interface SdkUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

/** The cache-write split by TTL, as `message_start` and the result carry it. */
interface SdkCacheCreation {
  ephemeral_5m_input_tokens: number;
  ephemeral_1h_input_tokens: number;
}

const USAGE_FIELDS = [
  'inputTokens',
  'outputTokens',
  'cacheCreationInputTokens',
  'cacheReadInputTokens',
  'cacheCreation5mInputTokens',
  'cacheCreation1hInputTokens',
] as const satisfies readonly (keyof CoachUsage)[];

function requireCacheCreation(source: string, split: SdkCacheCreation | null | undefined): SdkCacheCreation {
  if (!split) {
    throw new Error(`Agent runtime: ${source} carries no cache_creation split`);
  }
  return split;
}

function mapUsage(u: SdkUsage, split: SdkCacheCreation): CoachUsage {
  return {
    inputTokens: u.input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
    cacheCreationInputTokens: u.cache_creation_input_tokens ?? 0,
    cacheReadInputTokens: u.cache_read_input_tokens ?? 0,
    cacheCreation5mInputTokens: split.ephemeral_5m_input_tokens,
    cacheCreation1hInputTokens: split.ephemeral_1h_input_tokens,
  };
}

type SdkStreamEvent = SDKPartialAssistantMessage['event'];

/** The API calls of one turn, in the order their `message_start` arrived. */
interface CallTrace {
  calls: Map<string, CallState>;
  /** The call whose `message_start` came last: the `message_delta` and content deltas that follow belong to it. */
  current: CallState | null;
  /** Ids of assistant messages that arrived without a `message_start`. */
  unstartedIds: string[];
}

/** One API call while its frames arrive; it becomes an event at its `message_delta`. */
interface CallState {
  id: string;
  startedAt: Date;
  firstContentAt: Date | null;
  cacheCreation: SdkCacheCreation;
  requestId: string | null;
  model: string;
  text: string;
  toolUses: { id: string; name: string; input: unknown }[];
  completed: boolean;
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map(part =>
        part && typeof part === 'object' && (part as { type?: string }).type === 'text'
          ? (part as { text: string }).text
          : JSON.stringify(part),
      )
      .join('\n');
  }
  return JSON.stringify(content);
}

/**
 * Coach runtime on the Claude Agent SDK (claude-runtime-r1 T1): one `query()`
 * per turn. Every unexpected state (MCP server down, tool list drift, error
 * result, missing init/result) throws — nothing is degraded silently.
 */
export class AgentSdkRuntime implements CoachRuntime<McpSdkServerConfigWithInstance> {
  /**
   * Working directory of every agent process. Fixed under the config dir: the CLI keys its sessions by project
   * directory, so a directory that changes per process would lose every session on restart.
   */
  readonly cwd: string;

  constructor(private readonly deps: AgentSdkRuntimeDeps) {
    this.cwd = path.join(deps.env.configDir, 'workdir');
    fs.mkdirSync(this.cwd, { recursive: true });
  }

  async hasSession(id: string): Promise<boolean> {
    return (await this.deps.getSessionInfo(id, { dir: this.cwd })) !== undefined;
  }

  private childEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.deps.processEnv)) {
      if (v !== undefined && !STRIPPED_ENV.test(k)) {
        env[k] = v;
      }
    }
    env.CLAUDE_CODE_OAUTH_TOKEN = this.deps.env.oauthToken;
    env.CLAUDE_CONFIG_DIR = this.deps.env.configDir;
    env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
    return env;
  }

  private buildOptions(turn: AgentTurn, abortController: AbortController): Options {
    return {
      systemPrompt: turn.systemPrompt,
      tools: [],
      mcpServers: { [MCP_SERVER_NAME]: turn.mcpServer },
      strictMcpConfig: true,
      settingSources: [],
      allowedTools: turn.allowedTools,
      permissionMode: 'dontAsk',
      persistSession: true,
      includePartialMessages: true,
      model: turn.model,
      effort: turn.effort,
      maxTurns: turn.maxTurns,
      cwd: this.cwd,
      abortController,
      env: this.childEnv(),
      ...(turn.resume ? { resume: turn.sessionId } : { sessionId: turn.sessionId }),
    };
  }

  private checkInit(msg: { tools: string[]; mcp_servers: { name: string; status: string }[] }, turn: AgentTurn): void {
    for (const s of msg.mcp_servers) {
      if (s.status !== 'connected') {
        throw new Error(`Agent runtime: MCP server "${s.name}" is not connected (status: ${s.status})`);
      }
    }
    const got = [...msg.tools].sort();
    const want = [...turn.allowedTools].sort();
    if (got.length !== want.length || got.some((t, i) => t !== want[i])) {
      const extra = got.filter(t => !want.includes(t));
      const missing = want.filter(t => !got.includes(t));
      throw new Error(
        `Agent runtime: init tool list differs from allowedTools (unexpected: [${extra.join(', ')}], missing: [${missing.join(', ')}])`,
      );
    }
  }

  async run(turn: AgentTurn): Promise<CoachTurnResult> {
    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), AGENT_TURN_TIMEOUT_MS);
    const events: CoachTurnEvent[] = [];
    try {
      return await this.consume(turn, abortController, events);
    } catch (err) {
      if (abortController.signal.aborted) {
        throw new AgentUnavailableError(
          `Agent runtime: turn aborted after ${AGENT_TURN_TIMEOUT_MS} ms`,
          'timeout',
          events,
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  private async consume(
    turn: AgentTurn,
    abortController: AbortController,
    events: CoachTurnEvent[],
  ): Promise<CoachTurnResult> {
    const stream = this.deps.query({ prompt: turn.userMessage, options: this.buildOptions(turn, abortController) });

    let sawInit = false;
    const toolCalls: CoachToolCall[] = [];
    const trace: CallTrace = { calls: new Map(), current: null, unstartedIds: [] };
    let assistantError: string | null = null;
    let rateLimit: CoachRateLimit | null = null;

    for await (const msg of stream) {
      switch (msg.type) {
        case 'system':
          if (msg.subtype === 'init') {
            this.checkInit(msg, turn);
            sawInit = true;
          }
          break;
        case 'stream_event':
          this.onStreamEvent(msg.event, trace, events);
          break;
        case 'assistant':
          this.onAssistant(msg, trace, toolCalls);
          if (msg.error !== undefined) {
            assistantError = msg.error;
          }
          break;
        case 'user':
          this.collectToolResults(msg.message.content, toolCalls, events);
          break;
        case 'rate_limit_event': {
          const i = msg.rate_limit_info;
          rateLimit = {
            status: i.status,
            ...(i.rateLimitType !== undefined && { rateLimitType: i.rateLimitType }),
            ...(i.resetsAt !== undefined && { resetsAt: i.resetsAt }),
            ...(i.utilization !== undefined && { utilization: i.utilization }),
          };
          break;
        }
        case 'result': {
          if (!sawInit) {
            throw new Error('Agent runtime: result arrived without an init message');
          }
          if (msg.subtype !== 'success' || msg.is_error) {
            throw this.failure(msg, events, assistantError, rateLimit);
          }
          const totalUsage = mapUsage(msg.usage, requireCacheCreation('result usage', msg.usage.cache_creation));
          this.checkCalls(trace, events, totalUsage);
          return {
            sessionId: msg.session_id,
            replyText: msg.result,
            toolCalls,
            events,
            totalUsage,
            costUsd: msg.total_cost_usd,
            durationMs: msg.duration_ms,
            durationApiMs: msg.duration_api_ms,
            numTurns: msg.num_turns,
            rateLimit,
          };
        }
        default:
          break;
      }
    }
    throw new Error(
      sawInit
        ? 'Agent runtime: stream ended without a result message'
        : 'Agent runtime: stream ended without an init message',
    );
  }

  private onStreamEvent(ev: SdkStreamEvent, trace: CallTrace, events: CoachTurnEvent[]): void {
    if (ev.type === 'message_start') {
      trace.current = this.startCall(ev.message);
      trace.calls.set(trace.current.id, trace.current);
    } else if (ev.type === 'content_block_delta' && trace.current && trace.current.firstContentAt === null) {
      trace.current.firstContentAt = this.deps.now();
    } else if (ev.type === 'message_delta') {
      if (!trace.current) {
        throw new Error('Agent runtime: message_delta arrived before any message_start');
      }
      events.push(this.completeCall(trace.current, ev));
    }
  }

  private onAssistant(msg: SDKAssistantMessage, trace: CallTrace, toolCalls: CoachToolCall[]): void {
    const call = trace.calls.get(msg.message.id);
    const blocks = this.readBlocks(msg.message.content);
    for (const use of blocks.toolUses) {
      toolCalls.push({ ...use, result: '', isError: false });
    }
    if (call) {
      call.requestId = msg.request_id ?? null;
      call.text += blocks.text;
      call.toolUses.push(...blocks.toolUses);
    } else {
      trace.unstartedIds.push(msg.message.id);
    }
  }

  private startCall(message: {
    id: string;
    model: string;
    usage: { cache_creation?: SdkCacheCreation | null };
  }): CallState {
    return {
      id: message.id,
      startedAt: this.deps.now(),
      firstContentAt: null,
      cacheCreation: requireCacheCreation(`message_start of ${message.id}`, message.usage.cache_creation),
      requestId: null,
      model: message.model,
      text: '',
      toolUses: [],
      completed: false,
    };
  }

  private readBlocks(content: unknown[]): { text: string; toolUses: CallState['toolUses'] } {
    let text = '';
    const toolUses: CallState['toolUses'] = [];
    for (const block of content as { type: string; text?: string; id?: string; name?: string; input?: unknown }[]) {
      if (block.type === 'text') {
        text += block.text;
      } else if (block.type === 'tool_use') {
        toolUses.push({ id: block.id as string, name: block.name as string, input: block.input });
      }
    }
    return { text, toolUses };
  }

  /** The call's `message_delta` carries its final usage and stop reason; the call is complete here. */
  private completeCall(
    call: CallState,
    ev: { delta: { stop_reason: string | null }; usage: SdkUsage },
  ): CoachAssistantEvent {
    call.completed = true;
    return {
      kind: 'assistant',
      messageId: call.id,
      requestId: call.requestId,
      model: call.model,
      text: call.text,
      toolUses: call.toolUses,
      usage: mapUsage(ev.usage, call.cacheCreation),
      stopReason: ev.delta.stop_reason,
      startedAt: call.startedAt,
      firstContentAt: call.firstContentAt,
      completedAt: this.deps.now(),
    };
  }

  private collectToolResults(
    content: SDKUserMessage['message']['content'],
    toolCalls: CoachToolCall[],
    events: CoachTurnEvent[],
  ): void {
    if (!Array.isArray(content)) {
      return;
    }
    for (const block of content) {
      if (block.type !== 'tool_result') {
        continue;
      }
      const call = toolCalls.find(c => c.id === block.tool_use_id);
      if (!call) {
        throw new Error(`Agent runtime: tool_result for unknown tool_use id ${block.tool_use_id}`);
      }
      call.result = toolResultText(block.content);
      call.isError = block.is_error === true;
      events.push({
        kind: 'tool_result',
        toolUseId: call.id,
        toolName: call.name,
        result: call.result,
        isError: call.isError,
        receivedAt: this.deps.now(),
      });
    }
  }

  /** On a success result every call must be complete and the per-call usages must add up to the result's. */
  private checkCalls(trace: CallTrace, events: CoachTurnEvent[], totalUsage: CoachUsage): void {
    if (trace.unstartedIds.length > 0) {
      throw new Error(
        `Agent runtime: assistant message ${trace.unstartedIds[0]} has no message_start (partial messages are not streamed)`,
      );
    }
    for (const call of trace.calls.values()) {
      if (!call.completed) {
        throw new Error(`Agent runtime: API call ${call.id} has no message_delta`);
      }
    }
    const sum = Object.fromEntries(USAGE_FIELDS.map(f => [f, 0])) as unknown as CoachUsage;
    for (const e of events) {
      if (e.kind === 'assistant') {
        for (const f of USAGE_FIELDS) {
          sum[f] += e.usage[f];
        }
      }
    }
    const differing = USAGE_FIELDS.filter(f => sum[f] !== totalUsage[f]);
    if (differing.length > 0) {
      const detail = differing.map(f => `${f}: calls ${sum[f]}, result ${totalUsage[f]}`).join('; ');
      throw new Error(`Agent runtime: per-call usage does not add up to the result usage (${detail})`);
    }
  }

  private failure(
    msg: { subtype: string; is_error: boolean; result?: string; errors?: string[] },
    events: CoachTurnEvent[],
    assistantError: string | null,
    rateLimit: CoachRateLimit | null,
  ): Error {
    const errors = msg.errors ?? [];
    let detail = '(no details)';
    if (errors.length > 0) {
      detail = errors.join('; ');
    } else if (msg.subtype === 'success' && msg.result !== undefined) {
      detail = msg.result;
    }
    const message = `Agent runtime: turn failed (${msg.subtype}): ${detail}`;
    if (rateLimit?.status === 'rejected' || assistantError === 'rate_limit') {
      return new AgentLimitError(message, events, rateLimit);
    }
    const reason = assistantError === null ? undefined : UNAVAILABLE_REASONS[assistantError];
    if (reason !== undefined) {
      return new AgentUnavailableError(message, reason, events);
    }
    return new Error(message);
  }
}
