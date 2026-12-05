/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { tool } from '@langchain/core/tools';
import { z } from 'zod';

import type { IEmbeddingService, IExerciseRepository } from '@domain/training/ports';

import { CATEGORIES, EQUIPMENT, MUSCLE_GROUPS, searchExercisesOp } from '@infra/agent/ops/search-exercises.op';

export interface SearchExercisesToolDeps {
  embeddingService: IEmbeddingService;
  exerciseRepository: IExerciseRepository;
}

const SEARCH_EXERCISES_DESCRIPTION = [
  'Search the exercise catalog using semantic (meaning-based) vector search.',
  'Use this tool whenever you need to find exercises — during plan creation, session planning, or training.',
  'The query should be a short English description of what you are looking for.',
  'Examples: "chest compound barbell press", "leg bodyweight squat beginner", "cardio low impact home".',
  'Apply filters (category, equipment, muscleGroup) when the context clearly constrains the search.',
  'You may call this tool multiple times in a single response to search for different muscle groups.',
  'Results include exercise IDs — always use these exact IDs when referencing exercises in other tools.',
].join(' ');

export function buildSearchExercisesTool(deps: SearchExercisesToolDeps) {
  const { embeddingService, exerciseRepository } = deps;

  return tool(async input => searchExercisesOp({ embeddingService, exerciseRepository }, input), {
    name: 'search_exercises',
    description: SEARCH_EXERCISES_DESCRIPTION,
    schema: z.object({
      query: z
        .string()
        .describe('English description of the exercises you are looking for. E.g. "chest compound barbell".'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe('Maximum number of results to return (default: 10, max: 20).'),
      category: z
        .enum(CATEGORIES)
        .optional()
        .describe('Filter by exercise category: compound, isolation, cardio, functional, mobility.'),
      equipment: z
        .enum(EQUIPMENT)
        .optional()
        .describe('Filter by required equipment: barbell, dumbbell, bodyweight, machine, cable, none.'),
      muscleGroup: z
        .enum(MUSCLE_GROUPS)
        .optional()
        .describe('Filter to exercises that involve this muscle group (primary or secondary).'),
    }),
  });
}
