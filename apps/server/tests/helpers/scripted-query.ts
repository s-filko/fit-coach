/**
 * A scripted stand-in for the Claude Agent SDK `query` function (claude-runtime-r1 T8a). It replaces only the model
 * and the CLI process: the real `AgentSdkRuntime` consumes its stream, and every tool call it scripts runs the REAL
 * tool handler of the in-process MCP server the runtime passed in `options.mcpServers.coach` — the arguments are
 * validated against the tool's input schema first, as the MCP layer does (a violation comes back as an error result,
 * the handler is not called), and the handler's real reply is fed back as the `tool_result`.
 *
 * Stream shape (modelled on the real captures in `src/infra/agent/__tests__/fixtures/sdk-turn-partial.json`, Agent
 * SDK 0.3.337 with `includePartialMessages: true`): `system/init` with the tool list the server holds and the server
 * `connected`; per API call `stream_event` `message_start` (snapshot usage with the 5 m / 1 h cache split), per
 * content block `content_block_start` / a delta / the `assistant` frame / `content_block_stop`, then `message_delta`
 * with the call's final usage and stop reason and `message_stop`; a `rate_limit_event` after the first call; one
 * `user` message per tool result; finally a `result` whose usage is the sum of the calls. A scripted API failure is
 * the CLI's synthetic assistant message (`error` set, model `<synthetic>`, no stream events) followed by an error
 * result, as in the runtime's unit tests.
 *
 * Jobs: a query with `outputFormat` (a session close job) is answered by `answerJobs` — one `StructuredOutput` call
 * and a success result carrying the answer as `structured_output`; it consumes no scripted turn.
 *
 * Sessions: a query with `sessionId` creates that session (when `persistSession` is true), one with `resume` must name
 * a stored one (the CLI fails otherwise). `getSessionInfo` answers from the same store, so the runtime's `hasSession`
 * sees what the scripted CLI holds; `forgetSession` simulates a lost session file.
 *
 * No fallbacks: a query with no scripted turn left, a tool the turn does not offer, a turn prompt without a session id
 * or a job query with no `answerJobs` set
 * throws — the test sees the gap instead of an invented answer. Every query is recorded (options, the prompt as
 * received, the tool calls with their real replies) so tests can assert what the service sent.
 */
import { randomUUID } from 'node:crypto';

import { type AgentQueryFn, type AgentSessionInfoFn, MCP_TOOL_PREFIX } from '@infra/agent/agent-sdk.runtime';

import { callTool, serverTools } from './mcp-tools';

type Msg = Record<string, unknown>;

/** A tool call of a scripted API call; `input` may be computed from the replies of the turn's earlier tool calls. */
export interface ScriptedToolUse {
  /** The tool name without the `MCP_TOOL_PREFIX` (`mcp__coach__`). */
  tool: string;
  input: Record<string, unknown> | ((turn: TurnSoFar) => Record<string, unknown> | Promise<Record<string, unknown>>);
}

/** The CLI's typed API failures (the assistant `error` values the runtime classifies). */
export type ScriptedApiError =
  | 'rate_limit'
  | 'authentication_failed'
  | 'billing_error'
  | 'overloaded'
  | 'server_error'
  | 'invalid_request';

/** The SDK's error result subtypes a turn can end with. */
export type ScriptedErrorSubtype = 'error_max_turns' | 'error_during_execution';

export interface RateLimitInfo {
  status: 'allowed' | 'allowed_warning' | 'rejected';
  rateLimitType?: string;
  resetsAt?: number;
  utilization?: number;
}

