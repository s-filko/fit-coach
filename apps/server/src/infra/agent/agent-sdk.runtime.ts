import * as fs from 'node:fs';
import * as path from 'node:path';

import type {
  getSessionInfo,
  McpSdkServerConfigWithInstance,
  Options,
  query,
  SDKAssistantMessage,
  SDKPartialAssistantMessage,
  SDKResultSuccess,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import {
  AgentJobError,
  AgentLimitError,
  AgentRunError,
  AgentUnavailableError,
  type AgentUnavailableReason,
  type CoachAssistantEvent,
  type CoachJob,
  type CoachJobResult,
  type CoachJobRunner,
  type CoachRateLimit,
  type CoachRuntime,
  type CoachToolResultEvent,
  type CoachTurn,
  type CoachTurnEvent,
  type CoachTurnResult,
  type CoachUsage,
  isCallEvent,
  type LogPort,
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
  logger: Pick<LogPort, 'warn'>;
}

/** Turn limit, below the 420 s request timeout (FI-API-18). */
export const AGENT_TURN_TIMEOUT_MS = 400_000;

export const MCP_SERVER_NAME = 'coach';
/** What the SDK puts before the name of a tool of the coach MCP server, e.g. `mcp__coach__log_sets`. */
export const MCP_TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;

/** The coach server's own name of a tool (`log_sets`); a name of another server is a bug and throws. */
export function shortToolName(name: string): string {
  if (!name.startsWith(MCP_TOOL_PREFIX)) {
    throw new Error(`Agent runtime: ${name} is not a tool of the ${MCP_SERVER_NAME} MCP server`);
  }
  return name.slice(MCP_TOOL_PREFIX.length);
}
/** The tool the SDK adds to answer with the `outputFormat` schema. */
const STRUCTURED_OUTPUT_TOOL = 'StructuredOutput';
const STRIPPED_ENV = /^(CLAUDE_CODE_|ANTHROPIC_|CLAUDECODE$)/;
/** System messages of a CLI retry or model fallback: logged, the turn goes on. */
const CLI_RETRY_SUBTYPES: ReadonlySet<string> = new Set(['api_retry', 'model_fallback']);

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

/** The usage fields an abandoned attempt reports exactly (all but the output). */
const INPUT_USAGE_FIELDS = USAGE_FIELDS.filter(
  (f): f is Exclude<(typeof USAGE_FIELDS)[number], 'outputTokens'> => f !== 'outputTokens',
);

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

/**
 * The turn as ONE SDK user message with two text blocks, the `<context>` and the client's text (T8a): a client text
 * containing `</context>` stays inside its own block and cannot pose as context.
 */
async function* turnPrompt(turn: AgentTurn): AsyncGenerator<SDKUserMessage> {
  yield {
    type: 'user',
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [
        { type: 'text', text: turn.context },
        { type: 'text', text: turn.userText },
      ],
    },
  };
}

/**
 * The API calls of one turn. A streamed call starts at its `message_start` and completes at its `message_delta`; one
 * that reaches its `message_stop` or the next `message_start` without a `message_delta` was abandoned by the CLI, which
 * retries it under a new id; one still open when the result arrives or the turn fails is closed as abandoned too. An
 * `assistant` message whose id had no `message_start` is a call the CLI delivered whole (non-streaming fallback).
 */
/** The warn logged when an open call is closed as abandoned, by what closed it. */
const ABANDONED_CALL_WARN = {
  retried: 'Agent runtime: API call abandoned without message_delta; the CLI retries it under a new id',
  ended: 'Agent runtime: API call still open without message_delta when the CLI result ended the turn',
  failed: 'Agent runtime: API call still open without message_delta when the turn failed',
} as const;

interface CallTrace {
  calls: Map<string, CallState>;
  /** The streamed call still open: the content deltas and the `message_delta` that follow belong to it. */
  current: CallState | null;
  /** Ids of the calls delivered whole, each an assistant event already. */
  nonStreamedIds: Set<string>;
  /** Every tool use any call carried, by id: a tool result names one of these. */
  toolUses: Map<string, { id: string; name: string; input: unknown }>;
}

