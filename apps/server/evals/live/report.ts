/**
 * The report of a live harness run (claude-runtime-r1 T10a): `report.json` (everything, the judge's input),
 * `report.md` (pass/fail per assertion, metrics, inventory coverage) and one transcript per scenario under
 * `transcripts/`. Formatting is pure; `writeReport` is the only I/O.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { isFailure } from './checks';
import { computeMetrics, type RunMetrics } from './metrics';
import type { ScenarioResult, StepRecord, ToolCallView } from './types';

export interface ReportMeta {
  startedAt: string;
  finishedAt: string;
  /** `evals` or `smoke`. */
  run: string;
  database: string;
  model: string;
  jobModel: string;
  effort: string;
  maxTurns: number;
}

export interface LiveReport {
  meta: ReportMeta;
  /** `failedChecks` fail scenarios; `advisoryMisses` are coaching-quality checks that missed (D34, never failing). */
  summary: { scenarios: number; passedScenarios: number; checks: number; failedChecks: number; advisoryMisses: number };
  metrics: RunMetrics;
  /** Inventory row → the scenarios that exercise it and whether each passed. */
  inventory: Array<{ row: string; scenarios: Array<{ id: string; passed: boolean }> }>;
  results: ScenarioResult[];
}

export function buildReport(meta: ReportMeta, results: ScenarioResult[]): LiveReport {
  const checks = results.flatMap(r => r.steps.flatMap(s => s.checks));
  const rows = new Map<string, Array<{ id: string; passed: boolean }>>();
  for (const r of results) {
    for (const row of r.inventory) {
      rows.set(row, [...(rows.get(row) ?? []), { id: r.id, passed: r.passed }]);
    }
  }
  return {
    meta,
    summary: {
      scenarios: results.length,
      passedScenarios: results.filter(r => r.passed).length,
      checks: checks.length,
      failedChecks: checks.filter(isFailure).length,
      advisoryMisses: checks.filter(c => c.advisory === true && !c.passed).length,
    },
    metrics: computeMetrics(results),
    inventory: [...rows.entries()]
      .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
      .map(([row, scenarios]) => ({ row, scenarios })),
    results,
  };
}

const ms = (v: number | null): string => (v === null ? '—' : `${(v / 1000).toFixed(1)} s`);
const pct = (v: number | null): string => (v === null ? '—' : `${(v * 100).toFixed(1)} %`);

/** One tool call as text: name, JSON arguments, the reply indented below (the transcript and the judge's evidence). */
export function formatToolCall(call: ToolCallView): string {
  const head = `${call.name}${call.isError ? ' (error)' : ''} ${JSON.stringify(call.args ?? {})}`;
  return call.result === null ? head : `${head}\n  → ${call.result.replace(/\n/g, '\n    ')}`;
}

function indent(label: string, text: string): string {
  const [first, ...rest] = text.split('\n');
  const pad = ' '.repeat(label.length);
  return [`${label}${first}`, ...rest.map(l => `${pad}${l}`)].join('\n');
}

function stepHeader(step: StepRecord): string {
  switch (step.kind) {
    case 'say':
      return `#${step.index} user: ${step.text ?? ''}`;
    case 'parallel':
      return `#${step.index} parallel: ${step.text ?? ''}`;
    default:
      return `#${step.index} (${step.kind}${step.text !== undefined ? `: ${step.text}` : ''})`;
  }
}

/** One scenario as readable text: per step the user text, the reply, the tool calls, then the checks ✓/✗. */
export function formatTranscript(result: ScenarioResult): string {
  const lines = [
    `## ${result.id} — ${result.title}`,
    `source: ${result.source}; inventory: ${result.inventory.join(', ')}`,
    '',
  ];
  for (const step of result.steps) {
    lines.push(stepHeader(step));
    if (step.skipped !== undefined) {
      lines.push(`(skipped — ${step.skipped})`, '');
      continue;
    }
    if (step.status !== undefined) {
      lines.push(`status: ${step.status}${step.httpLatencyMs !== undefined ? ` (${ms(step.httpLatencyMs)})` : ''}`);
    }
    if (step.reply !== undefined) {
      lines.push(indent('coach: ', step.reply === '' ? '(empty)' : step.reply));
    }
    for (const run of step.runs) {
      lines.push(
        `run: ${run.runId} mode=${run.mode} outcome=${run.outcome} turns=${run.numTurns ?? '—'} ` +
          `cost=${run.costUsd === null ? '—' : `$${run.costUsd.toFixed(4)}`} latency=${ms(run.latencyMs)}`,
      );
      for (const call of run.toolCalls) {
        lines.push(indent('  tool ', formatToolCall(call)));
      }
    }
    for (const check of step.checks) {
      lines.push(
        `  ${check.passed ? '✓' : '✗'}${check.advisory === true ? ' (advisory)' : ''} ${check.name}${check.passed || check.detail === undefined ? '' : ` — ${check.detail}`}`,
      );
    }
    lines.push('');
  }
  if (result.error !== undefined) {
    lines.push(`ABORTED: ${result.error}`, '');
  }
  lines.push(result.passed ? 'PASSED' : 'FAILED');
  return lines.join('\n');
}

