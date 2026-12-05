/**
 * Agent SDK runtime against a fake `query` stream: claude-runtime-r1 T1 (AC-CR1-1: options, loud failures, result
 * mapping) and T7c (AC-CR1-7c: fixed working directory, `hasSession`, ordered events grouped by API message with the
 * usage of the last frame, typed limit / unavailable errors carrying the partial events, 400 s turn abort).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  AgentLimitError,
  AgentUnavailableError,
  type CoachTurn,
  type CoachTurnEvent,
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

function turn(over: Partial<CoachTurn<typeof MCP>> = {}): CoachTurn<typeof MCP> {
  return {
    sessionId: SESSION_ID,
    resume: false,
    systemPrompt: 'SYS',
    userMessage: 'hello',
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

const usage = (input: number, output: number, cacheCreation = 0, cacheRead = 0): Msg => ({
  input_tokens: input,
  output_tokens: output,
  cache_creation_input_tokens: cacheCreation,
  cache_read_input_tokens: cacheRead,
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
  usage: { input_tokens: 30, output_tokens: 9, cache_creation_input_tokens: 4, cache_read_input_tokens: 21 },
  session_id: SESSION_ID,
  ...over,
});

/** The fake clock: message i of a scripted stream arrives at T0 + (i + 1) s. */
const T0 = Date.parse('2026-12-06T10:00:00.000Z');
const arrival = (index: number): Date => new Date(T0 + (index + 1) * 1000);

type Call = { prompt: unknown; options: Record<string, unknown> };

describe('AgentSdkRuntime', () => {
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
      expect(calls[0].prompt).toBe('hello');
      expect(calls[0].options).toEqual({
        systemPrompt: 'SYS',
        tools: [],
        mcpServers: { coach: MCP },
        strictMcpConfig: true,
        settingSources: [],
        allowedTools: TOOLS,
        permissionMode: 'dontAsk',
        persistSession: true,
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

  describe('result mapping', () => {
    it('maps a streamed turn: events in stream order, one per API message, usage of its last frame', async () => {
      const messages = [
        init(),
        frame('msg_1', text('Logging your sets.'), usage(1200, 3, 0, 1100), { requestId: 'req_1' }),
        frame('msg_1', toolUse('tu1', 'mcp__coach__log_sets', { sets: [{ reps: 8 }] }), usage(1200, 3, 0, 1100), {
          requestId: 'req_1',
        }),
        frame('msg_1', toolUse('tu2', 'mcp__coach__get_today', {}), usage(1200, 87, 0, 1100), {
          requestId: 'req_1',
          stopReason: 'tool_use',
        }),
        toolResult('tu1', [{ type: 'text', text: 'Set 1 logged' }]),
        toolResult('tu2', 'boom', true),
        rateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.1 }),
        rateLimit({ status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.9 }),
        frame('msg_2', text('Done: '), usage(1500, 2, 300, 1200), { requestId: 'req_2' }),
        frame('msg_2', text('4 sets.'), usage(1500, 20, 300, 1200), { requestId: 'req_2', stopReason: 'end_turn' }),
        success(),
      ];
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
          usage: { inputTokens: 1200, outputTokens: 87, cacheCreationInputTokens: 0, cacheReadInputTokens: 1100 },
          stopReason: 'tool_use',
          receivedAt: arrival(3),
        },
        {
          kind: 'tool_result',
          toolUseId: 'tu1',
          toolName: 'mcp__coach__log_sets',
          result: 'Set 1 logged',
          isError: false,
          receivedAt: arrival(4),
        },
        {
          kind: 'tool_result',
          toolUseId: 'tu2',
          toolName: 'mcp__coach__get_today',
          result: 'boom',
          isError: true,
          receivedAt: arrival(5),
        },
        {
          kind: 'assistant',
          messageId: 'msg_2',
          requestId: 'req_2',
          model: 'claude-sonnet',
          text: 'Done: 4 sets.',
          toolUses: [],
          usage: { inputTokens: 1500, outputTokens: 20, cacheCreationInputTokens: 300, cacheReadInputTokens: 1200 },
          stopReason: 'end_turn',
          receivedAt: arrival(9),
        },
      ];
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
        totalUsage: { inputTokens: 30, outputTokens: 9, cacheCreationInputTokens: 4, cacheReadInputTokens: 21 },
        costUsd: 0.0123,
        durationMs: 1500,
        durationApiMs: 1200,
        numTurns: 2,
        rateLimit: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.9 },
      });
    });

    it('never sums usage over the frames of one message, even when a later frame reports fewer tokens', async () => {
      const { rt } = build([
        init(),
        frame('msg_1', text('Hi'), usage(900, 50, 10, 800)),
        frame('msg_1', text(' there'), usage(900, 12, 10, 800), { stopReason: 'end_turn' }),
        success(),
      ]);

      const r = await rt.run(turn());

      expect(r.events).toHaveLength(1);
      expect(r.events[0]).toMatchObject({
        kind: 'assistant',
        text: 'Hi there',
        usage: { inputTokens: 900, outputTokens: 12, cacheCreationInputTokens: 10, cacheReadInputTokens: 800 },
      });
    });

    it('a turn without rate-limit events reports none', async () => {
      const { rt } = build([init(), frame('msg_1', text('Hello'), usage(10, 2)), success()]);
      expect((await rt.run(turn())).rateLimit).toBeNull();
    });
  });

  describe('typed failures', () => {
    /** A first API call that logged a set, then a failing second call. */
    const before = [
      init(),
      frame('msg_1', toolUse('tu1', 'mcp__coach__log_sets', { sets: [] }), usage(1000, 40), {
        requestId: 'req_1',
        stopReason: 'tool_use',
      }),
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
        usage: { inputTokens: 1000, outputTokens: 40, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 },
        stopReason: 'tool_use',
        receivedAt: arrival(1),
      },
      {
        kind: 'tool_result',
        toolUseId: 'tu1',
        toolName: 'mcp__coach__log_sets',
        result: 'Set 1 logged',
        isError: false,
        receivedAt: arrival(2),
      },
    ];
    /** The CLI's synthetic message for a failed API call, then the error result. */
    const apiError = (error: string, message: string): Msg[] => [
      frame('msg_err', text(`API Error: ${message}`), usage(0, 0), {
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
          yield frame('msg_1', toolUse('tu1', 'mcp__coach__log_sets', { sets: [] }), usage(1000, 40), {
            stopReason: 'tool_use',
          });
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
      const { rt, calls } = build([init(), frame('msg_1', text('Hello'), usage(10, 2)), success()]);

      await rt.run(turn());
      await jest.advanceTimersByTimeAsync(AGENT_TURN_TIMEOUT_MS * 2);

      expect((calls[0].options.abortController as AbortController).signal.aborted).toBe(false);
    });
  });
});
