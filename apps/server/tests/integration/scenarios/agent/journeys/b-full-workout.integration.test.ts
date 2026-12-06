/**
 * Journey B on the agent runtime (claude-runtime-r1 T8a; ported from scenarios/b-full-workout): a full workout,
 * greeting to "thanks", through `CoachTurnService.run` over the real test database. Coach mode greets and proposes
 * from the opening context (plan, recent workouts, recovery), `start_workout` begins the plan's Upper A day, the next
 * turns run in workout mode (`log_sets`: bench ×2, pull-ups ×2, one bench turn carrying text and the tool call in one
 * message), `finish_workout` completes it after 20 minutes, and "thanks" is answered in coach mode again, whose opening
 * context lists the new workout first.
 *
 * Not ported: the phase/transition assertions (`request_transition`, `phaseOut`, `transition`) — phases are gone
 * (D10, D12; the mode is derived per turn). "The previous turn verbatim in the next prompt" (AC-CC-1) is the SDK
 * session's own history (D2) and is not observable through a scripted query; the resume itself is asserted.
 * FI: WRK-01, FIN-01, FIN-06, SPL-02, CHAT-01.
 */
import { contextOf, workoutIdIn } from '../../../../helpers/scripted-query';
import {
  advance,
  agentSessionsOf,
  BENCH_ID,
  buildCoachTurnHarness,
  type CoachTurnHarness,
  MIN,
  PULL_UPS_ID,
  runRow,
  strengthProjection,
  turnsOfRun,
  useClock,
  workoutRow,
} from '../coach-turn-harness';

import { type JourneyWorld, seedSharedPast, START_UPPER_A, turn, type TurnOutcome } from './journey-world';

/** Sunday; the seeded workouts are on Friday (−2 d) and Wednesday (−4 d). */
const T0 = new Date('2026-09-20T10:00:00.000Z');

const GREETING_REPLY = 'Hi Alex! Upper or lower today?';
const PROPOSAL = 'Upper A: bench press 3x8-10, pull-ups 3x6-8. Start?';
const START_REPLY = "Let's go! Start with the bench press: 3 sets of 8-10.";
const LOGGED = 'Logged!';
const AFTER_BENCH_1 = 'Nice, first set done!';
const FINISH_REPLY = 'Great work! Four sets in 20 minutes.';
const THANKS_REPLY = 'Anytime! See you next workout.';

let h: CoachTurnHarness;
let world: JourneyWorld;
let workoutId: string;
/** The workout row right after the start turn. */
let afterStart: Awaited<ReturnType<typeof workoutRow>>;
const steps: Record<string, TurnOutcome> = {};

const bench = { exerciseId: BENCH_ID, reps: 8, weight: 80 };
const pullUp = { exerciseId: PULL_UPS_ID, reps: 8 };

beforeAll(async () => {
  useClock(T0);
  h = buildCoachTurnHarness();
  world = await seedSharedPast(h, 'journey_b', T0);
  const { userId } = world;

  steps.greet = await turn(h, userId, 'hi, I want to train', [{ say: GREETING_REPLY }]);
  advance(MIN);
  steps.propose = await turn(h, userId, "let's do upper", [{ say: PROPOSAL }]);
  advance(MIN);
  steps.start = await turn(h, userId, 'yes, go', [
    { use: { tool: 'start_workout', input: START_UPPER_A } },
    { say: START_REPLY },
  ]);
  workoutId = workoutIdIn(steps.start.query.toolCalls[0]!.text);
  afterStart = await workoutRow(workoutId);
  advance(5 * MIN);
  steps.bench1 = await turn(h, userId, 'bench 80 for 8', [
    { say: LOGGED, use: { tool: 'log_sets', input: { sets: [bench] } } },
    { say: AFTER_BENCH_1 },
  ]);
  advance(5 * MIN);
  steps.bench2 = await turn(h, userId, 'again 80 for 8', [
    { use: { tool: 'log_sets', input: { sets: [bench] } } },
    { say: 'Two bench sets. Pull-ups next?' },
  ]);
  advance(5 * MIN);
  steps.pull1 = await turn(h, userId, 'pull-ups, 8', [
    { use: { tool: 'log_sets', input: { sets: [pullUp] } } },
    { say: 'Pull-ups started.' },
  ]);
  advance(5 * MIN);
  steps.pull2 = await turn(h, userId, 'another 8 pull-ups', [
    { use: { tool: 'log_sets', input: { sets: [pullUp] } } },
    { say: 'Two pull-up sets.' },
  ]);
  steps.finish = await turn(h, userId, 'done for today', [
    { use: { tool: 'finish_workout', input: {} } },
    { say: FINISH_REPLY },
  ]);
  advance(10 * MIN);
  steps.thanks = await turn(h, userId, 'thanks', [{ say: THANKS_REPLY }]);
});

afterAll(() => {
  jest.useRealTimers();
  h.dispose();
});

const toolNames = async (s: TurnOutcome) =>
  ((await runRow(s.runId))!.toolCalls as { name: string }[] | null)?.map(c => c.name) ?? [];