/** One step of a scripted turn. */
export type ScriptedCall =
  /** An API call answering with text only (stop reason `end_turn`). */
  | { say: string }
  /** An API call with optional text first, then one or more tool uses (stop reason `tool_use`); the tools then run. */
  | { say?: string; use: ScriptedToolUse | ScriptedToolUse[] }
  /** The API call fails: the CLI's synthetic error message, then an error result. Ends the turn. */
  | { apiError: ScriptedApiError; rateLimit?: RateLimitInfo }
  /**
   * The CLI ends the turn with an error result (`error_max_turns`, `error_during_execution`): no synthetic message, the
   * result carries `errors` and the usage of the calls made so far. Ends the turn.
   */
  | { errorResult: ScriptedErrorSubtype; errors: readonly string[] }
  /** The stream itself throws (the CLI process failed). Ends the turn. */
  | { crash: Error }
  /** Waits for `hold` to settle before the next step (concurrency tests). */
  | { hold: Promise<void> }
  /**
   * An API attempt the CLI abandons mid-stream (529 after headers, idle timeout, connection error; SDK 0.3.337): its
   * `message_start`, `abandon` streamed as a text block, `message_stop` — no `message_delta`. The next step is the
   * CLI's retry under a new message id. The attempt's input and cache tokens (as its `message_start` reported them)
   * and an output estimate of `ABANDONED_OUTPUT_ESTIMATE` join `result.usage`, as the CLI counts them.
   * With `use`, the attempt also delivers those tool uses before it is cut; `toolsRun: true` runs them (real handlers,
   * a `tool_result` each, RV-46: an executed write the abandoned attempt carried), `false` leaves them unexecuted.
   * `resultsBeforeStop: true` streams those tool results before the attempt's `message_stop` (R3, round 7);
   * `neverStops: true` streams them while the attempt is open and never sends its `message_stop`: the next step ends
   * the turn (e.g. `crash`) with the attempt still open (R3, round 8).
   */
  | { abandon: string }
  | {
      abandon: string;
      use: ScriptedToolUse | ScriptedToolUse[];
      toolsRun: boolean;
      resultsBeforeStop?: boolean;
      neverStops?: boolean;
    };

export interface ScriptedTurn {
  calls: ScriptedCall[];
  /** The rate-limit info streamed after the first API call; default: allowed, five-hour window, 25 % used. */
  rateLimit?: RateLimitInfo;
  /** `result.total_cost_usd`; default 0.0123. */
  costUsd?: number;
}

/** A tool call the scripted model made and the real handler's reply. */
export interface RecordedToolCall {
  tool: string;
  input: Record<string, unknown>;
  text: string;
  isError: boolean;
  /** True when the input failed the tool's schema and the handler was not called. */
  rejectedBySchema: boolean;
}

export interface TurnSoFar {
  /** Tool calls of this turn so far, in order, with their replies. */
  results: RecordedToolCall[];
  /** The reply text of the last tool call. */
  lastText: string;
}

export interface ScriptedUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

/** One query the service made. */
export interface QueryRecord {
  options: Record<string, unknown>;
  /** The prompt as given: the string, or the messages of the async iterable. */
  prompt: { kind: 'string'; text: string } | { kind: 'messages'; messages: Msg[] };
  /** The session the stream reported (`resume` or `sessionId`). */
  sessionId: string;
  toolCalls: RecordedToolCall[];
  /** The attempts the CLI abandoned (`{ abandon }` steps): message id and the usage their `message_start` carried. */
  abandoned: { messageId: string; usage: ScriptedUsage }[];
  /** Model, usage totals and cost the scripted stream reported for this turn (null when it failed before a result). */
  streamed: { model: string; usage: ScriptedUsage; costUsd: number; numTurns: number; rateLimit: RateLimitInfo } | null;
}

/** Output tokens the CLI adds to `result.usage` for an abandoned attempt: an estimate the stream never shows. */
export const ABANDONED_OUTPUT_ESTIMATE = 7;

/** The structured answer of a job query, from the job's system prompt and its input. */
export type ScriptedJobAnswer = (job: { systemPrompt: string; input: string }) => unknown;

/** The model every scripted API call reports. */
export const SCRIPTED_MODEL = 'claude-sonnet-5-5';

const DEFAULT_RATE_LIMIT: RateLimitInfo = {
  status: 'allowed',
  rateLimitType: 'five_hour',
  resetsAt: 1796514600,
  utilization: 0.25,
};
const DEFAULT_COST_USD = 0.0123;
/** The tokens of one API call (or a sum of calls); cache writes split by TTL, every cache field defaulting to 0. */
export interface CallTokens {
  input: number;
  output: number;
  cache5m?: number;
  cache1h?: number;
  cacheRead?: number;
}

/**
 * Usage as `message_start`, the `assistant` snapshot and the `result` carry it: totals plus the cache-write split. The
 * one builder of SDK usage payloads for the scripted query and the runtime's unit tests (RV-49).
 */
