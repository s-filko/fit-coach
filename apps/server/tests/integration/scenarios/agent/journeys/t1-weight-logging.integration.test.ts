/**
 * The T1 weight-logging journeys on the agent runtime (claude-runtime-r1 T8a; ported from
 * scenarios/t1-weight-logging-journeys, journeys i–m of the deleted graph-era evals/scenarios, BR-TRAINING-047): the
 * coach passes the weight, the code never derives one; a bodyweight exercise logs without a weight or with an added
 * load; a weighted exercise without a weight is refused and nothing is stored; a correction edits the stored set; in
 * coach mode with no workout a reported set cannot be logged anywhere.
 *
 * Changed by design: `update_last_set` → `edit_set` by set number (FI-EDIT-01); bodyweight is an omitted weight (the
 * `log_sets` schema, T5) instead of `weight: 0`; "plan_creation has no logging tool" (m) becomes coach mode, whose
 * `log_sets` needs a workout id (T11d). Not ported: BUG-052's "the reply does not claim it logged" — model behaviour,
 * judged in T10b, not by a scripted model. FI: WRK-01, WRK-05, WRK-16, EDIT-01.
 */
import { workoutIdIn } from '../../../../helpers/scripted-query';
import {
  advance,
  BENCH_ID,
  buildCoachTurnHarness,
  type CoachTurnHarness,
  MIN,
  newUser,
  PULL_UPS_ID,
  runRow,
  seedPlan,
  SQUAT_ID,
  strengthProjection,
  useClock,
  workoutsOf,
} from '../coach-turn-harness';

import { turn } from './journey-world';

const T0 = new Date('2026-09-20T10:00:00.000Z');

let h: CoachTurnHarness;

beforeAll(() => {
  useClock(T0);
  h = buildCoachTurnHarness();
});

afterAll(() => {
  jest.useRealTimers();
  h.dispose();
});

/** A user with a one-exercise plan day and that day started in chat; returns the user and the workout. */
async function startedWorkout(label: string, ex: { id: string; name: string; reps: string }) {
  advance(24 * 60 * MIN);
  const userId = await newUser(h, label);
  await seedPlan(userId, 'Single day', [
    { key: 'day_a', title: 'Day A', exercises: [{ exerciseId: ex.id, exerciseName: ex.name, sets: 3, reps: ex.reps }] },
  ]);
  const start = await turn(h, userId, 'start day A', [
    {
      use: {
        tool: 'start_workout',
        input: {
          sessionKey: 'day_a',
          sessionName: 'Day A',
          reasoning: 'The plan day.',
          exercises: [
            { exerciseId: ex.id, exerciseName: ex.name, targetSets: 3, targetReps: ex.reps, restSeconds: 90 },
          ],
          estimatedDuration: 30,
        },
      },
    },
    { say: 'Started.' },
  ]);
  advance(3 * MIN);
  return { userId, workoutId: workoutIdIn(start.query.toolCalls[0]!.text) };
}

describe('AC-CR1-8a — i — weight shorthand: "8 more" after 55 x 10 logs 8 at the same 55, passed by the coach', () => {
  it('stores 10x55 then 8x55', async () => {
    const { userId, workoutId } = await startedWorkout('i', {
      id: BENCH_ID,
      name: 'Barbell Bench Press',
      reps: '8-10',
    });
    await turn(h, userId, 'bench 55 for 10', [
      { say: 'Logged!', use: { tool: 'log_sets', input: { sets: [{ exerciseId: BENCH_ID, reps: 10, weight: 55 }] } } },
      { say: 'First set: 55 x 10.' },
    ]);
    advance(4 * MIN);
    const second = await turn(h, userId, '8 more', [
      {
        say: 'Logged 8 more at 55 kg.',
        use: { tool: 'log_sets', input: { sets: [{ exerciseId: BENCH_ID, reps: 8, weight: 55 }] } },
      },
      { say: 'Two bench sets.' },
    ]);
    expect(second.mode).toBe('workout');
    expect(await strengthProjection(h, workoutId)).toEqual([
      {
        exercise: 'Barbell Bench Press',
        sets: [
          { reps: 10, weight: 55 },
          { reps: 8, weight: 55 },
        ],
      },
    ]);
  });
});

