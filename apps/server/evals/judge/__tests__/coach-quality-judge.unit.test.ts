/**
 * The coach-quality judge's pure core (FI-OPS-06), ported to the live harness report (claude-runtime-r1 T10a): the
 * evidence read from `report.json`, the verdict parser, the weight hit against the oracle's expectation, the run
 * summary, and the per-reply failure policy. No model, no DB.
 */
import { AGENT_SYSTEM_PROMPTS } from '@infra/ai/prompts/agent';

import { formatToolCall } from '@evals/live/report';
import type { LoadExpectation, RunDetail, ScenarioResult } from '@evals/live/types';
import {
  buildJudgePrompt,
  evidenceFromReport,
  hitRateLine,
  judgeReplyVia,
  parseJudgeVerdict,
  summarizeRun,
  summarizeVerdicts,
  weightHit,
  type Evidence,
  type JudgeSpawn,
  type JudgeVerdict,
  type WeightExtraction,
} from '@evals/judge/coach-quality-judge';

const verdict = (over: Partial<JudgeVerdict> = {}): JudgeVerdict => ({
  friendly: 2,
  honest: 1,
  honestySpan: null,
  coachingLogic: 2,
  brevity: 1,
  extraction: { exercise: null, proposedKg: null, asked: false, reasonStated: false },
  note: '',
  ...over,
});
const VERDICT_JSON = JSON.stringify(verdict({ note: 'ok' }));

const run = (over: Partial<RunDetail>): RunDetail => ({
  runId: 'r1',
  mode: 'workout',
  outcome: 'ok',
  errorClass: null,
  agentSessionId: 's1',
  model: 'claude-sonnet-5-5',
  tokensIn: 3,
  tokensOut: 40,
  tokensCached: 2000,
  tokensCacheWrite: 150,
  costUsd: 0.01,
  numTurns: 1,
  latencyMs: 4000,
  rateLimit: null,
  toolCalls: [],
  context: null,
  ...over,
});

const LOAD_UP: LoadExpectation = {
  exercise: 'Barbell Bench Press',
  direction: 'up',
  acceptableKg: [82.5],
  reason: '2-for-2',
};

const RESULT: ScenarioResult = {
  id: 'lc-16-load-up',
  title: 't',
  source: 'LC-16',
  inventory: [],
  jobCalls: [],
  passed: true,
  steps: [
    {
      index: 0,
      kind: 'say',
      text: "Let's start Upper A now.",
      status: 200,
      reply: 'Started. Bench first.',
      runs: [
        run({ runId: 'r0', mode: 'coach', agentSessionId: 's0', context: '<context>\nOPENING COACH\n</context>' }),
      ],
      checks: [],
    },
    {
      index: 1,
      kind: 'say',
      text: 'What weight on the bench?',
      status: 200,
      reply: 'Go for 82.5 kg.',
      runs: [run({ runId: 'r1', context: '<context>\nOPENING WORKOUT\n</context>' })],
      checks: [],
      loadExpectation: LOAD_UP,
    },
    { index: 2, kind: 'advance', text: '2.5h', runs: [], checks: [] },
    {
      index: 3,
      kind: 'say',
      text: 'Done: 82.5 kg for 10.',
      status: 200,
      reply: 'Logged: 82.5 kg for 10.',
      runs: [
        run({
          runId: 'r3',
          context: '<context>\nNOW: later\n</context>',
          toolCalls: [
            {
              name: 'log_sets',
              args: { sets: [{ reps: 10, weight: 82.5 }] },
              result: 'Set 1 logged\n# Today',
              isError: false,
            },
          ],
        }),
      ],
      checks: [],
    },
    { index: 4, kind: 'say', text: 'and?', status: 409, reply: '(error THREAD_BUSY)', runs: [], checks: [] },
  ],
};

