/**
 * The zero-LLM cache and cost report of one user's window (claude-runtime-r1 T13c). Read-only;
 * `scripts/cache-report.ts` is the CLI around it.
 *
 * Tokens come from `llm_calls`, in Anthropic's usage terms: `input_tokens` is the UNCACHED part of the prompt, cache
 * reads and cache writes are counted apart, so the whole prompt is input + read + write and the hit rate is
 * read / prompt. The cost is the runtime's own figure per turn, `conversation_runs.cost_usd`; a run without one (a
 * failed turn) is counted in `unpricedRuns` and never priced here.
 */
import { and, asc, eq, gte, lte } from 'drizzle-orm';

import { db } from '@infra/db/drizzle';
import { conversationRuns, llmCalls } from '@infra/db/schema';

export interface CacheReportInput {
  userId: string;
  from: Date;
  to: Date;
}

export interface ModelCacheReport {
  model: string;
  calls: number;
  /** Uncached prompt tokens. */
  inputTokens: number;
  outputTokens: number;
  readTokens: number;
  writeTokens: number;
}

export interface CacheReport {
  calls: number;
  /** Uncached prompt tokens. */
  inputTokens: number;
  outputTokens: number;
  readTokens: number;
  writeTokens: number;
  /** input + read + write: every prompt token of the window. */
  promptTokens: number;
  /** readTokens / promptTokens, 0..1 (0 with no prompt tokens). */
  hitRate: number;
  runs: number;
  /** Sum of the window's `conversation_runs.cost_usd`. */
  costUsd: number;
  /** Runs with no cost (failed turns). */
  unpricedRuns: number;
  models: ModelCacheReport[];
}

export async function buildCacheReport(input: CacheReportInput): Promise<CacheReport> {
  const calls = await db
    .select({
      model: llmCalls.model,
      inputTokens: llmCalls.inputTokens,
      outputTokens: llmCalls.outputTokens,
      cacheReadTokens: llmCalls.cacheReadTokens,
      cacheWriteTokens: llmCalls.cacheWriteTokens,
    })
    .from(llmCalls)
    .where(
      and(eq(llmCalls.userId, input.userId), gte(llmCalls.createdAt, input.from), lte(llmCalls.createdAt, input.to)),
    )
    .orderBy(asc(llmCalls.createdAt));
  const runs = await db
    .select({ costUsd: conversationRuns.costUsd })
    .from(conversationRuns)
    .where(
      and(
        eq(conversationRuns.userId, input.userId),
        gte(conversationRuns.createdAt, input.from),
        lte(conversationRuns.createdAt, input.to),
      ),
    );

  const byModel = new Map<string, ModelCacheReport>();
  for (const call of calls) {
    const m = byModel.get(call.model) ?? {
      model: call.model,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      readTokens: 0,
      writeTokens: 0,
    };
    m.calls += 1;
    m.inputTokens += call.inputTokens ?? 0;
    m.outputTokens += call.outputTokens ?? 0;
    m.readTokens += call.cacheReadTokens ?? 0;
    m.writeTokens += call.cacheWriteTokens ?? 0;
    byModel.set(call.model, m);
  }
  const models = [...byModel.values()];
  const sum = (pick: (m: ModelCacheReport) => number): number => models.reduce((n, m) => n + pick(m), 0);
  const inputTokens = sum(m => m.inputTokens);
  const readTokens = sum(m => m.readTokens);
  const writeTokens = sum(m => m.writeTokens);
  const promptTokens = inputTokens + readTokens + writeTokens;
  const costs = runs.flatMap(r => (r.costUsd === null ? [] : [Number(r.costUsd)]));

  return {
    calls: calls.length,
    inputTokens,
    outputTokens: sum(m => m.outputTokens),
    readTokens,
    writeTokens,
    promptTokens,
    hitRate: promptTokens > 0 ? readTokens / promptTokens : 0,
    runs: runs.length,
    costUsd: costs.reduce((n, c) => n + c, 0),
    unpricedRuns: runs.length - costs.length,
    models,
  };
}

const usd = (n: number): string => `$${n.toFixed(4)}`;

export function formatCacheReport(report: CacheReport): string {
  const unpriced = report.unpricedRuns > 0 ? ` (${report.unpricedRuns} without a cost)` : '';
  const lines = [
    `Calls: ${report.calls}`,
    `Hit rate: ${(report.hitRate * 100).toFixed(1)}%  (read ${report.readTokens} of ${report.promptTokens} prompt tokens)`,
    `Tokens: uncached ${report.inputTokens} · read ${report.readTokens} · written ${report.writeTokens} · output ${report.outputTokens}`,
    `Cost: ${usd(report.costUsd)} over ${report.runs} runs${unpriced}`,
  ];
  if (report.models.length > 0) {
    lines.push('', 'By model:');
    for (const m of report.models) {
      lines.push(`  ${m.model.padEnd(36)} ${String(m.calls).padStart(4)} calls`);
    }
  }
  return lines.join('\n');
}
