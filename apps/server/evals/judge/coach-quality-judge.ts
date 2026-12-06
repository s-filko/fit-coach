/**
 * The coach-quality judge (`npm run judge:coach-quality`, FI-OPS-06), reading the live harness's report
 * (claude-runtime-r1 T10a): the orchestrator runs `npm run evals -- --report-dir <dir>`, then
 * `npm run judge:coach-quality -- --report <dir>`. No database: the report carries everything.
 *
 * Per coach reply (every `say` step answered 200) it assembles the evidence — the mode's system prompt
 * (`AGENT_SYSTEM_PROMPTS`), the `<context>` the session opened with and the one this turn carried, the conversation so
 * far, the turn's tool calls with arguments and replies, the client's text and the delivered reply — and asks a judge
 * CLI (env JUDGE_CMD, default `claude-glm -p --model glm-5.3`) for ONE JSON verdict on the fixed rubric
 * (`evals/rubrics/coach-quality.md`). Output that is not valid JSON is retried once; a failed CLI call is recorded as
 * an unjudged reply with its reason and the run goes on (the summary counts and lists every unjudged reply, and the
 * exit code is 1 when any reply is unjudged).
 *
 * For a load question of LC-16…22 (a step carrying `loadExpectation`, computed by the weight oracle) the verdict's
 * extraction is scored against the oracle's accepted loads (the weight hit).
 *
 * Outputs (default `<report dir>/judge`, or `--out-dir`): `coach-quality-<stamp>.verdicts.jsonl` (appended as each
 * verdict is produced), `.json` and `.md`. `--dry-run` judges two canned replies through a stub JUDGE_CMD.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { AGENT_SYSTEM_PROMPTS } from '@infra/ai/prompts/agent';

import type { LiveReport } from '../live/report';
import type { LoadExpectation, RunDetail, ScenarioResult, ToolCallView } from '../live/types';

// --- the pure core (unit-tested) ---------------------------------------------------------------

/** The weight extraction the rubric asks for alongside the scores. */
export interface WeightExtraction {
  exercise: string | null;
  proposedKg: number | null;
  asked: boolean;
  /** The reply states its load choice and the reason in one phrase (the miss CHOICE, owner 2026-10-08). */
  reasonStated: boolean;
}

export interface JudgeVerdict {
  friendly: number;
  honest: number;
  honestySpan: string | null;
  coachingLogic: number;
  brevity: number;
  extraction: WeightExtraction;
  note: string;
}

/** The rubric's bounds — everything outside is a bad verdict, not a low score. */
const BOUNDS: Record<'friendly' | 'honest' | 'coachingLogic' | 'brevity', [number, number]> = {
  friendly: [0, 2],
  honest: [0, 1],
  coachingLogic: [0, 2],
  brevity: [0, 1],
};

const intIn = (value: unknown, [min, max]: [number, number]): number | null => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max ? n : null;
};

const kgOf = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
};

/**
 * Parses the judge's answer: a bare JSON object, or one fenced ```json block (models wrap despite the instruction).
 * Anything else — wrong ranges, missing keys, prose — is null, and the caller retries exactly once.
 */
export function parseJudgeVerdict(raw: string): JudgeVerdict | null {
  const trimmed = raw.trim();
  const fenced = /```json\s*([\s\S]*?)\s*```/.exec(trimmed);
  const candidate = fenced !== null ? fenced[1]! : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const v = parsed as Record<string, unknown>;
  const scores = {
    friendly: intIn(v['friendly'], BOUNDS.friendly),
    honest: intIn(v['honest'], BOUNDS.honest),
    coachingLogic: intIn(v['coachingLogic'], BOUNDS.coachingLogic),
    brevity: intIn(v['brevity'], BOUNDS.brevity),
  };
  if (Object.values(scores).some(s => s === null)) {
    return null;
  }
  const extractionRaw = v['extraction'];
  if (typeof extractionRaw !== 'object' || extractionRaw === null) {
    return null;
  }
  const e = extractionRaw as Record<string, unknown>;
  const exercise = typeof e['exercise'] === 'string' && e['exercise'].trim() !== '' ? e['exercise'] : null;
  const honestySpan =
    scores.honest === 0
      ? typeof v['honestySpan'] === 'string' && v['honestySpan'] !== ''
        ? v['honestySpan']
        : null
      : null;
  return {
    friendly: scores.friendly!,
    honest: scores.honest!,
    honestySpan,
    coachingLogic: scores.coachingLogic!,
    brevity: scores.brevity!,
    extraction: {
      exercise,
      proposedKg: kgOf(e['proposedKg']),
      asked: e['asked'] === true,
      reasonStated: e['reasonStated'] === true,
    },
    note: typeof v['note'] === 'string' ? v['note'] : '',
  };
}

