/**
 * Workout MCP tools for the Claude Agent SDK runtime (claude-runtime-r1 T5, AC-CR1-5).
 *
 * userId and sessionId are closed over — no tool schema carries them. Every write returns the stored state as the
 * `# Today` snapshot (T4); a partial failure in `log_sets` is an error reply that states which items were stored and
 * why the rest were not. Tool replies state facts only. The set, fact and search tools are the shared builders in
 * `./tools`; business logic lives in `./ops` and is shared with the LangGraph tools until those are deleted.
 */
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import type {
  IEmbeddingService,
  IExerciseRepository,
  ITrainingService,
  IWorkoutSessionRepository,
} from '@domain/training/ports';
import type { IUserFactsService } from '@domain/user/ports';

import { MCP_SERVER_NAME } from '@infra/agent/agent-sdk.runtime';
import { finishWorkoutOp } from '@infra/agent/ops/finish-workout.op';
import { buildFactTools } from '@infra/agent/tools/fact-tools';
import { buildSearchTools } from '@infra/agent/tools/search-tools';
import { buildSetTools } from '@infra/agent/tools/set-tools';
import { guarded, outcomeText, reply, todaySnapshot } from '@infra/agent/tools/tool-support';

import { createLogger } from '@shared/logger';

const log = createLogger('workout-tools');

export const WORKOUT_TOOL_NAMES = [
  'log_sets',
  'edit_set',
  'delete_set',
  'get_today',
  'get_history',
  'search_exercises',
  'finish_workout',
  'manage_fact',
  'list_facts',
] as const;

/** Exact names for `CoachTurn.allowedTools`. */
export const WORKOUT_ALLOWED_TOOLS: readonly string[] = WORKOUT_TOOL_NAMES.map(n => `mcp__${MCP_SERVER_NAME}__${n}`);

export interface WorkoutToolDeps {
  trainingService: ITrainingService;
  exerciseRepository: IExerciseRepository;
  workoutSessionRepo: IWorkoutSessionRepository;
  embeddingService: IEmbeddingService;
  userFactsService: IUserFactsService;
  /** The run clock: relative dates and fact lifetimes are computed from it. */
  now: () => Date;
  timezone: string | null;
}

export interface WorkoutToolsParams {
  userId: string;
  sessionId: string;
  deps: WorkoutToolDeps;
}

export function buildWorkoutTools({ userId, sessionId, deps }: WorkoutToolsParams) {
  const setTools = buildSetTools({ scope: { kind: 'active', userId, workoutId: sessionId }, deps });

  const getToday = tool('get_today', "Return today's workout: exercises with their logged sets.", {}, () =>
    guarded(log, { sessionId }, 'get_today', async () => reply(await todaySnapshot(deps.trainingService, sessionId))),
  );

  const finishWorkout = tool(
    'finish_workout',
    'Complete the workout.',
    { feedback: z.string().optional().describe('Workout feedback from the user.') },
    args =>
      guarded(log, { sessionId }, 'finish_workout', async () => {
        const outcome = await finishWorkoutOp(deps, { userId, sessionId }, args);
        return reply(`${outcomeText(outcome)}\n\n${await todaySnapshot(deps.trainingService, sessionId)}`, !outcome.ok);
      }),
  );

  return [...setTools, getToday, ...buildSearchTools({ deps }), finishWorkout, ...buildFactTools({ userId, deps })];
}
