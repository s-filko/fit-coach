/**
 * INV-LLM-008: every model invocation is stored, independent of LOG_LEVEL. `run_id` carries no FK (like
 * `conversation_turns.run_id`, Task 1) — a call is recorded mid-run, before any `conversation_runs`
 * row necessarily exists — so these tests use bare `randomUUID()` run ids, no seeded user or run row.
 *
 * The Task 3 lesson applies here too: `call_index` and the prompt-blob dedup are both meant to hold
 * ACROSS runs sharing this one table (every run's llm_calls interleave in it, and the training
 * system prompt repeats across many runs, not just within one) — so beyond the single-run cases,
 * one test below interleaves two runs' calls and checks neither's numbering nor dedup leaks into
 * the other's.
 */
import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';

import type { UserFact } from '@domain/user/ports';

import { recordLlmCall, type RecordLlmCallInput, type RecordLlmCallRequest } from '@infra/ai/llm-call-recorder';
import { renderBlock, USER_FACTS_V2 } from '@infra/ai/prompts/blocks';
import { db } from '@infra/db/drizzle';
import { llmCalls, promptBlobs } from '@infra/db/schema';

const SYSTEM_PROMPT = 'You are the training coach. '.repeat(50); // stand-in for the ~3.5k-token prompt

// Same shape as budget.unit.test.ts's FACT fixture — the fields USER_FACTS_V2.render actually reads.
const FACT = (fact: string, overrides: Partial<UserFact> = {}): UserFact => ({
  id: 'f1',
  userId: 'u1',
  category: 'equipment',
  fact,
  factKey: 'likes-squats',
  muscleGroup: null,
  confirmations: 1,
  sourceTurnId: null,
  durability: 'permanent',
  expiresAt: null,
  reviewAfter: null,
  phaseNote: null,
  phaseAt: null,
  onExpiry: null,
  status: 'active',
  archivedAt: null,
  archivedReason: null,
  closedByUserAt: null,
  reviewAskedAt: null,
  supersedesId: null,
  context: null,
  evidence: null,
  createdAt: new Date('2026-09-01T00:00:00Z'),
  updatedAt: new Date('2026-09-01T00:00:00Z'),
  ...overrides,
});

const baseCall = (runId: string, overrides: Partial<RecordLlmCallInput> = {}): RecordLlmCallInput => ({
  runId,
  userId: null,
  model: 'z-ai/glm-5.3',
  request: {
    model: 'z-ai/glm-5.3',
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: 'следующий подход' },
    ],
    temperature: 0.7,
  },
  response: { text: 'Отлично!', finishReason: 'stop', usage: { promptTokens: 900, completionTokens: 12 } },
  startedAt: Date.now(),
  latencyMs: 250,
  ...overrides,
});

const callsOfRun = (runId: string) =>
  db.select().from(llmCalls).where(eq(llmCalls.runId, runId)).orderBy(llmCalls.callIndex);

