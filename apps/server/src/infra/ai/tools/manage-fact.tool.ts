/* eslint-disable @typescript-eslint/explicit-function-return-type */
/**
 * manage_fact (fact-lifecycle plan Task 2, AC-FL-2/AC-FL-3/AC-FL-8): the ONE
 * tool through which the coach controls the user's memory in conversation —
 * save/correct, retract (archive: "no longer true"), delete (archive: "do not
 * store it"). Nothing is ever removed (owner decision 2026-09-21, reversing
 * AC-FL-8's erase): both roads end in an archive and the user hears "deleted" /
 * "closed"; they differ only in the recorded reason, and a deleted fact is not
 * even listed under includeArchived. So the coach never asks the user which
 * one they mean.
 *
 * The tool owns NO numbers: durability bounds and the permanent gate are
 * applied by the port via `resolveLifecycle` (fact-lifecycle.ts). Every
 * time-sensitive call takes the run clock (ctx.now) — never a fresh clock.
 */
import { tool } from '@langchain/core/tools';
import { z } from 'zod';

import { userError } from '@domain/conversation/tool-outcome';
import { CONVERSATION_FACT_CATEGORIES, type IUserFactsService } from '@domain/user/ports';

import { manageFactOp } from '@infra/agent/ops/manage-fact.op';
import { ctxOf } from '@infra/ai/graph/state';

import { userIdOf } from './format-exercise-summary';

export interface ManageFactToolDeps {
  userFactsService: IUserFactsService;
}

const MANAGE_FACT_DESCRIPTION = [
  'Manage the durable facts you remember about the user.',
  'operation "save": store a fact the user just stated, or CORRECT an existing one (same meaning, new details — pass the corrected text).',
  'Pick durability by what the user described: "permanent" only for irreversible conditions (say so only when the user stated it explicitly — otherwise the call is rejected); "long_term" for injuries/recoveries measured in weeks or months (pass reviewInDays and a short phaseNote); "short" for states that resolve in days (pass ttlDays and on_expiry: "forget" for things that certainly pass like soreness or bad sleep, "ask_once" for a tweak or pain under load that may leave a trace).',
  'operation "retract": the user says a fact is no longer true or applies ("that is fine now", "stop using that") — the fact is never used or asked about again.',
  'operation "delete": the user does not want a fact stored ("erase that", "forget it", privacy) — it is never used, asked about or shown again, and you tell the user it was deleted.',
  'If it is unclear whether the user means retract or delete, just pick the closer one — from where they stand both end the same way, so do not ask.',
  'For retract/delete, identify the fact EITHER by factId (copied verbatim from a list_facts line, which starts with "- id <uuid>:") OR by factQuery — the distinctive words of what the user called it (e.g. "lower back"); if several facts match the query you will get their ids back — re-call with the right one. Never tell the user a fact was retracted or deleted unless the tool call succeeded.',
].join(' ');

export function buildManageFactTool(deps: ManageFactToolDeps) {
  const { userFactsService } = deps;

  return tool(
    async (input, config) => {
      const userId = userIdOf(config);
      if (!userId) {
        return userError('Error: could not identify user. Please try again.');
      }
      const { now } = ctxOf(config as never);
      return manageFactOp({ userFactsService }, { userId, now }, input);
    },
    {
      name: 'manage_fact',
      description: MANAGE_FACT_DESCRIPTION,
      schema: z.object({
        operation: z.enum(['save', 'retract', 'delete']).describe('What to do with the fact.'),
        factId: z
          .string()
          .uuid()
          .optional()
          .describe(
            'For retract/delete, and for save when CORRECTING an existing fact: the fact id, verbatim from list_facts.',
          ),
        factQuery: z
          .string()
          .min(3)
          .optional()
          .describe(
            'For retract/delete without a factId: what the user called the fact, in its own distinctive words (e.g. "lower back").',
          ),
        category: z.enum(CONVERSATION_FACT_CATEGORIES).optional().describe('For save: the fact category.'),
        fact: z.string().min(3).optional().describe('For save: the fact in one clear sentence.'),
        muscleGroup: z.string().optional().describe('For save: the muscle group, when the fact is anatomical.'),
        durability: z
          .enum(['permanent', 'long_term', 'short'])
          .optional()
          .describe('For save: how long the fact holds (see the tool description for how to choose).'),
        ttlDays: z.number().int().positive().optional().describe('For save + short: days until it expires (1–14).'),
        reviewInDays: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('For save + long_term: days until you should re-ask about it (14–182).'),
        phaseNote: z.string().optional().describe('For save + long_term: the recovery phase in the user’s words.'),
        onExpiry: z.enum(['forget', 'ask_once']).optional().describe('For save + short: what happens on expiry.'),
        context: z.string().optional().describe('For save: a short "how we learned this".'),
        explicitPermanent: z
          .boolean()
          .optional()
          .describe('For save + permanent: true when the user explicitly stated irreversibility.'),
        supersedesFactId: z
          .string()
          .uuid()
          .optional()
          .describe('For save: id of the CLOSED fact this statement replaces (from list_facts).'),
      }),
    },
  );
}
