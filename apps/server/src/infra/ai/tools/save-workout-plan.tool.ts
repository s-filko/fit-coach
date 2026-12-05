/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { tool } from '@langchain/core/tools';

import { llmError, ok, userError } from '@domain/conversation/tool-outcome';
import type { IExerciseRepository, IWorkoutPlanRepository } from '@domain/training/ports';
import type { IUserFactsService } from '@domain/user/ports';

import { savePlanOp, SavePlanSchema } from '@infra/agent/ops/save-plan.op';
import { ctxOf } from '@infra/ai/graph/state';

import { userIdOf } from './format-exercise-summary';

export interface SaveWorkoutPlanToolDeps {
  workoutPlanRepository: IWorkoutPlanRepository;
  exerciseRepository: IExerciseRepository;
  /** P6 Task 5: hard validation against physical_constraint facts (D-G). */
  userFactsService: IUserFactsService;
}

const SAVE_WORKOUT_PLAN_DESCRIPTION = [
  "Save the user's approved workout plan to the database.",
  'Call this ONLY when the user has explicitly approved the complete plan.',
  'Do NOT call this during discussion, proposal, or refinement.',
  'All fields (sessionTemplates, recoveryGuidelines, progressionRules) must be complete.',
].join(' ');

export function buildSaveWorkoutPlanTool(deps: SaveWorkoutPlanToolDeps) {
  const { workoutPlanRepository, exerciseRepository, userFactsService } = deps;

  return tool(
    async (input, config) => {
      const userId = userIdOf(config);
      if (!userId) {
        return userError('Error: could not identify user. Please try again.');
      }

      const result = await savePlanOp(
        { workoutPlanRepository, exerciseRepository, userFactsService },
        { userId, now: ctxOf(config as never).now },
        input,
      );
      if (result.status === 'rejected') {
        return result.outcome;
      }
      if (result.status === 'unknown_ids') {
        return llmError(
          `Invalid exerciseId(s): ${[...new Set(result.unknown.map(e => e.exerciseId))].join(', ')}. These IDs do not exist in the exercise catalog. ` +
            'Use search_exercises to find valid exercise IDs.',
        );
      }
      const { advisory } = result;

      return {
        outcome: ok(
          advisory === null
            ? 'Plan saved. Now write a brief confirmation to the user in their language — congratulate them and say you are ready to start training.'
            : `Plan saved.\n${advisory}\nThen write a brief confirmation to the user in their language.`,
        ),
        update: {
          pendingTransition: {
            toPhase: 'chat',
            reason: 'plan_creation_complete',
          },
        },
      };
    },
    {
      name: 'save_workout_plan',
      description: SAVE_WORKOUT_PLAN_DESCRIPTION,
      schema: SavePlanSchema,
    },
  );
}