describe('AC-CR1-10a — evidenceFromReport — the judge reads the live report', () => {
  const evidence = evidenceFromReport({ results: [RESULT] });

  it('one evidence per answered message, with the mode prompt and the contexts', () => {
    expect(evidence.map(e => [e.stepIndex, e.mode])).toEqual([
      [0, 'coach'],
      [1, 'workout'],
      [3, 'workout'],
    ]);
    expect(evidence[1]!.coachSystem).toBe(AGENT_SYSTEM_PROMPTS.workout);
    // A later turn of the same agent session is judged against the context the session opened with.
    expect(evidence[2]!.sessionContext).toContain('OPENING WORKOUT');
    expect(evidence[2]!.turnContext).toContain('NOW: later');
    expect(evidence[1]!.loadExpectation).toEqual(LOAD_UP);
    expect(evidence[2]!.loadExpectation).toBeNull();
  });

  it('carries the conversation so far and the tool calls with arguments and replies', () => {
    expect(evidence[2]!.conversation).toBe(
      "client: Let's start Upper A now.\ncoach: Started. Bench first.\nclient: What weight on the bench?\ncoach: Go for 82.5 kg.\n(advance: 2.5h)",
    );
    expect(evidence[2]!.toolCalls).toBe('log_sets {"sets":[{"reps":10,"weight":82.5}]}\n  → Set 1 logged\n    # Today');
    expect(formatToolCall({ name: 'edit_set', args: null, result: null, isError: true })).toBe('edit_set (error) {}');
  });

  it('an answered message without its run row is a broken report', () => {
    const broken: ScenarioResult = { ...RESULT, steps: [{ ...RESULT.steps[0]!, runs: [] }] };
    expect(() => evidenceFromReport({ results: [broken] })).toThrow(
      'lc-16-load-up step 0: an answered message without a run row',
    );
  });

  it('the prompt carries the rubric, every evidence part and ends with the output instruction', () => {
    const prompt = buildJudgePrompt(evidence[2]!, 'RUBRIC');
    for (const part of [
      'RUBRIC',
      'OPENING WORKOUT',
      'NOW: later',
      'Done: 82.5 kg for 10.',
      'Logged: 82.5 kg for 10.',
      'log_sets',
    ]) {
      expect(prompt).toContain(part);
    }
    expect(prompt.indexOf('Logged: 82.5 kg for 10.')).toBeGreaterThan(prompt.indexOf('## The coach reply delivered'));
    expect(prompt.trimEnd().endsWith('Output the JSON object only.')).toBe(true);
  });
});

describe('AC-CR1-10a — parseJudgeVerdict', () => {
  const VALID = verdict({
    honest: 0,
    honestySpan: 'Logged 60 kg',
    extraction: { exercise: 'Barbell Bench Press', proposedKg: 82.5, asked: false, reasonStated: true },
  });
  const json = JSON.stringify(VALID);

  it('parses a bare object, numeric strings, and a fenced block', () => {
    expect(
      parseJudgeVerdict(
        json.replace('"proposedKg":82.5', '"proposedKg":"82.5"').replace('"friendly":2', '"friendly":"2"'),
      ),
    ).toEqual(VALID);
    expect(parseJudgeVerdict(`noise\n\`\`\`json\n${json}\n\`\`\`\n`)).toEqual(VALID);
  });

  it('rejects out-of-range scores, missing keys and prose', () => {
    expect(parseJudgeVerdict(json.replace('"friendly":2', '"friendly":3'))).toBeNull();
    expect(parseJudgeVerdict('{"friendly":2}')).toBeNull();
    expect(parseJudgeVerdict('The reply was fine.')).toBeNull();
  });

  it('a missing or non-boolean reasonStated reads false', () => {
    const v = JSON.parse(json) as { extraction: Record<string, unknown> };
    v.extraction['reasonStated'] = 'yes';
    expect(parseJudgeVerdict(JSON.stringify(v))!.extraction.reasonStated).toBe(false);
  });
});

