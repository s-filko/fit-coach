/**
 * claude-runtime-r1 T12a (AC-CR1-12a, INV-LLM-008): `AgentSdkRuntime.runJob`, one structured background call (episode
 * note, facts) against a fake `query` stream. Same lock-down as a coach turn, but no MCP server, no tools, no stored
 * session, the job's own model and `outputFormat` json_schema derived from the job's zod schema. The result's
 * `structured_output` is validated by that schema: a mismatch, a missing output or an error result throws (no
 * fallbacks). FI: MEM-02, FACT-06.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { z } from 'zod';

import { AgentLimitError, type CoachJob } from '@domain/conversation/ports';

import { EpisodeNoteOutputSchema } from '@infra/agent/jobs/episode-note.job';
import { FactsJobOutputSchema } from '@infra/agent/jobs/facts.job';

import { type AgentQueryFn, AgentSdkRuntime, type AgentSessionInfoFn } from '../agent-sdk.runtime';

import { recordingLogger } from '../../../../tests/helpers/recording-logger';

type Msg = Record<string, unknown>;
type Call = { prompt: unknown; options: Record<string, unknown> };

const SESSION_ID = '22222222-2222-4222-8222-222222222222';

const NoteSchema = z
  .object({
    topics: z.array(z.string()),
    openItems: z.array(z.string()),
  })
  .strict();

const job = (over: Partial<CoachJob<z.infer<typeof NoteSchema>>> = {}): CoachJob<z.infer<typeof NoteSchema>> => ({
  systemPrompt: 'Summarise the session.',
  input: 'User: I did squats today.\nCoach: Logged.',
  schema: NoteSchema,
  model: 'haiku',
  ...over,
});

const init = (): Msg => ({
  type: 'system',
  subtype: 'init',
  session_id: SESSION_ID,
  model: 'claude-haiku',
  apiKeySource: 'none',
  tools: [],
  mcp_servers: [],
  permissionMode: 'dontAsk',
});

const usage = {
  input_tokens: 10,
  output_tokens: 20,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
};

let seq = 0;
const streamEvent = (event: Msg): Msg => ({
  type: 'stream_event',
  event,
  session_id: SESSION_ID,
  parent_tool_use_id: null,
  uuid: `uuid-job-${(seq += 1)}`,
});

const MESSAGE_ID = 'msg_job_1';

/**
 * The one API call of a job as the SDK streams it with partial messages: `message_start`, the structured answer as a
 * tool use, the assistant frame, `message_delta` with the final usage (the result's usage), `message_stop`.
 */
const structuredCall = (answer: unknown = { topics: ['squats'], openItems: [] }): Msg[] => {
  const snapshot = { ...usage, output_tokens: 1 };
  const block = { type: 'tool_use', id: 'toolu_job_1', name: 'StructuredOutput', input: answer };
  const { cache_creation: _split, ...totals } = usage;
  return [
    streamEvent({
      type: 'message_start',
      message: {
        id: MESSAGE_ID,
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-5-5',
        content: [],
        stop_reason: null,
        usage: snapshot,
      },
    }),
    streamEvent({ type: 'content_block_start', index: 0, content_block: { ...block, input: {} } }),
    streamEvent({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(answer) },
    }),
    {
      type: 'assistant',
      message: {
        id: MESSAGE_ID,
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-5-5',
        content: [block],
        stop_reason: null,
        usage: snapshot,
      },
      parent_tool_use_id: null,
      uuid: 'uuid-job-assistant',
      session_id: SESSION_ID,
      request_id: 'req_job_1',
    },
    streamEvent({ type: 'content_block_stop', index: 0 }),
    streamEvent({
      type: 'message_delta',
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { ...totals, iterations: [{ ...usage, type: 'message' }] },
    }),
    streamEvent({ type: 'message_stop' }),
  ];
};

const success = (over: Msg = {}): Msg => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: '',
  num_turns: 1,
  duration_ms: 900,
  duration_api_ms: 800,
  total_cost_usd: 0.001,
  usage,
  session_id: SESSION_ID,
  structured_output: { topics: ['squats'], openItems: [] },
  ...over,
});