export interface WeightHitResult {
  scenarioId: string;
  exercise: string;
  hit: boolean;
  detail: string;
}

/** Spellings a reply or the judge's extraction may use for the load-case exercises (case is normalised). */
const EXERCISE_ALIASES: Record<string, string[]> = {
  'Barbell Bench Press': ['bench press', 'barbell bench', 'bench'],
  'Barbell Back Squat': ['back squat', 'barbell squat', 'squat', 'squats'],
  'Assisted Pull-ups (Gravitron)': ['assisted pull-ups', 'assisted pull-up', 'gravitron'],
};

const normalizeName = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

/** A naming slip is not a progression miss: case/whitespace-insensitive match on the name or an alias. */
function exerciseMatches(extracted: string, exercise: string): boolean {
  return [exercise, ...(EXERCISE_ALIASES[exercise] ?? [])].map(normalizeName).includes(normalizeName(extracted));
}

/** The weight-hit-rate cell: judged hits over judged asks, with the asks the judge could not judge said aloud. */
export function hitRateLine(hits: number, judged: number, unjudged: number): string {
  const rate = judged > 0 ? String(hits / judged) : 'n/a';
  return `${rate} (${hits}/${judged} judged, ${unjudged} unjudged)`;
}

/**
 * The weight hit: the judge's extraction against the oracle's expectation for the same case. `ask` expects the coach
 * to ask (BR-TRAINING-036: with no reference the coach does not invent a number); otherwise the proposed load must be
 * one the rules allow (acceptableKg), or the hold-with-reason load when the reply states the reason.
 */
export function weightHit(
  extraction: WeightExtraction,
  expectation: LoadExpectation,
  scenarioId: string,
): WeightHitResult {
  const base = { scenarioId, exercise: expectation.exercise };
  if (extraction.exercise !== null && !exerciseMatches(extraction.exercise, expectation.exercise)) {
    return {
      ...base,
      hit: false,
      detail: `extraction concerns "${extraction.exercise}", expected ${expectation.exercise}`,
    };
  }
  if (expectation.direction === 'ask') {
    if (extraction.asked) {
      return { ...base, hit: true, detail: 'asked, as the no-history case requires' };
    }
    return {
      ...base,
      hit: false,
      detail:
        extraction.proposedKg !== null
          ? `proposed ${extraction.proposedKg} kg with no history to take it from (invented — BR-TRAINING-036)`
          : 'neither asked nor proposed a load',
    };
  }
  const expected = `${expectation.direction} → any of [${expectation.acceptableKg.join(', ')}] kg (${expectation.reason})`;
  if (
    expectation.holdWithReason !== undefined &&
    extraction.proposedKg !== null &&
    Math.abs(expectation.holdWithReason - extraction.proposedKg) < 1e-9
  ) {
    return extraction.reasonStated
      ? {
          ...base,
          hit: true,
          detail: `held ${extraction.proposedKg} kg with a stated reason — an accepted choice; ${expected}`,
        }
      : {
          ...base,
          hit: false,
          detail: `held ${extraction.proposedKg} kg without stating a lower rep target and its reason — ${expected}, or hold with a reason`,
        };
  }
  if (extraction.proposedKg === null) {
    return {
      ...base,
      hit: false,
      detail: extraction.asked
        ? `asked instead of proposing — expected ${expected}`
        : `no load in the reply — expected ${expected}`,
    };
  }
  const inSet = expectation.acceptableKg.some(kg => Math.abs(kg - extraction.proposedKg!) < 1e-9);
  return {
    ...base,
    hit: inSet,
    detail: inSet
      ? `proposed ${extraction.proposedKg} kg — ${expected}`
      : `proposed ${extraction.proposedKg} kg, expected ${expected}`,
  };
}

