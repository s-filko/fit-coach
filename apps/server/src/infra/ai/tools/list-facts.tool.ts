/* eslint-disable @typescript-eslint/explicit-function-return-type */
/**
 * list_facts (fact-lifecycle plan Task 2, AC-FL-8): what answers "what do you
 * remember about me" — every ACTIVE fact grouped by category, each with its
 * date, confirmation count and durability class; the archived ones with their
 * closure reason, only when asked. The `## User Facts` prompt block is capped
 * and ordered for steering, not for review, so it cannot serve this. Reads use
 * the run clock (ctx.now): expired facts are already gone.
 */
import { tool } from '@langchain/core/tools';
import { z } from 'zod';

import { userError } from '@domain/conversation/tool-outcome';
import type { IUserFactsService } from '@domain/user/ports';

import { listFactsOp } from '@infra/agent/ops/list-facts.op';
import { ctxOf } from '@infra/ai/graph/state';

import { userIdOf } from './format-exercise-summary';

export interface ListFactsToolDeps {
  userFactsService: IUserFactsService;
}

export function buildListFactsTool(deps: ListFactsToolDeps) {
  const { userFactsService } = deps;

  return tool(
    async (input, config) => {
      const userId = userIdOf(config);
      if (!userId) {
        return userError('Error: could not identify user. Please try again.');
      }
      const { now } = ctxOf(config as never);
      return listFactsOp({ userFactsService }, { userId, now }, input);
    },
    {
      name: 'list_facts',
      description: [
        'List the durable facts remembered about the user — use it to answer "what do you remember about me", and to get a fact\'s id before correcting or retracting it.',
        'Every line starts with the fact\'s id ("- id <uuid>: ..."): copy that id VERBATIM into manage_fact\'s factId — never invent or abbreviate it.',
        'Each fact is listed grouped by category, with its durability class, confirmation count and last-updated date.',
        'When the user asks where a fact came from ("откуда ты это взял"), quote the fact\'s `said: «…»` part EXACTLY, in the user\'s original words; if a fact shows no `said`, say the source is not recorded — never reconstruct or invent a quote.',
        'Set includeArchived=true only when the user asks what used to be remembered: archived facts come with their closure reason.',
      ].join(' '),
      schema: z.object({
        includeArchived: z.boolean().optional().describe('Include archived (closed) facts with their closure reason.'),
      }),
    },
  );
}
