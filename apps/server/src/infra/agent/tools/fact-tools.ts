/**
 * Fact MCP tools for the Claude Agent SDK runtime (claude-runtime-r1 T5, T11e): `manage_fact`, `list_facts`. The user
 * id and the run clock are closed over. Business logic lives in `../ops`.
 */
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { CONVERSATION_FACT_CATEGORIES, type IUserFactsService } from '@domain/user/ports';

import { listFactsOp } from '@infra/agent/ops/list-facts.op';
import { manageFactOp } from '@infra/agent/ops/manage-fact.op';
import { guarded, outcomeText, reply } from '@infra/agent/tools/tool-support';

import { createLogger } from '@shared/logger';

const log = createLogger('fact-tools');

export interface FactToolDeps {
  userFactsService: IUserFactsService;
  /** The run clock: fact lifetimes are computed from it. */
  now: () => Date;
}

export interface FactToolsParams {
  userId: string;
  deps: FactToolDeps;
}

export function buildFactTools({ userId, deps }: FactToolsParams) {
  const manageFact = tool(
    'manage_fact',
    'Save, retract or delete a durable fact about the user. Save with factId corrects an active fact in place; retract/delete take factId from list_facts or factQuery.',
    {
      operation: z.enum(['save', 'retract', 'delete']),
      factId: z
        .string()
        .uuid()
        .optional()
        .describe('save: id of an active fact to correct in place (from list_facts); retract/delete: the target fact.'),
      factQuery: z.string().min(3).optional().describe('Distinctive words of the fact, when no factId is known.'),
      category: z.enum(CONVERSATION_FACT_CATEGORIES).optional().describe('save: fact category.'),
      fact: z.string().min(3).optional().describe('save: the fact in one sentence.'),
      muscleGroup: z.string().optional(),
      durability: z.enum(['permanent', 'long_term', 'short']).optional().describe('save: how long the fact holds.'),
      ttlDays: z.number().int().positive().optional().describe('save, short: days until expiry (1-14).'),
      reviewInDays: z.number().int().positive().optional().describe('save, long_term: days until re-asking (14-182).'),
      phaseNote: z.string().optional(),
      onExpiry: z.enum(['forget', 'ask_once']).optional().describe('save, short: what happens on expiry.'),
      context: z.string().optional().describe('save: how the fact was learned.'),
      explicitPermanent: z.boolean().optional().describe('save, permanent: the user stated irreversibility.'),
      supersedesFactId: z.string().uuid().optional().describe('save: id of a closed fact this new statement replaces.'),
    },
    args =>
      guarded(log, { userId }, 'manage_fact', async () => {
        const outcome = await manageFactOp(deps, { userId, now: deps.now() }, args);
        return reply(outcomeText(outcome), !outcome.ok && outcome.kind !== 'user_error');
      }),
  );

  const listFacts = tool(
    'list_facts',
    'List the durable facts remembered about the user, each with its id.',
    { includeArchived: z.boolean().optional().describe('Include closed facts with their closure reason.') },
    args =>
      guarded(log, { userId }, 'list_facts', async () => {
        const outcome = await listFactsOp(deps, { userId, now: deps.now() }, args);
        return reply(outcomeText(outcome), !outcome.ok);
      }),
  );

  return [manageFact, listFacts];
}
