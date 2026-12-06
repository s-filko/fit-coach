/**
 * Warm-up vs working sets through workout turns (claude-runtime-r1 T8a; ported from scenarios/set-kind, AC-SK-1/2):
 * two warm-up sets and one working set of bench press against a 3-set plan target. `session_sets.set_kind` records
 * warmup, warmup, working; the write replies mark the warm-ups `(w/u)` and never the working set.
 *
 * Changed by design: the next turn's `# Today` context line is gone (D23: later turns carry no Today block; in-session
 * state comes back in the tool reply), so AC-SK-2 is asserted on the snapshot of the third write reply.
 * FI: WRK-03.
 */
import { workoutIdIn } from '../../../../helpers/scripted-query';
import {
  advance,
  BENCH_ID,
  buildCoachTurnHarness,
  type CoachTurnHarness,
  exercisesOf,
  MIN,
  useClock,
} from '../coach-turn-harness';

import { seedSharedPast, START_UPPER_A, turn, type TurnOutcome } from './journey-world';

const T0 = new Date('2026-09-20T10:00:00.000Z');

describe('AC-CR1-8a — set kind — warm-up and working sets on the agent runtime', () => {
  let h: CoachTurnHarness;
  let workoutId: string;
  const s: Record<string, TurnOutcome> = {};

  beforeAll(async () => {
    useClock(T0);
    h = buildCoachTurnHarness();
    const { userId } = await seedSharedPast(h, 'set_kind', T0);
    const start = await turn(h, userId, 'start upper', [
      { use: { tool: 'start_workout', input: START_UPPER_A } },
      { say: 'Started.' },
    ]);
    workoutId = workoutIdIn(start.query.toolCalls[0]!.text);
    const set = (weight: number, setKind?: 'warmup') => ({
      sets: [{ exerciseId: BENCH_ID, reps: 10, weight, ...(setKind ? { setKind } : {}) }],
    });
    advance(5 * MIN);
    s.w1 = await turn(h, userId, 'warm-up 40 for 10', [
      { say: 'Warm-up logged.', use: { tool: 'log_sets', input: set(40, 'warmup') } },
      { say: 'Ok.' },
    ]);
    advance(7 * MIN);
    s.w2 = await turn(h, userId, 'another warm-up 40 for 10', [
      { say: 'Another warm-up.', use: { tool: 'log_sets', input: set(40, 'warmup') } },
      { say: 'Ok.' },
    ]);
    advance(9 * MIN);
    s.work = await turn(h, userId, 'working set 60 for 10', [
      { say: 'Working set logged.', use: { tool: 'log_sets', input: set(60) } },
      { say: 'Ok.' },
    ]);
  });

  afterAll(() => {
    jest.useRealTimers();
    h.dispose();
  });

  it('set_kind records warmup, warmup, working in order (AC-SK-1)', async () => {
    const benchEx = (await exercisesOf(h, workoutId)).find(e => e.exerciseId === BENCH_ID)!;
    expect(benchEx.sets.map(x => x.setKind)).toEqual(['warmup', 'warmup', 'working']);
  });

  it('the first warm-up reply marks the set as a warm-up', () => {
    expect(s.w1!.query.toolCalls[0]!.text).toContain('  Set 1: 10 reps @ 40 kg (w/u)');
  });

  it('the working-set reply lists the two warm-ups marked and the working set unmarked (AC-SK-2)', () => {
    const lines = s.work!.query.toolCalls[0]!.text.split('\n');
    expect(lines).toContain('  Set 1: 10 reps @ 40 kg (w/u)');
    expect(lines).toContain('  Set 2: 10 reps @ 40 kg (w/u)');
    const set3 = lines.find(l => l.startsWith('  Set 3:'));
    expect(set3).toBeDefined();
    expect(set3).toContain('10 reps @ 60 kg');
    expect(set3).not.toContain('(w/u)');
  });

  it('delivers the scripted replies (text written with the tool call first)', () => {
    expect(s.w1!.text).toBe('Warm-up logged.\n\nOk.');
    expect(s.work!.text).toBe('Working set logged.\n\nOk.');
  });
});