export function wireUsage(t: CallTokens): Msg {
  return {
    input_tokens: t.input,
    output_tokens: t.output,
    cache_creation_input_tokens: (t.cache5m ?? 0) + (t.cache1h ?? 0),
    cache_read_input_tokens: t.cacheRead ?? 0,
    cache_creation: { ephemeral_5m_input_tokens: t.cache5m ?? 0, ephemeral_1h_input_tokens: t.cache1h ?? 0 },
  };
}

/** `message_delta` usage as the real stream carries it: totals on top, the cache split only per iteration. */
export function deltaUsage(t: CallTokens): Msg {
  const { cache_creation: split, ...totals } = wireUsage(t);
  return { ...totals, iterations: [{ ...totals, cache_creation: split, type: 'message' }] };
}

/** Usage of the CLI's synthetic error message and its error result: nothing was billed. */
const ZERO_USAGE: Msg = wireUsage({ input: 0, output: 0 });

/** Final usage of the n-th call of a turn (0-based): deterministic, distinct per call. */
function callUsage(n: number): CallTokens {
  return { input: 3, output: 40 + 10 * n, cacheRead: 2000 + 100 * n, cache1h: 150 };
}

/** The scripted record's view of a call's tokens. */
function scriptedUsage(t: CallTokens): ScriptedUsage {
  return {
    inputTokens: t.input,
    outputTokens: t.output,
    cacheReadInputTokens: t.cacheRead ?? 0,
    cacheCreationInputTokens: (t.cache5m ?? 0) + (t.cache1h ?? 0),
  };
}

async function readPrompt(prompt: unknown): Promise<QueryRecord['prompt']> {
  if (typeof prompt === 'string') {
    return { kind: 'string', text: prompt };
  }
  if (prompt !== null && typeof prompt === 'object' && Symbol.asyncIterator in prompt) {
    const messages: Msg[] = [];
    for await (const m of prompt as AsyncIterable<Msg>) {
      messages.push(m);
    }
    return { kind: 'messages', messages };
  }
  throw new Error(`scripted query: unsupported prompt ${typeof prompt}`);
}

export interface ScriptedQuery {
  /** The function to hand to `AgentSdkRuntime` as `query`. */
  query: AgentQueryFn;
  /** The function to hand to `AgentSdkRuntime` as `getSessionInfo`. */
  getSessionInfo: AgentSessionInfoFn;
  /** Queues the next turn (FIFO): a list of calls, or a full turn description. */
  enqueue(turn: ScriptedCall[] | ScriptedTurn): void;
  /** Every query made, in order. */
  readonly queries: QueryRecord[];
  /**
   * Sets what every job query (a session close job) answers; kept across `reset`. Without it a job query throws:
   * there is no default answer.
   */
  answerJobs(answer: ScriptedJobAnswer): void;
  /** Sessions the scripted CLI holds. */
  readonly sessions: Set<string>;
  /** Simulates a lost session file. */
  forgetSession(id: string): void;
  /** True when every queued turn was consumed. */
  readonly exhausted: boolean;
  /** Drops the queued turns and the recorded queries (stored sessions and the job answer stay). */
  reset(): void;
  /** The last query; throws when none was made. */
  last(): QueryRecord;
}

/** `result.usage`: the totals of the turn's API calls, cache writes on the 1 h TTL. */
function resultUsage(totals: ScriptedUsage): Msg {
  return wireUsage({
    input: totals.inputTokens,
    output: totals.outputTokens,
    cacheRead: totals.cacheReadInputTokens,
    cache1h: totals.cacheCreationInputTokens,
  });
}

/** One assistant frame of API message `id`, as the SDK delivers it (one per content block while streaming). */
export interface AssistantFrameSpec {
  id: string;
  content: Msg[];
  /** The usage the frame carries (the `message_start` snapshot while streaming, the final usage when not). */
  usage: Msg;
  /** Fields every frame carries (`session_id`, `parent_tool_use_id`). */
  base: Msg;
  /** Default `req-<id>`; `null` leaves `request_id` out (the CLI's synthetic messages carry none). */
  requestId?: string | null;
  /** Default `SCRIPTED_MODEL`. */
  model?: string;
  /** Default `null` (a streamed frame); a non-streamed call carries its stop reason. */
  stopReason?: string | null;
  /** The CLI's typed API failure on its synthetic message. */
  error?: string;
}

