/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { tool } from '@langchain/core/tools';
import { z } from 'zod';

import type { IExerciseRepository, ITrainingService, IWorkoutSessionRepository } from '@domain/training/ports';

import { exerciseHistoryOp, HISTORY_DEFAULT_LIMIT, HISTORY_MAX_LIMIT } from '@infra/agent/ops/exercise-history.op';
import { ctxOf } from '@infra/ai/graph/state';

import { sessionIdOf, userIdOf } from './format-exercise-summary';

const MAX_LIMIT = HISTORY_MAX_LIMIT;
const DEFAULT_LIMIT = HISTORY_DEFAULT_LIMIT;

export interface GetExerciseHistoryToolDeps {
  trainingService: ITrainingService;
  exerciseRepository: IExerciseRepository;
  workoutSessionRepo: IWorkoutSessionRepository;
}

const GET_EXERCISE_HISTORY_DESCRIPTION = [
  "Look up an exercise's real completed history — use this when the user asks about an exercise that is",
  'not among today\'s exercises (e.g. "how much did I bench last time?" for an exercise',
  "not in today's plan).",
  'Identify the exercise with exerciseId when you have its exact UUID; prefer search_exercises to get an',
  'exact exerciseId over passing exerciseName when you are not sure of the English catalog name.',
  'Returns up to `limit` (default 3, max 5) past performances, newest first, each dated and with its sets.',
  'A plain result saying there is no completed record is normal — never treat it as an error, and never',
  'tell the user they never did the exercise; say it is not in the records.',
].join(' ');

export function buildGetExerciseHistoryTool(deps: GetExerciseHistoryToolDeps) {
  const { trainingService, exerciseRepository, workoutSessionRepo } = deps;

  return tool(
    async (input, config) => {
      const userId = userIdOf(config) ?? '';
      // No active session (should not happen from the training phase, defensive): skip the
      // exclusion rather than pass '' into a uuid-typed ne() filter (close-out review item 5).
      const sessionId = sessionIdOf(config);
      const { user, now } = ctxOf(config as never);
      return exerciseHistoryOp(
        { trainingService, exerciseRepository, workoutSessionRepo },
        { userId, sessionId, now, timezone: user?.timezone ?? null },
        input,
      );
    },
    {
      name: 'get_exercise_history',
      description: GET_EXERCISE_HISTORY_DESCRIPTION,
      schema: z
        .object({
          exerciseId: z
            .string()
            .uuid()
            .optional()
            .describe('Exercise UUID copied verbatim from the session plan or a search_exercises result.'),
          exerciseName: z
            .string()
            .optional()
            .describe(
              'English catalog name of the exercise — use when its exact UUID is not known; resolved in the ' +
                'catalog. Prefer search_exercises → exerciseId when unsure of the exact catalog name.',
            ),
          limit: z
            .number()
            .int()
            .min(1)
            .max(MAX_LIMIT)
            .optional()
            .describe(`Number of past performances to return (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}).`),
        })
        .refine(d => d.exerciseId !== undefined || d.exerciseName !== undefined, {
          message: 'Either exerciseId or exerciseName must be provided',
        }),
    },
  );
}