describe('AC-CR1-8a — journey B — a full workout, greeting to finish', () => {
  it('greeting: coach mode; the opening context carries the plan, the recent workouts and the recovery timeline', () => {
    expect(steps.greet!.mode).toBe('coach');
    expect(steps.greet!.text).toBe(GREETING_REPLY);
    const seen = contextOf(steps.greet!.query);
    expect(seen).toContain('=== ACTIVE WORKOUT PLAN ===');
    expect(seen).toContain('Plan: Upper/Lower Split');
    expect(seen).toContain(`[ID:${BENCH_ID}] Barbell Bench Press: 3x8-10`);
    expect(seen).toContain(`workout id ${world.pastLowerId}`);
    expect(seen).toContain(`workout id ${world.pastUpperId}`);
    expect(seen.indexOf(`workout id ${world.pastLowerId}`)).toBeLessThan(
      seen.indexOf(`workout id ${world.pastUpperId}`),
    );
    expect(seen).toContain('=== RECOVERY TIMELINE (muscle groups) ===');
    expect(seen).toMatch(/- quads: .*2d ago \(Fri\)/);
    expect(seen).toMatch(/- chest: .*4d ago \(Wed\)/);
    expect(seen).toContain('Prefers short, direct replies without long intros');
  });

  it('proposal: the same coach session is resumed, no tool runs', async () => {
    expect(steps.propose!.query.options.resume).toBe(steps.greet!.query.options.sessionId);
    expect(steps.propose!.text).toBe(PROPOSAL);
    expect(await toolNames(steps.propose!)).toEqual([]);
  });

  it('start: start_workout creates the in-progress workout with the plan session and the plan exercise ids', async () => {
    expect(await toolNames(steps.start!)).toEqual(['start_workout']);
    expect(steps.start!.text).toBe(START_REPLY);
    const w = afterStart;
    expect(w).toMatchObject({ status: 'in_progress', sessionKey: 'upper_a', planId: world.planId });
    expect(w.startedAt).not.toBeNull();
    const plan = w.sessionPlanJson as { sessionKey: string; exercises: { exerciseId: string }[] };
    expect(plan.sessionKey).toBe('upper_a');
    expect(plan.exercises.map(e => e.exerciseId)).toEqual([BENCH_ID, PULL_UPS_ID]);
  });

  it('bench set 1: workout mode in a new session linked to the workout; text and tool call in one message are both delivered', async () => {
    expect(steps.bench1!.mode).toBe('workout');
    expect(steps.bench1!.text).toBe(`${LOGGED}\n\n${AFTER_BENCH_1}`);
    expect(await toolNames(steps.bench1!)).toEqual(['log_sets']);
    expect(contextOf(steps.bench1!.query)).toContain('# Today');
    const sessions = await agentSessionsOf(world.userId);
    expect(sessions.map(s => [s.mode, s.closeReason])).toEqual([
      ['coach', 'mode_change'],
      ['workout', 'mode_change'],
      ['coach', null],
    ]);
    expect(sessions[1]!.workoutSessionId).toBe(workoutId);
  });

  it('every write reply is the stored state: the second bench reply lists both sets', () => {
    const reply = steps.bench2!.query.toolCalls[0]!.text;
    expect(reply).toContain(`Barbell Bench Press [exercise id: ${BENCH_ID}]`);
    expect(reply).toContain('  Set 1: 8 reps @ 80 kg');
    expect(reply).toContain('  Set 2: 8 reps @ 80 kg');
  });

  it('pull-ups: bench is done by derivation (D3) once pull-ups have a set', () => {
    const reply = steps.pull1!.query.toolCalls[0]!.text;
    expect(reply).toContain(`Barbell Bench Press [exercise id: ${BENCH_ID}] — done`);
    expect(reply).toContain(`Pull-ups [exercise id: ${PULL_UPS_ID}] — in progress`);
  });

  it('finish: the workout is completed after 20 minutes with all four sets in order', async () => {
    expect(await toolNames(steps.finish!)).toEqual(['finish_workout']);
    expect(steps.finish!.text).toBe(FINISH_REPLY);
    const w = await workoutRow(workoutId);
    expect(w.status).toBe('completed');
    expect(w.durationMinutes).toBe(20);
    expect(w.completedAt).not.toBeNull();
    expect(await strengthProjection(h, workoutId)).toEqual([
      {
        exercise: 'Barbell Bench Press',
        sets: [
          { reps: 8, weight: 80 },
          { reps: 8, weight: 80 },
        ],
      },
      { exercise: 'Pull-ups', sets: [{ reps: 8 }, { reps: 8 }] },
    ]);
  });

  it('thanks: coach mode again in a new session; the new workout leads the recent workouts', () => {
    expect(steps.thanks!.mode).toBe('coach');
    expect(steps.thanks!.text).toBe(THANKS_REPLY);
    expect(steps.thanks!.query.options).not.toHaveProperty('resume');
    const seen = contextOf(steps.thanks!.query);
    const newer = seen.indexOf(`workout id ${workoutId}`);
    expect(newer).toBeGreaterThanOrEqual(0);
    expect(seen.indexOf(`workout id ${world.pastLowerId}`)).toBeGreaterThan(newer);
  });

  it('every turn has its transcript rows and run row', async () => {
    for (const s of Object.values(steps)) {
      expect((await turnsOfRun(s.runId)).length).toBeGreaterThan(1);
      expect((await runRow(s.runId))?.outcome).toBe('ok');
    }
  });

  it('consumed the whole script', () => {
    expect(h.fake.exhausted).toBe(true);
  });
});