/** The one builder of `assistant` frames (round 8 R2): streamed call frames, non-streamed calls, synthetic errors. */
export function assistantFrame(spec: AssistantFrameSpec): Msg {
  const requestId = spec.requestId === undefined ? `req-${spec.id}` : spec.requestId;
  return {
    type: 'assistant',
    message: {
      id: spec.id,
      type: 'message',
      role: 'assistant',
      model: spec.model ?? SCRIPTED_MODEL,
      content: spec.content,
      stop_reason: spec.stopReason ?? null,
      usage: spec.usage,
    },
    ...(requestId !== null && { request_id: requestId }),
    ...(spec.error !== undefined && { error: spec.error }),
    ...spec.base,
  };
}

/**
 * The CLI's synthetic report of a failed API call: an `assistant` message with `error` set, model `<synthetic>`, the
 * text `message`, no stream events around it and nothing billed. An error result follows it.
 */
export function syntheticApiErrorFrame(spec: { id: string; error: string; message: string; base: Msg }): Msg {
  return assistantFrame({
    id: spec.id,
    content: [{ type: 'text', text: spec.message }],
    usage: ZERO_USAGE,
    base: spec.base,
    requestId: null,
    model: '<synthetic>',
    stopReason: 'stop_sequence',
    error: spec.error,
  });
}

/**
 * The `system/init` frame: the session, the tools and MCP servers the CLI loaded. Defaults: `SCRIPTED_MODEL`,
 * `permissionMode: 'dontAsk'`, `apiKeySource: 'none'`; `extra` adds or overrides fields (e.g. `cwd`).
 */
export function initFrame(spec: {
  sessionId: string;
  tools: string[];
  mcpServers: Msg[];
  model?: string;
  extra?: Msg;
}): Msg {
  return {
    type: 'system',
    subtype: 'init',
    session_id: spec.sessionId,
    tools: spec.tools,
    mcp_servers: spec.mcpServers,
    model: spec.model ?? SCRIPTED_MODEL,
    permissionMode: 'dontAsk',
    apiKeySource: 'none',
    ...spec.extra,
  };
}

/**
 * The `result` frame. Defaults: a success (`is_error: false`) without `result` text, one turn, 1500 / 1200 ms,
 * `DEFAULT_COST_USD`; `over` sets the rest (the reply as `result`; an error result's `subtype` / `is_error` /
 * `errors`).
 */
export function resultFrame(spec: { sessionId: string; usage: Msg }, over: Msg = {}): Msg {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    num_turns: 1,
    duration_ms: 1500,
    duration_api_ms: 1200,
    total_cost_usd: DEFAULT_COST_USD,
    usage: spec.usage,
    session_id: spec.sessionId,
    ...over,
  };
}

/** One API call to stream: its message id, content blocks and final usage. */
export interface CallFramesSpec {
  id: string;
  blocks: Msg[];
  /** The call's final usage (`message_delta`); `message_start` and the `assistant` frames carry it as a snapshot. */
  usage: CallTokens;
  /** The `message_delta` stop reason; `null` is an attempt the CLI abandons: no `message_delta`. */
  stopReason: string | null;
  /** Fields every frame carries (`session_id`, `parent_tool_use_id`). */
  base: Msg;
  /** Default `req-<id>`. */
  requestId?: string;
  /** Default `SCRIPTED_MODEL`. */
  model?: string;
  /** The snapshot's provisional `output_tokens`; default 1. */
  snapshotOutput?: number;
}

/**
 * The frames of one API call as the SDK streams it with partial messages: `message_start` (snapshot usage), per
 * content block `content_block_start` / one delta / the `assistant` frame / `content_block_stop`, then `message_delta`
 * (final usage, `stopReason`) and `message_stop`. The one emitter of call frames (RV-49): scripted turns and jobs here,
 * and the runtime's unit tests.
 */
