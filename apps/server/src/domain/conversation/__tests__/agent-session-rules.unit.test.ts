/**
 * claude-runtime-r1 T7b (AC-CR1-7b, D16): which agent session a turn continues. Pure rules: a mode change or another
 * workout closes the open session; a coach or onboarding session closes after an idle gap longer than 3 h; a workout
 * session never closes on a gap (the stale-workout auto-close covers it). FI: MEM-01, FIN-06.
 */
import type { AgentSession } from '@domain/conversation/ports';

import { COACH_SESSION_GAP_MS, decideSession } from '../agent-session-rules';

const T0 = new Date('2026-12-06T08:00:00.000Z');
const HOUR_MS = 3_600_000;
const at = (ms: number): Date => new Date(T0.getTime() + ms);

const WORKOUT_A = '6f1c2b8e-3d4a-4e5f-9a0b-1c2d3e4f5a6b';
const WORKOUT_B = '0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d';

const open = (over: Partial<AgentSession> = {}): AgentSession => ({
  id: 'b7e2c1d0-4f3a-4b2c-9d8e-7f6a5b4c3d2e',
  userId: 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f',
  mode: 'coach',
  workoutSessionId: null,
  startedAt: T0,
  lastTurnAt: T0,
  closedAt: null,
  closeReason: null,
  note: null,
  jobsFinishedAt: null,
  jobsError: null,
  ...over,
});

describe('AC-CR1-7b — decideSession', () => {
  it('the coach gap is 3 hours', () => {
    expect(COACH_SESSION_GAP_MS).toBe(3 * HOUR_MS);
  });

  it('starts a new session when the user has none open', () => {
    expect(decideSession(null, { mode: 'coach', workoutId: null, now: T0 })).toEqual({ action: 'new' });
  });

  it('resumes a coach session inside the gap', () => {
    expect(decideSession(open(), { mode: 'coach', workoutId: null, now: at(HOUR_MS) })).toEqual({ action: 'resume' });
  });

  it('a coach session idle exactly 3 h is resumed; 1 ms more closes it as gap', () => {
    const session = open();
    expect(decideSession(session, { mode: 'coach', workoutId: null, now: at(COACH_SESSION_GAP_MS) })).toEqual({
      action: 'resume',
    });
    expect(decideSession(session, { mode: 'coach', workoutId: null, now: at(COACH_SESSION_GAP_MS + 1) })).toEqual({
      action: 'close',
      reason: 'gap',
    });
  });

  it('the gap is measured from the last turn, not from the session start', () => {
    const session = open({ startedAt: T0, lastTurnAt: at(5 * HOUR_MS) });
    expect(decideSession(session, { mode: 'coach', workoutId: null, now: at(7 * HOUR_MS) })).toEqual({
      action: 'resume',
    });
  });

  it('an onboarding session closes on the gap too', () => {
    const session = open({ mode: 'onboarding' });
    expect(decideSession(session, { mode: 'onboarding', workoutId: null, now: at(4 * HOUR_MS) })).toEqual({
      action: 'close',
      reason: 'gap',
    });
  });

  it('a workout session never closes on a gap', () => {
    const session = open({ mode: 'workout', workoutSessionId: WORKOUT_A });
    expect(decideSession(session, { mode: 'workout', workoutId: WORKOUT_A, now: at(30 * HOUR_MS) })).toEqual({
      action: 'resume',
    });
  });

  it('closes on a mode change: onboarding to coach, coach to workout, workout to coach after the finish', () => {
    expect(decideSession(open({ mode: 'onboarding' }), { mode: 'coach', workoutId: null, now: at(60_000) })).toEqual({
      action: 'close',
      reason: 'mode_change',
    });
    expect(decideSession(open(), { mode: 'workout', workoutId: WORKOUT_A, now: at(60_000) })).toEqual({
      action: 'close',
      reason: 'mode_change',
    });
    expect(
      decideSession(open({ mode: 'workout', workoutSessionId: WORKOUT_A }), {
        mode: 'coach',
        workoutId: null,
        now: at(60_000),
      }),
    ).toEqual({ action: 'close', reason: 'mode_change' });
  });

  it('a mode change wins over the gap', () => {
    expect(decideSession(open(), { mode: 'workout', workoutId: WORKOUT_A, now: at(10 * HOUR_MS) })).toEqual({
      action: 'close',
      reason: 'mode_change',
    });
  });

  it('closes a workout session when the turn belongs to another workout', () => {
    const session = open({ mode: 'workout', workoutSessionId: WORKOUT_A });
    expect(decideSession(session, { mode: 'workout', workoutId: WORKOUT_B, now: at(60_000) })).toEqual({
      action: 'close',
      reason: 'workout_changed',
    });
  });

  it('a workout session whose workout row was deleted (link nulled) is closed as workout_changed', () => {
    const session = open({ mode: 'workout', workoutSessionId: null });
    expect(decideSession(session, { mode: 'workout', workoutId: WORKOUT_A, now: at(60_000) })).toEqual({
      action: 'close',
      reason: 'workout_changed',
    });
  });
});
