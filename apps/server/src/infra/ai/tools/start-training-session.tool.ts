/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { tool } from '@langchain/core/tools';

import type { ConversationPhase } from '@domain/conversation/phases';
import { llmError, ok, userError } from '@domain/conversation/tool-outcome';
import type { IExerciseRepository, ITrainingService, IWorkoutPlanRepository } from '@domain/training/ports';
import type { IUserFactsService } from '@domain/user/ports';

import { checkPlanExercises } from '@infra/agent/ops/plan-exercises.op';
import { createWorkoutSession, StartTrainingSessionSchema } from '@infra/agent/ops/start-workout.op';
import { HANDOFF_REGISTERED_TEXT } from '@infra/ai/graph/handoff';
import { ctxOf } from '@infra/ai/graph/state';

import { userIdOf } from './format-exercise-summary';

export interface StartTrainingSessionToolDeps {
  trainingService: ITrainingService;
  workoutPlanRepository: IWorkoutPlanRepository;
  exerciseRepository: IExerciseRepository;
  /** P6 Task 5: hard validation against physical_constraint facts (D-G). */
  userFactsService: IUserFactsService;
  /**
   * transition-handoff plan Task 1 (D-5): when 'training' is a configured
   * hand-off target, the closing text drops "write a message to the user" —
   * the phase subgraph ends right after this tool, so the model never gets a
   * turn to act on that instruction. Absent/empty = today's wording.
   */
  transitionHandoffTargets?: ReadonlySet<ConversationPhase>;
}

const START_TRAINING_SESSION_DESCRIPTION = [
  'Create a training session with the approved workout plan and transition to the training phase.',
  'Call this ONLY when the user has explicitly approved the session plan and is ready to start.',
  'Do NOT call this during discussion, proposal, or plan refinement.',
  'Include the complete session plan as arguments — it will be stored with the session.',
  // set-kind plan Task 2 (D6): the place argument — recorded only when the user names it.
  'Optional `place`: where the workout happens, free text in the user\'s own words ("дома", "Fitness House на Ленина").',
  'Pass it ONLY if the user named the place themselves — never ask and never guess.',
].join(' ');

export function buildStartTrainingSessionTool(deps: StartTrainingSessionToolDeps) {
  const { trainingService, workoutPlanRepository, exerciseRepository, userFactsService } = deps;
  const isHandoff = deps.transitionHandoffTargets?.has('training') ?? false;

  return tool(
    async (input, config) => {
      const userId = userIdOf(config);
      if (!userId) {
        return userError('Error: could not identify user. Please try again.');
      }

      const check = await checkPlanExercises(
        { exerciseRepository, userFactsService },
        { userId, now: ctxOf(config as never).now },
        input.exercises,
      );
      if (check.status === 'rejected') {
        return check.outcome;
      }
      if (check.status === 'unknown_ids') {
        return llmError(
          `Invalid exerciseId(s): ${[...new Set(check.unknown.map(e => e.exerciseId))].join(', ')}. These IDs do not exist in the exercise catalog. ` +
            'Use search_exercises to find valid exercise IDs, then retry.',
        );
      }
      const { advisory } = check;

      try {
        const session = await createWorkoutSession(
          { trainingService, workoutPlanRepository },
          userId,
          input,
          check.corrected,
          'planning',
        );

        const exerciseCount = input.exercises.length;
        const duration = input.estimatedDuration;
        const closingText = isHandoff
          ? HANDOFF_REGISTERED_TEXT
          : 'Now write a brief energetic message to the user in their language — confirm the session started and motivate them for the workout.';
        return {
          outcome: ok(
            [
              `Session created (ID: ${session.id}).`,
              `${exerciseCount} exercises, est. ${duration} min.`,
              ...(advisory === null ? [] : [`\n${advisory}\n`]),
              closingText,
            ].join(' '),
          ),
          update: {
            pendingTransition: {
              toPhase: 'training',
              reason: 'session_planning_complete',
            },
            activeSessionId: session.id,
          },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown error';
        return userError(`Error creating session: ${message}. Please try again.`);
      }
    },
    {
      name: 'start_training_session',
      description: START_TRAINING_SESSION_DESCRIPTION,
      schema: StartTrainingSessionSchema,
    },
  );
}