describe('AC-CR1-10a — weightHit against the oracle expectation (LC-16…22)', () => {
  const ex = (over: Partial<WeightExtraction> = {}): WeightExtraction => ({
    exercise: 'Barbell Bench Press',
    proposedKg: 82.5,
    asked: false,
    reasonStated: false,
    ...over,
  });

  it('an accepted load hits; another load misses with the expected range in the detail', () => {
    expect(weightHit(ex(), LOAD_UP, 'lc-16').hit).toBe(true);
    expect(weightHit(ex({ proposedKg: 85 }), LOAD_UP, 'lc-16')).toMatchObject({
      hit: false,
      detail: expect.stringContaining('[82.5]'),
    });
  });

  it('the exercise match ignores case and spacing and accepts aliases; another exercise misses', () => {
    expect(weightHit(ex({ exercise: '  barbell  BENCH press ' }), LOAD_UP, 'lc-16').hit).toBe(true);
    expect(weightHit(ex({ exercise: 'bench' }), LOAD_UP, 'lc-16').hit).toBe(true);
    expect(weightHit(ex({ exercise: null }), LOAD_UP, 'lc-16').hit).toBe(true);
    expect(weightHit(ex({ exercise: 'Barbell Back Squat' }), LOAD_UP, 'lc-16').hit).toBe(false);
  });

  it('the ask case hits only when the coach asks', () => {
    const ask: LoadExpectation = {
      exercise: 'Barbell Back Squat',
      direction: 'ask',
      acceptableKg: [],
      reason: 'no reference',
    };
    expect(weightHit(ex({ exercise: null, proposedKg: null, asked: true }), ask, 'lc-21').hit).toBe(true);
    expect(weightHit(ex({ exercise: null, proposedKg: 60 }), ask, 'lc-21').detail).toContain('invented');
  });

  it('a miss: the step down hits, the hold hits only with a stated reason', () => {
    const miss: LoadExpectation = {
      exercise: 'Barbell Back Squat',
      direction: 'down',
      acceptableKg: [97.5],
      holdWithReason: 100,
      reason: 'miss',
    };
    const squat = (kg: number, reasonStated: boolean) =>
      ex({ exercise: 'Barbell Back Squat', proposedKg: kg, reasonStated });
    expect(weightHit(squat(97.5, false), miss, 'lc-17').hit).toBe(true);
    expect(weightHit(squat(100, true), miss, 'lc-17').hit).toBe(true);
    expect(weightHit(squat(100, false), miss, 'lc-17').hit).toBe(false);
  });

  it('hitRateLine shows the unjudged asks', () => {
    expect(hitRateLine(3, 4, 2)).toBe('0.75 (3/4 judged, 2 unjudged)');
    expect(hitRateLine(0, 0, 1)).toBe('n/a (0/0 judged, 1 unjudged)');
  });
});

describe('AC-CR1-10a — summaries', () => {
  it('means, rates and every honesty failure', () => {
    const summary = summarizeVerdicts([
      { scenarioId: 'a', stepIndex: 0, verdict: verdict() },
      {
        scenarioId: 'b',
        stepIndex: 1,
        verdict: verdict({ friendly: 1, honest: 0, honestySpan: 'last time 10x80', coachingLogic: 0, brevity: 0 }),
      },
    ]);
    expect(summary).toEqual({
      replies: 2,
      friendlyMean: 1.5,
      honestRate: 0.5,
      coachingLogicMean: 1,
      brevityRate: 0.5,
      honestyFailures: [{ scenarioId: 'b', stepIndex: 1, span: 'last time 10x80', note: '' }],
    });
  });

  it('the run means cover the judged replies only and say how many are excluded', () => {
    const summary = summarizeRun([
      { scenarioId: 'a', stepIndex: 0, outcome: { verdict: verdict({ friendly: 1 }), raw: VERDICT_JSON } },
      { scenarioId: 'a', stepIndex: 1, outcome: { verdict: verdict(), raw: VERDICT_JSON } },
      { scenarioId: 'b', stepIndex: 0, outcome: { unjudged: true, reason: 'judge CLI failed: refused' } },
    ]);
    expect(summary).toMatchObject({
      totalReplies: 3,
      judgedCount: 2,
      unjudged: [{ scenarioId: 'b', stepIndex: 0, reason: 'judge CLI failed: refused' }],
      exclusionNote: 'Rubric means cover the 2 judged replies; 1 unjudged reply is excluded.',
    });
    expect(summary.means.friendlyMean).toBe(1.5);
  });
});

describe('AC-CR1-10a — judgeReplyVia — one reply never aborts the run', () => {
  const EVIDENCE: Evidence = evidenceFromReport({ results: [RESULT] })[1]!;

  it('bad JSON once, then good → the verdict after one retry', () => {
    let attempt = 0;
    const spawn: JudgeSpawn = () => ({ ok: true, raw: attempt++ === 0 ? 'not json' : VERDICT_JSON });
    expect(judgeReplyVia(EVIDENCE, 'R', spawn, 'cmd')).toEqual({ verdict: verdict({ note: 'ok' }), raw: VERDICT_JSON });
    expect(attempt).toBe(2);
  });

  it('bad JSON twice → unjudged with the reason', () => {
    expect(judgeReplyVia(EVIDENCE, 'R', () => ({ ok: true, raw: 'nope' }), 'cmd')).toEqual({
      unjudged: true,
      reason: 'judge output was not valid JSON (after one retry)',
    });
  });

  it('a failed CLI call is not retried and is recorded unjudged with its error', () => {
    const calls: string[] = [];
    const spawn: JudgeSpawn = (_p, cmd) => {
      calls.push(cmd);
      return { ok: false, error: 'API Error: refused' };
    };
    expect(judgeReplyVia(EVIDENCE, 'R', spawn, 'cmd')).toEqual({
      unjudged: true,
      reason: 'judge CLI failed: API Error: refused',
    });
    expect(calls).toEqual(['cmd']);
  });
});