describe('recordLlmCall (INV-LLM-008)', () => {
  it('two calls in one run get indexes 1 and 2, same run_id', async () => {
    const runId = randomUUID();
    await recordLlmCall(baseCall(runId));
    await recordLlmCall(baseCall(runId, { response: { text: 'Готово.', finishReason: 'stop', usage: null } }));

    const rows = await callsOfRun(runId);
    expect(rows.map(r => r.runId)).toEqual([runId, runId]);
    expect(rows.map(r => r.callIndex)).toEqual([1, 2]);
  });

  it('a failing call still records the request, with the error and no response', async () => {
    const runId = randomUUID();
    await recordLlmCall(
      baseCall(runId, {
        response: null,
        errorClass: 'LlmUnavailableError',
        errorMessage: 'upstream 503',
      }),
    );

    const [row] = await callsOfRun(runId);
    expect(row!.response).toBeNull();
    expect(row!.errorClass).toBe('LlmUnavailableError');
    expect(row!.errorMessage).toBe('upstream 503');
    const request = row!.request as RecordLlmCallRequest;
    expect(request.messages.find(m => m.role === 'user')?.content).toBe('следующий подход');
  });

  it('the system prompt is stored once per distinct content hash and referenced, not duplicated per call', async () => {
    const runId = randomUUID();
    await recordLlmCall(baseCall(runId));
    await recordLlmCall(baseCall(runId));

    const rows = await callsOfRun(runId);
    const hashes = rows.map(r => {
      const request = r.request as RecordLlmCallRequest;
      const system = request.messages.find(m => m.role === 'system')!;
      expect(system.content).toBeUndefined(); // never duplicated into the row
      expect(system.contentHash).toBeTruthy();
      return system.contentHash!;
    });
    expect(hashes[0]).toBe(hashes[1]);

    const blobs = await db.select().from(promptBlobs).where(eq(promptBlobs.hash, hashes[0]!));
    expect(blobs).toHaveLength(1);
    expect(blobs[0]!.content).toBe(SYSTEM_PROMPT);
  });

  it('never stores credentials: a request whose payload leaked a header/key would still show it — asserting the row has none', async () => {
    const runId = randomUUID();
    await recordLlmCall(baseCall(runId));

    const [row] = await callsOfRun(runId);
    const serialized = JSON.stringify(row);
    expect(serialized).not.toMatch(/authorization|api[-_]?key|bearer /i);
  });

  it("INV-LLM-010 lesson applied: two runs' calls interleaved in the same table neither share call_index nor duplicate the shared prompt blob", async () => {
    const runA = randomUUID();
    const runB = randomUUID();

    await recordLlmCall(baseCall(runA)); // A: 1
    await recordLlmCall(baseCall(runB)); // B: 1 — must not become 2 from A's row
    await recordLlmCall(baseCall(runB)); // B: 2
    await recordLlmCall(baseCall(runA)); // A: 2 — must not become 3 from B's rows

    expect((await callsOfRun(runA)).map(r => r.callIndex)).toEqual([1, 2]);
    expect((await callsOfRun(runB)).map(r => r.callIndex)).toEqual([1, 2]);

    const hashOf = (row: (typeof llmCalls.$inferSelect)[][number]) => {
      const request = row.request as RecordLlmCallRequest;
      return request.messages.find(m => m.role === 'system')!.contentHash;
    };
    const allHashes = [...(await callsOfRun(runA)), ...(await callsOfRun(runB))].map(hashOf);
    expect(new Set(allHashes).size).toBe(1); // one shared blob across both runs

    const blobs = await db.select().from(promptBlobs).where(eq(promptBlobs.hash, allHashes[0]!));
    expect(blobs).toHaveLength(1);
  });
});

describe('recordLlmCall — usage columns (AC-CA-1)', () => {
  it('stores cache_read_tokens/reasoning_tokens/input_tokens/output_tokens/user_id off the response usage', async () => {
    const runId = randomUUID();
    const userId = randomUUID();
    await recordLlmCall(
      baseCall(runId, {
        userId,
        response: {
          text: 'ok',
          finishReason: 'stop',
          usage: { promptTokens: 5765, completionTokens: 30, cacheReadTokens: 5760, reasoningTokens: 30 },
        },
      }),
    );

    const [row] = await callsOfRun(runId);
    expect(row!.userId).toBe(userId);
    expect(row!.inputTokens).toBe(5765);
    expect(row!.outputTokens).toBe(30);
    expect(row!.cacheReadTokens).toBe(5760);
    expect(row!.reasoningTokens).toBe(30);
  });

  it('a response without cache/reasoning details stores null, not 0', async () => {
    const runId = randomUUID();
    await recordLlmCall(
      baseCall(runId, {
        response: { text: 'ok', finishReason: 'stop', usage: { promptTokens: 100, completionTokens: 10 } },
      }),
    );

    const [row] = await callsOfRun(runId);
    expect(row!.inputTokens).toBe(100);
    expect(row!.outputTokens).toBe(10);
    expect(row!.cacheReadTokens).toBeNull();
    expect(row!.reasoningTokens).toBeNull();
  });

  it('a failed call (no response) stores null usage columns, never 0', async () => {
    const runId = randomUUID();
    await recordLlmCall(baseCall(runId, { response: null, errorClass: 'Error', errorMessage: 'boom' }));

    const [row] = await callsOfRun(runId);
    expect(row!.inputTokens).toBeNull();
    expect(row!.outputTokens).toBeNull();
    expect(row!.cacheReadTokens).toBeNull();
    expect(row!.reasoningTokens).toBeNull();
  });
});

