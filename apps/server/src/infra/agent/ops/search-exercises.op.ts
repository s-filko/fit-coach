/** Semantic exercise search — shared by the LangGraph `search_exercises` tool and the agent tool. */
import { ok, type ToolOutcome, userError } from '@domain/conversation/tool-outcome';
import type { IEmbeddingService, IExerciseRepository } from '@domain/training/ports';
import type { MuscleGroup } from '@domain/training/types';

import { createLogger } from '@shared/logger';

const log = createLogger('search-exercises-tool');

export const MUSCLE_GROUPS: [MuscleGroup, ...MuscleGroup[]] = [
  'chest',
  'back_lats',
  'back_traps',
  'shoulders_front',
  'shoulders_side',
  'shoulders_rear',
  'quads',
  'hamstrings',
  'glutes',
  'calves',
  'biceps',
  'triceps',
  'forearms',
  'abs',
  'lower_back',
  'core',
  'cardio_system',
  'full_body',
  'lower_body_endurance',
  'core_stability',
];

export const CATEGORIES = ['compound', 'isolation', 'cardio', 'functional', 'mobility'] as const;
export const EQUIPMENT = ['barbell', 'dumbbell', 'bodyweight', 'machine', 'cable', 'none'] as const;

export interface SearchExercisesInput {
  query: string;
  limit?: number;
  category?: (typeof CATEGORIES)[number];
  equipment?: (typeof EQUIPMENT)[number];
  muscleGroup?: MuscleGroup;
}

export interface SearchExercisesOpDeps {
  embeddingService: IEmbeddingService;
  exerciseRepository: IExerciseRepository;
}

export async function searchExercisesOp(
  deps: SearchExercisesOpDeps,
  input: SearchExercisesInput,
): Promise<ToolOutcome> {
  const { embeddingService, exerciseRepository } = deps;
  try {
    const queryVector = await embeddingService.embed(input.query);

    const results = await exerciseRepository.searchByEmbedding(queryVector, {
      limit: input.limit ?? 10,
      filters: {
        category: input.category,
        equipment: input.equipment,
        muscleGroup: input.muscleGroup,
      },
    });

    if (results.length === 0) {
      // AC-PTF-2: zero matches is a result, not a failure — state the facts only.
      const usedFilters = [
        ['category', input.category],
        ['equipment', input.equipment],
        ['muscleGroup', input.muscleGroup],
      ].filter(([, value]) => value !== undefined);
      const filterLine =
        usedFilters.length > 0 ? ` (filters: ${usedFilters.map(([k, v]) => `${k}=${v}`).join(', ')})` : '';
      return ok(`0 exercises match "${input.query}"${filterLine}`);
    }

    const lines = results.map(ex => {
      const primary = ex.muscleGroups
        .filter(m => m.involvement === 'primary')
        .map(m => m.muscleGroup)
        .join(', ');
      const secondary = ex.muscleGroups
        .filter(m => m.involvement === 'secondary')
        .map(m => m.muscleGroup)
        .join(', ');
      const muscles = [primary && `primary: ${primary}`, secondary && `secondary: ${secondary}`]
        .filter(Boolean)
        .join(' | ');
      return [
        `ID:${ex.id}`,
        ex.name,
        ex.category,
        `equipment: ${ex.equipment}`,
        muscles,
        `complexity: ${ex.complexity}`,
      ].join(' | ');
    });

    log.debug({ query: input.query, count: results.length }, 'search_exercises completed');

    return ok(`Found ${results.length} exercises:\n${lines.join('\n')}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error({ err, query: input.query }, 'search_exercises failed');
    return userError(`Error searching exercises: ${message}`);
  }
}