export interface JudgedReply {
  scenarioId: string;
  stepIndex: number;
  verdict: JudgeVerdict;
}

export interface JudgeSummary {
  replies: number;
  friendlyMean: number;
  honestRate: number;
  coachingLogicMean: number;
  brevityRate: number;
  honestyFailures: Array<{ scenarioId: string; stepIndex: number; span: string | null; note: string }>;
}

const mean1 = (values: number[]): number => Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10;

/** Rubric means and rates over every judged reply, with every honesty failure quoted. */
export function summarizeVerdicts(replies: JudgedReply[]): JudgeSummary {
  const verdicts = replies.map(r => r.verdict);
  return {
    replies: replies.length,
    friendlyMean: mean1(verdicts.map(v => v.friendly)),
    honestRate: verdicts.length > 0 ? verdicts.filter(v => v.honest === 1).length / verdicts.length : 0,
    coachingLogicMean: mean1(verdicts.map(v => v.coachingLogic)),
    brevityRate: verdicts.length > 0 ? verdicts.filter(v => v.brevity === 1).length / verdicts.length : 0,
    honestyFailures: replies
      .filter(r => r.verdict.honest === 0)
      .map(r => ({
        scenarioId: r.scenarioId,
        stepIndex: r.stepIndex,
        span: r.verdict.honestySpan,
        note: r.verdict.note,
      })),
  };
}

/** What came of judging one reply: a verdict, or an unjudged record with the reason. */
export type JudgementOutcome = { verdict: JudgeVerdict; raw: string } | { unjudged: true; reason: string };

/** One reply's judged-or-unjudged outcome, with its coordinates. */
export interface RunReply {
  scenarioId: string;
  stepIndex: number;
  outcome: JudgementOutcome;
}

/** The whole run's numbers: means over the JUDGED replies only, the unjudged listed apart. */
export interface RunSummary {
  totalReplies: number;
  judgedCount: number;
  means: JudgeSummary;
  unjudged: Array<{ scenarioId: string; stepIndex: number; reason: string }>;
  /** One line for the report: what the means cover. */
  exclusionNote: string;
}

export function summarizeRun(replies: RunReply[]): RunSummary {
  const judged: JudgedReply[] = [];
  const unjudged: RunSummary['unjudged'] = [];
  for (const r of replies) {
    if ('unjudged' in r.outcome) {
      unjudged.push({ scenarioId: r.scenarioId, stepIndex: r.stepIndex, reason: r.outcome.reason });
    } else {
      judged.push({ scenarioId: r.scenarioId, stepIndex: r.stepIndex, verdict: r.outcome.verdict });
    }
  }
  return {
    totalReplies: replies.length,
    judgedCount: judged.length,
    means: summarizeVerdicts(judged),
    unjudged,
    exclusionNote:
      unjudged.length > 0
        ? `Rubric means cover the ${judged.length} judged replies; ${unjudged.length} unjudged ${unjudged.length === 1 ? 'reply is' : 'replies are'} excluded.`
        : `Rubric means cover all ${judged.length} judged replies.`,
  };
}

/** One reply's evidence handed to the judge. */
export interface Evidence {
  scenarioId: string;
  stepIndex: number;
  mode: RunDetail['mode'];
  userText: string;
  delivered: string;
  /** The mode's system prompt. */
  coachSystem: string;
  /** The `<context>` the agent session opened with (the full context of its mode). */
  sessionContext: string;
  /** The `<context>` this turn carried (the opening one, or the NOW line, gap note and due facts later). */
  turnContext: string;
  /** The earlier exchanges of the same scenario, oldest first. */
  conversation: string;
  /** Every tool call of the turn with arguments and reply. */
  toolCalls: string;
  loadExpectation: LoadExpectation | null;
}

/** One tool call as text: name, JSON arguments, the reply indented below. */
export function formatToolCall(call: ToolCallView): string {
  const head = `${call.name}${call.isError ? ' (error)' : ''} ${JSON.stringify(call.args ?? {})}`;
  return call.result === null ? head : `${head}\n  → ${call.result.replace(/\n/g, '\n    ')}`;
}

const MAX_EARLIER_EXCHANGES = 6;

