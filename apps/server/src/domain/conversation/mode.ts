/**
 * The three coach modes of the Claude Agent SDK runtime (claude-runtime-r1): which system prompt, toolset and
 * `<context>` a turn gets. The user's mode is derived from their state on every turn (`deriveMode`, T8a).
 */
export const COACH_MODES = ['onboarding', 'coach', 'workout'] as const;

export type CoachMode = (typeof COACH_MODES)[number];

/** The user's state a turn's mode is derived from. */
export interface ModeState {
  needsRegistration: boolean;
  /** A workout is `in_progress` (a workout prepared in the app, `planning`, is not). */
  workoutInProgress: boolean;
}

/** An unfinished registration → onboarding; otherwise a workout in progress → workout; otherwise coach (T8a). */
export function deriveMode(state: ModeState): CoachMode {
  if (state.needsRegistration) {
    return 'onboarding';
  }
  return state.workoutInProgress ? 'workout' : 'coach';
}
