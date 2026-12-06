/**
 * Agent SDK runtime against a fake `query` stream: claude-runtime-r1 T1 (AC-CR1-1: options, loud failures, result
 * mapping) and T7c (AC-CR1-7c: fixed working directory, `hasSession`, ordered events per API call with the final
 * usage of that call from its `message_delta`, typed limit / unavailable errors carrying the partial events, 400 s
 * turn abort) and T8a (the turn is one SDK user message with two text blocks: the `<context>` and the client's text).
 *
 * The SDK stream shape is taken from two real captures (Agent SDK 0.3.337, subscription auth, one turn = a
 * `log_sets` tool call, then a text reply), sanitised into `fixtures/`:
 * - `sdk-turn-partial.json` — `includePartialMessages: true`, what the runtime runs with;
 * - `sdk-turn.json` — the same turn without partial messages.
 * Facts the captures show: the `usage` on an `assistant` message is the `message_start` snapshot (its
 * `output_tokens` is not final: 24 there, 103 final); the final usage of a call arrives only in the `stream_event`
 * `message_delta`, which carries no message id and belongs to the preceding `message_start`; the per-call final
 * usages sum to `result.usage`; cache writes are split into 5 m and 1 h TTL.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  AgentLimitError,
  AgentUnavailableError,
  type CoachTurn,
  type CoachTurnEvent,
  type CoachUsage,
} from '@domain/conversation/ports';

import {
  AGENT_TURN_TIMEOUT_MS,
  type AgentQueryFn,
  type AgentRuntimeEnv,
  AgentSdkRuntime,
  type AgentSessionInfoFn,
} from '../agent-sdk.runtime';

type Msg = Record<string, unknown>;

const MCP = { type: 'sdk', name: 'coach', instance: {} } as unknown as CoachTurn<never>['mcpServer'];
const TOOLS = ['mcp__coach__log_sets', 'mcp__coach__get_today'];
const SESSION_ID = '11111111-1111-4111-8111-111111111111';

const loadFixture = (name: string): Msg[] =>
  JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8')) as Msg[];

function turn(over: Partial<CoachTurn<typeof MCP>> = {}): CoachTurn<typeof MCP> {
  return {
    sessionId: SESSION_ID,
    resume: false,
    systemPrompt: 'SYS',
    context: '<context>\nNOW: Sunday 10:00\n</context>',
    userText: 'hello',
    mcpServer: MCP,
    allowedTools: TOOLS,
    model: 'sonnet',
    effort: 'low',
    maxTurns: 8,
    ...over,
  };
}

const init = (over: Msg = {}): Msg => ({
  type: 'system',
  subtype: 'init',
  session_id: SESSION_ID,
  model: 'claude-sonnet',
  apiKeySource: 'none',
  tools: [...TOOLS].reverse(),
  mcp_servers: [{ name: 'coach', status: 'connected' }],
  permissionMode: 'dontAsk',
  ...over,
});

interface Tokens {
  input: number;
  output: number;
  cache5m?: number;
  cache1h?: number;
  cacheRead?: number;
}

/** Usage as `message_start`, the assistant snapshot and the result carry it: totals plus the cache-write split. */
const usage = (t: Tokens): Msg => ({
  input_tokens: t.input,
  output_tokens: t.output,
  cache_creation_input_tokens: (t.cache5m ?? 0) + (t.cache1h ?? 0),
  cache_read_input_tokens: t.cacheRead ?? 0,
  cache_creation: { ephemeral_5m_input_tokens: t.cache5m ?? 0, ephemeral_1h_input_tokens: t.cache1h ?? 0 },
});

/** Final usage of a call as `message_delta` carries it (real shape): totals on top, the split only per iteration. */
const deltaUsage = (t: Tokens): Msg => {
  const { cache_creation: split, ...totals } = usage(t);
  return { ...totals, iterations: [{ ...totals, cache_creation: split, type: 'message' }] };
};

let streamEventSeq = 0;
const streamEvent = (event: Msg): Msg => ({
  type: 'stream_event',
  event,
  session_id: SESSION_ID,
  parent_tool_use_id: null,
  uuid: `uuid-stream-${(streamEventSeq += 1)}`,
});

/** One streamed assistant frame: one content block of API message `id`, as the SDK delivers it. */
const frame = (
  id: string,
  block: Msg,
  u: Msg,
  extra: { requestId?: string; stopReason?: string | null; error?: string; model?: string } = {},
): Msg => ({
  type: 'assistant',
  message: {
    id,
    type: 'message',
    role: 'assistant',
    model: extra.model ?? 'claude-sonnet',
    content: [block],
    stop_reason: extra.stopReason ?? null,
    usage: u,
  },
  parent_tool_use_id: null,
  uuid: `uuid-${id}-${JSON.stringify(block).length}`,
  session_id: SESSION_ID,
  request_id: extra.requestId ?? `req-${id}`,
  ...(extra.error !== undefined && { error: extra.error }),
});