/** One streamed API call while its frames arrive; it becomes an event when it completes or is abandoned. */
interface CallState {
  id: string;
  startedAt: Date;
  firstContentAt: Date | null;
  /** The usage its `message_start` reported: an abandoned call's billed input and cache tokens. */
  startUsage: SdkUsage;
  cacheCreation: SdkCacheCreation;
  requestId: string | null;
  model: string;
  text: string;
  toolUses: { id: string; name: string; input: unknown }[];
  status: 'open' | 'completed' | 'abandoned';
  /**
   * Results of its tool uses that arrived while it was still open: they follow its event (completed or abandoned),
   * never precede it — the call event is the transcript's `tool_call` row.
   */
  heldResults: CoachToolResultEvent[];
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
export class AgentSdkRuntime implements CoachRuntime<McpSdkServerConfigWithInstance>, CoachJobRunner {
  /**
   * Working directory of every agent process. Fixed under the config dir: the CLI keys its sessions by project
   * directory, so a directory that changes per process would lose every session on restart.
   */
  readonly cwd: string;

  constructor(private readonly deps: AgentSdkRuntimeDeps) {
    this.cwd = path.join(deps.env.configDir, 'workdir');
    // Created at boot when missing; an existing but read-only dir throws here (EACCES), not on the first turn.
    fs.mkdirSync(this.cwd, { recursive: true });
    fs.accessSync(deps.env.configDir, fs.constants.W_OK);
    fs.accessSync(this.cwd, fs.constants.W_OK);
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

  /** The lock-down every agent process runs under, turn or job: no built-in tools, no settings, no unlisted tool. */
  private baseOptions(model: string, allowedTools: string[], abortController: AbortController): Options {
    return {
      tools: [],
      strictMcpConfig: true,
      settingSources: [],
      allowedTools,
      permissionMode: 'dontAsk',
      includePartialMessages: true,
      model,
      cwd: this.cwd,
      abortController,
      env: this.childEnv(),
    };
  }

  private buildOptions(turn: AgentTurn, abortController: AbortController): Options {
    return {
      ...this.baseOptions(turn.model, turn.allowedTools, abortController),
      systemPrompt: turn.systemPrompt,
      mcpServers: { [MCP_SERVER_NAME]: turn.mcpServer },
      persistSession: true,
      effort: turn.effort,
      maxTurns: turn.maxTurns,
      ...(turn.resume ? { resume: turn.sessionId } : { sessionId: turn.sessionId }),
    };
  }

  private buildJobOptions(job: CoachJob<unknown>, abortController: AbortController): Options {
    return {
      ...this.baseOptions(job.model, [], abortController),
      systemPrompt: job.systemPrompt,
      persistSession: false,
      outputFormat: { type: 'json_schema', schema: z.toJSONSchema(job.schema, { target: 'draft-7' }) },
    };
  }

  private checkMcpConnected(msg: { mcp_servers: { name: string; status: string }[] }): void {
    for (const s of msg.mcp_servers) {
      if (s.status !== 'connected') {
        throw new Error(`Agent runtime: MCP server "${s.name}" is not connected (status: ${s.status})`);
      }
    }
  }

  private checkInit(msg: { tools: string[]; mcp_servers: { name: string; status: string }[] }, turn: AgentTurn): void {
    this.checkMcpConnected(msg);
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

  /**
   * One coach turn. Every failure carries the events completed before it (INV-LLM-008): a limit, an outage or the
   * timeout as their own errors, anything else (error result, broken stream, CLI exit) as `AgentRunError`.
   */
  async run(turn: AgentTurn): Promise<CoachTurnResult> {
    const events: CoachTurnEvent[] = [];
    try {
      return await this.guarded(async abortController => {
        const stream = this.deps.query({ prompt: turnPrompt(turn), options: this.buildOptions(turn, abortController) });
        const { result, totalUsage, rateLimit } = await this.consume(stream, msg => this.checkInit(msg, turn), events);
        return {
          events,
          totalUsage,
          costUsd: result.total_cost_usd,
          numTurns: result.num_turns,
          rateLimit,
        };
      }, events);
    } catch (err) {
      if (err instanceof AgentLimitError || err instanceof AgentUnavailableError || err instanceof AgentRunError) {
        throw err;
      }
      const cause = err instanceof Error ? `${err.name}: ${err.message}` : `non-Error thrown: ${String(err)}`;
      throw new AgentRunError(cause, events);
    }
  }

  /**
   * One structured session-close-job call (claude-runtime-r1 T12a, INV-LLM-008): no MCP server, no tools, no stored
   * session. The answer is validated by the job's schema; every failure carries the calls made before it in `events`.
   */
  async runJob<T>(job: CoachJob<T>): Promise<CoachJobResult<T>> {
    const events: CoachTurnEvent[] = [];
    try {
      return await this.guarded(async abortController => {
        const stream = this.deps.query({ prompt: job.input, options: this.buildJobOptions(job, abortController) });
        const { result } = await this.consume(stream, msg => this.checkJobInit(msg), events);
        if (result.structured_output === undefined) {
          throw new Error('Agent runtime: job result carries no structured output');
        }
        const parsed = job.schema.safeParse(result.structured_output);
        if (!parsed.success) {
          throw new Error(`Agent runtime: job output does not match the schema: ${parsed.error.message}`);
        }
        return {
          output: parsed.data,
          events: events.filter(isCallEvent),
        };
      }, events);
    } catch (err) {
      if (err instanceof AgentLimitError || err instanceof AgentUnavailableError) {
        throw err;
      }
      throw new AgentJobError((err as Error).message, events);
    }
  }

  private checkJobInit(msg: { tools: string[]; mcp_servers: { name: string; status: string }[] }): void {
    if (msg.mcp_servers.length > 0) {
      throw new Error(
        `Agent runtime: a job runs without MCP servers, init lists: ${msg.mcp_servers.map(s => s.name).join(', ')}`,
      );
    }
    const foreign = msg.tools.filter(t => t !== STRUCTURED_OUTPUT_TOOL);
    if (foreign.length > 0) {
      throw new Error(`Agent runtime: a job runs without tools, init lists: [${foreign.join(', ')}]`);
    }
  }

  /** Runs `body` under the turn time limit; an abort by the limit becomes `AgentUnavailableError('timeout')`. */
  private async guarded<R>(
    body: (abortController: AbortController) => Promise<R>,
    events: CoachTurnEvent[],
  ): Promise<R> {
    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), AGENT_TURN_TIMEOUT_MS);
    try {
      return await body(abortController);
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
    stream: ReturnType<AgentQueryFn>,
    checkInit: (msg: { tools: string[]; mcp_servers: { name: string; status: string }[] }) => void,
    events: CoachTurnEvent[],
  ): Promise<{
    result: SDKResultSuccess;
    totalUsage: CoachUsage;
    rateLimit: CoachRateLimit | null;
  }> {
    const trace: CallTrace = { calls: new Map(), current: null, nonStreamedIds: new Set(), toolUses: new Map() };
    try {
      return await this.consumeMessages(stream, checkInit, events, trace);
    } catch (err) {
      // Every exit that throws (stream ended without a result, CLI exit, a later message that throws, the turn
      // timeout aborting the stream) keeps the call still open and the results of its executed tools (INV-LLM-008).
      this.abandonOpenCall(trace, events, 'failed');
      throw err;
    }
  }

  private async consumeMessages(
    stream: ReturnType<AgentQueryFn>,
    checkInit: (msg: { tools: string[]; mcp_servers: { name: string; status: string }[] }) => void,
    events: CoachTurnEvent[],
    trace: CallTrace,
  ): Promise<{
    result: SDKResultSuccess;
    totalUsage: CoachUsage;
    rateLimit: CoachRateLimit | null;
  }> {
    let sawInit = false;
    let assistantError: string | null = null;
    let rateLimit: CoachRateLimit | null = null;

    for await (const msg of stream) {
      switch (msg.type) {
        case 'system':
          this.onSystem(msg, checkInit);
          if (msg.subtype === 'init') {
            sawInit = true;
          }
          break;
        case 'stream_event':
          this.onStreamEvent(msg.event, trace, events);
          break;
        case 'assistant':
          if (msg.error !== undefined) {
            // The CLI's synthetic report of a failed API call, not a call: the error result follows.
            assistantError = msg.error;
          } else {
            this.onAssistant(msg, trace, events);
          }
          break;
        case 'user':
          this.collectToolResults(msg.message.content, trace, events);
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
          this.abandonOpenCall(trace, events, 'ended');
          if (msg.subtype !== 'success' || msg.is_error) {
            throw this.failure(msg, events, assistantError, rateLimit);
          }
          const totalUsage = mapUsage(msg.usage, requireCacheCreation('result usage', msg.usage.cache_creation));
          this.checkUsage(events, totalUsage);
          return { result: msg, totalUsage, rateLimit };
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

  /** `init` is checked; a CLI retry or model fallback is logged — the turn goes on. */
  private onSystem(
    msg: { subtype: string } & Partial<{ tools: string[]; mcp_servers: { name: string; status: string }[] }>,
    checkInit: (msg: { tools: string[]; mcp_servers: { name: string; status: string }[] }) => void,
  ): void {
    if (msg.subtype === 'init') {
      checkInit(msg as { tools: string[]; mcp_servers: { name: string; status: string }[] });
    } else if (CLI_RETRY_SUBTYPES.has(msg.subtype)) {
      const { session_id: _sessionId, uuid: _uuid, type: _type, ...detail } = msg as Record<string, unknown>;
      this.deps.logger.warn(detail, `Agent runtime: CLI ${msg.subtype}`);
    }
  }

  private onStreamEvent(ev: SdkStreamEvent, trace: CallTrace, events: CoachTurnEvent[]): void {
    switch (ev.type) {
      case 'message_start':
        this.abandonOpenCall(trace, events, 'retried');
        trace.current = this.startCall(ev.message);
        trace.calls.set(trace.current.id, trace.current);
        break;
      case 'content_block_delta':
        if (trace.current && trace.current.firstContentAt === null) {
          trace.current.firstContentAt = this.deps.now();
        }
        break;
      case 'message_delta':
        if (!trace.current) {
          throw new Error('Agent runtime: message_delta arrived with no open message_start');
        }
        events.push(this.completeCall(trace.current, ev), ...trace.current.heldResults);
        break;
      case 'message_stop':
        this.abandonOpenCall(trace, events, 'retried');
        trace.current = null;
        break;
      default:
        break;
    }
  }

  /**
   * The open call, if it never got its `message_delta`, becomes an `abandoned_call` followed by the results of its
   * tool uses that arrived: the CLI abandoned it and retries it under a new id (`retried`), the CLI's result ended the
   * turn while it was open (`ended`), or the turn failed while it was open (`failed`). The one routine that releases a
   * call's held results outside its `message_delta`.
   */
  private abandonOpenCall(trace: CallTrace, events: CoachTurnEvent[], cause: 'retried' | 'ended' | 'failed'): void {
    const call = trace.current;
    if (call === null || call.status !== 'open') {
      return;
    }
    call.status = 'abandoned';
    trace.current = null;
    const usage = mapUsage(call.startUsage, call.cacheCreation);
    events.push({
      kind: 'abandoned_call',
      messageId: call.id,
      model: call.model,
      toolUses: call.toolUses,
      usage: { ...usage, outputTokens: null },
      startedAt: call.startedAt,
      abandonedAt: this.deps.now(),
    });
    events.push(...call.heldResults);
    this.deps.logger.warn({ messageId: call.id, model: call.model }, ABANDONED_CALL_WARN[cause]);
  }

  private onAssistant(msg: SDKAssistantMessage, trace: CallTrace, events: CoachTurnEvent[]): void {
    const { id } = msg.message;
    const blocks = this.readBlocks(msg.message.content);
    for (const use of blocks.toolUses) {
      trace.toolUses.set(use.id, use);
    }
    const call = trace.calls.get(id);
    if (call) {
      call.requestId = msg.request_id ?? null;
      call.text += blocks.text;
      call.toolUses.push(...blocks.toolUses);
      return;
    }
    if (trace.nonStreamedIds.has(id)) {
      throw new Error(`Agent runtime: non-streamed API call ${id} arrived as more than one assistant message`);
    }
    trace.nonStreamedIds.add(id);
    const at = this.deps.now();
    events.push({
      kind: 'assistant',
      messageId: id,
      requestId: msg.request_id ?? null,
      model: msg.message.model,
      text: blocks.text,
      toolUses: blocks.toolUses,
      usage: mapUsage(
        msg.message.usage,
        requireCacheCreation(`assistant message ${id}`, msg.message.usage.cache_creation),
      ),
      stopReason: msg.message.stop_reason,
      startedAt: at,
      firstContentAt: null,
      completedAt: at,
    });
  }

  private startCall(message: {
    id: string;
    model: string;
    usage: SdkUsage & { cache_creation?: SdkCacheCreation | null };
  }): CallState {
    return {
      id: message.id,
      startedAt: this.deps.now(),
      firstContentAt: null,
      startUsage: message.usage,
      cacheCreation: requireCacheCreation(`message_start of ${message.id}`, message.usage.cache_creation),
      requestId: null,
      model: message.model,
      text: '',
      toolUses: [],
      status: 'open',
      heldResults: [],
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
    call.status = 'completed';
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

  /**
   * A tool result names the tool use it answers, whichever call (completed or abandoned) carried it. A result for a
   * tool use of the call still open is held until that call's event is emitted.
   */
  private collectToolResults(
    content: SDKUserMessage['message']['content'],
    trace: CallTrace,
    events: CoachTurnEvent[],
  ): void {
    if (!Array.isArray(content)) {
      return;
    }
    for (const block of content) {
      if (block.type !== 'tool_result') {
        continue;
      }
      const use = trace.toolUses.get(block.tool_use_id);
      if (!use) {
        throw new Error(`Agent runtime: tool_result for unknown tool_use id ${block.tool_use_id}`);
      }
      const result: CoachToolResultEvent = {
        kind: 'tool_result',
        toolUseId: use.id,
        toolName: use.name,
        result: toolResultText(block.content),
        isError: block.is_error === true,
        receivedAt: this.deps.now(),
      };
      const open = trace.current;
      if (open !== null && open.status === 'open' && open.toolUses.some(u => u.id === use.id)) {
        open.heldResults.push(result);
      } else {
        events.push(result);
      }
    }
  }

  /**
   * The per-call usages must add up to the result's: every input and cache field exactly, over completed, non-streamed
   * and abandoned calls. Output exactly when nothing was abandoned; otherwise the result also counts the CLI's estimate
   * for the abandoned attempts, so it may exceed the completed calls' output (the residual is logged) but never fall
   * below it.
   */
  private checkUsage(events: CoachTurnEvent[], totalUsage: CoachUsage): void {
    const calls = events.filter(isCallEvent);
    const abandonedIds = calls.flatMap(e => (e.kind === 'abandoned_call' ? [e.messageId] : []));
    const sum = Object.fromEntries(USAGE_FIELDS.map(f => [f, 0])) as unknown as CoachUsage;
    for (const e of calls) {
      switch (e.kind) {
        case 'assistant':
          for (const f of USAGE_FIELDS) {
            sum[f] += e.usage[f];
          }
          break;
        case 'abandoned_call':
          // Its output is unknown: the completed calls' output sum leaves it out.
          for (const f of INPUT_USAGE_FIELDS) {
            sum[f] += e.usage[f];
          }
          break;
      }
    }
    const outputDiffers =
      abandonedIds.length === 0
        ? sum.outputTokens !== totalUsage.outputTokens
        : sum.outputTokens > totalUsage.outputTokens;
    const differing = USAGE_FIELDS.filter(f => (f === 'outputTokens' ? outputDiffers : sum[f] !== totalUsage[f]));
    if (differing.length > 0) {
      const detail = differing.map(f => `${f}: calls ${sum[f]}, result ${totalUsage[f]}`).join('; ');
      throw new Error(`Agent runtime: per-call usage does not add up to the result usage (${detail})`);
    }
    if (abandonedIds.length > 0) {
      this.deps.logger.warn(
        { abandonedIds, outputResidual: totalUsage.outputTokens - sum.outputTokens },
        'Agent runtime: result output includes the CLI estimate for abandoned API calls',
      );
    }
  }

  private failure(
    msg: { subtype: string; is_error: boolean; result?: string; errors?: string[] },
    events: CoachTurnEvent[],
    assistantError: string | null,
    rateLimit: CoachRateLimit | null,
  ): AgentLimitError | AgentUnavailableError | AgentRunError {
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
    return new AgentRunError(message, events);
  }
}
