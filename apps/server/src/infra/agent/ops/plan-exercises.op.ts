/**
 * The exercise checks `save_plan` and `start_workout` share (claude-runtime-r1 T11b/T11c), moved out of the
 * LangGraph `save_workout_plan` / `start_training_session` tools: every id exists in the catalog, every entry's name
 * matches its id's catalog row (the stored name is the catalog's), and no PERMANENT physical constraint hits a
 * primary muscle (any other conflict comes back as an advisory).
 */
import { llmError, type ToolOutcome } from '@domain/conversation/tool-outcome';
import type { IEmbeddingService, IExerciseRepository } from '@domain/training/ports';
import type { IUserFactsService } from '@domain/user/ports';

import { searchExercisesOp } from '@infra/agent/ops/search-exercises.op';
import { checkExerciseNamesAgainstCatalog, type NamedExerciseRef } from '@infra/ai/tools/exercise-name-check';
import { guardFactConstraints } from '@infra/ai/tools/fact-constraint-guard';

const CANDIDATES_PER_UNKNOWN_ID = 3;

export interface PlanExerciseDeps {
  exerciseRepository: IExerciseRepository;
  userFactsService: IUserFactsService;
}

export type PlanExerciseCheck<T extends NamedExerciseRef> =
  | {
      status: 'ok';
      /** Same entries and order, names replaced by the catalog's. */ corrected: T[];
      advisory: string | null;
    }
  | { status: 'rejected'; outcome: ToolOutcome }
  | { status: 'unknown_ids'; /** The entries whose id is not in the catalog. */ unknown: T[] };

export async function checkPlanExercises<T extends NamedExerciseRef>(
  deps: PlanExerciseDeps,
  ctx: { userId: string; now: Date },
  entries: readonly T[],
): Promise<PlanExerciseCheck<T>> {
  const uniqueIds = [...new Set(entries.map(e => e.exerciseId))];
  const found = await deps.exerciseRepository.findByIdsWithMuscles(uniqueIds);
  const foundIds = new Set(found.map(e => e.id));
  const unknown = entries.filter(e => !foundIds.has(e.exerciseId));
  if (unknown.length > 0) {
    return { status: 'unknown_ids', unknown };
  }

  const nameCheck = checkExerciseNamesAgainstCatalog(entries, new Map(found.map(e => [e.id, e.name])));
  if (nameCheck.rejection) {
    return { status: 'rejected', outcome: nameCheck.rejection };
  }

  const verdict = await guardFactConstraints(deps.userFactsService, ctx.userId, found, ctx.now);
  if (verdict.rejection) {
    return { status: 'rejected', outcome: verdict.rejection };
  }
  return { status: 'ok', corrected: nameCheck.corrected, advisory: verdict.advisory };
}

/**
 * States which ids are not in the catalog and, for each, the closest catalog rows to the entry's name. Sequential:
 * each lookup embeds its own text.
 */
export async function unknownIdsOutcome(
  deps: { exerciseRepository: IExerciseRepository; embeddingService: IEmbeddingService },
  unknown: readonly NamedExerciseRef[],
): Promise<ToolOutcome> {
  const blocks: string[] = [];
  for (const entry of unknown) {
    const name = entry.exerciseName?.trim();
    if (!name) {
      blocks.push(
        `Unknown exerciseId ${entry.exerciseId}: not in the exercise catalog; the entry has no name to search by.`,
      );
      continue;
    }

    const found = await searchExercisesOp(deps, { query: name, limit: CANDIDATES_PER_UNKNOWN_ID });
    const matches = found.ok ? found.summary : found.message;
    blocks.push(
      `Unknown exerciseId ${entry.exerciseId} ("${name}"): not in the exercise catalog.\nCatalog search for "${name}": ${matches}`,
    );
  }
  return llmError(`Nothing was saved.\n${blocks.join('\n')}`);
}
