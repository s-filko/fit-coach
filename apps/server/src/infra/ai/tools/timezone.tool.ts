import { tool } from '@langchain/core/tools';
import { z } from 'zod';

import { userError } from '@domain/conversation/tool-outcome';
import type { IUserService } from '@domain/user/ports';

import { saveProfileOp } from '@infra/agent/ops/profile.op';

import { userIdOf } from './format-exercise-summary';

export interface TimezoneToolDeps {
  userService: IUserService;
}

/**
 * Shared tool available in all conversation phases.
 * LLM calls it when the user provides their city/timezone and it hasn't been saved yet.
 */
export function buildSaveTimezoneTool(deps: TimezoneToolDeps) {
  const { userService } = deps;

  return tool(
    async (input, config) => {
      const userId = userIdOf(config);
      if (!userId) {
        return userError('Error: could not identify user. Please try again.');
      }

      return saveProfileOp({ userService }, { userId }, { timezone: input.timezone });
    },
    {
      name: 'save_timezone',
      description:
        "Save the user's timezone. Call when the user provides their city or timezone. " +
        'Use IANA format, e.g. "Europe/Berlin", "America/New_York", "Asia/Tokyo".',
      schema: z.object({
        timezone: z.string().describe('IANA timezone string, e.g. "Europe/Berlin"'),
      }),
    },
  );
}
