/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { tool } from '@langchain/core/tools';
import { z } from 'zod';

import { systemError } from '@domain/conversation/tool-outcome';
import type { ITrainingService } from '@domain/training/ports';

import { finishWorkoutOp } from '@infra/agent/ops/finish-workout.op';
import { sessionIdOf, userIdOf } from '@infra/ai/tools/format-exercise-summary';

import { createLogger } from '@shared/logger';

const log = createLogger('training-tools');

export interface FinishTrainingToolDeps {
  trainingService: ITrainingService;
}

export function buildFinishTrainingTool(deps: FinishTrainingToolDeps) {
  const { trainingService } = deps;

  return tool(
    async (input, config) => {
      const userId = userIdOf(config) ?? '';
      const sessionId = sessionIdOf(config);
      if (!sessionId) {
        log.error({ userId }, 'finish_training called without active sessionId');
        return systemError('No active training session found. Cannot complete session.');
      }

      const outcome = await finishWorkoutOp({ trainingService }, { userId, sessionId }, input);
      if (!outcome.ok) {
        return outcome;
      }
      return {
        outcome,
        update: {
          pendingTransition: {
            toPhase: 'chat',
            reason: 'training_completed',
          },
        },
      };
    },
    {
      name: 'finish_training',
      description: [
        'Complete the training session and return to chat.',
        'Call when: (1) user confirms they are done training, OR (2) session is stale and user wants to move on.',
        'Do NOT call before explicit user confirmation or clear intent to start a new topic.',
      ].join(' '),
      schema: z.object({
        feedback: z.string().optional().describe('Optional session feedback from the user.'),
      }),
    },
  );
}
