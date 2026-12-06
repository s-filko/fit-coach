/**
 * retro-timestamps on the agent runtime (claude-runtime-r1 T8a; ported from scenarios/retro-timestamps, BUG-043 /
 * BUG-053 shape): the workout is started at plan acceptance and the user reaches the gym 3 h later. The empty idle
 * workout is auto-closed at the first set message (completed at its creation moment, never at the gym clock), the
 * message runs in coach mode, and the coach adds the reported set to that finished workout by id: retro-dated (last
 * activity + 5 min), the workout stays completed with its times unchanged.
 *
 * Changed by design: `edit_last_workout` → `log_sets` with the workout id (T11d). FI: WRK-10, FIN-04, EDIT-05.
 */
import { RETRO_SET_OFFSET_MS } from '@domain/training/session-timing';

import { workoutIdIn } from '../../../../helpers/scripted-query';
import {
  advance,
  BENCH_ID,
  buildCoachTurnHarness,
  type CoachTurnHarness,
  exercisesOf,
  MIN,
  runRow,
  useClock,
  workoutRow,
} from '../coach-turn-harness';

import { seedSharedPast, START_UPPER_A, turn, type TurnOutcome } from './journey-world';

const T0 = new Date('2026-09-25T09:00:00.000Z');
const GYM_TEXT = 'bench 80 for 10, set 1';
const GYM_REPLY = 'Your workout closed after the pause; I added the bench set to it.';

describe('AC-CR1-8a — retro-timestamps (BUG-043/BUG-053) on the agent runtime', () => {
  let h: CoachTurnHarness;
  let workoutId: string;
  let startedAtClock: number;
  let gym: TurnOutcome;

  beforeAll(async () => {
    useClock(T0);
    h = buildCoachTurnHarness();
    const { userId } = await seedSharedPast(h, 'retro', T0);
    startedAtClock = Date.now();
    const start = await turn(h, userId, 'yes, the upper day', [
      { use: { tool: 'start_workout', input: START_UPPER_A } },
      { say: 'Started. See you at the gym.' },
    ]);
    workoutId = workoutIdIn(start.query.toolCalls[0]!.text);
    advance(185 * MIN);
    gym = await turn(h, userId, GYM_TEXT, [
      { use: { tool: 'log_sets', input: { workoutId, sets: [{ exerciseId: BENCH_ID, reps: 10, weight: 80 }] } } },
      { say: GYM_REPLY },
    ]);
  });

  afterAll(() => {
    jest.useRealTimers();
    h.dispose();
  });

  it('the gym turn runs in coach mode and adds the set with log_sets; the reply is delivered', async () => {
    expect(gym.mode).toBe('coach');
    expect((await runRow(gym.runId))!.toolCalls as { name: string; isError: boolean }[]).toEqual([
      expect.objectContaining({ name: 'log_sets', isError: false }),
    ]);
    expect(gym.text).toBe(GYM_REPLY);
  });

  it('the idle empty workout is completed by the timeout auto-close at its creation moment, not the gym clock', async () => {
    const w = await workoutRow(workoutId);
    expect(w.status).toBe('completed');
    expect(w.autoCloseReason).toBe('timeout');
    expect(w.completedAt!.getTime()).toBe(Math.max(w.lastActivityAt.getTime(), w.startedAt!.getTime()));
    expect(Math.abs(w.completedAt!.getTime() - startedAtClock)).toBeLessThan(2 * MIN);
  });

  it('the set is in the finished workout, dated last activity + the retro offset; the workout stays completed', async () => {
    const w = await workoutRow(workoutId);
    const sets = (await exercisesOf(h, workoutId)).flatMap(e => e.sets);
    expect(sets).toHaveLength(1);
    expect(sets[0]!.setData).toMatchObject({ type: 'strength', reps: 10, weight: 80 });
    expect(sets[0]!.createdAt.getTime()).toBe(w.lastActivityAt.getTime() + RETRO_SET_OFFSET_MS);
    expect(w.status).toBe('completed');
  });

  it('consumed the whole script', () => {
    expect(h.fake.exhausted).toBe(true);
  });
});
