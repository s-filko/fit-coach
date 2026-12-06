/**
 * `npm run cache-report` over seeded rows (claude-runtime-r1 T13c, rewired from the graph-era price table; FI-OPS).
 * DB-backed (`RUN_DB_TESTS=1`).
 *
 * Contract — `@infra/observability/cache-report` exports:
 *   buildCacheReport({ userId, from: Date, to: Date }): Promise<CacheReport>
 *   formatCacheReport(report: CacheReport): string
 *   CacheReport = {
 *     calls,                                   // llm_calls rows of the user in [from, to]
 *     inputTokens, readTokens, writeTokens, outputTokens,
 *       // sums of input_tokens / cache_read_tokens / cache_write_tokens / output_tokens. Anthropic usage:
 *       // input_tokens is the UNCACHED part, reads and writes are counted separately.
 *     promptTokens,                            // input + read + write
 *     hitRate,                                 // readTokens / promptTokens, 0..1 (0 with no prompt tokens)
 *     runs,                                    // conversation_runs rows of the user in [from, to]
 *     costUsd,                                 // sum of conversation_runs.cost_usd over those runs
 *     unpricedRuns,                            // those runs with cost_usd null (failed turns)
 *     models: Array<{ model, calls, inputTokens, outputTokens, readTokens, writeTokens }>,
 *   }
 * No price table, no `LLM_MODEL_PRICES`, no cache-break grouping (the attribution columns are gone, T13b). The
 * printed report names the hit rate and the cost.
 */
import { randomUUID } from 'node:crypto';

import { db } from '@infra/db/drizzle';
import { conversationRuns, llmCalls, users } from '@infra/db/schema';

import { buildCacheReport, formatCacheReport } from '@infra/observability/cache-report';

const FROM = new Date('2026-11-29T10:00:00Z');
const TO = new Date('2026-11-29T12:00:00Z');
const at = (min: number) => new Date(FROM.getTime() + min * 60_000);

let userId: string;
let otherUserId: string;

async function call(
  owner: string,
  createdAt: Date,
  model: string,
  tokens: { input: number; read: number; write: number; output: number },
): Promise<void> {
  await db.insert(llmCalls).values({
    runId: randomUUID(),
    userId: owner,
    callIndex: 1,
    model,
    inputTokens: tokens.input,
    outputTokens: tokens.output,
    cacheReadTokens: tokens.read,
    cacheWriteTokens: tokens.write,
    latencyMs: 100,
    createdAt,
  });
}

async function run(owner: string, createdAt: Date, costUsd: string | null): Promise<void> {
  await db.insert(conversationRuns).values({
    runId: randomUUID(),
    userId: owner,
    mode: 'workout',
    latencyMs: 1000,
    outcome: costUsd === null ? 'core_error' : 'ok',
    costUsd,
    createdAt,
  } as never);
}

describe('cache-report: tokens from llm_calls, cost from conversation_runs.cost_usd (AC-CR1-13c)', () => {
  beforeAll(async () => {
    const [u] = await db.insert(users).values({ firstName: 'Report' }).returning();
    const [o] = await db.insert(users).values({ firstName: 'Other' }).returning();
    userId = u!.id;
    otherUserId = o!.id;

    await call(userId, at(1), 'claude-sonnet-4-5', { input: 10, read: 0, write: 9000, output: 200 });
    await call(userId, at(2), 'claude-sonnet-4-5', { input: 20, read: 9000, write: 300, output: 150 });
    await call(userId, at(3), 'claude-haiku-4-5', { input: 500, read: 0, write: 0, output: 50 });
    await run(userId, at(2), '0.041200');
    await run(userId, at(3), '0.003800');
    await run(userId, at(4), null);
    // Excluded: outside the window, and another user's.
    const before = new Date(FROM.getTime() - 3_600_000);
    await call(userId, before, 'claude-sonnet-4-5', { input: 99, read: 99, write: 99, output: 99 });
    await run(userId, before, '9.000000');
    await call(otherUserId, at(2), 'claude-sonnet-4-5', { input: 88, read: 88, write: 88, output: 88 });
    await run(otherUserId, at(2), '8.000000');
  });

  it('sums the window’s tokens with the uncached input apart from cache reads and writes', async () => {
    const report = await buildCacheReport({ userId, from: FROM, to: TO });
    expect(report.calls).toBe(3);
    expect(report.inputTokens).toBe(530);
    expect(report.readTokens).toBe(9000);
    expect(report.writeTokens).toBe(9300);
    expect(report.outputTokens).toBe(400);
    expect(report.promptTokens).toBe(18_830);
    expect(report.hitRate).toBeCloseTo(9000 / 18_830, 6);
    expect(report.models.map(m => [m.model, m.calls]).sort()).toEqual([
      ['claude-haiku-4-5', 1],
      ['claude-sonnet-4-5', 2],
    ]);
  });

  it('the cost is the sum of the runs’ cost_usd; a run without a cost is counted apart, never priced', async () => {
    const report = await buildCacheReport({ userId, from: FROM, to: TO });
    expect(report.runs).toBe(3);
    expect(report.costUsd).toBeCloseTo(0.045, 8);
    expect(report.unpricedRuns).toBe(1);
  });

  it('the printed report names the hit rate and the cost', async () => {
    const text = formatCacheReport(await buildCacheReport({ userId, from: FROM, to: TO }));
    expect(text).toMatch(/hit rate/i);
    expect(text).toContain('47.8%');
    expect(text).toContain('$0.0450');
  });

  it('an empty window reports zeros, not NaN', async () => {
    const report = await buildCacheReport({ userId, from: new Date('2020-01-01'), to: new Date('2020-01-02') });
    expect(report).toMatchObject({ calls: 0, promptTokens: 0, hitRate: 0, runs: 0, costUsd: 0, unpricedRuns: 0 });
  });
});
