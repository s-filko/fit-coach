import * as fs from 'node:fs';

import type { CoachTurn } from '@domain/conversation/ports';

import { type AgentQueryFn, type AgentRuntimeEnv, AgentSdkRuntime } from '../agent-sdk.runtime';

type Msg = Record<string, unknown>;

const MCP = { type: 'sdk', name: 'coach', instance: {} } as unknown as CoachTurn<never>['mcpServer'];
const TOOLS = ['mcp__coach__log_sets', 'mcp__coach__get_today'];

function turn(over: Partial<CoachTurn<typeof MCP>> = {}): CoachTurn<typeof MCP> {
  return {
    sessionId: '11111111-1111-4111-8111-111111111111',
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
  session_id: 's',
  model: 'claude-sonnet',
  apiKeySource: 'none',
  tools: [...TOOLS].reverse(),
  mcp_servers: [{ name: 'coach', status: 'connected' }],
  permissionMode: 'dontAsk',
  ...over,
});

const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 2, cache_read_input_tokens: 7 };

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
  session_id: 'sess-1',
  ...over,
});

type Call = { prompt: unknown; options: Record<string, unknown> };

function fakeQuery(messages: Msg[]): { fn: AgentQueryFn; calls: Call[] } {
  const calls: Call[] = [];
  const fn = ((params: { prompt: unknown; options: Record<string, unknown> }) => {
    calls.push(params);
    return (async function* () {
      for (const m of messages) {
        yield m;
      }
    })();
  }) as unknown as AgentQueryFn;
  return { fn, calls };
}

const ENV: AgentRuntimeEnv = { oauthToken: 'tok-123', configDir: '/cfg/dir' };

describe('AgentSdkRuntime', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  function build(
    messages: Msg[],
    processEnv: NodeJS.ProcessEnv = {},
  ): ReturnType<typeof fakeQuery> & { rt: AgentSdkRuntime } {
    const q = fakeQuery(messages);
    const rt = new AgentSdkRuntime({ query: q.fn, env: ENV, processEnv });
    dirs.push(rt.cwd);
    return { ...q, rt };
  }

  it('passes the exact options and the user message as the prompt (new session)', async () => {
    const { rt, calls } = build([init(), success()], {
      PATH: '/usr/bin',
      HOME: '/home/x',
      ANTHROPIC_API_KEY: 'leak',
      CLAUDE_CODE_FOO: 'leak',
      CLAUDE_CODE_OAUTH_TOKEN: 'developer-token',
      CLAUDE_CONFIG_DIR: '/home/x/.claude',
      CLAUDECODE: '1',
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
      cwd: rt.cwd,
      env: {
        PATH: '/usr/bin',
        HOME: '/home/x',
        CLAUDE_CODE_OAUTH_TOKEN: 'tok-123',
        CLAUDE_CONFIG_DIR: '/cfg/dir',
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      },
      sessionId: '11111111-1111-4111-8111-111111111111',
    });
  });

  it('uses resume instead of sessionId for an existing session', async () => {
    const { rt, calls } = build([init(), success()]);
    await rt.run(turn({ resume: true }));
    expect(calls[0].options.resume).toBe('11111111-1111-4111-8111-111111111111');
    expect(calls[0].options).not.toHaveProperty('sessionId');
  });

  it('creates an existing empty cwd', () => {
    const { rt } = build([init(), success()]);
    expect(fs.readdirSync(rt.cwd)).toEqual([]);
  });

  it('throws when an MCP server is not connected', async () => {
    const { rt } = build([init({ mcp_servers: [{ name: 'coach', status: 'failed' }] }), success()]);
    await expect(rt.run(turn())).rejects.toThrow(/MCP server "coach".*failed/);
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

  it('maps a recorded stream to the turn result', async () => {
    const { rt } = build([
      init(),
      {
        type: 'assistant',
        message: {
          model: 'claude-sonnet',
          content: [
            { type: 'text', text: 'Logging.' },
            { type: 'tool_use', id: 'tu1', name: 'mcp__coach__log_sets', input: { sets: [1] } },
          ],
          usage,
        },
      },
      {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: 'stored' }], is_error: false },
          ],
        },
      },
      {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.1 },
      },
      {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.9 },
      },
      {
        type: 'assistant',
        message: { model: 'claude-sonnet', content: [{ type: 'text', text: 'final reply' }], usage },
      },
      success(),
    ]);
    const r = await rt.run(turn());
    expect(r).toEqual({
      sessionId: 'sess-1',
      replyText: 'final reply',
      toolCalls: [{ id: 'tu1', name: 'mcp__coach__log_sets', input: { sets: [1] }, result: 'stored', isError: false }],
      assistantUsage: [
        {
          text: 'Logging.',
          model: 'claude-sonnet',
          inputTokens: 10,
          outputTokens: 5,
          cacheCreationInputTokens: 2,
          cacheReadInputTokens: 7,
        },
        {
          text: 'final reply',
          model: 'claude-sonnet',
          inputTokens: 10,
          outputTokens: 5,
          cacheCreationInputTokens: 2,
          cacheReadInputTokens: 7,
        },
      ],
      totalUsage: { inputTokens: 30, outputTokens: 9, cacheCreationInputTokens: 4, cacheReadInputTokens: 21 },
      costUsd: 0.0123,
      durationMs: 1500,
      durationApiMs: 1200,
      numTurns: 2,
      rateLimit: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.9 },
    });
  });

  it('maps a string tool_result content and an error flag', async () => {
    const { rt } = build([
      init(),
      {
        type: 'assistant',
        message: {
          model: 'm',
          content: [{ type: 'tool_use', id: 'a', name: 'mcp__coach__get_today', input: {} }],
          usage,
        },
      },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'boom', is_error: true }] },
      },
      success(),
    ]);
    const r = await rt.run(turn());
    expect(r.toolCalls[0]).toMatchObject({ result: 'boom', isError: true });
    expect(r.rateLimit).toBeNull();
  });

  it('throws when a tool_result has no matching tool_use', async () => {
    const { rt } = build([
      init(),
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'zzz', content: 'x', is_error: false }] },
      },
      success(),
    ]);
    await expect(rt.run(turn())).rejects.toThrow(/zzz/);
  });
});
