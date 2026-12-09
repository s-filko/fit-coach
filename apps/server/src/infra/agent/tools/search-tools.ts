/**
 * `search_exercises` MCP tool for the Claude Agent SDK runtime (claude-runtime-r1 T5, T11e). Business logic lives in
 * `../ops/search-exercises.op`.
 */
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import type { IEmbeddingService, IExerciseRepository } from '@domain/training/ports';

import { CATEGORIES, EQUIPMENT, MUSCLE_GROUPS, searchExercisesOp } from '@infra/agent/ops/search-exercises.op';
import { guarded, outcomeText, reply } from '@infra/agent/tools/tool-support';

import { createLogger } from '@shared/logger';

const log = createLogger('search-tools');

const SEARCH_MAX_LIMIT = 20;

export interface SearchToolDeps {
  exerciseRepository: IExerciseRepository;
  embeddingService: IEmbeddingService;
}

export function buildSearchTools({ deps }: { deps: SearchToolDeps }) {
  const searchExercises = tool(
    'search_exercises',
    'Semantic search of the exercise catalog. Returns exercise ids, names and muscles.',
    {
      query: z.string().describe('Short English description of the exercise.'),
      limit: z.number().int().min(1).max(SEARCH_MAX_LIMIT).optional().describe('Default 10.'),
      category: z.enum(CATEGORIES).optional(),
      equipment: z.enum(EQUIPMENT).optional(),
      muscleGroup: z.enum(MUSCLE_GROUPS).optional(),
    },
    args =>
      guarded(log, {}, 'search_exercises', async () => {
        const outcome = await searchExercisesOp(deps, args);
        return reply(outcomeText(outcome), !outcome.ok && outcome.kind !== 'user_error');
      }),
  );

  return [searchExercises];
}