describe('AC-CR1-8a — j — bodyweight: pull-ups without a weight, then with a 10 kg belt', () => {
  it('stores a bodyweight set without a weight and a belt set with the added load', async () => {
    const { userId, workoutId } = await startedWorkout('j', { id: PULL_UPS_ID, name: 'Pull-ups', reps: '6-8' });
    const first = await turn(h, userId, 'pull-ups 8, no weight', [
      { use: { tool: 'log_sets', input: { sets: [{ exerciseId: PULL_UPS_ID, reps: 8 }] } } },
      { say: 'Logged 8 bodyweight pull-ups.' },
    ]);
    expect(first.query.toolCalls[0]!.text).toContain('8 reps @ bodyweight');
    advance(4 * MIN);
    await turn(h, userId, 'pull-ups with a 10 kg belt, 6', [
      { use: { tool: 'log_sets', input: { sets: [{ exerciseId: PULL_UPS_ID, reps: 6, weight: 10 }] } } },
      { say: 'Logged 6 with 10 kg.' },
    ]);
    expect(await strengthProjection(h, workoutId)).toEqual([
      { exercise: 'Pull-ups', sets: [{ reps: 8 }, { reps: 6, weight: 10 }] },
    ]);
  });
});

describe('AC-CR1-8a — k — weight unknown: a squat set without a weight is refused, nothing stored, the coach asks', () => {
  it('replies isError naming the missing weight; the workout has no set', async () => {
    const { userId, workoutId } = await startedWorkout('k', { id: SQUAT_ID, name: 'Barbell Back Squat', reps: '8-10' });
    const t = await turn(h, userId, 'did 10', [
      { use: { tool: 'log_sets', input: { sets: [{ exerciseId: SQUAT_ID, reps: 10 }] } } },
      { say: 'What weight did you squat? I will log it right away.' },
    ]);
    const reply = t.query.toolCalls[0]!;
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('weight is required');
    expect((await runRow(t.runId))!.toolCalls as { name: string; isError: boolean }[]).toEqual([
      expect.objectContaining({ name: 'log_sets', isError: true }),
    ]);
    expect(t.text).toBe('What weight did you squat? I will log it right away.');
    expect((await strengthProjection(h, workoutId)).flatMap(e => e.sets)).toEqual([]);
  });
});

describe('AC-CR1-8a — l — correction: "no, it was 60" after 55 x 8 edits set 1 to 60', () => {
  it('the stored set is 8 x 60; the reply shows before and after', async () => {
    const { userId, workoutId } = await startedWorkout('l', {
      id: BENCH_ID,
      name: 'Barbell Bench Press',
      reps: '8-10',
    });
    await turn(h, userId, 'bench 55 for 8', [
      { use: { tool: 'log_sets', input: { sets: [{ exerciseId: BENCH_ID, reps: 8, weight: 55 }] } } },
      { say: 'Logged: bench 55 x 8.' },
    ]);
    advance(4 * MIN);
    const fix = await turn(h, userId, 'no, it was 60', [
      { use: { tool: 'edit_set', input: { exerciseId: BENCH_ID, setNumber: 1, weight: 60 } } },
      { say: 'Fixed: 60 x 8.' },
    ]);
    expect(fix.query.toolCalls[0]!.text).toContain('Before: 8 reps @ 55 kg');
    expect(fix.query.toolCalls[0]!.text).toContain('After: 8 reps @ 60 kg');
    expect(await strengthProjection(h, workoutId)).toEqual([
      { exercise: 'Barbell Bench Press', sets: [{ reps: 8, weight: 60 }] },
    ]);
  });
});

describe('AC-CR1-8a — m — no false log: a set reported in coach mode with no workout cannot be stored', () => {
  it('log_sets without a workout id is rejected by its schema; no workout exists afterwards', async () => {
    advance(24 * 60 * MIN);
    const userId = await newUser(h, 'm');
    const t = await turn(h, userId, 'I want a training plan. Also, I did bench 60 for 10', [
      { use: { tool: 'log_sets', input: { sets: [{ exerciseId: BENCH_ID, reps: 10, weight: 60 }] } } },
      { say: 'Let us build your plan first. What are your goals?' },
    ]);
    expect(t.mode).toBe('coach');
    expect(t.query.toolCalls[0]).toMatchObject({ isError: true, rejectedBySchema: true });
    expect(await workoutsOf(userId)).toEqual([]);
  });
});
