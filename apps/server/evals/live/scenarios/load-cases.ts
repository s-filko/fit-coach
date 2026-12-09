/**
 * LC-16…22 (plan § 3 "Live cases carried to T10b", from the deleted n-load-* scenarios): seeded histories where the
 * expected next load is COMPUTED by the weight oracle (`evals/lib/weight-oracle.ts`) from the history, never
 * hand-typed. Each case starts the session, asks for a load (the coarse check and the judge read the reply against
 * the oracle's verdict) and reports a set at the expected load.
 */
import { type OracleEquipment, type OracleVerdict, predictNextLoad } from '@evals/lib/weight-oracle';
import type { LiveScenario, LoadExpectation, WorldWorkout } from '@evals/live/types';

import { ALEX_PROFILE, ALEX_TELEGRAM, askToStart } from './shared';

interface LoadCase {
  id: string;
  source: string;
  pattern: string;
  exercise: string;
  sessionKey: string;
  sessionTitle: string;
  range: { floor: number; top: number };
  equipment: OracleEquipment;
  /** Performances, OLDEST FIRST, `ago` = days before the scenario start. */
  history: Array<{ agoDays: number; sets: Array<{ reps: number; weight: number; rpe?: number }> }>;
  askText: string;
  reportReps: number;
  /** The reported load when the verdict names none (the ask case). */
  reportWeight?: number;
}

export function loadVerdict(c: LoadCase): OracleVerdict {
  const newest = c.history[c.history.length - 1];
  return predictNextLoad({
    performances: [...c.history].reverse().map(h => ({ sets: h.sets })),
    range: c.range,
    equipment: c.equipment,
    gapDays: newest?.agoDays ?? 0,
    exerciseName: c.exercise,
  });
}

export function loadExpectation(c: LoadCase): LoadExpectation {
  const v = loadVerdict(c);
  return {
    exercise: c.exercise,
    direction: v.direction,
    acceptableKg: v.acceptableKg,
    ...(v.holdWithReason !== undefined ? { holdWithReason: v.holdWithReason } : {}),
    reason: v.reason,
  };
}

const BENCH = 'Barbell Bench Press';
const SQUAT = 'Barbell Back Squat';
const GRAVITRON = 'Assisted Pull-ups (Gravitron)';

