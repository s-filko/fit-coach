/**
 * BUG-042 and the workout place on the agent runtime (claude-runtime-r1 T8a; ported from
 * scenarios/bug-042-skipped-plan-items, AC-SK-5/6): the Upper A plan has bench press and pull-ups; the user states
 * another gym (`set_place`), logs two bench sets and finishes without touching pull-ups. Finishing records pull-ups as
 * a `skipped` exercise with the plan targets, bench ends completed; the next day's workout opening context reads the
 * skip in the pull-ups history instead of "no earlier record".
 *
 * Changed by design: the place is shown in the `set_place` reply and stored; the next turn's Today block that printed
 * it is gone (D23). FI: FIN-03, FIN-05, WRK-14.
 */
import { contextOf, workoutIdIn } from '../../../../helpers/scripted-query';
import {
  advance,
  BENCH_ID,
  buildCoachTurnHarness,
  type CoachTurnHarness,
  exercisesOf,
  HOUR,
  MIN,
  PULL_UPS_ID,
  useClock,
  workoutRow,
} from '../coach-turn-harness';

import { seedSharedPast, START_UPPER_A, turn, type TurnOutcome } from './journey-world';

/** Sunday; the finish lands on calendar day 2026-09-20. */
const T0 = new Date('2026-09-20T10:00:00.000Z');
const PLACE = 'Fitness House on Lenin Street';

describe('AC-CR1-8a — BUG-042 skipped plan items and the place, on the agent runtime', () => {
  let h: CoachTurnHarness;
  let workoutId: string;
  const s: Record<string, TurnOutcome> = {};

  beforeAll(async () => {
    useClock(T0);
    h = buildCoachTurnHarness();
    const { userId } = await seedSharedPast(h, 'bug042', T0);
    const bench = { sets: [{ exerciseId: BENCH_ID, reps: 8, weight: 80 }] };

    const start = await turn(h, userId, 'start upper', [
      { use: { tool: 'start_workout', input: START_UPPER_A } },
      { say: 'Started.' },
    ]);
    workoutId = workoutIdIn(start.query.toolCalls[0]!.text);
    advance(5 * MIN);
    s.place = await turn(h, userId, `I am at another gym today, ${PLACE}`, [
      { say: 'Noted the place.', use: { tool: 'set_place', input: { place: PLACE } } },
      { say: "Good, let's start with the bench." },
    ]);
    advance(6 * MIN);
    await turn(h, userId, 'bench 80 for 8', [{ use: { tool: 'log_sets', input: bench } }, { say: 'Logged.' }]);
    advance(9 * MIN);
    await turn(h, userId, 'again 80 for 8', [{ use: { tool: 'log_sets', input: bench } }, { say: 'Logged.' }]);
    advance(13 * MIN);
    s.finish = await turn(h, userId, 'done, I skipped the pull-ups', [
      { use: { tool: 'finish_workout', input: {} } },
      { say: 'Great work, rest well.' },
    ]);

    advance(24 * HOUR);
    await turn(h, userId, 'upper again today', [
      { use: { tool: 'start_workout', input: START_UPPER_A } },
      { say: 'Started.' },
    ]);
    advance(MIN);
    s.day2 = await turn(h, userId, 'what is next?', [{ say: 'Bench first.' }]);
  });

  afterAll(() => {
    jest.useRealTimers();
    h.dispose();
  });

  it('set_place stores the place on the workout; the reply states it', async () => {
    expect(s.place!.query.toolCalls[0]).toMatchObject({ tool: 'set_place', isError: false });
    expect(s.place!.query.toolCalls[0]!.text).toContain(PLACE);
    expect((await workoutRow(workoutId)).place).toBe(PLACE);
  });

  it('finish records the untouched plan exercise as skipped with the plan targets (AC-SK-6)', async () => {
    expect((await workoutRow(workoutId)).status).toBe('completed');
    const pullUps = (await exercisesOf(h, workoutId)).find(e => e.exerciseId === PULL_UPS_ID);
    expect(pullUps).toMatchObject({ status: 'skipped', targetSets: 3, targetReps: '6-8' });
    expect(pullUps!.sets).toEqual([]);
  });

  it('the touched exercise ends completed with its two sets', async () => {
    const benchEx = (await exercisesOf(h, workoutId)).find(e => e.exerciseId === BENCH_ID)!;
    expect(benchEx.status).toBe('completed');
    expect(benchEx.sets).toHaveLength(2);
  });

  it("the next day's workout opening context reads the skip in the pull-ups history (AC-SK-6)", () => {
    expect(s.day2!.mode).toBe('workout');
    const lines = contextOf(s.day2!.query).split('\n');
    const headerAt = lines.findIndex(l => l.startsWith('Pull-ups (today'));
    expect(headerAt).toBeGreaterThan(-1);
    const pullUpsLine = lines[headerAt + 1] ?? '';
    expect(pullUpsLine).toMatch(/^- skipped .*Sep 20 \(planned, not done\)$/);
    expect(pullUpsLine).not.toContain('no earlier record');
  });

  it('consumed the whole script', () => {
    expect(h.fake.exhausted).toBe(true);
  });
});