describe('AgentSdkRuntime.runJob (AC-CR1-12a)', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  function build(messages: Msg[], processEnv: NodeJS.ProcessEnv = {}) {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coach-agent-job-test-'));
    dirs.push(configDir);
    const calls: Call[] = [];
    const logs = recordingLogger();
    const query = ((params: Call) => {
      calls.push(params);
      return (async function* () {
        for (const m of messages) {
          yield m;
        }
      })();
    }) as unknown as AgentQueryFn;
    const rt = new AgentSdkRuntime({
      query,
      getSessionInfo: (async () => {
        throw new Error('getSessionInfo is not expected in a job');
      }) as unknown as AgentSessionInfoFn,
      env: { oauthToken: 'tok-job', configDir },
      processEnv,
      now: () => new Date('2026-12-06T10:00:00.000Z'),
      logger: logs.logger,
    });
    return { rt, calls, configDir, logs };
  }

  /** Every `runJob` failure carries the calls made before it (`events`, T7c), so the job can audit them. */
  const eventsOf = (err: Error): unknown[] => {
    expect(err).toHaveProperty('events');
    return (err as Error & { events: unknown[] }).events;
  };

  const failureOf = async (p: Promise<unknown>): Promise<Error> => {
    try {
      await p;
    } catch (err) {
      return err as Error;
    }
    throw new Error('expected the job to fail');
  };

  it('sends the input as the prompt with the locked-down job options', async () => {
    const { rt, calls, configDir } = build([init(), ...structuredCall(), success()], {
      PATH: '/usr/bin',
      ANTHROPIC_API_KEY: 'leak',
      CLAUDE_CODE_FOO: 'leak',
      CLAUDECODE: '1',
    });

    await rt.runJob(job());

    expect(calls).toHaveLength(1);
    expect(calls[0]!.prompt).toBe('User: I did squats today.\nCoach: Logged.');
    const { options } = calls[0]!;
    expect(options).toMatchObject({
      systemPrompt: 'Summarise the session.',
      tools: [],
      strictMcpConfig: true,
      settingSources: [],
      allowedTools: [],
      permissionMode: 'dontAsk',
      persistSession: false,
      includePartialMessages: true,
      model: 'haiku',
      cwd: path.join(configDir, 'workdir'),
      env: {
        PATH: '/usr/bin',
        CLAUDE_CODE_OAUTH_TOKEN: 'tok-job',
        CLAUDE_CONFIG_DIR: configDir,
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      },
    });
    // No MCP server and no session to create or resume.
    expect(options.mcpServers ?? {}).toEqual({});
    expect(options).not.toHaveProperty('resume');
    expect(options).not.toHaveProperty('sessionId');
    expect(Object.keys(options.env as Record<string, string>).sort()).toEqual(
      ['CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'PATH'].sort(),
    );
  });

  it('asks for structured output with the JSON schema of the job schema', async () => {
    const { rt, calls } = build([init(), ...structuredCall(), success()]);

    await rt.runJob(job());

    const format = calls[0]!.options.outputFormat as { type: string; schema: Record<string, unknown> };
    expect(format.type).toBe('json_schema');
    expect(format.schema).toMatchObject({
      type: 'object',
      properties: { topics: { type: 'array' }, openItems: { type: 'array' } },
      required: expect.arrayContaining(['topics', 'openItems']),
      additionalProperties: false,
    });
  });

  /**
   * T12a-fix: the CLI validates `--json-schema` against draft-07 and rejects the draft 2020-12 dialect URI that
   * `z.toJSONSchema` emits by default ("no schema with key or ref https://json-schema.org/draft/2020-12/schema").
   * Probed 2026-12-06 with the real CLI (SDK 0.3.337, haiku) on both job schemas: no `$schema` key and the draft-07
   * URI are accepted; the 2020-12 URI fails the process with exit code 1.
   */
  const CLI_DIALECTS = [undefined, 'http://json-schema.org/draft-07/schema#'];
  /** Keywords that exist only from draft 2019-09 / 2020-12 on; a draft-07 validator does not know them. */
  const POST_DRAFT7_KEYWORDS = [
    '$defs',
    '$dynamicRef',
    '$dynamicAnchor',
    '$anchor',
    'prefixItems',
    'unevaluatedProperties',
    'unevaluatedItems',
    'dependentRequired',
    'dependentSchemas',
    'minContains',
    'maxContains',
  ];
  const keysDeep = (node: unknown): string[] =>
    node && typeof node === 'object'
      ? Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => [k, ...keysDeep(v)])
      : [];

  const sentSchema = async <T>(schema: z.ZodType<T>, output: T): Promise<Record<string, unknown>> => {
    const { rt, calls } = build([init(), ...structuredCall(output), success({ structured_output: output })]);
    await rt.runJob(job({ schema } as unknown as Partial<CoachJob<z.infer<typeof NoteSchema>>>));
    return (calls[0]!.options.outputFormat as { schema: Record<string, unknown> }).schema;
  };

  const noteOutput = { topics: ['squats'], decisions: [], trainingFeedback: [], openItems: [] };
  const factsOutput = {
    operations: [
      {
        op: 'add' as const,
        category: 'physical_constraint' as const,
        fact: 'Bad left knee.',
        evidence: 'bad left knee',
      },
    ],
  };

  it.each([
    ['the test schema', NoteSchema as z.ZodType<unknown>, { topics: [], openItems: [] }],
    ['the episode note schema', EpisodeNoteOutputSchema as z.ZodType<unknown>, noteOutput],
    ['the facts schema', FactsJobOutputSchema as z.ZodType<unknown>, factsOutput],
  ])('sends %s in a JSON Schema dialect the CLI accepts (draft-07, not 2020-12)', async (_name, schema, output) => {
    const sent = await sentSchema(schema, output);

    expect(CLI_DIALECTS).toContain(sent.$schema);
    expect(keysDeep(sent).filter(k => POST_DRAFT7_KEYWORDS.includes(k))).toEqual([]);
  });

  it('keeps the nested, optional and enum structure of the facts schema in the sent schema', async () => {
    const sent = await sentSchema(FactsJobOutputSchema as z.ZodType<unknown>, factsOutput);

    expect(sent).toMatchObject({
      type: 'object',
      required: ['operations'],
      additionalProperties: false,
      properties: {
        operations: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              op: { enum: ['add', 'confirm', 'update', 'retract'] },
              factId: { type: 'string', format: 'uuid' },
              evidence: { type: 'string', minLength: 1 },
              ttlDays: { type: 'integer' },
              explicitPermanent: { type: 'boolean' },
            },
          },
        },
      },
    });
    const item = (sent.properties as { operations: { items: { required: string[] } } }).operations.items;
    expect([...item.required].sort()).toEqual(['evidence', 'op']);
  });

  it('runs on the model the job names', async () => {
    const { rt, calls } = build([init(), ...structuredCall(), success()]);

    await rt.runJob(job({ model: 'claude-haiku-5-5' }));

    expect(calls[0]!.options.model).toBe('claude-haiku-5-5');
  });

  it('returns the parsed output and the call events for the audit, nothing else (INV-LLM-008, RV-45)', async () => {
    const answer = { topics: ['bench', 'rows'], openItems: ['knee'] };
    const { rt } = build([init(), ...structuredCall(answer), success({ structured_output: answer })]);

    const result = await rt.runJob(job());

    const callUsage = {
      inputTokens: 10,
      outputTokens: 20,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreation5mInputTokens: 0,
      cacheCreation1hInputTokens: 0,
    };
    expect(result.output).toEqual(answer);
    expect(result.events).toEqual([
      expect.objectContaining({
        kind: 'assistant',
        messageId: MESSAGE_ID,
        requestId: 'req_job_1',
        model: 'claude-haiku-5-5',
        usage: callUsage,
        stopReason: 'tool_use',
      }),
    ]);
    // RV-45: totals, cost and duration of a job are read by no production code; usage lives on the events.
    expect(Object.keys(result).sort()).toEqual(['events', 'output']);
  });

  it('throws when the structured output does not match the schema', async () => {
    const { rt } = build([
      init(),
      ...structuredCall(),
      success({ structured_output: { topics: 'bench', openItems: [] } }),
    ]);

    const err = await failureOf(rt.runJob(job()));

    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/topics/);
    // The call was made: the failure carries it for the audit.
    expect(eventsOf(err)).toEqual([expect.objectContaining({ kind: 'assistant', requestId: 'req_job_1' })]);
  });

  it('throws when the structured output carries a key the schema does not know', async () => {
    const { rt } = build([
      init(),
      ...structuredCall(),
      success({ structured_output: { topics: [], openItems: [], facts: [] } }),
    ]);

    await expect(rt.runJob(job())).rejects.toThrow(/facts/);
  });

  it('throws when a success result carries no structured output', async () => {
    const { rt } = build([init(), ...structuredCall(), success({ structured_output: undefined })]);

    await expect(rt.runJob(job())).rejects.toThrow(/structured output/i);
  });

  it('throws with the subtype and the errors of an error result', async () => {
    const { rt } = build([
      init(),
      ...structuredCall(),
      {
        type: 'result',
        subtype: 'error_max_structured_output_retries',
        is_error: true,
        num_turns: 3,
        duration_ms: 5000,
        duration_api_ms: 4000,
        total_cost_usd: 0.002,
        usage,
        session_id: SESSION_ID,
        errors: ['schema not satisfied after 3 attempts'],
      },
    ]);

    const err = await failureOf(rt.runJob(job()));

    expect(err.message).toMatch(/error_max_structured_output_retries/);
    expect(err.message).toMatch(/schema not satisfied after 3 attempts/);
    expect(eventsOf(err)).toEqual([
      expect.objectContaining({ kind: 'assistant', messageId: MESSAGE_ID, requestId: 'req_job_1' }),
    ]);
  });

  it('throws on a success result flagged as an error', async () => {
    const { rt } = build([init(), ...structuredCall(), success({ is_error: true, result: 'API Error: 500' })]);

    await expect(rt.runJob(job())).rejects.toThrow(/API Error: 500/);
  });

  it('throws when the stream ends without a result, carrying no call when none was made', async () => {
    const { rt } = build([init()]);

    const err = await failureOf(rt.runJob(job()));

    expect(err.message).toMatch(/without a result/i);
    expect(eventsOf(err)).toEqual([]);
  });

  it('a job stopped by the usage limit fails with AgentLimitError carrying the calls made', async () => {
    const { rt } = build([
      init(),
      ...structuredCall(),
      {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' },
        session_id: SESSION_ID,
      },
      success({ is_error: true, result: 'usage limit reached' }),
    ]);

    const err = await failureOf(rt.runJob(job()));

    expect(err).toBeInstanceOf(AgentLimitError);
    expect(eventsOf(err)).toHaveLength(1);
  });

  /**
   * The job path of the abandoned-attempt contract (see the coach-turn suite, "abandoned and non-streamed API calls"):
   * the CLI abandons the first attempt after its `message_start` (529 before content) and retries under a new id.
   * The job succeeds; its `events`, which the job audit imports, carry the abandoned call before the completed one.
   */
  it('an attempt abandoned before content is retried: the job succeeds and its events carry the abandoned call', async () => {
    const [start] = structuredCall();
    const abandonedStart = streamEvent({
      ...(start!.event as Msg),
      message: { ...((start!.event as Msg).message as Msg), id: 'msg_job_0' },
    });
    const total = { ...usage, input_tokens: 20, output_tokens: 25 };
    const { rt, logs } = build([
      init(),
      abandonedStart,
      streamEvent({ type: 'message_stop' }),
      ...structuredCall(),
      success({ usage: total }),
    ]);

    const result = await rt.runJob(job());

    expect(result.output).toEqual({ topics: ['squats'], openItems: [] });
    expect(result.events.map(e => [e.kind, e.messageId])).toEqual([
      ['abandoned_call', 'msg_job_0'],
      ['assistant', MESSAGE_ID],
    ]);
    expect(result.events[0]).toMatchObject({
      usage: { inputTokens: 10, outputTokens: null, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
    });
    expect(result.events[1]).toMatchObject({ usage: { inputTokens: 10, outputTokens: 20 } });
    expect(logs.warn.some(l => JSON.stringify(l).includes('msg_job_0'))).toBe(true);
  });
});