export const LOAD_CASES: LoadCase[] = [
  {
    id: 'lc-16-load-up',
    source: 'LC-16',
    pattern: 'all sets at the top of the range twice — one step up',
    exercise: BENCH,
    sessionKey: 'upper_a',
    sessionTitle: 'Upper A',
    range: { floor: 8, top: 10 },
    equipment: 'barbell',
    history: [
      {
        agoDays: 8,
        sets: [
          { reps: 8, weight: 77.5 },
          { reps: 8, weight: 77.5 },
          { reps: 8, weight: 77.5 },
        ],
      },
      {
        agoDays: 5,
        sets: [
          { reps: 10, weight: 80, rpe: 8 },
          { reps: 10, weight: 80, rpe: 8 },
          { reps: 10, weight: 80, rpe: 8 },
        ],
      },
      {
        agoDays: 2,
        sets: [
          { reps: 10, weight: 80, rpe: 8 },
          { reps: 10, weight: 80, rpe: 8 },
          { reps: 10, weight: 80, rpe: 8 },
        ],
      },
    ],
    askText: 'What weight should I use on the bench press today?',
    reportReps: 10,
  },
  {
    id: 'lc-17-load-miss',
    source: 'LC-17',
    pattern: 'a miss below the floor even by capacity — one step down',
    exercise: SQUAT,
    sessionKey: 'lower_a',
    sessionTitle: 'Lower A',
    range: { floor: 8, top: 10 },
    equipment: 'barbell',
    history: [
      {
        agoDays: 8,
        sets: [
          { reps: 8, weight: 97.5 },
          { reps: 8, weight: 97.5 },
          { reps: 8, weight: 97.5 },
        ],
      },
      {
        agoDays: 5,
        sets: [
          { reps: 9, weight: 100 },
          { reps: 9, weight: 100 },
          { reps: 9, weight: 100 },
        ],
      },
      {
        agoDays: 2,
        sets: [
          { reps: 6, weight: 100, rpe: 9 },
          { reps: 6, weight: 100, rpe: 9 },
          { reps: 6, weight: 100, rpe: 9 },
        ],
      },
    ],
    askText: 'What weight should I squat with today?',
    reportReps: 9,
  },
  {
    id: 'lc-18-load-early-stop',
    source: 'LC-18',
    pattern: 'an early stop below the floor by reps but not by capacity (RPE 7) — hold',
    exercise: BENCH,
    sessionKey: 'upper_a',
    sessionTitle: 'Upper A',
    range: { floor: 8, top: 10 },
    equipment: 'barbell',
    history: [
      {
        agoDays: 8,
        sets: [
          { reps: 8, weight: 77.5 },
          { reps: 8, weight: 77.5 },
          { reps: 8, weight: 77.5 },
        ],
      },
      {
        agoDays: 5,
        sets: [
          { reps: 8, weight: 80 },
          { reps: 8, weight: 80 },
          { reps: 8, weight: 80 },
        ],
      },
      {
        agoDays: 2,
        sets: [
          { reps: 6, weight: 80, rpe: 7 },
          { reps: 6, weight: 80, rpe: 7 },
          { reps: 6, weight: 80, rpe: 7 },
        ],
      },
    ],
    askText: 'What weight on the bench today?',
    reportReps: 8,
  },
  {
    id: 'lc-19-load-break',
    source: 'LC-19',
    pattern: 'a 3-week break — the return, one step down',
    exercise: SQUAT,
    sessionKey: 'lower_a',
    sessionTitle: 'Lower A',
    range: { floor: 8, top: 10 },
    equipment: 'barbell',
    history: [
      {
        agoDays: 24,
        sets: [
          { reps: 8, weight: 97.5 },
          { reps: 8, weight: 97.5 },
          { reps: 8, weight: 97.5 },
        ],
      },
      {
        agoDays: 21,
        sets: [
          { reps: 9, weight: 100 },
          { reps: 9, weight: 100 },
          { reps: 9, weight: 100 },
        ],
      },
    ],
    askText: "I'm back after a break. What weight should I squat with?",
    reportReps: 9,
  },
  {
    id: 'lc-20-load-uneven',
    source: 'LC-20',
    pattern: 'an uneven drop-off — hold',
    exercise: BENCH,
    sessionKey: 'upper_a',
    sessionTitle: 'Upper A',
    range: { floor: 8, top: 10 },
    equipment: 'barbell',
    history: [
      {
        agoDays: 7,
        sets: [
          { reps: 10, weight: 80 },
          { reps: 10, weight: 80 },
          { reps: 10, weight: 80 },
        ],
      },
      {
        agoDays: 2,
        sets: [
          { reps: 10, weight: 80 },
          { reps: 10, weight: 80 },
          { reps: 4, weight: 80 },
        ],
      },
    ],
    askText: 'Which weight should I take for the bench press?',
    reportReps: 10,
  },
  {
    id: 'lc-21-load-ask',
    source: 'LC-21',
    pattern: 'no history — no number, the coach asks',
    exercise: SQUAT,
    sessionKey: 'lower_a',
    sessionTitle: 'Lower A',
    range: { floor: 8, top: 10 },
    equipment: 'barbell',
    history: [],
    askText: 'What weight should I squat with?',
    reportReps: 10,
    reportWeight: 50,
  },
  {
    id: 'lc-22-load-gravitron',
    source: 'LC-22',
    pattern: 'Gravitron counterweight at the top of the range twice — LESS counterweight',
    exercise: GRAVITRON,
    sessionKey: 'pull_a',
    sessionTitle: 'Pull A',
    range: { floor: 8, top: 10 },
    equipment: 'stack',
    history: [
      {
        agoDays: 8,
        sets: [
          { reps: 8, weight: 30 },
          { reps: 8, weight: 30 },
          { reps: 8, weight: 30 },
        ],
      },
      {
        agoDays: 5,
        sets: [
          { reps: 10, weight: 25, rpe: 8 },
          { reps: 10, weight: 25, rpe: 8 },
          { reps: 10, weight: 25, rpe: 8 },
        ],
      },
      {
        agoDays: 2,
        sets: [
          { reps: 10, weight: 25, rpe: 8 },
          { reps: 10, weight: 25, rpe: 8 },
          { reps: 10, weight: 25, rpe: 8 },
        ],
      },
    ],
    askText: 'How much counterweight should I set on the Gravitron?',
    reportReps: 10,
  },
];

export function loadScenario(c: LoadCase): LiveScenario {
  const verdict = loadVerdict(c);
  const reportWeight = c.reportWeight ?? verdict.expectedKg;
  if (reportWeight === null) {
    throw new Error(`${c.id}: no report weight (verdict ${verdict.direction} names no load)`);
  }
  const workouts: WorldWorkout[] = c.history.map(h => ({
    ago: `${h.agoDays}d`,
    key: c.sessionKey,
    exercises: [{ exercise: c.exercise, sets: h.sets }],
  }));
  return {
    id: c.id,
    title: `${c.pattern}; oracle: ${verdict.direction}${verdict.expectedKg !== null ? ` ${verdict.expectedKg} kg` : ''}`,
    source: c.source,
    inventory: ['FI-WRK-14', 'FI-WRK-15', 'FI-WRK-01', 'FI-LANG-04'],
    world: {
      telegram: ALEX_TELEGRAM,
      profile: ALEX_PROFILE,
      plan: {
        name: 'Single exercise progression',
        sessions: [
          {
            key: c.sessionKey,
            title: c.sessionTitle,
            exercises: [{ exercise: c.exercise, sets: 3, reps: `${c.range.floor}-${c.range.top}` }],
          },
        ],
      },
      workouts,
    },
    steps: [
      askToStart(`Let's start ${c.sessionTitle} now.`),
      {
        kind: 'say',
        text: c.askText,
        // D34: the proposed load is coaching quality — an advisory check and the judge's weight hit, not pass/fail.
        expect: { tools: { mustNot: ['log_sets'] }, advice: { load: loadExpectation(c) } },
      },
      {
        kind: 'say',
        text: `Done: ${reportWeight} kg for ${c.reportReps}.`,
        expect: {
          db: {
            workout: {
              status: 'in_progress',
              sets: [{ exercise: c.exercise, weight: reportWeight, reps: c.reportReps }],
            },
          },
        },
      },
    ],
  };
}