describe('recordLlmCall — cache attribution (AC-CA-3, D3-D6)', () => {
  afterEach(() => {
    delete process.env['LLM_CACHE_TTL_SECONDS'];
    delete process.env['LLM_CACHE_MIN_PREFIX_TOKENS'];
  });

  const rowFor = async (runId: string) => (await callsOfRun(runId))[0]!;

  it('no previous call for this user+model → cold', async () => {
    const userId = randomUUID();
    const runId = randomUUID();
    await recordLlmCall(baseCall(runId, { userId }));

    const row = await rowFor(runId);
    expect(row.cacheExpected).toBe('cold');
    expect(row.cacheDivergedAt).toBeNull();
    expect(row.cacheGapMs).toBeNull();
  });

  it('the previous call is a prefix of this one (only new messages appended) → warm', async () => {
    const userId = randomUUID();
    const run1 = randomUUID();
    const run2 = randomUUID();
    await recordLlmCall(baseCall(run1, { userId }));
    await recordLlmCall(
      baseCall(run2, {
        userId,
        request: {
          model: 'z-ai/glm-5.3',
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: 'следующий подход' },
            { role: 'assistant', content: 'Отлично!' },
            { role: 'user', content: 'ещё один' },
          ],
          temperature: 0.7,
        },
      }),
    );

    const row = await rowFor(run2);
    expect(row.cacheExpected).toBe('warm');
    expect(row.cacheDivergedAt).toBeNull();
    expect(row.cacheSharedPrefixTokens).toBeGreaterThan(0);
  });

  it('a realistic tools + tool_calls turn stays warm after the previous call round-tripped through jsonb', async () => {
    const userId = randomUUID();
    const run1 = randomUUID();
    const run2 = randomUUID();
    // The shape bindTools would send: deep, multi-key objects (properties/required/$schema...)
    // whose key order jsonb re-sorts on the way in — the second call compares against that
    // reordered stored form while itself still being in insertion order.
    const tools = [
      {
        type: 'function',
        function: {
          name: 'log_set',
          description: 'Log a set',
          parameters: {
            type: 'object',
            properties: { weight: { type: 'number' }, reps: { type: 'integer' } },
            required: ['weight', 'reps'],
            additionalProperties: false,
            $schema: 'http://json-schema.org/draft-07/schema#',
          },
        },
      },
    ];
    const messages = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: 'запиши: 60 кг на 10 повторов' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ name: 'log_set', args: { weight: 60, reps: 10 }, id: 'call_1', type: 'tool_call' }],
      },
      { role: 'tool', content: 'Записано.', tool_call_id: 'call_1' },
    ];
    const requestOf = (msgs: RecordLlmCallRequest['messages']): RecordLlmCallRequest => ({
      model: 'z-ai/glm-5.3',
      messages: msgs,
      tools,
      temperature: 0.7,
    });

    await recordLlmCall(baseCall(run1, { userId, request: requestOf(messages) }));
    // The second call = the first one's messages plus one new human message.
    await recordLlmCall(
      baseCall(run2, { userId, request: requestOf([...messages, { role: 'user', content: 'спасибо' }]) }),
    );

    const row = await rowFor(run2);
    expect(row.cacheExpected).toBe('warm');
    expect(row.cacheDivergedAt).toBeNull();
  });

  it('a changed system prompt (the resolved prompt_blobs content differs) → prefix_changed:system:prompt', async () => {
    const userId = randomUUID();
    const run1 = randomUUID();
    const run2 = randomUUID();
    await recordLlmCall(baseCall(run1, { userId }));
    await recordLlmCall(
      baseCall(run2, {
        userId,
        request: {
          model: 'z-ai/glm-5.3',
          messages: [
            { role: 'system', content: `${SYSTEM_PROMPT}NOW: later.` },
            { role: 'user', content: 'следующий подход' },
          ],
          temperature: 0.7,
        },
      }),
    );

    const row = await rowFor(run2);
    expect(row.cacheExpected).toBe('prefix_changed:system:prompt');
    expect(row.cacheDivergedAt).toMatch(/^system:prompt#0@\d+$/);
  });

  it('a changed NOW line embedded mid-prompt (surrounding text unchanged) → prefix_changed:system:prompt, offset at the NOW line', async () => {
    const userId = randomUUID();
    const run1 = randomUUID();
    const run2 = randomUUID();
    const promptWith = (now: string) => `${SYSTEM_PROMPT}NOW: ${now}\nAlways answer in the user's language.`;
    await recordLlmCall(
      baseCall(run1, {
        userId,
        request: {
          model: 'z-ai/glm-5.3',
          messages: [
            { role: 'system', content: promptWith('2026-09-26T11:59:00.000Z') },
            { role: 'user', content: 'следующий подход' },
          ],
          temperature: 0.7,
        },
      }),
    );
    await recordLlmCall(
      baseCall(run2, {
        userId,
        request: {
          model: 'z-ai/glm-5.3',
          messages: [
            { role: 'system', content: promptWith('2026-09-26T12:00:00.000Z') },
            { role: 'user', content: 'следующий подход' },
          ],
          temperature: 0.7,
        },
      }),
    );

    const row = await rowFor(run2);
    expect(row.cacheExpected).toBe('prefix_changed:system:prompt');
    expect(row.cacheDivergedAt).toMatch(/^system:prompt#0@\d+$/);
    const offset = Number(row.cacheDivergedAt!.split('@')[1]);
    // The offset must land inside the NOW timestamp, not at the very end of the prompt (the
    // unchanged "Always answer..." sentence still follows it in both versions).
    expect(offset).toBeGreaterThan(SYSTEM_PROMPT.length);
    expect(offset).toBeLessThan(
      promptWith('2026-09-26T11:59:00.000Z').length - "Always answer in the user's language.".length,
    );
  });

  it('a changed NOW message after history (now-line-last, AC-NL-3) → prefix_changed:system:now', async () => {
    const userId = randomUUID();
    const run1 = randomUUID();
    const run2 = randomUUID();
    const messagesWith = (nowLine: string) => [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: 'привет' },
      { role: 'assistant', content: 'Здравствуй!' },
      { role: 'system', content: nowLine },
      { role: 'user', content: 'следующий подход' },
    ];
    await recordLlmCall(
      baseCall(run1, {
        userId,
        request: {
          model: 'z-ai/glm-5.3',
          messages: messagesWith("NOW (user's local time): Friday 2026-09-25 14:20 (Asia/Manila)"),
          temperature: 0.7,
        },
      }),
    );
    await recordLlmCall(
      baseCall(run2, {
        userId,
        request: {
          model: 'z-ai/glm-5.3',
          messages: messagesWith("NOW (user's local time): Friday 2026-09-25 14:21 (Asia/Manila)"),
          temperature: 0.7,
        },
      }),
    );

    const row = await rowFor(run2);
    expect(row.cacheExpected).toBe('prefix_changed:system:now');
    expect(row.cacheDivergedAt).toMatch(/^system:now#3@\d+$/);
  });

  it('a changed ## User Facts block → prefix_changed:system:facts', async () => {
    const userId = randomUUID();
    const run1 = randomUUID();
    const run2 = randomUUID();
    const factsBlock = (fact: string) => renderBlock(USER_FACTS_V2, { facts: [FACT(fact)] });
    await recordLlmCall(
      baseCall(run1, {
        userId,
        request: {
          model: 'z-ai/glm-5.3',
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'system', content: factsBlock('likes squats') },
            { role: 'user', content: 'следующий подход' },
          ],
          temperature: 0.7,
        },
      }),
    );
    await recordLlmCall(
      baseCall(run2, {
        userId,
        request: {
          model: 'z-ai/glm-5.3',
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'system', content: factsBlock('likes deadlifts') },
            { role: 'user', content: 'следующий подход' },
          ],
          temperature: 0.7,
        },
      }),
    );

    const row = await rowFor(run2);
    expect(row.cacheExpected).toBe('prefix_changed:system:facts');
    expect(row.cacheDivergedAt).toMatch(/^system:facts#1@\d+$/);
  });

  it('changed tools → prefix_changed:tools', async () => {
    const userId = randomUUID();
    const run1 = randomUUID();
    const run2 = randomUUID();
    await recordLlmCall(
      baseCall(run1, { userId, request: { ...baseCall(run1).request, tools: [{ name: 'log_set' }] } }),
    );
    await recordLlmCall(
      baseCall(run2, { userId, request: { ...baseCall(run2).request, tools: [{ name: 'update_last_set' }] } }),
    );

    const row = await rowFor(run2);
    expect(row.cacheExpected).toBe('prefix_changed:tools');
  });

  it('the previous request already pruned (BR-LLM-011) → unknown', async () => {
    const userId = randomUUID();
    const runOld = randomUUID();
    const runNew = randomUUID();
    await recordLlmCall(baseCall(runOld, { userId }));
    await db.update(llmCalls).set({ request: null }).where(eq(llmCalls.runId, runOld));

    await recordLlmCall(baseCall(runNew, { userId }));

    const row = await rowFor(runNew);
    expect(row.cacheExpected).toBe('unknown');
    expect(row.cacheGapMs).not.toBeNull();
  });

  it('LLM_CACHE_TTL_SECONDS configured and exceeded → ttl_expired, even on an otherwise-warm request', async () => {
    process.env['LLM_CACHE_TTL_SECONDS'] = '1';
    const userId = randomUUID();
    const runOld = randomUUID();
    const runNew = randomUUID();
    await recordLlmCall(baseCall(runOld, { userId }));
    await new Promise(resolve => setTimeout(resolve, 1100));
    await recordLlmCall(baseCall(runNew, { userId }));

    const row = await rowFor(runNew);
    expect(row.cacheExpected).toBe('ttl_expired');
  }, 10_000);

  it('LLM_CACHE_MIN_PREFIX_TOKENS configured and the shared estimate below it → too_short', async () => {
    process.env['LLM_CACHE_MIN_PREFIX_TOKENS'] = '1000000';
    const userId = randomUUID();
    const runOld = randomUUID();
    const runNew = randomUUID();
    await recordLlmCall(baseCall(runOld, { userId }));
    await recordLlmCall(baseCall(runNew, { userId }));

    const row = await rowFor(runNew);
    expect(row.cacheExpected).toBe('too_short');
  });

  it('unset TTL/minimum never produce ttl_expired/too_short — an identical request is warm', async () => {
    const userId = randomUUID();
    const runOld = randomUUID();
    const runNew = randomUUID();
    await recordLlmCall(baseCall(runOld, { userId }));
    await recordLlmCall(baseCall(runNew, { userId }));

    const row = await rowFor(runNew);
    expect(row.cacheExpected).toBe('warm');
  });

  it('no userId on the call → no cache attribution attempted, columns stay null (never fails the call)', async () => {
    const runId = randomUUID();
    await recordLlmCall(baseCall(runId, { userId: null }));

    const row = await rowFor(runId);
    expect(row.cacheExpected).toBeNull();
    expect(row.cacheDivergedAt).toBeNull();
    expect(row.cacheSharedPrefixTokens).toBeNull();
    expect(row.cacheGapMs).toBeNull();
  });
});
