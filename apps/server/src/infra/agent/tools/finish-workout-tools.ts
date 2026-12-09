/**
 * `finish_workout` MCP tool for the Claude Agent SDK runtime (claude-runtime-r1 T5, AC-CR1-5): completes the active
 * workout and returns its final `# Today` snapshot. User and workout ids are closed over. Logic lives in
 * `../ops/finish-workout.op`.
 */
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import type { ITrainingService } from '@domain/training/ports';

import { finishWorkoutOp } from '@infra/agent/ops/finish-workout.op';
import { guarded, outcomeText, reply, todaySnapshot } from '@infra/agent/tools/tool-support';

import { createLogger } from '@shared/logger';

const log = createLogger('finish-workout-tools');

export interface FinishWorkoutToolDeps {
  trainingService: ITrainingService;
  /** The run clock: staleness of the workout is judged from it. */
  now: () => Date;
}

export interface FinishWorkoutToolsParams {
  userId: string;
  sessionId: string;
  deps: FinishWorkoutToolDeps;
}

export function buildFinishWorkoutTools({ userId, sessionId, deps }: FinishWorkoutToolsParams) {
  const finishWorkout = tool(
    'finish_workout',
    'Complete the workout.',
    { feedback: z.string().optional().describe('Workout feedback from the user.') },
    args =>
      guarded(log, { sessionId }, 'finish_workout', async () => {
        const outcome = await finishWorkoutOp(deps, { userId, sessionId, now: deps.now() }, args);
        return reply(`${outcomeText(outcome)}\n\n${await todaySnapshot(deps.trainingService, sessionId)}`, !outcome.ok);
      }),
  );

  return [finishWorkout];
}