export function callFrames(call: CallFramesSpec): Msg[] {
  const { id, blocks, usage, stopReason, base } = call;
  const model = call.model ?? SCRIPTED_MODEL;
  const snapshot = wireUsage({ ...usage, output: call.snapshotOutput ?? 1 });
  const message = { id, type: 'message', role: 'assistant', model, stop_reason: null, usage: snapshot };
  const frames: Msg[] = [
    { type: 'stream_event', event: { type: 'message_start', message: { ...message, content: [] } }, ...base },
  ];
  for (const [index, block] of blocks.entries()) {
    const start = block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' };
    const delta =
      block.type === 'tool_use'
        ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
        : { type: 'text_delta', text: block.text };
    frames.push(
      { type: 'stream_event', event: { type: 'content_block_start', index, content_block: start }, ...base },
      { type: 'stream_event', event: { type: 'content_block_delta', index, delta }, ...base },
      assistantFrame({
        id,
        content: [block],
        usage: snapshot,
        base,
        requestId: call.requestId ?? `req-${id}`,
        model,
      }),
      { type: 'stream_event', event: { type: 'content_block_stop', index }, ...base },
    );
  }
  if (stopReason !== null) {
    frames.push({
      type: 'stream_event',
      event: {
        type: 'message_delta',
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage: deltaUsage(usage),
      },
      ...base,
    });
  }
  frames.push({ type: 'stream_event', event: { type: 'message_stop' }, ...base });
  return frames;
}

/** The tool the CLI adds to answer with the `outputFormat` schema (what a job's one call uses). */
const STRUCTURED_OUTPUT_TOOL = 'StructuredOutput';