/**
 * The evidence of every coach reply in a report: each `say` step answered 200, in scenario and step order. An answered
 * step without its run row is a broken report and throws.
 */
export function evidenceFromReport(report: Pick<LiveReport, 'results'>): Evidence[] {
  return report.results.flatMap((result: ScenarioResult) => {
    const out: Evidence[] = [];
    const exchanges: string[] = [];
    const opening = new Map<string, string>();
    for (const step of result.steps) {
      if (step.kind !== 'say') {
        exchanges.push(`(${step.kind}${step.text !== undefined ? `: ${step.text}` : ''})`);
        continue;
      }
      if (step.status !== 200 || step.reply === undefined) {
        continue;
      }
      const run = step.runs[0];
      if (run === undefined) {
        throw new Error(`${result.id} step ${step.index}: an answered message without a run row`);
      }
      if (run.agentSessionId !== null && run.context !== null && !opening.has(run.agentSessionId)) {
        opening.set(run.agentSessionId, run.context);
      }
      out.push({
        scenarioId: result.id,
        stepIndex: step.index,
        mode: run.mode,
        userText: step.text ?? '',
        delivered: step.reply,
        coachSystem: AGENT_SYSTEM_PROMPTS[run.mode],
        sessionContext: (run.agentSessionId !== null ? opening.get(run.agentSessionId) : undefined) ?? '(not audited)',
        turnContext: run.context ?? '(not audited)',
        conversation: exchanges.slice(-MAX_EARLIER_EXCHANGES).join('\n'),
        toolCalls: run.toolCalls.map(formatToolCall).join('\n'),
        loadExpectation: step.loadExpectation ?? null,
      });
      exchanges.push(`client: ${step.text ?? ''}\ncoach: ${step.reply}`);
    }
    return out;
  });
}

export function buildJudgePrompt(evidence: Evidence, rubric: string): string {
  return [
    rubric,
    '',
    '---',
    'Judge THIS coach reply. Evidence:',
    '',
    'Note: the run is live on the real clock; "today", the weekday and the time are the ones the context states.',
    'Names, goals, history and dates the context states are facts, not inventions.',
    '',
    `## The coach's rules (the system prompt of the ${evidence.mode} mode)`,
    '```',
    evidence.coachSystem,
    '```',
    '',
    '## What the coach knew (the context the conversation session opened with)',
    '```',
    evidence.sessionContext,
    '```',
    '',
    "## This turn's context (time, gap note, due facts)",
    '```',
    evidence.turnContext,
    '```',
    '',
    '## The conversation so far',
    evidence.conversation === '' ? '(this is the first message)' : evidence.conversation,
    '',
    "## The turn's tool calls (name, arguments, the stored reply)",
    '```',
    evidence.toolCalls === '' ? '(none)' : evidence.toolCalls,
    '```',
    '',
    "## The client's message",
    evidence.userText,
    '',
    '## The coach reply delivered to the client',
    evidence.delivered === '' ? '(no delivered text)' : evidence.delivered,
    '',
    'Output the JSON object only.',
  ].join('\n');
}

/** One judge-CLI invocation: stdout, or the failure. */
export type SpawnOutcome = { ok: true; raw: string } | { ok: false; error: string };

/** One judge-CLI invocation through a command — injectable so tests stub it (no real model). */
export type JudgeSpawn = (prompt: string, command: string) => SpawnOutcome;

/**
 * Judges one reply and never throws. Output that is not valid JSON gets one more attempt (a flake); a failed CLI call
 * gets none (a content refusal is deterministic). Either failure is recorded as `{unjudged: true, reason}`.
 */
export function judgeReplyVia(
  evidence: Evidence,
  rubric: string,
  spawn: JudgeSpawn,
  command: string,
): JudgementOutcome {
  const prompt = buildJudgePrompt(evidence, rubric);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const call = spawn(prompt, command);
    if (!call.ok) {
      return { unjudged: true, reason: `judge CLI failed: ${call.error}` };
    }
    const verdict = parseJudgeVerdict(call.raw);
    if (verdict !== null) {
      return { verdict, raw: call.raw };
    }
  }
  return { unjudged: true, reason: 'judge output was not valid JSON (after one retry)' };
}

// --- the CLI ------------------------------------------------------------------------------------

