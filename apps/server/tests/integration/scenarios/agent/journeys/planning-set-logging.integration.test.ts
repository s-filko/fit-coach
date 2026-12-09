/**
 * A set reported before the workout exists (BUG-022, AC-TH-1..4) on the agent runtime (claude-runtime-r1 T8a; ported
 * from scenarios/planning-set-logging): in coach mode, during the proposal, the user reports sets already done. In ONE
 * turn the coach starts the workout (`start_workout`) and logs the sets on it with the workout id from that reply
 * (`log_sets`, SPL-06) before confirming anything: the sets are live (not retro), the workout stays in progress, the
 * turn has one run row with both tool calls, only the closing text is delivered, and the next turn is in workout mode.
 *
 * Changed by design: the same-run phase hand-off (`transition.path`, phase_in/out per hop) is gone — no phases (D10,
 * D12); the coach mode holds both tools. FI: SPL-02, SPL-06, WRK-02.
 */
import { contextOf, workoutIdIn } from '../../../../helpers/scripted-query';
import {
  advance,
  agentSessionsOf,
  BENCH_ID,
  buildCoachTurnHarness,
  type CoachTurnHarness,
  exercisesOf,
  MIN,
  runRow,
  turnsOfRun,
  useClock,
  workoutRow,
} from '../coach-turn-harness';

import { seedSharedPast, START_UPPER_A, turn, type TurnOutcome } from './journey-world';

const T0 = new Date('2026-09-20T10:00:00.000Z');
const SET_REPORT = 'I already did 2 sets of bench, 80 for 12';
const CLOSING_TEXT = 'Logged: 2 x 12 at 80 kg. Pull-ups next?';

describe('AC-CR1-8a — sets reported before the workout exists (BUG-022) on the agent runtime', () => {
  let h: CoachTurnHarness;
  let userId: string;
  let report: TurnOutcome;
  let next: TurnOutcome;
  let workoutId: string;

  beforeAll(async () => {
    useClock(T0);
    h = buildCoachTurnHarness();
    ({ userId } = await seedSharedPast(h, 'planning_sets', T0));
    await turn(h, userId, 'I want to train, upper?', [{ say: 'Upper A: bench 3x8-10, pull-ups 3x6-8. Start?' }]);
    advance(2 * MIN);
    report = await turn(h, userId, SET_REPORT, [
      { use: { tool: 'start_workout', input: START_UPPER_A } },
      {
        use: {
          tool: 'log_sets',
          input: ({ lastText }) => ({
            workoutId: workoutIdIn(lastText),
            sets: [1, 2].map(() => ({ exerciseId: BENCH_ID, reps: 12, weight: 80 })),
          }),
        },
      },
      { say: CLOSING_TEXT },
    ]);
    workoutId = workoutIdIn(report.query.toolCalls[0]!.text);
    advance(3 * MIN);
    next = await turn(h, userId, 'pull-ups 8', [{ say: 'Go.' }]);
  });

  afterAll(() => {
    jest.useRealTimers();
    h.dispose();
  });

  it('one coach turn starts the workout and stores the reported sets on it, live', async () => {
    expect(report.mode).toBe('coach');
    expect(report.query.toolCalls.map(c => [c.tool, c.isError])).toEqual([
      ['start_workout', false],
      ['log_sets', false],
    ]);
    expect(report.query.toolCalls[1]!.text).not.toContain('retro');
    const w = await workoutRow(workoutId);
    expect(w.status).toBe('in_progress');
    const benchEx = (await exercisesOf(h, workoutId)).find(e => e.exerciseId === BENCH_ID)!;
    expect(benchEx.sets.map(s => s.setData)).toEqual([
      expect.objectContaining({ reps: 12, weight: 80 }),
      expect.objectContaining({ reps: 12, weight: 80 }),
    ]);
  });

  it('only the closing text is delivered', () => {
    expect(report.text).toBe(CLOSING_TEXT);
  });

  it('one run row for the turn with both tool calls, mode coach; its transcript holds both calls', async () => {
    const run = (await runRow(report.runId))!;
    expect(run.mode).toBe('coach');
    expect((run.toolCalls as { name: string }[]).map(c => c.name)).toEqual(['start_workout', 'log_sets']);
    const kinds = (await turnsOfRun(report.runId)).map(r => [r.kind, r.kind === 'tool_call' ? r.content : '']);
    expect(kinds.filter(([k]) => k === 'tool_call')).toEqual([
      ['tool_call', 'start_workout'],
      ['tool_call', 'log_sets'],
    ]);
  });

  it('the next turn runs in workout mode on that workout', async () => {
    expect(next.mode).toBe('workout');
    expect(contextOf(next.query)).toContain('# Today');
    const sessions = await agentSessionsOf(userId);
    expect(sessions[sessions.length - 1]).toMatchObject({
      mode: 'workout',
      workoutSessionId: workoutId,
      closedAt: null,
    });
  });

  it('consumed the whole script', () => {
    expect(h.fake.exhausted).toBe(true);
  });
});
