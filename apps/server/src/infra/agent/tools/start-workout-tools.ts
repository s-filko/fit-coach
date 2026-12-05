/**
 * `start_workout` MCP tool for the Claude Agent SDK runtime (claude-runtime-r1 T11c, AC-CR1-11c, D17, D26). The
 * user id and the run clock are closed over. Business logic lives in `../ops/start-workout.op`.
 */
import { tool } from '@anthropic-ai/claude-agent-sdk';

import type {
  IEmbeddingService,
  IExerciseRepository,
  ITrainingService,
  IWorkoutPlanRepository,
} from '@domain/training/ports';
import type { IUserFactsService } from '@domain/user/ports';

import { unknownIdsOutcome } from '@infra/agent/ops/plan-exercises.op';
import { StartTrainingSessionSchema, startWorkoutOp } from '@infra/agent/ops/start-workout.op';
import { guarded, outcomeReply, reply, todaySnapshot } from '@infra/agent/tools/tool-support';

import { createLogger } from '@shared/logger';

const log = createLogger('start-workout-tools');

export interface StartWorkoutToolDeps {
  trainingService: ITrainingService;
  workoutPlanRepository: IWorkoutPlanRepository;
  exerciseRepository: IExerciseRepository;
  embeddingService: IEmbeddingService;
  userFactsService: IUserFactsService;
  /** The run clock: constraint lifetimes are computed from it. */
  now: () => Date;
}

export interface StartWorkoutToolsParams {
  userId: string;
  deps: StartWorkoutToolDeps;
}

export function buildStartWorkoutTools({ userId, deps }: StartWorkoutToolsParams) {
  const startWorkout = tool(
    'start_workout',
    'Start a workout now. With the session plan (sessionKey, sessionName, reasoning, exercises, estimatedDuration) it creates a new in-progress workout; ' +
      'with no exercises it begins the workout the user prepared in the app, if there is one. One active workout at a time. ' +
      "Optional place: where the workout happens, in the user's own words, only if the user named it.",
    // Everything optional: a workout prepared in the app needs no plan (the op names what a new workout lacks).
    StartTrainingSessionSchema.partial().shape,
    args =>
      guarded(log, { userId }, 'start_workout', async () => {
        const result = await startWorkoutOp(deps, { userId, now: deps.now() }, args);
        switch (result.status) {
          case 'rejected':
            return outcomeReply(result.outcome);
          case 'unknown_ids':
            return outcomeReply(await unknownIdsOutcome(deps, result.unknown));
          case 'started': {
            const head =
              result.source === 'prepared'
                ? `Began the workout prepared in the app (id: ${result.sessionId}).`
                : `Workout started (id: ${result.sessionId}).`;
            const advisory = result.advisory === null ? '' : `\n${result.advisory}`;
            return reply(`${head}${advisory}\n\n${await todaySnapshot(deps.trainingService, result.sessionId)}`);
          }
        }
      }),
  );

  return [startWorkout];
}
