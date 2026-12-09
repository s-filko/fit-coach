/**
 * Profile MCP tools for the Claude Agent SDK runtime (claude-runtime-r1 T11a, AC-CR1-11a). The user id is closed
 * over; no schema carries it. Business logic lives in `../ops/profile.op`.
 */
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import type { IUserService } from '@domain/user/ports';

import { completeRegistrationOp, saveProfileOp } from '@infra/agent/ops/profile.op';
import { guarded, outcomeReply } from '@infra/agent/tools/tool-support';

import { createLogger } from '@shared/logger';

const log = createLogger('profile-tools');

export interface ProfileToolDeps {
  userService: IUserService;
}

export interface ProfileToolsParams {
  userId: string;
  deps: ProfileToolDeps;
}

export function buildProfileTools({ userId, deps }: ProfileToolsParams) {
  const saveProfile = tool(
    'save_profile',
    'Save or change profile fields the user stated. Valid fields are stored, each invalid one is reported. Does not change registration status.',
    {
      age: z.number().optional().describe('Age in years.'),
      gender: z.enum(['male', 'female']).optional(),
      height: z.number().optional().describe('Height in cm.'),
      weight: z.number().optional().describe('Weight in kg.'),
      fitnessLevel: z.enum(['beginner', 'intermediate', 'advanced']).optional(),
      fitnessGoal: z.string().optional().describe("Goal in the user's own words."),
      firstName: z.string().optional().describe('Preferred name.'),
      timezone: z.string().optional().describe('IANA timezone, e.g. "Europe/Berlin".'),
      language: z
        .enum(['ru', 'en'])
        .optional()
        .describe("Reply language: changes the language of the coach's replies. Set only when the user asks for it."),
    },
    args =>
      guarded(log, { userId }, 'save_profile', async () => outcomeReply(await saveProfileOp(deps, { userId }, args))),
  );

  const completeRegistration = tool(
    'complete_registration',
    'Mark registration complete. Refused while a required profile field is missing.',
    {},
    () =>
      guarded(log, { userId }, 'complete_registration', async () =>
        outcomeReply(await completeRegistrationOp(deps, { userId })),
      ),
  );

  return [saveProfile, completeRegistration];
}
