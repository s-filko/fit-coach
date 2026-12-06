/**
 * Stale workout auto-close on the agent runtime (claude-runtime-r1 T8a; ported from
 * scenarios/stale-session-autoclose, BUG-053 / AC-SSA-1/3): a workout left in progress goes idle past 2 h; the user's
 * next message — an ordinary "hi" — closes it through the timeout path (completed, reason `timeout`, completed at the
 * last activity) and is answered in coach mode: the delivered text is the coach's own reply, no catalog notice, no tool
 * call; the coach's opening context carries the auto-close fact and the time gap (FI-CHAT-07 is REPLACED-BY this, D25).
 * FI: FIN-04, CHAT-07.
 */
import { contextOf, workoutIdIn } from '../../../../helpers/scripted-query';
import {
  advance,
  BENCH_ID,
  buildCoachTurnHarness,
  type CoachTurnHarness,
  HOUR,
  MIN,
  runRow,
  useClock,
  workoutRow,
} from '../coach-turn-harness';

import { seedSharedPast, START_UPPER_A, turn, type TurnOutcome } from './journey-world';

const T0 = new Date('2026-10-08T10:00:00.000Z');
const RETURN_REPLY = 'Hi! Long time no see.';

describe('AC-CR1-8a — stale workout auto-close (BUG-053) on the agent runtime', () => {
  let h: CoachTurnHarness;
  let workoutId: string;
  let setTurn: TurnOutcome;
  let back: TurnOutcome;
  let activityAfterSet: number;

  beforeAll(async () => {
    useClock(T0);
    h = buildCoachTurnHarness();
    const { userId } = await seedSharedPast(h, 'stale', T0);
    const start = await turn(h, userId, 'start upper', [
      { use: { tool: 'start_workout', input: START_UPPER_A } },
      { say: 'Started.' },
    ]);
    workoutId = workoutIdIn(start.query.toolCalls[0]!.text);
    advance(5 * MIN);
    setTurn = await turn(h, userId, 'bench 80 for 8', [
      { use: { tool: 'log_sets', input: { sets: [{ exerciseId: BENCH_ID, reps: 8, weight: 80 }] } } },
      { say: 'Logged! Tell me the next one.' },
    ]);
    activityAfterSet = (await workoutRow(workoutId)).lastActivityAt.getTime();
    advance(3.5 * HOUR - 5 * MIN);
    back = await turn(h, userId, 'hi', [{ say: RETURN_REPLY }]);
  });

  afterAll(() => {
    jest.useRealTimers();
    h.dispose();
  });

  it('the set landed while the workout was live', () => {
    expect(setTurn.mode).toBe('workout');
  });

  it('one message closes the idle workout: completed, reason timeout, at the last activity (the bench set)', async () => {
    const w = await workoutRow(workoutId);
    expect(w.status).toBe('completed');
    expect(w.autoCloseReason).toBe('timeout');
    expect(w.completedAt!.getTime()).toBe(activityAfterSet);
    expect(w.completedAt!.getTime()).toBeLessThan(T0.getTime() + 3 * HOUR);
  });

  it('the message is answered in coach mode with the coach reply, no catalog notice, no tool', async () => {
    expect(back.mode).toBe('coach');
    expect(back.text).toBe(RETURN_REPLY);
    expect((await runRow(back.runId))!.toolCalls ?? []).toEqual([]);
  });

  it('the coach context states the auto-close and the time gap', () => {
    const seen = contextOf(back.query);
    expect(seen).toContain(`workout id ${workoutId}`);
    expect(seen).toContain('closed automatically after inactivity');
    expect(seen).toContain('The user returns after');
  });

  it('consumed the whole script', () => {
    expect(h.fake.exhausted).toBe(true);
  });
});
