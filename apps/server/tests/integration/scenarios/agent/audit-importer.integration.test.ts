/**
 * claude-runtime-r1 T12a (AC-CR1-12a, INV-LLM-008): the audit importer over the real test database. It turns the
 * runtime's events of one turn (T7c: one assistant event per API call, tool results between them) into `llm_calls` rows
 * — one per API call — and stores the system prompt once per distinct text in `prompt_blobs`, referenced by hash. The
 * raw HTTP request is not available through the SDK (INV-LLM-008), so the row's request is what this server added to
 * the session: `{agentSessionId, resume, input}`, `input` being the user message for the first call of the turn and the
 * tool results since the previous call for every later one. FI: AUD-03, AUD-04.
 *
 * Contract fixed here (test agent 2026-12-06): `importAgentCalls({runId, userId, agentSessionId, resume, systemPrompt,
 * userMessage, events})` returns `Promise<void>`; `call_index` 1..n in event order; `response` = `{messageId,
 * requestId, text, toolUses, stopReason, usage}` (`usage` = the call's `CoachUsage`, cache 5 m / 1 h split
 * included); token columns from that usage (`cache_write_tokens` = `cacheCreationInputTokens`, `reasoning_tokens`
 * null: not reported); `latency_ms` = `completedAt - startedAt`; `prompt_hashes` = [sha256 hex of the system
 * prompt]; the prompt text is never in `request`. INV-LLM-008: optional `job: 'note' | 'facts'` stored in the new
 * `llm_calls.job` column (null for a coach turn), so session close job calls are audited the same way. A failed call is
 * audited too (orchestrator 2026-12-06): optional `failure: {model, errorClass, errorMessage, latencyMs}` appends one
 * row after the calls with `response` null, the error columns set and the input delta since the last call.
 */
import { createHash, randomUUID } from 'node:crypto';

import { asc, eq } from 'drizzle-orm';

import type { CoachAssistantEvent, CoachTurnEvent, CoachUsage } from '@domain/conversation/ports';

import { importAgentCalls } from '@infra/agent/audit-importer';
import { db } from '@infra/db/drizzle';
import { llmCalls, promptBlobs } from '@infra/db/schema';

import { buildRealTrainingService, wallClock } from '../../../helpers/training-service';
import { createTestUserData } from '../../../shared/test-factories';

const T0 = Date.parse('2026-12-06T10:00:00.000Z');
const at = (ms: number): Date => new Date(T0 + ms);
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

const SETS_INPUT = { sets: [{ exerciseId: 'bench', weight: 80, reps: 8 }] };
const TOOL_REPLY = '# Today\nBench press [exercise id: bench]\n1. 8 reps @ 80 kg';
const REPLY = 'Logged: bench press 80 kg x 8.';

const usage = (u: Partial<CoachUsage>): CoachUsage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreation5mInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  ...u,
});

/** The events of a turn shaped like the captured real stream: a `log_sets` call, its result, then the reply. */
function turnEvents(prefix: string): {
  events: CoachTurnEvent[];
  first: CoachAssistantEvent;
  second: CoachAssistantEvent;
} {
  const first: CoachAssistantEvent = {
    kind: 'assistant',
    messageId: `msg_${prefix}_1`,
    requestId: `req_${prefix}_1`,
    model: 'claude-sonnet-5-5',
    text: '',
    toolUses: [{ id: `toolu_${prefix}`, name: 'mcp__coach__log_sets', input: SETS_INPUT }],
    usage: usage({
      inputTokens: 2,
      outputTokens: 103,
      cacheCreationInputTokens: 406,
      cacheReadInputTokens: 671,
      cacheCreation1hInputTokens: 406,
    }),
    stopReason: 'tool_use',
    startedAt: at(1000),
    firstContentAt: at(1800),
    completedAt: at(3500),
  };
  const second: CoachAssistantEvent = {
    kind: 'assistant',
    messageId: `msg_${prefix}_2`,
    requestId: `req_${prefix}_2`,
    model: 'claude-sonnet-5-5',
    text: REPLY,
    toolUses: [],
    usage: usage({
      inputTokens: 2,
      outputTokens: 32,
      cacheCreationInputTokens: 164,
      cacheReadInputTokens: 1077,
      cacheCreation5mInputTokens: 64,
      cacheCreation1hInputTokens: 100,
    }),
    stopReason: 'end_turn',
    startedAt: at(4200),
    firstContentAt: at(4900),
    completedAt: at(6450),
  };
  const events: CoachTurnEvent[] = [
    first,
    {
      kind: 'tool_result',
      toolUseId: `toolu_${prefix}`,
      toolName: 'mcp__coach__log_sets',
      result: TOOL_REPLY,
      isError: false,
      receivedAt: at(4000),
    },
    second,
  ];
  return { events, first, second };
}

