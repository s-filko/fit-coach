/**
 * Set edit and delete by exercise id + set number through coach turns (claude-runtime-r1 T8a; the chat-level port of
 * scenarios/set-edit and journey l-correction): three sets in one `log_sets` call, "set 2 was 65" → `edit_set`, "drop
 * set 2" → `delete_set` (the other sets keep their numbers), each reply the stored state; another user's workout id is
 * unreachable from coach mode and nothing of it changes. The service-level suite scenarios/set-edit stays as it is.
 * FI: EDIT-01, EDIT-02, EDIT-04, EDIT-07, WRK-02.
 */
import { seedWorkout, strengthSet } from '../../../../helpers/seed-training';

import {
  advance,
  BENCH_ID,
  buildCoachTurnHarness,
  type CoachTurnHarness,
  exercisesOf,
  MIN,
  newUser,
  useClock,
} from '../coach-turn-harness';

import { turn, type TurnOutcome } from './journey-world';

const T0 = new Date('2026-12-06T09:00:00.000Z');

describe('AC-CR1-8a — set edit / delete by exercise + set number through coach turns', () => {
  let h: CoachTurnHarness;
  let workoutId: string;
  let otherWorkoutId: string;
  const s: Record<string, TurnOutcome> = {};

  const weights = async (id: string) =>
    (await exercisesOf(h, id))
      .flatMap(e => e.sets)
      .map(set => ({ n: set.setNumber, weight: (set.setData as { weight?: number }).weight }));

  beforeAll(async () => {
    useClock(T0);
    h = buildCoachTurnHarness();
    const userId = await newUser(h, 'edit_owner');
    workoutId = (
      await seedWorkout(userId, {
        key: 'upper_a',
        status: 'in_progress',
        startedAt: new Date(Date.now() - 5 * MIN),
      })
    ).id;
    const otherId = await newUser(h, 'edit_other');
    otherWorkoutId = (
      await seedWorkout(otherId, {
        key: 'upper_a',
        status: 'completed',
        startedAt: new Date(Date.now() - 26 * 60 * MIN),
        exercises: [
          {
            exerciseId: BENCH_ID,
            sets: [strengthSet(10, 80), strengthSet(10, 90)],
          },
        ],
      })
    ).id;

    s.log = await turn(h, userId, 'bench: 50, 60 and 70 for 10', [
      {
        use: {
          tool: 'log_sets',
          input: { sets: [50, 60, 70].map(weight => ({ exerciseId: BENCH_ID, reps: 10, weight })) },
        },
      },
      { say: 'Three sets logged.' },
    ]);
    advance(2 * MIN);
    s.edit = await turn(h, userId, 'set 2 was 65', [
      { use: { tool: 'edit_set', input: { exerciseId: BENCH_ID, setNumber: 2, weight: 65 } } },
      { say: 'Set 2 is 65 kg now.' },
    ]);
    advance(2 * MIN);
    s.del = await turn(h, userId, 'drop set 2, I did not do it', [
      { use: { tool: 'delete_set', input: { exerciseId: BENCH_ID, setNumber: 2 } } },
      { say: 'Set 2 removed.' },
    ]);

    const intruder = await newUser(h, 'edit_intruder');
    s.cross = await turn(h, intruder, 'change set 2 of that workout to 1 kg', [
      {
        use: { tool: 'edit_set', input: { workoutId: otherWorkoutId, exerciseId: BENCH_ID, setNumber: 2, weight: 1 } },
      },
      { say: 'I cannot find that workout.' },
    ]);
  });

  afterAll(() => {
    jest.useRealTimers();
    h.dispose();
  });

  it('three sets in one call are stored in order', () => {
    expect(s.log!.query.toolCalls[0]).toMatchObject({ tool: 'log_sets', isError: false });
    expect(s.log!.query.toolCalls[0]!.text).toContain('  Set 3: 10 reps @ 70 kg');
  });

  it('edit_set changes the named set only; the reply shows before, after and the snapshot', () => {
    const reply = s.edit!.query.toolCalls[0]!;
    expect(reply.isError).toBe(false);
    expect(reply.text).toContain('Before: 10 reps @ 60 kg');
    expect(reply.text).toContain('After: 10 reps @ 65 kg');
    expect(reply.text).toContain('  Set 2: 10 reps @ 65 kg');
  });

  it('delete_set removes the named set; the other sets keep their numbers', async () => {
    expect(s.del!.query.toolCalls[0]!.isError).toBe(false);
    expect(await weights(workoutId)).toEqual([
      { n: 1, weight: 50 },
      { n: 3, weight: 70 },
    ]);
  });

  it("another user's workout id is not found from coach mode and nothing of it changes", async () => {
    expect(s.cross!.mode).toBe('coach');
    const reply = s.cross!.query.toolCalls[0]!;
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/not found/i);
    expect(reply.text).not.toContain('90 kg');
    expect(await weights(otherWorkoutId)).toEqual([
      { n: 1, weight: 80 },
      { n: 2, weight: 90 },
    ]);
  });

  it('consumed the whole script', () => {
    expect(h.fake.exhausted).toBe(true);
  });
});
