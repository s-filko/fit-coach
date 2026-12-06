/**
 * The opening `<context>` of a new agent session (claude-runtime-r1 D23): the mode's loader output rendered with the
 * turn's time parts. One builder for the coach turn service and the offline print script.
 */
import type { CoachMode } from '@domain/conversation/mode';
import type { WorkoutSessionWithDetails } from '@domain/training/types';

import {
  type CoachContextDeps,
  loadCoachContext,
  loadWorkoutContext,
  type WorkoutContextDeps,
} from '@infra/agent/context/load-context';
import { renderOpeningContext, type TurnContextInput } from '@infra/ai/prompts/agent/context';

export type OpeningContextDeps = CoachContextDeps & WorkoutContextDeps;

/** The mode of the session and, in workout mode, the workout in progress (loaded with its exercises and sets). */
export interface OpeningContextState {
  mode: CoachMode;
  workout: WorkoutSessionWithDetails | null;
}

export async function buildOpeningContext(
  deps: OpeningContextDeps,
  base: TurnContextInput,
  state: OpeningContextState,
): Promise<string> {
  const { user, now } = base;
  const userId = user.id;
  const { mode, workout } = state;
  switch (mode) {
    case 'onboarding':
      return renderOpeningContext({ ...base, mode });
    case 'coach':
      return renderOpeningContext({ ...base, mode, data: await loadCoachContext(deps, { userId, now }) });
    case 'workout':
      if (workout === null) {
        throw new Error(`Workout mode without a workout in progress (user ${userId})`);
      }
      return renderOpeningContext({
        ...base,
        mode,
        // The opening message is the first the session's model sees: nothing in it was replied to yet.
        data: await loadWorkoutContext(deps, { userId, session: workout, now, coachReplied: false }),
      });
  }
}
