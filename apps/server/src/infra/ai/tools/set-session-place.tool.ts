/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { tool } from '@langchain/core/tools';
import { z } from 'zod';

import { ok, systemError } from '@domain/conversation/tool-outcome';
import type { ITrainingService } from '@domain/training/ports';

import { setPlaceOp } from '@infra/agent/ops/set-place.op';
import { sessionIdOf, userIdOf } from '@infra/ai/tools/format-exercise-summary';

import { createLogger } from '@shared/logger';

const log = createLogger('training-tools');

export interface SetSessionPlaceToolDeps {
  trainingService: ITrainingService;
}

/**
 * set-kind plan Task 2 (D6): the narrow "I'm at a different gym today" tool — writes
 * `workout_sessions.place` for the ACTIVE session, in the user's own words. No inference, no
 * asking: the model calls it only when the user named or corrected the place themselves
 * (the prompt's v8 TOOLS entry says exactly this).
 */
export function buildSetSessionPlaceTool(deps: SetSessionPlaceToolDeps) {
  return tool(
    async (input, config) => {
      const userId = userIdOf(config) ?? '';
      const sessionId = sessionIdOf(config);
      if (!sessionId) {
        log.error({ userId }, 'set_session_place called without active sessionId');
        return systemError('No active training session found. Cannot set place.');
      }

      const outcome = await setPlaceOp(deps, { userId, sessionId }, input);
      // This tool requests no state change: a plain outcome, with the instruction for the model on success.
      return outcome.ok ? ok(`${outcome.summary} Acknowledge it briefly in the user's language.`) : outcome;
    },
    {
      name: 'set_session_place',
      description: [
        "Record where today's training session is happening.",
        'Call when the user names or corrects the place (e.g. "я сегодня в другом зале", "мы сегодня в Fitness House"), typically after the session already started.',
        "Provide place as free text in the user's own words.",
        'Do NOT bring this up on your own.',
      ].join(' '),
      schema: z.object({
        place: z
          .string()
          .min(1)
          .describe("Where the session happens, in the user's own words (e.g. 'дома', 'Fitness House на Ленина')."),
      }),
    },
  );
}
