/**
 * claude-runtime-r1 T7b (AC-CR1-7b, D16): which agent session a turn continues. A mode change or another workout
 * closes the open session; a coach or onboarding session closes after an idle gap longer than 3 h; a workout session
 * never closes on a gap (the stale-workout auto-close covers it).
 */
import type { CoachMode } from './mode';
import type { AgentSession } from './ports/agent-session.ports';

/** Idle time after which a coach or onboarding session is closed (today's episode gap). */
export const COACH_SESSION_GAP_MS = 3 * 60 * 60 * 1000;

export interface SessionTurn {
  mode: CoachMode;
  /** The workout of a workout-mode turn, null otherwise. */
  workoutId: string | null;
  now: Date;
}

export type SessionDecision =
  | { action: 'new' }
  | { action: 'resume' }
  | { action: 'close'; reason: 'mode_change' | 'workout_changed' | 'gap' };

export function decideSession(open: AgentSession | null, turn: SessionTurn): SessionDecision {
  if (open === null) {
    return { action: 'new' };
  }
  if (open.mode !== turn.mode) {
    return { action: 'close', reason: 'mode_change' };
  }
  if (turn.mode === 'workout') {
    return open.workoutSessionId === turn.workoutId
      ? { action: 'resume' }
      : { action: 'close', reason: 'workout_changed' };
  }
  if (turn.now.getTime() - open.lastTurnAt.getTime() > COACH_SESSION_GAP_MS) {
    return { action: 'close', reason: 'gap' };
  }
  return { action: 'resume' };
}
