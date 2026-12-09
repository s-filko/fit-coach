/**
 * Logging by exercise name through workout turns (claude-runtime-r1 T8a; the chat-level port of
 * scenarios/review-training, AC-RRP-1): a name resolves to the catalog exercise and shares its id path — two sets by
 * name are one exercise with set numbers 1 and 2, a name mixed with its id adds to the same exercise, an unknown name
 * is refused without creating anything, and a switch to another exercise leaves the previous one `done` in the
 * snapshot (D3: status derived from sets).
 *
 * Not ported here: AC-RRP-3 (one in-progress workout per user under a race) is a service and index property with no
 * chat path in the new design — a turn with a workout in progress is in workout mode, which has no `start_workout`;
 * the service-level suite scenarios/review-training keeps proving it. FI: WRK-01, WRK-11.
 */
import { seedWorkout } from '../../../../helpers/seed-training';

import {
  advance,
  BENCH_ID,
  buildCoachTurnHarness,
  type CoachTurnHarness,
  exercisesOf,
  MIN,
  newUser,
  SQUAT_ID,
  useClock,
} from '../coach-turn-harness';

import { turn, type TurnOutcome } from './journey-world';

const T0 = new Date('2026-12-06T09:00:00.000Z');

describe('logging by exercise name on the agent runtime (AC-RRP-1)', () => {
  let h: CoachTurnHarness;
  let workoutId: string;
  const s: Record<string, TurnOutcome> = {};

  beforeAll(async () => {
    useClock(T0);
    h = buildCoachTurnHarness();
    const userId = await newUser(h, 'by_name');
    workoutId = (
      await seedWorkout(userId, {
        key: 'upper_a',
        status: 'in_progress',
        startedAt: new Date(Date.now() - 5 * MIN),
      })
    ).id;
    const byName = (name: string, weight: number) => ({ sets: [{ exerciseName: name, reps: 8, weight }] });

    s.first = await turn(h, userId, 'bench 70 for 8', [
      { use: { tool: 'log_sets', input: byName('Barbell Bench Press', 70) } },
      { say: 'Logged.' },
    ]);
    advance(3 * MIN);
    s.second = await turn(h, userId, 'bench 72.5 for 8', [
      { use: { tool: 'log_sets', input: byName('Barbell Bench Press', 72.5) } },
      { say: 'Logged.' },
    ]);
    advance(3 * MIN);
    s.byId = await turn(h, userId, 'bench 75 for 8', [
      { use: { tool: 'log_sets', input: { sets: [{ exerciseId: BENCH_ID, reps: 8, weight: 75 }] } } },
      { say: 'Logged.' },
    ]);
    advance(3 * MIN);
    s.unknown = await turn(h, userId, 'moon press 40 for 8', [
      { use: { tool: 'log_sets', input: byName('Zero Gravity Moon Press', 40) } },
      { say: 'I do not know that exercise.' },
    ]);
    advance(3 * MIN);
    s.squat = await turn(h, userId, 'squat 100 for 5', [
      { use: { tool: 'log_sets', input: byName('Barbell Back Squat', 100) } },
      { say: 'Logged.' },
    ]);
  });

  afterAll(() => {
    jest.useRealTimers();
    h.dispose();
  });

  it('two sets by name and one by id are ONE bench exercise with set numbers 1, 2, 3', async () => {
    const bench = (await exercisesOf(h, workoutId)).filter(e => e.exerciseId === BENCH_ID);
    expect(bench).toHaveLength(1);
    expect(bench[0]!.sets.map(x => x.setNumber)).toEqual([1, 2, 3]);
  });

  it('an unknown name is refused and creates no exercise', async () => {
    expect(s.unknown!.query.toolCalls[0]!.isError).toBe(true);
    const names = (await exercisesOf(h, workoutId)).map(e => e.name);
    expect(names).not.toContain('Zero Gravity Moon Press');
  });

  it('switching to squat by name: two exercises; the snapshot shows bench done and squat in progress', async () => {
    const all = await exercisesOf(h, workoutId);
    expect(all.map(e => e.exerciseId)).toEqual([BENCH_ID, SQUAT_ID]);
    const reply = s.squat!.query.toolCalls[0]!.text;
    expect(reply).toContain(`Barbell Bench Press [exercise id: ${BENCH_ID}] — done`);
    expect(reply).toContain(`Barbell Back Squat [exercise id: ${SQUAT_ID}] — in progress`);
  });

  it('consumed the whole script', () => {
    expect(h.fake.exhausted).toBe(true);
  });
});
