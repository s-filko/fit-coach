/** Exercise history lookup — shared by the LangGraph `get_exercise_history` tool and the agent `get_history` tool. */
import { llmError, ok, systemError, type ToolOutcome } from '@domain/conversation/tool-outcome';
import { ExerciseNotFoundError } from '@domain/training/errors';
import type { IExerciseRepository, ITrainingService, IWorkoutSessionRepository } from '@domain/training/ports';

import { formatExerciseSets } from '@infra/ai/prompts/blocks/set-format';
import { relativeDay } from '@infra/ai/prompts/blocks/training-facts';

import { createLogger } from '@shared/logger';

const log = createLogger('training-tools');

export const HISTORY_DEFAULT_LIMIT = 3;
export const HISTORY_MAX_LIMIT = 5;

export interface ExerciseHistoryOpDeps {
  trainingService: ITrainingService;
  exerciseRepository: IExerciseRepository;
  workoutSessionRepo: IWorkoutSessionRepository;
}

export interface ExerciseHistoryInput {
  exerciseId?: string;
  exerciseName?: string;
  limit?: number;
}

export async function exerciseHistoryOp(
  deps: ExerciseHistoryOpDeps,
  ctx: { userId: string; sessionId: string | null; now: Date; timezone: string | null },
  input: ExerciseHistoryInput,
): Promise<ToolOutcome> {
  const { trainingService, exerciseRepository, workoutSessionRepo } = deps;
  const limit = Math.min(input.limit ?? HISTORY_DEFAULT_LIMIT, HISTORY_MAX_LIMIT);

  let { exerciseId } = input;
  if (!exerciseId) {
    try {
      exerciseId = await trainingService.resolveExerciseIdByName(input.exerciseName!);
    } catch (err) {
      // A genuine miss (nothing resolved) is llm_error — the model can recover via
      // search_exercises. Anything else (DB or embedding failure) is systemic — no retry by
      // the model can fix it (close-out review item 4, mirrors log_set's DB/not-found split).
      if (err instanceof ExerciseNotFoundError) {
        log.warn({ exerciseName: input.exerciseName }, 'get_exercise_history: exercise name not found');
        return llmError(
          `Exercise "${input.exerciseName}" not found in the catalog.`,
          'Call search_exercises to find the correct exercise, then retry with its exerciseId.',
        );
      }
      log.error({ err, exerciseName: input.exerciseName }, 'get_exercise_history: name resolution failed');
      return systemError('Could not resolve the exercise name — a database or embedding error occurred.');
    }
  }

  const exercise = await exerciseRepository.findById(exerciseId);
  const exerciseName = exercise?.name ?? input.exerciseName ?? 'Exercise';

  const performances = await workoutSessionRepo.findRecentPerformancesForExercise(
    ctx.userId,
    exerciseId,
    ctx.sessionId,
    limit,
  );

  if (performances.length === 0) {
    return ok(`no completed record of ${exerciseName}`);
  }

  const blocks = performances.map(p => {
    const when = relativeDay(p.completedAt, ctx.now, ctx.timezone);
    return `${when}\n${formatExerciseSets(p.sessionExercise.sets, p.sessionExercise.userFeedback)}`;
  });

  return ok(
    `${exerciseName} [ID:${exerciseId}] — last ${performances.length} performance(s):\n\n${blocks.join('\n\n')}`,
  );
}