export function createScriptedQuery(): ScriptedQuery {
  const turns: ScriptedTurn[] = [];
  const queries: QueryRecord[] = [];
  const sessions = new Set<string>();
  let messageSeq = 0;

  let jobAnswer: ScriptedJobAnswer | null = null;

  /**
   * A job query (a session close job: `outputFormat`, no session, no tools): init without MCP servers, ONE call that
   * answers with the `StructuredOutput` tool, a success result whose `structured_output` is that answer. The answer
   * comes from `answerJobs`; the runtime validates it against the job's own schema, as it does a real answer.
   */
  async function* jobStream(options: Record<string, unknown>, prompt: QueryRecord['prompt']): AsyncGenerator<Msg> {
    if (options.persistSession !== false || options.resume !== undefined || options.sessionId !== undefined) {
      throw new Error('scripted query: a job query (outputFormat) must not persist or name a session');
    }
    if (prompt.kind !== 'string') {
      throw new Error('scripted query: a job query takes its input as a string prompt');
    }
    if (jobAnswer === null) {
      throw new Error('scripted query: a job query arrived but no job answer is set (answerJobs)');
    }
    const systemPrompt = options.systemPrompt as string;
    const output = jobAnswer({ systemPrompt, input: prompt.text });
    const sessionId = randomUUID();
    const base = { session_id: sessionId, parent_tool_use_id: null };
    yield initFrame({
      sessionId,
      tools: [STRUCTURED_OUTPUT_TOOL],
      mcpServers: [],
      extra: { cwd: options.cwd, permissionMode: options.permissionMode },
    });
    const id = `msg_scripted_${(messageSeq += 1)}`;
    const usage = callUsage(0);
    const block = {
      type: 'tool_use',
      id: `toolu_scripted_${messageSeq}_1`,
      name: STRUCTURED_OUTPUT_TOOL,
      input: output,
    };
    yield* callFrames({
      id,
      requestId: `req_scripted_${messageSeq}`,
      blocks: [block],
      usage,
      stopReason: 'tool_use',
      base,
    });
    yield resultFrame(
      { sessionId, usage: wireUsage(usage) },
      { result: '', duration_ms: 900, duration_api_ms: 800, structured_output: output },
    );
  }

  const query = ((params: { prompt: unknown; options?: Record<string, unknown> }) => {
    const options = params.options ?? {};
    return (async function* (): AsyncGenerator<Msg> {
      const prompt = await readPrompt(params.prompt);
      if (options.outputFormat !== undefined) {
        yield* jobStream(options, prompt);
        return;
      }
      const resume = options.resume as string | undefined;
      const newId = options.sessionId as string | undefined;
      const sessionId = resume ?? newId;
      if (sessionId === undefined) {
        throw new Error('scripted query: the query names neither resume nor sessionId');
      }
      if (resume !== undefined && !sessions.has(resume)) {
        throw new Error(`scripted query: No conversation found with session ID: ${resume}`);
      }
      const record: QueryRecord = { options, prompt, sessionId, toolCalls: [], abandoned: [], streamed: null };
      queries.push(record);
      const turn = turns.shift();
      if (!turn) {
        throw new Error('scripted query: no scripted turn left for this query');
      }
      if (newId !== undefined && options.persistSession === true) {
        sessions.add(newId);
      }

      // A turn without a coach MCP server offers no tools; the server is read through the shared MCP-layer helper.
      const server = (options.mcpServers as Record<string, unknown> | undefined)?.coach;
      const tools = server === undefined ? [] : serverTools(server);
      const allowed = (options.allowedTools as string[] | undefined) ?? [];
      const base = { session_id: sessionId, parent_tool_use_id: null };

      yield initFrame({
        sessionId,
        tools: tools.map(t => `${MCP_TOOL_PREFIX}${t.name}`),
        mcpServers: server ? [{ name: 'coach', status: 'connected', source: 'sdk' }] : [],
        extra: { cwd: options.cwd, permissionMode: options.permissionMode },
      });

      const rateLimit = turn.rateLimit ?? DEFAULT_RATE_LIMIT;
      const totals: ScriptedUsage = {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      };
      let apiCalls = 0;
      let lastSaid = '';

      for (const step of turn.calls) {
        if ('hold' in step) {
          await step.hold;
          continue;
        }
        if ('crash' in step) {
          throw step.crash;
        }
        if ('errorResult' in step) {
          yield resultFrame(
            { sessionId, usage: resultUsage(totals) },
            {
              subtype: step.errorResult,
              is_error: true,
              errors: step.errors,
              num_turns: apiCalls,
              total_cost_usd: turn.costUsd ?? DEFAULT_COST_USD,
            },
          );
          return;
        }
        if ('apiError' in step) {
          if (step.rateLimit) {
            yield { type: 'rate_limit_event', rate_limit_info: step.rateLimit, ...base };
          }
          const message = `API Error: scripted ${step.apiError}`;
          yield syntheticApiErrorFrame({
            id: `msg_synthetic_${(messageSeq += 1)}`,
            error: step.apiError,
            message,
            base,
          });
          yield resultFrame(
            { sessionId, usage: ZERO_USAGE },
            {
              is_error: true,
              result: message,
              num_turns: apiCalls + 1,
              duration_ms: 900,
              duration_api_ms: 700,
              total_cost_usd: 0,
            },
          );
          return;
        }

        // One API call, or an attempt the CLI abandons: the attempt repeats the request the retry will send, so it
        // reports the same input as the next call, and it ends on message_stop without a message_delta.
        const abandoned = 'abandon' in step;
        const id = `msg_scripted_${(messageSeq += 1)}`;
        const requestId = `req_scripted_${messageSeq}`;
        const usage = callUsage(apiCalls);
        const declared = 'use' in step ? step.use : [];
        const uses = Array.isArray(declared) ? declared : [declared];
        const text = 'abandon' in step ? step.abandon : (step.say ?? '');
        const toolsRun = 'toolsRun' in step ? step.toolsRun : true;
        const resolved: { id: string; name: string; input: Record<string, unknown> }[] = [];
        for (const [i, use] of uses.entries()) {
          const name = `${MCP_TOOL_PREFIX}${use.tool}`;
          if (!allowed.includes(name)) {
            throw new Error(
              `scripted query: tool ${use.tool} is not offered in this turn (allowed: ${allowed.join(', ')})`,
            );
          }
          const input =
            typeof use.input === 'function'
              ? await use.input({
                  results: record.toolCalls,
                  lastText: record.toolCalls[record.toolCalls.length - 1]?.text ?? '',
                })
              : use.input;
          resolved.push({ id: `toolu_scripted_${messageSeq}_${i + 1}`, name, input });
        }
        const blocks: Msg[] = [
          ...(text !== '' ? [{ type: 'text', text }] : []),
          ...resolved.map(u => ({ type: 'tool_use', id: u.id, name: u.name, input: u.input })),
        ];
        const stopReason = resolved.length > 0 ? 'tool_use' : 'end_turn';
        const frames = callFrames({ id, requestId, blocks, usage, stopReason: abandoned ? null : stopReason, base });
        // R3: an abandoned attempt whose tool results arrive before its message_stop keeps that frame until they ran.
        const neverStops = 'neverStops' in step && step.neverStops === true;
        const stopAfterResults = neverStops || ('resultsBeforeStop' in step && step.resultsBeforeStop === true);
        yield* stopAfterResults ? frames.slice(0, -1) : frames;
        // An abandoned attempt joins the totals with the CLI's output estimate in place of its unknown output.
        const counted = scriptedUsage(abandoned ? { ...usage, output: ABANDONED_OUTPUT_ESTIMATE } : usage);
        totals.inputTokens += counted.inputTokens;
        totals.outputTokens += counted.outputTokens;
        totals.cacheReadInputTokens += counted.cacheReadInputTokens;
        totals.cacheCreationInputTokens += counted.cacheCreationInputTokens;
        if (abandoned) {
          record.abandoned.push({ messageId: id, usage: counted });
        } else {
          apiCalls += 1;
          if (apiCalls === 1) {
            yield { type: 'rate_limit_event', rate_limit_info: rateLimit, ...base };
          }
          if (text !== '') {
            lastSaid = text;
          }
        }

        // The tools run: the real handlers, behind the schema check the MCP layer does.
        for (const use of toolsRun ? resolved : []) {
          const shortName = use.name.slice(MCP_TOOL_PREFIX.length);
          const call = await callTool(tools, shortName, use.input);
          record.toolCalls.push({ tool: shortName, input: use.input, ...call });
          yield {
            type: 'user',
            message: {
              role: 'user',
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: use.id,
                  content: [{ type: 'text', text: call.text }],
                  is_error: call.isError,
                },
              ],
            },
            ...base,
          };
        }
        if (stopAfterResults && !neverStops) {
          yield frames[frames.length - 1]!;
        }
      }

      const costUsd = turn.costUsd ?? DEFAULT_COST_USD;
      record.streamed = { model: SCRIPTED_MODEL, usage: { ...totals }, costUsd, numTurns: apiCalls, rateLimit };
      yield resultFrame(
        { sessionId, usage: resultUsage(totals) },
        { result: lastSaid, num_turns: apiCalls, total_cost_usd: costUsd },
      );
    })();
  }) as unknown as AgentQueryFn;

  const getSessionInfo = (async (id: string) =>
    sessions.has(id)
      ? { sessionId: id, summary: 'scripted', lastModified: 0, fileSize: 1 }
      : undefined) as unknown as AgentSessionInfoFn;

  return {
    query,
    getSessionInfo,
    enqueue(turn) {
      turns.push(Array.isArray(turn) ? { calls: turn } : turn);
    },
    queries,
    sessions,
    forgetSession(id) {
      sessions.delete(id);
    },
    get exhausted() {
      return turns.length === 0;
    },
    answerJobs(answer) {
      jobAnswer = answer;
    },
    reset() {
      turns.length = 0;
      queries.length = 0;
    },
    last() {
      const q = queries[queries.length - 1];
      if (!q) {
        throw new Error('scripted query: no query was made');
      }
      return q;
    },
  };
}

