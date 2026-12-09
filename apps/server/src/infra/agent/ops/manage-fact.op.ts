/**
 * manage_fact — behind the agent tool (claude-runtime-r1 T5). Fact lifecycle rules
 * (fact-lifecycle plan, AC-FL-2/3/8) are unchanged: durability bounds and the permanent gate live in the port.
 */
import { llmError, ok, type ToolOutcome } from '@domain/conversation/tool-outcome';
import type { CONVERSATION_FACT_CATEGORIES, IUserFactsService, RememberFactOutcome } from '@domain/user/ports';
import { PermanentFactRefusal, SupersedeTargetRefusal } from '@domain/user/services/fact-lifecycle';
import { matchFactsByQuery } from '@domain/user/services/fact-query';

export interface ManageFactInput {
  operation: 'save' | 'retract' | 'delete';
  factId?: string;
  factQuery?: string;
  category?: (typeof CONVERSATION_FACT_CATEGORIES)[number];
  fact?: string;
  muscleGroup?: string;
  durability?: 'permanent' | 'long_term' | 'short';
  ttlDays?: number;
  reviewInDays?: number;
  phaseNote?: string;
  onExpiry?: 'forget' | 'ask_once';
  context?: string;
  explicitPermanent?: boolean;
  supersedesFactId?: string;
}

/** What each outcome reports back to the model (AC-FL-2/AC-FL-3). */
function saveSummary(result: RememberFactOutcome): string {
  switch (result.outcome) {
    case 'created':
      // A new row linked to a closed one is a re-opening of that subject (AC-FL-3).
      return result.fact.supersedesId !== null
        ? `Fact saved: "${result.fact.fact}" (${result.fact.durability}) — a new statement re-opening a fact the user had closed.`
        : `Fact saved: "${result.fact.fact}" (${result.fact.durability}).`;
    case 'updated':
      return `Fact updated: "${result.fact.fact}" (${result.fact.durability}, ${result.fact.confirmations}× confirmed).`;
    case 'skipped_stale_evidence':
      return `Not saved: "${result.fact.fact}" was closed by the user and this statement is not newer than the closure.`;
  }
}

/**
 * BUG-020: resolves the retract/delete target. `factId` (verbatim from
 * list_facts) passes straight through; a `factQuery` matches the user's ACTIVE
 * facts — exactly one acts, several come back as a candidate list for the model
 * to re-call with the right id, none is a no-match. Returns the id, or the
 * llmError outcome the tool returns verbatim.
 */
async function resolveFactId(
  userFactsService: IUserFactsService,
  userId: string,
  input: { factId?: string; factQuery?: string },
  now: Date,
): Promise<string | { ok: false; kind: 'llm_error'; message: string }> {
  if (input.factId !== undefined) {
    return input.factId;
  }
  if (input.factQuery === undefined) {
    return {
      ok: false,
      kind: 'llm_error',
      message: 'Neither factId nor factQuery was given.',
    };
  }
  const { active } = await userFactsService.listFacts(userId, false, now);
  const matches = matchFactsByQuery(active, input.factQuery);
  if (matches.length === 0) {
    return {
      ok: false,
      kind: 'llm_error',
      message: `No active fact matches "${input.factQuery}".`,
    };
  }
  if (matches.length > 1) {
    const candidates = matches.map(fact => `- id ${fact.id}: ${fact.fact}`).join('\n');
    return {
      ok: false,
      kind: 'llm_error',
      message: `Several active facts match "${input.factQuery}":\n${candidates}`,
    };
  }
  return matches[0].id;
}

export async function manageFactOp(
  deps: { userFactsService: IUserFactsService },
  ctx: { userId: string; now: Date },
  input: ManageFactInput,
): Promise<ToolOutcome> {
  const { userFactsService } = deps;
  const { userId, now } = ctx;

  if (input.operation === 'save') {
    if (!input.category || !input.fact || !input.durability) {
      return llmError('operation "save" requires category, fact and durability.');
    }
    try {
      const result = await userFactsService.rememberFact(
        userId,
        {
          category: input.category,
          fact: input.fact,
          factId: input.factId,
          muscleGroup: input.muscleGroup ?? null,
          durability: input.durability,
          ttlDays: input.ttlDays,
          reviewInDays: input.reviewInDays,
          phaseNote: input.phaseNote ?? null,
          onExpiry: input.onExpiry,
          context: input.context ?? null,
          // fact-verification Task 5 (D20): the run context does not expose
          // the current user message, so the live path stores no quote —
          // NULL, never undefined (the port's unset-optionals rule).
          evidence: null,
          explicitPermanent: input.explicitPermanent,
          supersedesFactId: input.supersedesFactId,
        },
        now,
      );
      return ok(saveSummary(result));
    } catch (err) {
      if (err instanceof PermanentFactRefusal) {
        // The model can fix this: confirm irreversibility with the user, or
        // pick a dated class.
        return llmError(
          'Not saved: "permanent" needs an explicit statement from the user (e.g. an amputation or an irreversible diagnosis) or repeated confirmations of the same fact.',
        );
      }
      if (err instanceof SupersedeTargetRefusal) {
        return llmError(
          err.reason === 'active'
            ? `Not saved: fact "${err.factId}" is still active; supersedesFactId names a closed fact only. ` +
                `A correction of an active fact is a save with factId "${err.factId}": it rewrites that fact in place.`
            : `Not saved: no fact with id "${err.factId}" for this user.`,
        );
      }
      throw err;
    }
  }

  // BUG-020: resolve the target. factId (verbatim from list_facts) is the
  // preferred path; without one, a factQuery — what the user called the
  // fact — resolves against the ACTIVE facts: one match acts, several are
  // reported back with their ids, none is reported as no match. Never a guess.
  const factId = await resolveFactId(userFactsService, userId, input, now);
  if (typeof factId !== 'string') {
    return factId;
  }

  if (input.operation === 'retract') {
    const retracted = await userFactsService.retractFact(userId, { factId }, now);
    if (retracted === null) {
      return llmError(`No fact with id "${factId}" for this user.`);
    }
    return ok(`Fact archived (kept in history, never used or asked about again): "${retracted.fact}".`);
  }

  // operation === 'delete' — nothing is ever removed (owner decision 2026-09-21): the
  // fact is archived as user_deleted and the user is told it is deleted, which from
  // where they stand it is: never used, asked about or listed again.
  const forgotten = await userFactsService.forgetFact(userId, { factId }, now);
  if (forgotten === null) {
    return llmError(`No fact with id "${factId}" for this user.`);
  }
  return ok(`Fact deleted (it will not be used, asked about or shown again): "${forgotten.fact}".`);
}
