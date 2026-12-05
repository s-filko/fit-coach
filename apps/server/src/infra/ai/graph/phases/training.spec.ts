/**
 * Training PhaseSpec (ADR-0013 §4.2). The policy keeps the ADR-0011 protections: priority ordering, log_set batch
 * dedup, error budget 1. Since coach-simplification I1 (AC-CS1-2) the phase runs on `TRAINING_COACH` and the two
 * fact blocks `# Today` / `# History` and remembers this workout only (`memory: 'workout'`). There is no decision
 * engine: the loader reads each exercise's last performances and the client's facts.
 */
import type { StructuredToolInterface } from '@langchain/core/tools';

import { loadWorkoutContext } from '@infra/agent/context/load-context';
import type {
  ConversationGraphDeps,
  LoadInput,
  LoadResult,
  PhasePromptEntry,
  PhaseSpec,
  PromptContextFor,
} from '@infra/ai/graph/phase-spec';
import { TRAINING_HISTORY_V1, TRAINING_TODAY_V1, type TrainingFactsData } from '@infra/ai/prompts/blocks';
import { TRAINING_PROMPT } from '@infra/ai/prompts/phases/training';
import {
  buildCompleteCurrentExerciseTool,
  buildDeleteLastSetsTool,
  buildEditLastWorkoutTool,
  buildFinishTrainingTool,
  buildGetExerciseHistoryTool,
  buildLogSetTool,
  buildSearchExercisesTool,
  buildSetSessionPlaceTool,
  buildSharedTools,
  buildUpdateLastSetTool,
} from '@infra/ai/tools';

import { type ToolPolicy, TRAINING_TOOL_PRIORITY } from '../tool-policy';

/** What the training turn renders: the facts blocks' data, loaded by `loadWorkoutContext`. */
export type TrainingData = TrainingFactsData;

/**
 * The ADR-0011 policy over the phase's toolset. Prompt-caching plan D4: no availability filter any more — the
 * tool list is part of the cached request prefix, so every training tool is always bound; the BUG-008 Plan A rule
 * (no delete/update before the current exercise has a set) is enforced by the tools themselves
 * (`rejectWithoutLoggedSet`, tools/set-preconditions.ts) and comes back as an `llm_error`.
 */
export function buildTrainingToolPolicy(_tools: StructuredToolInterface[]): ToolPolicy {
  return {
    ordering: TRAINING_TOOL_PRIORITY,
    batchDedup: ['log_set'],
    llmErrorBudget: 1,
  };
}

export function buildTrainingSpec(deps: ConversationGraphDeps): PhaseSpec<TrainingData> {
  const { userService, trainingService, exerciseRepository, embeddingService, workoutSessionRepo } = deps;
  const tools = [
    buildSearchExercisesTool({ embeddingService, exerciseRepository }),
    buildGetExerciseHistoryTool({ trainingService, exerciseRepository, workoutSessionRepo }),
    // T7 (AC-PTF-7): TrainingService decides the weight requirement from the exercise's weight_mode.
    buildLogSetTool({ trainingService }),
    buildCompleteCurrentExerciseTool({ trainingService }),
    buildFinishTrainingTool({ trainingService }),
    // set-kind plan Task 2 (D6): "я сегодня в другом зале" — after the start.
    buildSetSessionPlaceTool({ trainingService }),
    buildDeleteLastSetsTool({ trainingService }),
    buildUpdateLastSetTool({ trainingService }),
    buildEditLastWorkoutTool({ trainingService }),
    ...buildSharedTools({ userService, userFacts: deps.userFacts }),
  ];

  return {
    name: 'training',
    prompt: TRAINING_PROMPT as PhasePromptEntry<PromptContextFor<TrainingData>>,
    tools,
    toolPolicy: buildTrainingToolPolicy(tools),
    // ADR-0013 §3.4 table values (D-D — data; P4 reads only `history`). History 16 000 (I1 § 7 Q2): summaries
    // are not rendered in training any more, so a mid-workout budget compaction must not hide early turns.
    budget: { system: 5000, longTerm: 1500, domain: 6000, history: 16000, outputReserve: 2000 },
    memory: 'workout',
    loadContext: async (input: LoadInput, deps: ConversationGraphDeps): Promise<LoadResult<TrainingData>> => {
      if (!input.activeSessionId) {
        return { ok: false, reply: 'training_no_active_session' };
      }
      const session = await deps.trainingService.getSessionDetails(input.activeSessionId);
      if (!session) {
        return { ok: false, reply: 'training_session_not_found' };
      }

      return {
        ok: true,
        data: await loadWorkoutContext(deps, {
          userId: input.userId,
          session,
          now: input.now ?? new Date(),
          coachReplied: input.coachReplied ?? true,
        }),
      };
    },
    contextBlocks: [TRAINING_TODAY_V1, TRAINING_HISTORY_V1],
    modelProfile: 'default',
  };
}