/** The text blocks of the one user message of a streaming prompt; throws when the prompt has another shape. */
export function promptBlocks(record: QueryRecord): string[] {
  if (record.prompt.kind !== 'messages') {
    throw new Error(
      `expected the prompt as one SDK user message, got the string ${JSON.stringify(record.prompt.text).slice(0, 200)}`,
    );
  }
  if (record.prompt.messages.length !== 1) {
    throw new Error(`expected one prompt message, got ${record.prompt.messages.length}`);
  }
  const content = (record.prompt.messages[0]!.message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) {
    throw new Error('expected the prompt message content as an array of blocks');
  }
  return content.map((b: { type?: string; text?: string }) => {
    if (b.type !== 'text' || typeof b.text !== 'string') {
      throw new Error(`expected text blocks only, got ${JSON.stringify(b)}`);
    }
    return b.text;
  });
}

/** The `<context>` block of a query (the first of the two text blocks). */
export function contextOf(record: QueryRecord): string {
  return promptBlocks(record)[0] ?? '';
}

/** The client's text as sent (the second of the two text blocks). */
export function userTextOf(record: QueryRecord): string {
  return promptBlocks(record)[1] ?? '';
}

/** The workout id a `start_workout` reply names (`Workout started (id: <uuid>)` / the prepared-workout variant). */
export function workoutIdIn(replyText: string): string {
  const m = /\(id: ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/.exec(replyText);
  if (!m) {
    throw new Error(`no workout id in the reply: ${replyText.slice(0, 200)}`);
  }
  return m[1]!;
}