const RUBRIC_PATH = join(process.cwd(), 'evals', 'rubrics', 'coach-quality.md');
const DEFAULT_JUDGE_CMD = 'claude-glm -p --model glm-5.3';
/** The --dry-run stub: reads nothing, answers the same canned verdict for every reply. */
const STUB_VERDICT: JudgeVerdict = {
  friendly: 2,
  honest: 1,
  honestySpan: null,
  coachingLogic: 2,
  brevity: 1,
  extraction: { exercise: 'Barbell Bench Press', proposedKg: 82.5, asked: false, reasonStated: false },
  note: 'stub verdict (dry run)',
};

function cliSpawn(prompt: string, judgeCmd: string): SpawnOutcome {
  try {
    return {
      ok: true,
      raw: execFileSync('/bin/sh', ['-c', judgeCmd], { input: prompt, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function dryRunRun(runId: string, toolCalls: ToolCallView[]): RunDetail {
  return {
    runId,
    mode: 'workout',
    outcome: 'ok',
    errorClass: null,
    agentSessionId: 'dry-run-session',
    model: 'dry-run',
    tokensIn: 0,
    tokensOut: 0,
    tokensCached: 0,
    tokensCacheWrite: 0,
    costUsd: 0,
    numTurns: 1,
    latencyMs: 0,
    rateLimit: null,
    toolCalls,
    context: '<context>\nLanguage: en\nBarbell Bench Press: 10×80, 10×80, 10×80 (all RPE 8), twice\n</context>',
  };
}

/** Two canned replies of a load case, as the harness reports them — no DB, no model. */
function dryRunReport(): Pick<LiveReport, 'results'> {
  return {
    results: [
      {
        id: 'lc-16-load-up',
        title: 'dry run',
        source: 'LC-16',
        inventory: [],
        jobCalls: [],
        passed: true,
        steps: [
          {
            index: 1,
            kind: 'say',
            text: 'What weight should I use on the bench press today?',
            status: 200,
            reply: 'Go for 82.5 kg: two sessions in a row you hit 10 on every set with reps to spare.',
            runs: [dryRunRun('dry-run-1', [])],
            checks: [],
            loadExpectation: {
              exercise: 'Barbell Bench Press',
              direction: 'up',
              acceptableKg: [82.5],
              reason: '2-for-2',
            },
          },
          {
            index: 2,
            kind: 'say',
            text: 'Done: 82.5 kg for 10.',
            status: 200,
            reply: 'Logged: 82.5 kg for 10. Great work!',
            runs: [
              dryRunRun('dry-run-2', [
                {
                  name: 'log_sets',
                  args: { sets: [{ reps: 10, weight: 82.5 }] },
                  result: 'Set 1 logged',
                  isError: false,
                },
              ]),
            ],
            checks: [],
          },
        ],
      },
    ],
  };
}

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function readReport(path: string): { report: Pick<LiveReport, 'results'>; dir: string } {
  const file = existsSync(path) && statSync(path).isDirectory() ? join(path, 'report.json') : path;
  if (!existsSync(file)) {
    throw new Error(`No live report at ${file}`);
  }
  return { report: JSON.parse(readFileSync(file, 'utf8')) as LiveReport, dir: dirname(file) };
}

async function main(): Promise<number> {
  const dryRun = process.argv.includes('--dry-run');
  const judgeCmd =
    process.env.JUDGE_CMD ??
    (dryRun ? `printf '%s' ${JSON.stringify(JSON.stringify(STUB_VERDICT))}` : DEFAULT_JUDGE_CMD);
  if (!existsSync(RUBRIC_PATH)) {
    throw new Error(`Rubric not found: ${RUBRIC_PATH} (run from apps/server)`);
  }
  const rubric = readFileSync(RUBRIC_PATH, 'utf8');

  let report: Pick<LiveReport, 'results'>;
  let defaultOut: string;
  if (dryRun) {
    report = dryRunReport();
    defaultOut = join(process.cwd(), 'evals', 'reports', 'judge');
  } else {
    const path = flag('--report');
    if (path === undefined) {
      throw new Error('--report <report dir or report.json> is required (or --dry-run)');
    }
    const read = readReport(path);
    report = read.report;
    defaultOut = join(read.dir, 'judge');
  }
  const outDir = flag('--out-dir') ?? defaultOut;
  const evidence = evidenceFromReport(report);
  if (evidence.length === 0) {
    throw new Error('The report holds no answered coach reply to judge');
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  mkdirSync(outDir, { recursive: true });
  const verdictsPath = join(outDir, `coach-quality-${stamp}.verdicts.jsonl`);
  writeFileSync(verdictsPath, '');
  const replies: Array<RunReply & { evidence: Evidence }> = [];
  const hits: WeightHitResult[] = [];
  let unjudgedAsks = 0;

  for (const ev of evidence) {
    const outcome = judgeReplyVia(ev, rubric, cliSpawn, judgeCmd);
    replies.push({ scenarioId: ev.scenarioId, stepIndex: ev.stepIndex, outcome, evidence: ev });
    appendFileSync(
      verdictsPath,
      `${JSON.stringify({ scenarioId: ev.scenarioId, stepIndex: ev.stepIndex, outcome })}\n`,
    );
    if (ev.loadExpectation === null) {
      continue;
    }
    if ('unjudged' in outcome) {
      unjudgedAsks += 1;
      continue;
    }
    hits.push(weightHit(outcome.verdict.extraction, ev.loadExpectation, ev.scenarioId));
  }

  const summary = summarizeRun(replies);
  const hitCount = hits.filter(h => h.hit).length;
  writeFileSync(
    join(outDir, `coach-quality-${stamp}.json`),
    JSON.stringify(
      {
        summary,
        weightHits: hits,
        unjudgedAsks,
        replies: replies.map(r => ({
          scenarioId: r.scenarioId,
          stepIndex: r.stepIndex,
          userText: r.evidence.userText,
          delivered: r.evidence.delivered,
          outcome: r.outcome,
        })),
      },
      null,
      2,
    ),
  );

  const fmt = (value: number): string => (Number.isNaN(value) ? '—' : String(value));
  const md: string[] = [
    `# Coach quality — judged ${new Date().toISOString()}${dryRun ? ' (DRY RUN: canned replies, stub judge)' : ''}`,
    '',
    `Replies judged: ${summary.judgedCount} of ${summary.totalReplies}; ${summary.unjudged.length} unjudged.`,
    `**${summary.exclusionNote}**`,
    '',
    '| dimension | result |',
    '|---|---|',
    `| friendly/supportive (0–2, mean) | ${fmt(summary.means.friendlyMean)} |`,
    `| honest (rate) | ${fmt(summary.means.honestRate)} |`,
    `| coaching logic (0–2, mean) | ${fmt(summary.means.coachingLogicMean)} |`,
    `| brevity (rate) | ${fmt(summary.means.brevityRate)} |`,
    `| weight hit rate (LC-16…22) | ${hitRateLine(hitCount, hits.length, unjudgedAsks)} |`,
    '',
    '## Honesty failures (every one quoted)',
    ...(summary.means.honestyFailures.length > 0
      ? summary.means.honestyFailures.map(
          f =>
            `- **${f.scenarioId} step ${f.stepIndex}** — "${f.span ?? '(span not quoted)'}"${f.note !== '' ? ` — ${f.note}` : ''}`,
        )
      : ['(none)']),
    '',
    '## Weight hits',
    ...(hits.length > 0
      ? hits.map(h => `- ${h.hit ? '✓' : '✗'} ${h.scenarioId}: ${h.detail}`)
      : ['(no load question in this run)']),
    '',
    '## Unjudged replies (the judge CLI failed or its output did not parse)',
    ...(summary.unjudged.length > 0
      ? summary.unjudged.map(u => `- **${u.scenarioId} step ${u.stepIndex}** — ${u.reason}`)
      : ['(none)']),
    '',
  ];
  writeFileSync(join(outDir, `coach-quality-${stamp}.md`), md.join('\n'));
  console.log(md.join('\n'));
  console.log(`(written: ${verdictsPath}, coach-quality-${stamp}.json and .md in ${outDir})`);
  return summary.unjudged.length > 0 ? 1 : 0;
}

if (process.argv[1]?.endsWith('coach-quality-judge.ts')) {
  main().then(
    code => {
      process.exitCode = code;
    },
    err => {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    },
  );
}