const text = (t: string): Msg => ({ type: 'text', text: t });
const toolUse = (id: string, name: string, input: unknown): Msg => ({ type: 'tool_use', id, name, input });

/**
 * One API call as the SDK streams it with `includePartialMessages: true`: `message_start` (snapshot usage with a
 * provisional output count), per content block `content_block_start` / one delta / the assistant frame (snapshot
 * usage, `stop_reason: null`) / `content_block_stop`, then `message_delta` with the final usage and the stop reason,
 * then `message_stop`. `withDelta: false` leaves the `message_delta` out.
 */
const apiCall = (
  id: string,
  blocks: Msg[],
  final: Tokens,
  opts: { stopReason?: string; requestId?: string; snapshotOutput?: number; withDelta?: boolean } = {},
): Msg[] => {
  const snapshot = usage({ ...final, output: opts.snapshotOutput ?? 1 });
  const out: Msg[] = [
    streamEvent({
      type: 'message_start',
      message: {
        id,
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet',
        content: [],
        stop_reason: null,
        usage: snapshot,
      },
    }),
  ];
  blocks.forEach((block, index) => {
    const start = block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' };
    const delta =
      block.type === 'tool_use'
        ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
        : { type: 'text_delta', text: block.text };
    out.push(
      streamEvent({ type: 'content_block_start', index, content_block: start }),
      streamEvent({ type: 'content_block_delta', index, delta }),
      frame(id, block, snapshot, { requestId: opts.requestId }),
      streamEvent({ type: 'content_block_stop', index }),
    );
  });
  if (opts.withDelta !== false) {
    out.push(
      streamEvent({
        type: 'message_delta',
        delta: { stop_reason: opts.stopReason ?? 'end_turn', stop_sequence: null },
        usage: deltaUsage(final),
      }),
    );
  }
  out.push(streamEvent({ type: 'message_stop' }));
  return out;
};

const toolResult = (toolUseId: string, content: unknown, isError = false): Msg => ({
  type: 'user',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: isError }] },
  parent_tool_use_id: null,
  session_id: SESSION_ID,
});
const rateLimit = (info: Msg): Msg => ({ type: 'rate_limit_event', rate_limit_info: info, session_id: SESSION_ID });

const success = (over: Msg = {}): Msg => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'final reply',
  num_turns: 2,
  duration_ms: 1500,
  duration_api_ms: 1200,
  total_cost_usd: 0.0123,
  usage: usage({ input: 0, output: 0 }),
  session_id: SESSION_ID,
  ...over,
});

/** The fake clock: message i of a scripted stream arrives at T0 + (i + 1) s. */
const T0 = Date.parse('2026-12-06T10:00:00.000Z');
const arrival = (index: number): Date => new Date(T0 + (index + 1) * 1000);

const isEvent = (m: Msg, type: string): boolean =>
  m.type === 'stream_event' && (m.event as { type?: string }).type === type;
/** Index of the first scripted message at or after `from` that matches. */
const indexOf = (messages: Msg[], match: (m: Msg) => boolean, from = 0): number => {
  const i = messages.findIndex((m, idx) => idx >= from && match(m));
  if (i < 0) {
    throw new Error('test setup: no such message in the script');
  }
  return i;
};
/** `message_start`, first content delta and `message_delta` arrival times of call `id` in a scripted stream. */
const timesOf = (messages: Msg[], id: string): { startedAt: Date; firstContentAt: Date; completedAt: Date } => {
  const s = indexOf(
    messages,
    m => isEvent(m, 'message_start') && (m.event as { message: { id: string } }).message.id === id,
  );
  return {
    startedAt: arrival(s),
    firstContentAt: arrival(indexOf(messages, m => isEvent(m, 'content_block_delta'), s)),
    completedAt: arrival(indexOf(messages, m => isEvent(m, 'message_delta'), s)),
  };
};

type Call = { prompt: unknown; options: Record<string, unknown> };

/** The messages of a streaming-input prompt (an async iterable of SDK user messages); a string prompt fails. */
async function promptMessages(prompt: unknown): Promise<unknown[]> {
  if (
    typeof prompt === 'string' ||
    prompt === null ||
    typeof prompt !== 'object' ||
    !(Symbol.asyncIterator in prompt)
  ) {
    throw new Error(
      `expected an async iterable prompt, got ${typeof prompt === 'string' ? `the string ${JSON.stringify(prompt)}` : typeof prompt}`,
    );
  }
  const out: unknown[] = [];
  for await (const m of prompt as AsyncIterable<unknown>) {
    out.push(m);
  }
  return out;
}

