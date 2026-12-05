import { tool } from '@langchain/core/tools';
import { z } from 'zod';

import { userError } from '@domain/conversation/tool-outcome';
import type { IUserService } from '@domain/user/ports';

import { completeRegistrationOp } from '@infra/agent/ops/profile.op';

import { userIdOf } from './format-exercise-summary';

export interface CompleteRegistrationToolDeps {
  userService: IUserService;
}

const COMPLETE_REGISTRATION_DESCRIPTION = [
  'Mark registration as complete and transition the user to the next phase.',
  'Call this ONLY when all 6 profile fields are collected AND the user has explicitly confirmed the summary.',
  'The user must say something like "yes", "correct", "looks good", "ok", etc.',
  'Pass toPhase="plan_creation" if user wants to start training, "chat" if they want to ask questions first.',
].join(' ');

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function buildCompleteRegistrationTool(deps: CompleteRegistrationToolDeps) {
  const { userService } = deps;

  return tool(
    async (input, config) => {
      const userId = userIdOf(config);
      if (!userId) {
        return userError('Error: could not identify user. Please try again.');
      }

      const outcome = await completeRegistrationOp({ userService }, { userId });
      if (!outcome.ok) {
        return outcome;
      }

      // Signal transition — the executor propagates it as a state update
      return {
        outcome,
        update: {
          pendingTransition: {
            toPhase: input.toPhase,
            reason: 'registration_complete',
          },
        },
      };
    },
    {
      name: 'complete_registration',
      description: COMPLETE_REGISTRATION_DESCRIPTION,
      schema: z.object({
        toPhase: z
          .enum(['plan_creation', 'chat'])
          .describe('Next phase: "plan_creation" if user wants to build a plan, "chat" if they want to talk first'),
      }),
    },
  );
}
