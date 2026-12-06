/**
 * Run metrics of a live harness run (claude-runtime-r1 T10a/T10b evidence): latency per mode, tokens, cache-read
 * share, cost and rate-limit utilisation, from the stored run rows and job calls. Pure.
 */
import type { JobCallView, RunDetail, ScenarioResult } from './types';

/** Nearest-rank percentile; null for no values. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

export interface ModeLatency {
  mode: string;
  runs: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
}

export interface TokenTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** cacheRead / (input + cacheRead + cacheWrite); null when no prompt tokens were reported. */
  cacheReadShare: number | null;
}

export interface RateLimitSummary {
  rateLimitType: string;
  maxUtilization: number | null;
  statuses: string[];
}

export interface JargonHits {
  /** A `JARGON_PATTERNS` entry, as `String(pattern)`. */
  pattern: string;
  /** The replies that hit it. */
  replies: number;
}

export interface RunMetrics {
  runs: number;
  failedRuns: number;
  latencyByMode: ModeLatency[];
  coachTokens: TokenTotals;
  jobTokens: TokenTotals;
  jobCalls: number;
  failedJobCalls: number;
  costUsd: number;
  unpricedRuns: number;
  rateLimits: RateLimitSummary[];
  /** Banned-jargon hits by pattern, most frequent first (advisory, D35); only patterns that were hit. */
  jargonHits: JargonHits[];
}

function totals(
  rows: Array<{ input: number | null; output: number | null; read: number | null; write: number | null }>,
): TokenTotals {
  const sum = (pick: (r: (typeof rows)[number]) => number | null): number =>
    rows.reduce((s, r) => s + (pick(r) ?? 0), 0);
  const input = sum(r => r.input);
  const output = sum(r => r.output);
  const cacheRead = sum(r => r.read);
  const cacheWrite = sum(r => r.write);
  const prompt = input + cacheRead + cacheWrite;
  return { input, output, cacheRead, cacheWrite, cacheReadShare: prompt === 0 ? null : cacheRead / prompt };
}

export function computeMetrics(results: ScenarioResult[]): RunMetrics {
  const runs: RunDetail[] = results.flatMap(r => r.steps.flatMap(s => s.runs));
  const jobs: JobCallView[] = results.flatMap(r => r.jobCalls);

  const modes = [...new Set(runs.map(r => r.mode))].sort();
  const latencyByMode = modes.map(mode => {
    const values = runs.filter(r => r.mode === mode).map(r => r.latencyMs);
    return {
      mode,
      runs: values.length,
      p50Ms: percentile(values, 50),
      p95Ms: percentile(values, 95),
      maxMs: values.length === 0 ? null : Math.max(...values),
    };
  });

  const byType = new Map<string, { max: number | null; statuses: Set<string> }>();
  for (const run of runs) {
    if (run.rateLimit === null) {
      continue;
    }
    const type = run.rateLimit.rateLimitType ?? '(unnamed)';
    const entry = byType.get(type) ?? { max: null, statuses: new Set<string>() };
    if (run.rateLimit.utilization !== undefined) {
      entry.max = entry.max === null ? run.rateLimit.utilization : Math.max(entry.max, run.rateLimit.utilization);
    }
    entry.statuses.add(run.rateLimit.status);
    byType.set(type, entry);
  }

  const jargon = new Map<string, number>();
  for (const pattern of results.flatMap(r => r.steps.flatMap(s => s.checks.flatMap(c => c.jargonHits ?? [])))) {
    jargon.set(pattern, (jargon.get(pattern) ?? 0) + 1);
  }

  return {
    runs: runs.length,
    failedRuns: runs.filter(r => r.outcome !== 'ok').length,
    latencyByMode,
    coachTokens: totals(
      runs.map(r => ({ input: r.tokensIn, output: r.tokensOut, read: r.tokensCached, write: r.tokensCacheWrite })),
    ),
    jobTokens: totals(
      jobs.map(j => ({
        input: j.inputTokens,
        output: j.outputTokens,
        read: j.cacheReadTokens,
        write: j.cacheWriteTokens,
      })),
    ),
    jobCalls: jobs.length,
    failedJobCalls: jobs.filter(j => j.errorClass !== null).length,
    costUsd: runs.reduce((s, r) => s + (r.costUsd ?? 0), 0),
    unpricedRuns: runs.filter(r => r.costUsd === null).length,
    rateLimits: [...byType.entries()].map(([rateLimitType, e]) => ({
      rateLimitType,
      maxUtilization: e.max,
      statuses: [...e.statuses].sort(),
    })),
    jargonHits: [...jargon.entries()]
      .map(([pattern, replies]) => ({ pattern, replies }))
      .sort((a, b) => b.replies - a.replies || a.pattern.localeCompare(b.pattern)),
  };
}