describe('audit importer (AC-CR1-12a)', () => {
  const { userRepo } = buildRealTrainingService({ now: wallClock });

  const newUser = async (label: string): Promise<string> =>
    (await userRepo.create(createTestUserData({ username: `audit_${label}_${Date.now()}` }))).id;
  const rowsOf = async (runId: string) =>
    db.select().from(llmCalls).where(eq(llmCalls.runId, runId)).orderBy(asc(llmCalls.callIndex));
  const blob = async (hash: string) => db.select().from(promptBlobs).where(eq(promptBlobs.hash, hash));
  /** A system prompt no other test run produced, so its blob row is this test's own. */
  const uniquePrompt = (label: string): string => `You are the coach (${label} ${randomUUID()}).`;

  it('writes one row per API call with the input delta, the response, tokens and latency', async () => {
    const userId = await newUser('two_calls');
    const runId = randomUUID();
    const agentSessionId = randomUUID();
    const systemPrompt = uniquePrompt('two_calls');
    const userMessage = '<context>NOW: Sunday 11:00</context>\nBench 80 for 8';
    const { events, first, second } = turnEvents('a');

    await importAgentCalls({ runId, userId, agentSessionId, resume: false, systemPrompt, userMessage, events });

    const rows = await rowsOf(runId);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      runId,
      userId,
      callIndex: 1,
      model: 'claude-sonnet-5-5',
      request: { agentSessionId, resume: false, input: [{ type: 'text', text: userMessage }] },
      response: {
        messageId: first.messageId,
        requestId: 'req_a_1',
        text: '',
        toolUses: first.toolUses,
        stopReason: 'tool_use',
        usage: first.usage,
      },
      promptHashes: [sha256(systemPrompt)],
      inputTokens: 2,
      outputTokens: 103,
      cacheReadTokens: 671,
      cacheWriteTokens: 406,
      latencyMs: 2500,
      job: null,
      errorClass: null,
      errorMessage: null,
    });
    expect(rows[1]).toMatchObject({
      callIndex: 2,
      request: {
        agentSessionId,
        resume: false,
        input: [
          {
            type: 'tool_result',
            toolUseId: 'toolu_a',
            toolName: 'mcp__coach__log_sets',
            content: TOOL_REPLY,
            isError: false,
          },
        ],
      },
      response: {
        messageId: second.messageId,
        requestId: 'req_a_2',
        text: REPLY,
        toolUses: [],
        stopReason: 'end_turn',
        usage: second.usage,
      },
      inputTokens: 2,
      outputTokens: 32,
      cacheReadTokens: 1077,
      cacheWriteTokens: 164,
      latencyMs: 2250,
    });
    // The 5 m / 1 h split of the cache writes is kept with the call.
    expect((rows[1]!.response as { usage: CoachUsage }).usage).toMatchObject({
      cacheCreation5mInputTokens: 64,
      cacheCreation1hInputTokens: 100,
    });
    // The system prompt is referenced by hash, never stored in the row.
    for (const row of rows) {
      expect(JSON.stringify(row.request)).not.toContain(systemPrompt);
      expect(JSON.stringify(row.response)).not.toContain(systemPrompt);
    }
    expect(await blob(sha256(systemPrompt))).toEqual([
      expect.objectContaining({ hash: sha256(systemPrompt), content: systemPrompt }),
    ]);
  });

  it('stores a system prompt once however many turns use it, and a new prompt as a new blob', async () => {
    const userId = await newUser('dedup');
    const agentSessionId = randomUUID();
    const systemPrompt = uniquePrompt('dedup');
    const otherPrompt = uniquePrompt('dedup_other');
    const firstRun = randomUUID();
    const secondRun = randomUUID();
    const thirdRun = randomUUID();

    await importAgentCalls({
      runId: firstRun,
      userId,
      agentSessionId,
      resume: false,
      systemPrompt,
      userMessage: 'first',
      events: turnEvents('b1').events,
    });
    await importAgentCalls({
      runId: secondRun,
      userId,
      agentSessionId,
      resume: true,
      systemPrompt,
      userMessage: 'second',
      events: turnEvents('b2').events,
    });
    await importAgentCalls({
      runId: thirdRun,
      userId,
      agentSessionId: randomUUID(),
      resume: false,
      systemPrompt: otherPrompt,
      userMessage: 'third',
      events: turnEvents('b3').events,
    });

    expect(await blob(sha256(systemPrompt))).toHaveLength(1);
    expect(await blob(sha256(otherPrompt))).toEqual([expect.objectContaining({ content: otherPrompt })]);
    const second = await rowsOf(secondRun);
    expect(second.map(r => r.callIndex)).toEqual([1, 2]);
    expect(second[0]!.request).toEqual({
      agentSessionId,
      resume: true,
      input: [{ type: 'text', text: 'second' }],
    });
    expect((await rowsOf(thirdRun))[0]!.promptHashes).toEqual([sha256(otherPrompt)]);
  });

  it('restores the content of a blob whose text was pruned', async () => {
    const userId = await newUser('restore');
    const systemPrompt = uniquePrompt('restore');
    await db.insert(promptBlobs).values({ hash: sha256(systemPrompt), content: null });

    await importAgentCalls({
      runId: randomUUID(),
      userId,
      agentSessionId: randomUUID(),
      resume: false,
      systemPrompt,
      userMessage: 'hi',
      events: turnEvents('c').events,
    });

    expect(await blob(sha256(systemPrompt))).toEqual([expect.objectContaining({ content: systemPrompt })]);
  });

  it('a call whose stream carried no request id is stored with a null request id', async () => {
    const userId = await newUser('no_req_id');
    const runId = randomUUID();
    const { first } = turnEvents('d');

    await importAgentCalls({
      runId,
      userId,
      agentSessionId: randomUUID(),
      resume: false,
      systemPrompt: uniquePrompt('no_req_id'),
      userMessage: 'hi',
      events: [{ ...first, requestId: null }],
    });

    const rows = await rowsOf(runId);
    expect(rows).toHaveLength(1);
    expect((rows[0]!.response as { requestId: string | null }).requestId).toBeNull();
  });

  it('the partial events of a failed turn are imported as far as they go', async () => {
    const userId = await newUser('partial');
    const runId = randomUUID();
    const { events } = turnEvents('e');

    await importAgentCalls({
      runId,
      userId,
      agentSessionId: randomUUID(),
      resume: true,
      systemPrompt: uniquePrompt('partial'),
      userMessage: 'hi',
      events: events.slice(0, 2),
    });

    const rows = await rowsOf(runId);
    expect(rows.map(r => r.callIndex)).toEqual([1]);
    expect(rows[0]!.request).toMatchObject({ resume: true, input: [{ type: 'text', text: 'hi' }] });
  });

  it('marks the calls of a session close job with its kind (INV-LLM-008)', async () => {
    const userId = await newUser('job_kind');
    const runId = randomUUID();
    const agentSessionId = randomUUID();
    const { first } = turnEvents('g');

    await importAgentCalls({
      runId,
      userId,
      agentSessionId,
      resume: false,
      systemPrompt: uniquePrompt('job_kind'),
      userMessage: 'User: I train at home.',
      events: [first],
      job: 'facts',
    });

    const rows = await rowsOf(runId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      job: 'facts',
      request: { agentSessionId, resume: false, input: [{ type: 'text', text: 'User: I train at home.' }] },
      response: { requestId: 'req_g_1' },
    });
  });

  it('a failure after a call: the call row, then one error row carrying the tool results since that call', async () => {
    const userId = await newUser('failure');
    const runId = randomUUID();
    const agentSessionId = randomUUID();
    const { events } = turnEvents('h');

    await importAgentCalls({
      runId,
      userId,
      agentSessionId,
      resume: true,
      systemPrompt: uniquePrompt('failure'),
      userMessage: 'Bench 80 for 8',
      events: events.slice(0, 2),
      failure: {
        model: 'claude-sonnet-5-5',
        errorClass: 'AgentUnavailableError',
        errorMessage: 'Agent runtime: turn failed (overloaded)',
        latencyMs: 4000,
      },
    });

    const rows = await rowsOf(runId);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      callIndex: 1,
      errorClass: null,
      errorMessage: null,
      response: { requestId: 'req_h_1' },
    });
    expect(rows[1]).toMatchObject({
      callIndex: 2,
      model: 'claude-sonnet-5-5',
      request: {
        agentSessionId,
        resume: true,
        input: [expect.objectContaining({ type: 'tool_result', toolUseId: 'toolu_h', content: TOOL_REPLY })],
      },
      response: null,
      errorClass: 'AgentUnavailableError',
      errorMessage: 'Agent runtime: turn failed (overloaded)',
      latencyMs: 4000,
      inputTokens: null,
      outputTokens: null,
    });
  });

  it('a failure before any call is one error row with the user message as input', async () => {
    const userId = await newUser('failure_first');
    const runId = randomUUID();
    const agentSessionId = randomUUID();

    await importAgentCalls({
      runId,
      userId,
      agentSessionId,
      resume: false,
      systemPrompt: uniquePrompt('failure_first'),
      userMessage: 'User: hi',
      events: [],
      job: 'note',
      failure: { model: 'haiku', errorClass: 'Error', errorMessage: 'stream ended without a result', latencyMs: 10 },
    });

    expect(await rowsOf(runId)).toEqual([
      expect.objectContaining({
        callIndex: 1,
        job: 'note',
        model: 'haiku',
        request: { agentSessionId, resume: false, input: [{ type: 'text', text: 'User: hi' }] },
        response: null,
        errorClass: 'Error',
        errorMessage: 'stream ended without a result',
      }),
    ]);
  });

  it('a turn without API calls writes no row', async () => {
    const userId = await newUser('none');
    const runId = randomUUID();

    await importAgentCalls({
      runId,
      userId,
      agentSessionId: randomUUID(),
      resume: false,
      systemPrompt: uniquePrompt('none'),
      userMessage: 'hi',
      events: [],
    });

    expect(await rowsOf(runId)).toEqual([]);
  });
});