export function formatReportMarkdown(report: LiveReport): string {
  const { meta, summary, metrics } = report;
  const lines = [
    `# Live harness run (${meta.run}) — ${meta.startedAt}`,
    '',
    `Database \`${meta.database}\`; model \`${meta.model}\` (effort ${meta.effort}, max turns ${meta.maxTurns}); job model \`${meta.jobModel}\`.`,
    `Scenarios passed: ${summary.passedScenarios} of ${summary.scenarios}; checks failed: ${summary.failedChecks} of ${summary.checks}; advisory misses (coaching quality, not failing): ${summary.advisoryMisses}.`,
    '',
    '## Scenarios',
    '',
    '| scenario | source | result | failed checks | advisory misses |',
    '|---|---|---|---|---|',
    ...report.results.map(r => {
      const failed = r.steps.flatMap(s => s.checks.filter(isFailure).map(c => `#${s.index} ${c.name}`));
      const advisory = r.steps.flatMap(s =>
        s.checks.filter(c => c.advisory === true && !c.passed).map(c => `#${s.index} ${c.name}`),
      );
      const cell = r.error !== undefined ? `aborted: ${r.error}` : failed.join('<br>') || '—';
      const esc = (v: string): string => v.replace(/\|/g, '\\|');
      return `| ${r.id} | ${r.source} | ${r.passed ? 'pass' : 'FAIL'} | ${esc(cell)} | ${esc(advisory.join('<br>') || '—')} |`;
    }),
    '',
    '## Metrics',
    '',
    `Runs: ${metrics.runs} (${metrics.failedRuns} not ok). Cost: $${metrics.costUsd.toFixed(4)}` +
      (metrics.unpricedRuns > 0 ? ` (${metrics.unpricedRuns} run(s) without a cost)` : '') +
      '.',
    '',
    '| mode | runs | p50 | p95 | max |',
    '|---|---|---|---|---|',
    ...metrics.latencyByMode.map(m => `| ${m.mode} | ${m.runs} | ${ms(m.p50Ms)} | ${ms(m.p95Ms)} | ${ms(m.maxMs)} |`),
    '',
    '| tokens | input | output | cache read | cache write | cache-read share |',
    '|---|---|---|---|---|---|',
    `| coach turns | ${metrics.coachTokens.input} | ${metrics.coachTokens.output} | ${metrics.coachTokens.cacheRead} | ${metrics.coachTokens.cacheWrite} | ${pct(metrics.coachTokens.cacheReadShare)} |`,
    `| jobs (${metrics.jobCalls} calls, ${metrics.failedJobCalls} failed) | ${metrics.jobTokens.input} | ${metrics.jobTokens.output} | ${metrics.jobTokens.cacheRead} | ${metrics.jobTokens.cacheWrite} | ${pct(metrics.jobTokens.cacheReadShare)} |`,
    '',
    '| rate limit | max utilisation | statuses |',
    '|---|---|---|',
    ...(metrics.rateLimits.length > 0
      ? metrics.rateLimits.map(r => `| ${r.rateLimitType} | ${pct(r.maxUtilization)} | ${r.statuses.join(', ')} |`)
      : ['| (none reported) | — | — |']),
    '',
    `Banned jargon and Markdown (advisory, D35): ${metrics.jargonHits.reduce((n, j) => n + j.replies, 0)} hit(s).`,
    '',
    '| jargon pattern | replies |',
    '|---|---|',
    ...(metrics.jargonHits.length > 0
      ? metrics.jargonHits.map(j => `| \`${j.pattern.replace(/\|/g, '\\|')}\` | ${j.replies} |`)
      : ['| (no hits) | 0 |']),
    '',
    '## Inventory coverage',
    '',
    '| row | scenarios |',
    '|---|---|',
    ...report.inventory.map(
      i => `| ${i.row} | ${i.scenarios.map(s => `${s.id} ${s.passed ? '✓' : '✗'}`).join(', ')} |`,
    ),
    '',
  ];
  return lines.join('\n');
}

/** Writes `report.json`, `report.md` and `transcripts/<scenario>.md` into `dir`. */
export function writeReport(dir: string, report: LiveReport): void {
  mkdirSync(join(dir, 'transcripts'), { recursive: true });
  writeFileSync(join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(dir, 'report.md'), formatReportMarkdown(report));
  for (const result of report.results) {
    writeFileSync(join(dir, 'transcripts', `${result.id}.md`), `${formatTranscript(result)}\n`);
  }
}