describe('AC-CR1-1, AC-CR1-7c — AgentSdkRuntime', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  const tempConfigDir = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coach-agent-config-test-'));
    dirs.push(dir);
    return dir;
  };

  function build(
    messages: Msg[],
    opts: {
      processEnv?: NodeJS.ProcessEnv;
      configDir?: string;
      getSessionInfo?: AgentSessionInfoFn;
      /** Thrown by the stream after the last scripted message, as the SDK does when the CLI process dies. */
      failWith?: Error;
    } = {},
  ) {
    const calls: Call[] = [];
    let clock = new Date(T0);
    const query = ((params: Call) => {
      calls.push(params);
      return (async function* () {
        for (const [i, m] of messages.entries()) {
          clock = arrival(i);
          yield m;
        }
        if (opts.failWith) {
          throw opts.failWith;
        }
      })();
    }) as unknown as AgentQueryFn;
    const env: AgentRuntimeEnv = { oauthToken: 'tok-123', configDir: opts.configDir ?? tempConfigDir() };
    const getSessionInfo =
      opts.getSessionInfo ??
      ((async () => {
        throw new Error('getSessionInfo is not expected in this test');
      }) as unknown as AgentSessionInfoFn);
    const rt = new AgentSdkRuntime({
      query,
      getSessionInfo,
      env,
      processEnv: opts.processEnv ?? {},
      now: () => clock,
    });
    return { rt, calls, env };
  }

  /** The rejection of a run, for assertions on its type and fields. */
  const failureOf = async (p: Promise<unknown>): Promise<unknown> => {
    try {
      await p;
    } catch (err) {
      return err;
    }
    throw new Error('expected the turn to fail');
  };

  describe('options and the working directory', () => {
    it('passes the exact options and the user message as the prompt (new session)', async () => {
      const { rt, calls, env } = build([init(), success()], {
        processEnv: {
          PATH: '/usr/bin',
          HOME: '/home/x',
          ANTHROPIC_API_KEY: 'leak',
          CLAUDE_CODE_FOO: 'leak',
          CLAUDE_CODE_OAUTH_TOKEN: 'developer-token',
          CLAUDE_CONFIG_DIR: '/home/x/.claude',
          CLAUDECODE: '1',
        },
      });
      await rt.run(turn());
      expect(calls).toHaveLength(1);
      // T8a: the turn is ONE SDK user message with two text blocks, the context and the client's text, so a client
      // text containing `</context>` cannot pose as context.
      expect(await promptMessages(calls[0].prompt)).toEqual([
        expect.objectContaining({
          type: 'user',
          parent_tool_use_id: null,
          message: {
            role: 'user',
            content: [
              { type: 'text', text: '<context>\nNOW: Sunday 10:00\n</context>' },
              { type: 'text', text: 'hello' },
            ],
          },
        }),
      ]);
      expect(calls[0].options).toEqual({
        systemPrompt: 'SYS',
        tools: [],
        mcpServers: { coach: MCP },
        strictMcpConfig: true,
        settingSources: [],
        allowedTools: TOOLS,
        permissionMode: 'dontAsk',
        persistSession: true,
        includePartialMessages: true,
        model: 'sonnet',
        effort: 'low',
        maxTurns: 8,
        cwd: path.join(env.configDir, 'workdir'),
        abortController: expect.any(AbortController),
        env: {
          PATH: '/usr/bin',
          HOME: '/home/x',
          CLAUDE_CODE_OAUTH_TOKEN: 'tok-123',
          CLAUDE_CONFIG_DIR: env.configDir,
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
        },
        sessionId: SESSION_ID,
      });
    });

    it('uses resume instead of sessionId for an existing session', async () => {
      const { rt, calls } = build([init(), success()]);
      await rt.run(turn({ resume: true }));
      expect(calls[0].options.resume).toBe(SESSION_ID);
      expect(calls[0].options).not.toHaveProperty('sessionId');
    });

    it('works in <configDir>/workdir, created at construction', () => {
      const configDir = tempConfigDir();
      const { rt } = build([], { configDir });
      expect(rt.cwd).toBe(path.join(configDir, 'workdir'));
      expect(fs.statSync(rt.cwd).isDirectory()).toBe(true);
    });

    it('a second runtime on the same config dir (a restart) uses the same directory and keeps its content', () => {
      const configDir = tempConfigDir();
      const first = build([], { configDir }).rt;
      fs.writeFileSync(path.join(first.cwd, 'marker'), 'kept');

      const second = build([], { configDir }).rt;

      expect(second.cwd).toBe(first.cwd);
      expect(fs.readFileSync(path.join(second.cwd, 'marker'), 'utf8')).toBe('kept');
    });
  });

  describe('hasSession', () => {
    it('is true when the SDK finds the session file in the working directory', async () => {
      const lookups: unknown[][] = [];
      const getSessionInfo = (async (...args: unknown[]) => {
        lookups.push(args);
        return { sessionId: SESSION_ID, summary: 'hello', lastModified: T0 };
      }) as unknown as AgentSessionInfoFn;
      const { rt } = build([], { getSessionInfo });

      expect(await rt.hasSession(SESSION_ID)).toBe(true);
      expect(lookups).toEqual([[SESSION_ID, { dir: rt.cwd }]]);
    });

    it('is false when the SDK has no such session', async () => {
      const getSessionInfo = (async () => undefined) as unknown as AgentSessionInfoFn;
      const { rt } = build([], { getSessionInfo });

      expect(await rt.hasSession(SESSION_ID)).toBe(false);
    });

    it('a failing lookup fails loudly instead of reporting the session as missing', async () => {
      const getSessionInfo = (async () => {
        throw new Error('EACCES: permission denied, open session file');
      }) as unknown as AgentSessionInfoFn;
      const { rt } = build([], { getSessionInfo });

      await expect(rt.hasSession(SESSION_ID)).rejects.toThrow(/EACCES/);
    });
  });

  describe('loud failures', () => {
    it('throws when an MCP server is not connected', async () => {
      const { rt } = build([init({ mcp_servers: [{ name: 'coach', status: 'failed' }] }), success()]);
      await expect(rt.run(turn())).rejects.toThrow(/MCP server "coach".*failed/);
    });

    it('throws when any one of several MCP servers is not connected', async () => {
      const { rt } = build([
        init({
          mcp_servers: [
            { name: 'coach', status: 'connected' },
            { name: 'extra', status: 'pending' },
          ],
        }),
        success(),
      ]);
      await expect(rt.run(turn())).rejects.toThrow(/MCP server "extra".*pending/);
    });

    it('throws when the init tool list differs from allowedTools', async () => {
      const { rt } = build([init({ tools: [...TOOLS, 'Bash'] }), success()]);
      await expect(rt.run(turn())).rejects.toThrow(/tool list.*Bash/);
      const b = build([init({ tools: [TOOLS[0]] }), success()]);
      await expect(b.rt.run(turn())).rejects.toThrow(/tool list/);
    });

    it('accepts the init tool list in any order', async () => {
      const { rt } = build([init({ tools: [...TOOLS].reverse() }), success()]);
      await expect(rt.run(turn())).resolves.toMatchObject({ replyText: 'final reply' });
    });

    it('throws on an error result with subtype and errors', async () => {
      const { rt } = build([
        init(),
        success({ subtype: 'error_max_turns', is_error: true, errors: ['too many', 'turns'] }),
      ]);
      await expect(rt.run(turn())).rejects.toThrow(/error_max_turns.*too many.*turns/);
    });

    it('throws when a success result has is_error', async () => {
      const { rt } = build([init(), success({ is_error: true, result: 'Credit balance is too low' })]);
      await expect(rt.run(turn())).rejects.toThrow(/Credit balance is too low/);
    });

    it('throws when the stream ends without init or without result', async () => {
      await expect(build([success()]).rt.run(turn())).rejects.toThrow(/init/);
      await expect(build([init()]).rt.run(turn())).rejects.toThrow(/result/);
    });

    it('throws when a tool_result has no matching tool_use', async () => {
      const { rt } = build([init(), toolResult('zzz', 'x'), success()]);
      await expect(rt.run(turn())).rejects.toThrow(/zzz/);
    });
  });

  describe('a real turn (captured SDK stream)', () => {
    const REAL_TOOLS = ['mcp__coach__log_sets'];
    const REPLY = 'I logged both bench press sets:\n- 80 kg × 8\n- 85 kg × 6';
    const TOOL_REPLY = '# Today\nSet 1: 8 reps @ 80 kg — Bench press\nSet 2: 6 reps @ 85 kg — Bench press';
    const SETS_INPUT = {
      sets: [
        { exercise: 'Bench press', weight: 80, reps: 8 },
        { exercise: 'Bench press', weight: 85, reps: 6 },
      ],
    };

    it('maps the captured partial-message stream: one event per API call, final usage from its message_delta', async () => {
      const { rt } = build(loadFixture('sdk-turn-partial.json'));

      const r = await rt.run(turn({ allowedTools: REAL_TOOLS }));

      // Stream indices in the fixture: message_start 2 / 20, first content_block_delta 4 / 22, message_delta 15 / 32,
      // tool result 18.
      const expectedEvents: CoachTurnEvent[] = [
        {
          kind: 'assistant',
          messageId: 'msg_011ChjAsgVhkPaj5jdpAXjAX',
          requestId: 'req_011ChjAsgN28SJmj9gXCRzaS',
          model: 'claude-sonnet-5-5',
          text: '',
          toolUses: [{ id: 'toolu_014bM2BkapJd2dx6Ltwkfkh9', name: 'mcp__coach__log_sets', input: SETS_INPUT }],
          // The assistant frame says output_tokens 24 (the message_start snapshot); 103 is the final count.
          usage: {
            inputTokens: 2,
            outputTokens: 103,
            cacheCreationInputTokens: 406,
            cacheReadInputTokens: 671,
            cacheCreation5mInputTokens: 0,
            cacheCreation1hInputTokens: 406,
          },
          stopReason: 'tool_use',
          startedAt: arrival(2),
          firstContentAt: arrival(4),
          completedAt: arrival(15),
        },
        {
          kind: 'tool_result',
          toolUseId: 'toolu_014bM2BkapJd2dx6Ltwkfkh9',
          toolName: 'mcp__coach__log_sets',
          result: TOOL_REPLY,
          isError: false,
          receivedAt: arrival(18),
        },
        {
          kind: 'assistant',
          messageId: 'msg_011ChjAsmyc4EpJBo4JuEHSM',
          requestId: 'req_011ChjAsmqft7kz9HjVdqT2W',
          model: 'claude-sonnet-5-5',
          text: REPLY,
          toolUses: [],
          usage: {
            inputTokens: 2,
            outputTokens: 32,
            cacheCreationInputTokens: 164,
            cacheReadInputTokens: 1077,
            cacheCreation5mInputTokens: 0,
            cacheCreation1hInputTokens: 164,
          },
          stopReason: 'end_turn',
          startedAt: arrival(20),
          firstContentAt: arrival(22),
          completedAt: arrival(32),
        },
      ];
      expect(r).toEqual({
        sessionId: 'a62a1f98-2f78-4131-b420-cae7b4bd406d',
        replyText: REPLY,
        toolCalls: [
          {
            id: 'toolu_014bM2BkapJd2dx6Ltwkfkh9',
            name: 'mcp__coach__log_sets',
            input: SETS_INPUT,
            result: TOOL_REPLY,
            isError: false,
          },
        ],
        events: expectedEvents,
        totalUsage: {
          inputTokens: 4,
          outputTokens: 135,
          cacheCreationInputTokens: 570,
          cacheReadInputTokens: 1748,
          cacheCreation5mInputTokens: 0,
          cacheCreation1hInputTokens: 570,
        },
        costUsd: 0.0039389,
        durationMs: 2876,
        durationApiMs: 3175,
        numTurns: 2,
        rateLimit: { status: 'allowed', rateLimitType: 'five_hour', resetsAt: 1796514600 },
      });
    });

    it('a stream without partial messages (no message_start / message_delta) fails loudly, naming the call', async () => {
      const { rt } = build(loadFixture('sdk-turn.json'));

      await expect(rt.run(turn({ allowedTools: REAL_TOOLS }))).rejects.toThrow(/msg_011ChjArjWW2vFBJ4c8G3Tbv/);
    });
  });

  describe('result mapping', () => {
    it('maps a scripted turn: events in stream order, frames merged per call, usage and stop reason of message_delta', async () => {
      const messages = [
        init(),
        ...apiCall(
          'msg_1',
          [
            text('Logging your sets.'),
            toolUse('tu1', 'mcp__coach__log_sets', { sets: [{ reps: 8 }] }),
            toolUse('tu2', 'mcp__coach__get_today', {}),
          ],
          { input: 1200, output: 87, cacheRead: 1100 },
          { requestId: 'req_1', stopReason: 'tool_use' },
        ),
        toolResult('tu1', [{ type: 'text', text: 'Set 1 logged' }]),
        toolResult('tu2', 'boom', true),
        rateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.1 }),
        rateLimit({ status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.9 }),
        ...apiCall(
          'msg_2',
          [text('Done: '), text('4 sets.')],
          { input: 1500, output: 20, cache5m: 300, cacheRead: 1200 },
          { requestId: 'req_2', stopReason: 'end_turn' },
        ),
        success({ usage: usage({ input: 2700, output: 107, cache5m: 300, cacheRead: 2300 }) }),
      ];
      const firstResult = indexOf(messages, m => m.type === 'user');
      const { rt } = build(messages);

      const r = await rt.run(turn());

      const expectedEvents: CoachTurnEvent[] = [
        {
          kind: 'assistant',
          messageId: 'msg_1',
          requestId: 'req_1',
          model: 'claude-sonnet',
          text: 'Logging your sets.',
          toolUses: [
            { id: 'tu1', name: 'mcp__coach__log_sets', input: { sets: [{ reps: 8 }] } },
            { id: 'tu2', name: 'mcp__coach__get_today', input: {} },
          ],
          usage: {
            inputTokens: 1200,
            outputTokens: 87,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 1100,
            cacheCreation5mInputTokens: 0,
            cacheCreation1hInputTokens: 0,
          },
          stopReason: 'tool_use',
          ...timesOf(messages, 'msg_1'),
        },
        {
          kind: 'tool_result',
          toolUseId: 'tu1',
          toolName: 'mcp__coach__log_sets',
          result: 'Set 1 logged',
          isError: false,
          receivedAt: arrival(firstResult),
        },
        {
          kind: 'tool_result',
          toolUseId: 'tu2',
          toolName: 'mcp__coach__get_today',
          result: 'boom',
          isError: true,
          receivedAt: arrival(firstResult + 1),
        },
        {
          kind: 'assistant',
          messageId: 'msg_2',
          requestId: 'req_2',
          model: 'claude-sonnet',
          text: 'Done: 4 sets.',
          toolUses: [],
          usage: {
            inputTokens: 1500,
            outputTokens: 20,
            cacheCreationInputTokens: 300,
            cacheReadInputTokens: 1200,
            cacheCreation5mInputTokens: 300,
            cacheCreation1hInputTokens: 0,
          },
          stopReason: 'end_turn',
          ...timesOf(messages, 'msg_2'),
        },
      ];
      const expectedTotal: CoachUsage = {
        inputTokens: 2700,
        outputTokens: 107,
        cacheCreationInputTokens: 300,
        cacheReadInputTokens: 2300,
        cacheCreation5mInputTokens: 300,
        cacheCreation1hInputTokens: 0,
      };
      expect(r).toEqual({
        sessionId: SESSION_ID,
        replyText: 'final reply',
        toolCalls: [
          {
            id: 'tu1',
            name: 'mcp__coach__log_sets',
            input: { sets: [{ reps: 8 }] },
            result: 'Set 1 logged',
            isError: false,
          },
          { id: 'tu2', name: 'mcp__coach__get_today', input: {}, result: 'boom', isError: true },
        ],
        events: expectedEvents,
        totalUsage: expectedTotal,
        costUsd: 0.0123,
        durationMs: 1500,
        durationApiMs: 1200,
        numTurns: 2,
        rateLimit: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.9 },
      });
    });

    it('the usage of a call is its message_delta usage, not the assistant snapshot, even when the snapshot is larger', async () => {
      const final: Tokens = { input: 900, output: 12, cache1h: 10, cacheRead: 800 };
      const { rt } = build([
        init(),
        ...apiCall('msg_1', [text('Hi'), text(' there')], final, { snapshotOutput: 50 }),
        success({ usage: usage(final) }),
      ]);

      const r = await rt.run(turn());

      expect(r.events).toHaveLength(1);
      expect(r.events[0]).toMatchObject({
        kind: 'assistant',
        text: 'Hi there',
        usage: {
          inputTokens: 900,
          outputTokens: 12,
          cacheCreationInputTokens: 10,
          cacheReadInputTokens: 800,
          cacheCreation5mInputTokens: 0,
          cacheCreation1hInputTokens: 10,
        },
      });
    });

    it('a turn without rate-limit events reports none', async () => {
      const { rt } = build([
        init(),
        ...apiCall('msg_1', [text('Hello')], { input: 10, output: 2 }),
        success({ usage: usage({ input: 10, output: 2 }) }),
      ]);
      expect((await rt.run(turn())).rateLimit).toBeNull();
    });
  });

  describe('usage accounting fails loudly', () => {
    const twoCalls = [
      init(),
      ...apiCall(
        'msg_1',
        [toolUse('tu1', 'mcp__coach__log_sets', { sets: [] })],
        { input: 3, output: 40, cache1h: 500, cacheRead: 100 },
        { stopReason: 'tool_use' },
      ),
      toolResult('tu1', 'Set 1 logged'),
      ...apiCall('msg_2', [text('Logged.')], { input: 2, output: 9, cache1h: 60, cacheRead: 600 }),
    ];
    const matching: Tokens = { input: 5, output: 49, cache1h: 560, cacheRead: 700 };

    it('the scripted two-call turn with a matching result succeeds (control for the cases below)', async () => {
      const { rt } = build([...twoCalls, success({ usage: usage(matching) })]);

      const r = await rt.run(turn());

      expect(r.totalUsage).toEqual({
        inputTokens: 5,
        outputTokens: 49,
        cacheCreationInputTokens: 560,
        cacheReadInputTokens: 700,
        cacheCreation5mInputTokens: 0,
        cacheCreation1hInputTokens: 560,
      });
    });

    it.each([
      ['output', { ...matching, output: 50 }],
      ['input', { ...matching, input: 6 }],
      ['cache read', { ...matching, cacheRead: 699 }],
      ['cache write', { ...matching, cache1h: 561 }],
    ] as const)(
      'a result whose %s tokens differ from the sum of the per-call usages throws',
      async (_field, tokens) => {
        const { rt } = build([...twoCalls, success({ usage: usage(tokens) })]);

        await expect(rt.run(turn())).rejects.toThrow(/usage/i);
      },
    );

    it('a call that never got its message_delta throws, naming the call', async () => {
      const { rt } = build([
        init(),
        ...apiCall(
          'msg_1',
          [toolUse('tu1', 'mcp__coach__log_sets', { sets: [] })],
          { input: 3, output: 40 },
          { stopReason: 'tool_use', withDelta: false },
        ),
        toolResult('tu1', 'Set 1 logged'),
        ...apiCall('msg_2', [text('Logged.')], { input: 2, output: 9 }),
        // Equal to the sum with msg_1's snapshot usage (output 1), so only the missing message_delta can fail it.
        success({ usage: usage({ input: 5, output: 10 }) }),
      ]);

      await expect(rt.run(turn())).rejects.toThrow(/msg_1/);
    });
  });

  describe('typed failures', () => {
    /** A first API call that logged a set, then a failing second call. */
    const before = [
      init(),
      ...apiCall(
        'msg_1',
        [toolUse('tu1', 'mcp__coach__log_sets', { sets: [] })],
        { input: 1000, output: 40 },
        { requestId: 'req_1', stopReason: 'tool_use' },
      ),
      toolResult('tu1', 'Set 1 logged'),
    ];
    const partial: CoachTurnEvent[] = [
      {
        kind: 'assistant',
        messageId: 'msg_1',
        requestId: 'req_1',
        model: 'claude-sonnet',
        text: '',
        toolUses: [{ id: 'tu1', name: 'mcp__coach__log_sets', input: { sets: [] } }],
        usage: {
          inputTokens: 1000,
          outputTokens: 40,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
          cacheCreation5mInputTokens: 0,
          cacheCreation1hInputTokens: 0,
        },
        stopReason: 'tool_use',
        ...timesOf(before, 'msg_1'),
      },
      {
        kind: 'tool_result',
        toolUseId: 'tu1',
        toolName: 'mcp__coach__log_sets',
        result: 'Set 1 logged',
        isError: false,
        receivedAt: arrival(before.length - 1),
      },
    ];
    /** The CLI's synthetic message for a failed API call (no stream events around it), then the error result. */
    const apiError = (error: string, message: string): Msg[] => [
      frame('msg_err', text(`API Error: ${message}`), usage({ input: 0, output: 0 }), {
        error,
        model: '<synthetic>',
        stopReason: 'stop_sequence',
      }),
      success({ is_error: true, result: `API Error: ${message}` }),
    ];

    it('a rejected rate limit is an AgentLimitError with the limit and the partial events', async () => {
      const rejected = { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1796520000, utilization: 1 };
      const { rt } = build([...before, rateLimit(rejected), ...apiError('rate_limit', 'rate limit reached')]);

      const err = await failureOf(rt.run(turn()));

      expect(err).toBeInstanceOf(AgentLimitError);
      const limit = err as AgentLimitError;
      expect(limit.rateLimit).toEqual(rejected);
      expect(limit.events.slice(0, 2)).toEqual(partial);
    });

    it('an assistant rate_limit error without a rate-limit event is an AgentLimitError too', async () => {
      const { rt } = build([...before, ...apiError('rate_limit', 'rate limit reached')]);

      const err = await failureOf(rt.run(turn()));

      expect(err).toBeInstanceOf(AgentLimitError);
      expect((err as AgentLimitError).rateLimit).toBeNull();
      expect((err as AgentLimitError).events.slice(0, 2)).toEqual(partial);
    });

    it.each([
      ['authentication_failed', 'authentication'],
      ['billing_error', 'billing'],
      ['overloaded', 'overloaded'],
      ['server_error', 'server'],
    ] as const)(
      'an assistant %s error is an AgentUnavailableError (%s) with the partial events',
      async (error, reason) => {
        const { rt } = build([...before, ...apiError(error, 'the service failed')]);

        const err = await failureOf(rt.run(turn()));

        expect(err).toBeInstanceOf(AgentUnavailableError);
        expect((err as AgentUnavailableError).reason).toBe(reason);
        expect((err as AgentUnavailableError).events.slice(0, 2)).toEqual(partial);
      },
    );

    it('an invalid request is neither a limit nor an outage: a plain error naming it', async () => {
      const { rt } = build([
        ...before,
        ...apiError('invalid_request', 'messages: text content blocks must be non-empty'),
      ]);

      const err = await failureOf(rt.run(turn()));

      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(AgentLimitError);
      expect(err).not.toBeInstanceOf(AgentUnavailableError);
      expect((err as Error).message).toMatch(/non-empty/);
    });

    /**
     * INV-LLM-008 (amended in ADR-0014), AC-CR1-8a "Failure: partial events persisted": EVERY failure of `run` carries
     * the events completed before it, not only a limit, an outage or the timeout, so the turn service stores the
     * completed calls and tool results. Expected contract (modelled on `AgentJobError`): `AgentRunError extends Error`
     * in `@domain/conversation/ports` (coach-runtime.ports.ts), `name === 'AgentRunError'`, constructor
     * `(message, events)`, `readonly events: CoachTurnEvent[]`. Message: an Error thrown inside (the CLI stream) →
     * starts with `<its class>: <its message>`; a result-subtype failure → the result's error text. Asserted by `name`
     * and shape so this file compiles before the class exists.
     */
    describe('any other failure is an AgentRunError with the completed events (INV-LLM-008, AC-CR1-8a)', () => {
      const expectRunError = (err: unknown, message: RegExp, events: CoachTurnEvent[]): void => {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(AgentLimitError);
        expect(err).not.toBeInstanceOf(AgentUnavailableError);
        expect((err as Error).name).toBe('AgentRunError');
        expect((err as Error).message).toMatch(message);
        expect((err as { events?: unknown }).events).toEqual(events);
      };
      /** The SDK's error result (no `result` text, `errors` instead). */
      const errorResult = (subtype: string, errors: string[]): Msg =>
        success({ subtype, is_error: true, result: undefined, errors, usage: usage({ input: 1000, output: 40 }) });

      it.each([
        ['error_max_turns', 'Reached maximum number of turns (8)'],
        ['error_during_execution', 'MCP tool call failed'],
      ] as const)('an %s result after a completed tool call', async (subtype, detail) => {
        const { rt } = build([...before, errorResult(subtype, [detail])]);

        const err = await failureOf(rt.run(turn()));

        // A result-subtype failure: the message carries the result's error text.
        expectRunError(err, new RegExp(detail.replace(/[()]/g, '\\$&')), partial);
      });

      it('an invalid request after a completed tool call', async () => {
        const { rt } = build([
          ...before,
          ...apiError('invalid_request', 'messages: text content blocks must be non-empty'),
        ]);

        const err = await failureOf(rt.run(turn()));

        expect((err as { events?: CoachTurnEvent[] }).events?.slice(0, 2)).toEqual(partial);
        expectRunError(err, /non-empty/, (err as { events: CoachTurnEvent[] }).events);
      });

      it('the CLI process exiting mid-turn, after a completed tool call', async () => {
        const { rt } = build(before, { failWith: new Error('Claude Code process exited with code 1') });

        const err = await failureOf(rt.run(turn()));

        // A cause thrown inside: the message starts with its class and message.
        expectRunError(err, /^Error: Claude Code process exited with code 1/, partial);
      });

      it('a stream that ends without a result after a completed tool call', async () => {
        const { rt } = build(before);

        const err = await failureOf(rt.run(turn()));

        expectRunError(err, /without a result/, partial);
      });

      it('a tool_result for an unknown tool_use id after a completed tool call', async () => {
        const { rt } = build([...before, toolResult('zzz', 'x')]);

        const err = await failureOf(rt.run(turn()));

        expectRunError(err, /zzz/, partial);
      });

      it('a success result whose usage does not add up, with every call of the turn', async () => {
        const { rt } = build([
          ...before,
          ...apiCall('msg_2', [text('Logged.')], { input: 2, output: 9 }),
          success({ usage: usage({ input: 1002, output: 50 }) }),
        ]);

        const err = await failureOf(rt.run(turn()));

        expect((err as Error).name).toBe('AgentRunError');
        expect((err as Error).message).toMatch(/usage/i);
        const events = (err as { events?: CoachTurnEvent[] }).events ?? [];
        expect(events.slice(0, 2)).toEqual(partial);
        expect(events.map(e => (e.kind === 'assistant' ? e.messageId : e.kind))).toEqual([
          'msg_1',
          'tool_result',
          'msg_2',
        ]);
      });
    });
  });

  describe('turn timeout', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    /** A stream that delivers the first API call and its tool result, then hangs until aborted, as the SDK does. */
    const hangingQuery = (calls: Call[]): AgentQueryFn =>
      ((params: Call) => {
        calls.push(params);
        const controller = params.options.abortController as AbortController;
        return (async function* () {
          yield init();
          yield* apiCall(
            'msg_1',
            [toolUse('tu1', 'mcp__coach__log_sets', { sets: [] })],
            { input: 1000, output: 40 },
            { stopReason: 'tool_use' },
          );
          yield toolResult('tu1', 'Set 1 logged');
          await new Promise<never>((_resolve, reject) => {
            controller.signal.addEventListener('abort', () =>
              reject(Object.assign(new Error('Claude Code process aborted by user'), { name: 'AbortError' })),
            );
          });
        })();
      }) as unknown as AgentQueryFn;

    it('the turn limit is 400 s, below the 420 s request timeout', () => {
      expect(AGENT_TURN_TIMEOUT_MS).toBe(400_000);
    });

    it('a turn still running at 400 s is aborted as AgentUnavailableError (timeout) with the partial events', async () => {
      jest.useFakeTimers();
      const calls: Call[] = [];
      const rt = new AgentSdkRuntime({
        query: hangingQuery(calls),
        getSessionInfo: (async () => undefined) as unknown as AgentSessionInfoFn,
        env: { oauthToken: 'tok-123', configDir: tempConfigDir() },
        processEnv: {},
        now: () => new Date(T0),
      });
      let settled: unknown = 'pending';
      const outcome = rt.run(turn()).then(
        () => {
          settled = 'resolved';
        },
        (err: unknown) => {
          settled = err;
        },
      );

      await jest.advanceTimersByTimeAsync(AGENT_TURN_TIMEOUT_MS - 1);
      expect(settled).toBe('pending');
      expect((calls[0].options.abortController as AbortController).signal.aborted).toBe(false);

      await jest.advanceTimersByTimeAsync(1);
      await outcome;

      expect(settled).toBeInstanceOf(AgentUnavailableError);
      const err = settled as AgentUnavailableError;
      expect(err.reason).toBe('timeout');
      expect(err.events.map(e => e.kind)).toEqual(['assistant', 'tool_result']);
    });

    it('a turn that finished in time is never aborted afterwards', async () => {
      jest.useFakeTimers();
      const { rt, calls } = build([
        init(),
        ...apiCall('msg_1', [text('Hello')], { input: 10, output: 2 }),
        success({ usage: usage({ input: 10, output: 2 }) }),
      ]);

      await rt.run(turn());
      await jest.advanceTimersByTimeAsync(AGENT_TURN_TIMEOUT_MS * 2);

      expect((calls[0].options.abortController as AbortController).signal.aborted).toBe(false);
    });
  });
});
