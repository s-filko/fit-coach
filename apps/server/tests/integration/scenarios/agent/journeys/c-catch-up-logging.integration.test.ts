/**
 * Journey C on the agent runtime (claude-runtime-r1 T8a; ported from scenarios/c-catch-up-logging, BUG-053 shape):
 * a workout with two bench sets and a text-only rest question, then a 3.5 h pause. The catch-up message first
 * auto-closes the stale workout (completed at its last activity, reason `timeout`), so it runs in coach mode; the coach
 * adds the forgotten pull-ups to that finished workout with `log_sets` and the workout id its opening context lists
 * (T11d: the workout stays completed, its times unchanged, each set retro-dated at last activity + 5 min). Both
 * catch-up wordings share every step except that text.
 *
 * Changed by design: `edit_last_workout` is replaced by the set tools with a past workout id (FI-EDIT-05, T11d); the
 * three single-set calls become one `log_sets` call of three sets (FI-WRK-02). Not ported: phase assertions (D10, D12).
 * FI: WRK-10, EDIT-05, FIN-04, MEM-02.
 */
import { RETRO_SET_OFFSET_MS } from '@domain/training/session-timing';

import { contextOf, workoutIdIn } from '../../../../helpers/scripted-query';
import {
  advance,
  agentSessionsOf,
  BENCH_ID,
  buildCoachTurnHarness,
  type CoachTurnHarness,
  exercisesOf,
  MIN,
  PULL_UPS_ID,
  runRow,
  useClock,
  workoutRow,
  workoutsOf,
} from '../coach-turn-harness';

import { seedSharedPast, START_UPPER_A, turn, type TurnOutcome } from './journey-world';

const T0 = new Date('2026-09-20T10:00:00.000Z');
const REST_QUESTION = 'how long should I rest between bench sets?';
const REST_ANSWER = 'Rest 2-3 minutes between bench sets.';
const CATCH_UP_REPLY = 'Added pull-ups 3x8 to your last workout. Anything else?';

describe.each([
  ['implicit', 'forgot to add: the last exercise was pull-ups 3x8'],
  ['explicit', 'add to my last workout: pull-ups 3x8'],
])('AC-CR1-8a — journey C — catch-up logging after a pause (%s wording)', (label, catchUpText) => {
  let h: CoachTurnHarness;
  let userId: string;
  let workoutId: string;
  let afterSet2: Awaited<ReturnType<typeof workoutRow>>;
  const s: Record<string, TurnOutcome> = {};

  beforeAll(async () => {
    useClock(T0);
    h = buildCoachTurnHarness();
    ({ userId } = await seedSharedPast(h, `journey_c_${label}`, T0));

    s.start = await turn(h, userId, 'start the upper day', [
      { use: { tool: 'start_workout', input: START_UPPER_A } },
      { say: 'Started.' },
    ]);
    workoutId = workoutIdIn(s.start.query.toolCalls[0]!.text);
    advance(5 * MIN);
    s.set1 = await turn(h, userId, 'bench 80 for 8', [
      { use: { tool: 'log_sets', input: { sets: [{ exerciseId: BENCH_ID, reps: 8, weight: 80 }] } } },
      { say: 'One bench set logged.' },
    ]);
    advance(12 * MIN);
    s.set2 = await turn(h, userId, 'again 80 for 8', [
      { use: { tool: 'log_sets', input: { sets: [{ exerciseId: BENCH_ID, reps: 8, weight: 80 }] } } },
      { say: 'Two sets, one to go.' },
    ]);
    afterSet2 = await workoutRow(workoutId);
    advance(MIN);
    s.rest = await turn(h, userId, REST_QUESTION, [{ say: REST_ANSWER }]);
    advance(3.5 * 60 * MIN);
    s.catchUp = await turn(h, userId, catchUpText, [
      {
        use: {
          tool: 'log_sets',
          input: {
            workoutId,
            sets: [1, 2, 3].map(() => ({ exerciseId: PULL_UPS_ID, reps: 8 })),
          },
        },
      },
      { say: CATCH_UP_REPLY },
    ]);
  });

  afterAll(() => {
    jest.useRealTimers();
    h.dispose();
  });

  it('the rest question is a text-only answer: no tool, the workout untouched', async () => {
    expect(s.rest!.text).toBe(REST_ANSWER);
    expect((await runRow(s.rest!.runId))!.toolCalls ?? []).toEqual([]);
    expect(s.rest!.mode).toBe('workout');
  });

  it('the catch-up message auto-closes the stale workout at its last activity (timeout) and runs in coach mode', async () => {
    const w = await workoutRow(workoutId);
    expect(w.status).toBe('completed');
    expect(w.autoCloseReason).toBe('timeout');
    expect(w.completedAt!.getTime()).toBe(afterSet2.lastActivityAt.getTime());
    expect(w.lastActivityAt.getTime()).toBe(afterSet2.lastActivityAt.getTime());
    expect(w.completedAt!.getTime() - w.startedAt!.getTime()).toBeGreaterThanOrEqual(17 * MIN);
    expect(w.completedAt!.getTime() - w.startedAt!.getTime()).toBeLessThan(18.5 * MIN);
    expect(s.catchUp!.mode).toBe('coach');
    const sessions = await agentSessionsOf(userId);
    expect(sessions.map(x => [x.mode, x.closeReason])).toEqual([
      ['coach', 'mode_change'],
      ['workout', 'mode_change'],
      ['coach', null],
    ]);
  });

  it('the coach opening context names the closed workout by id, marks the auto-close and the 3.5 h gap', () => {
    const seen = contextOf(s.catchUp!.query);
    expect(seen).toContain(`workout id ${workoutId}`);
    expect(seen).toContain('closed automatically after inactivity');
    expect(seen).toContain('The user returns after 3.5 h');
  });

  it('the pull-ups land in that finished workout: it stays completed, no workout is opened', async () => {
    expect(s.catchUp!.text).toBe(CATCH_UP_REPLY);
    expect(((await runRow(s.catchUp!.runId))!.toolCalls as { name: string }[]).map(c => c.name)).toEqual(['log_sets']);
    const exercises = await exercisesOf(h, workoutId);
    expect(exercises.map(e => [e.name, e.sets.length])).toEqual([
      ['Barbell Bench Press', 2],
      ['Pull-ups', 3],
    ]);
    expect(exercises.find(e => e.name === 'Pull-ups')!.status).toBe('completed');
    expect((await workoutsOf(userId)).filter(w => w.status === 'in_progress')).toEqual([]);
    expect((await workoutRow(workoutId)).status).toBe('completed');
  });

  it('the catch-up sets are retro-dated: last activity + 5 min, inside the workout window', async () => {
    const w = await workoutRow(workoutId);
    const pullUps = (await exercisesOf(h, workoutId)).find(e => e.name === 'Pull-ups')!;
    for (const set of pullUps.sets) {
      expect(set.createdAt.getTime() - w.lastActivityAt.getTime()).toBe(RETRO_SET_OFFSET_MS);
    }
  });

  it('consumed the whole script', () => {
    expect(h.fake.exhausted).toBe(true);
  });
});
