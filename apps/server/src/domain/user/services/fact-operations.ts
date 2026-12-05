import type { FactOperation } from '@domain/conversation/episode';
import type { IUserFactsService } from '@domain/user/ports';

import { parseBreakFact, parseProgressionFact } from './fact-formats';
import { FACT_LIFECYCLE_BOUNDS, PermanentFactRefusal } from './fact-lifecycle';

/**
 * Applying one fact operation to the user's facts (fact-lifecycle plan Task 3, AC-FL-4): the operations a model
 * returns (episode summariser, session-close facts job) become writes through `IUserFactsService`. Shared by both
 * callers; whether an operation is supported by the user's words is the caller's check, not decided here.
 */

/** The `break` fact's lifetime: the short-class cap (14 days). */
const BREAK_TTL_DAYS = FACT_LIFECYCLE_BOUNDS.short.maxDays;

/** The `progression_scheme` fact is a standing choice: long-term, reviewed at the class maximum (182 d). */
const SCHEME_REVIEW_DAYS = FACT_LIFECYCLE_BOUNDS.longTerm.maxDays;

/**
 * The two fixed-shape categories are stored only when their text is well formed — `break`: known reason class,
 * valid dates; `progression_scheme`: a registry id (an unknown id is rejected). The code reads both back from the
 * text. Lifetimes are forced to the class rule: `break` short (the 14-day short cap), forgotten silently;
 * `progression_scheme` long-term. Any other category passes.
 */
function gatedOperationValid(op: FactOperation): boolean {
  if (op.category === 'break') {
    if (op.fact === undefined || parseBreakFact(op.fact) === null) {
      return false;
    }
    op.durability = 'short';
    op.ttlDays = BREAK_TTL_DAYS;
    op.onExpiry = 'forget';
    return true;
  }
  if (op.category === 'progression_scheme') {
    if (op.fact === undefined || parseProgressionFact(op.fact) === null) {
      return false;
    }
    op.durability = 'long_term';
    op.reviewInDays = SCHEME_REVIEW_DAYS;
    op.ttlDays = undefined;
    op.onExpiry = undefined;
    return true;
  }
  return true;
}

/**
 * Applies ONE summariser fact operation (AC-FL-4). Malformed operations (a
 * missing factId, or an add without category/fact/durability) are skipped
 * silently — the schema verifies UUID FORMAT only, so a well-formed invented id
 * simply matches no row later (a no-op), and the compaction result
 * must never depend on operation shape (D-E).
 */
export async function applyFactOperation(
  userFacts: IUserFactsService,
  userId: string,
  op: FactOperation,
  /** D18: the user's supporting quote — written by add/update only (D19). */
  quote: string | null,
  evidenceAt: Date,
  now: Date,
  sourceTurnId: string | undefined,
): Promise<void> {
  switch (op.op) {
    case 'add': {
      if (op.category === undefined || op.fact === undefined || op.durability === undefined) {
        return;
      }
      if (!gatedOperationValid(op)) {
        return;
      }
      await rememberFromEpisode(
        userFacts,
        userId,
        {
          category: op.category,
          fact: op.fact,
          muscleGroup: op.muscleGroup ?? null,
          durability: op.durability,
          ttlDays: op.ttlDays,
          reviewInDays: op.reviewInDays,
          phaseNote: op.phaseNote ?? null,
          onExpiry: op.onExpiry,
          context: 'stated in a closed conversation',
          evidence: quote,
          explicitPermanent: op.explicitPermanent,
          evidenceAt,
        },
        now,
        sourceTurnId,
      );
      return;
    }
    case 'confirm': {
      if (op.factId === undefined) {
        return;
      }
      // D-C: the counter moves, the stored text never does.
      await userFacts.confirmFact(userId, op.factId, now);
      return;
    }
    case 'update': {
      if (
        op.factId === undefined ||
        op.category === undefined ||
        op.fact === undefined ||
        op.durability === undefined
      ) {
        return;
      }
      if (!gatedOperationValid(op)) {
        return;
      }
      await supersedeFromEpisode(
        userFacts,
        userId,
        {
          factId: op.factId,
          category: op.category,
          fact: op.fact,
          muscleGroup: op.muscleGroup ?? null,
          durability: op.durability,
          ttlDays: op.ttlDays,
          reviewInDays: op.reviewInDays,
          phaseNote: op.phaseNote ?? null,
          onExpiry: op.onExpiry,
          context: 'corrected in a closed conversation',
          evidence: quote,
          explicitPermanent: op.explicitPermanent,
        },
        evidenceAt,
        now,
        sourceTurnId,
      );
      return;
    }
    case 'retract': {
      if (op.factId === undefined) {
        return;
      }
      await userFacts.retractFact(userId, { factId: op.factId, evidenceAt, reason: op.reason }, now);
      return;
    }
  }
}

/**
 * Close-out finding 2: a compaction-sourced `permanent` must never be LOST.
 * When the permanent gate does not open (the episode did not establish
 * irreversibility in the user's own words), the fact is retried as `long_term`
 * at the class-minimum review date, with a context note saying why — a fact the
 * coach must not forget is recorded for review, not dropped. The live tool
 * path keeps its refusal-and-ask behaviour: only the summariser path downgrades.
 */
const PERMANENCE_NOTE = 'recorded for review as long_term: permanence was not established';

export async function rememberFromEpisode(
  userFacts: IUserFactsService,
  userId: string,
  input: Parameters<IUserFactsService['rememberFact']>[1],
  now: Date,
  sourceTurnId: string | undefined,
): Promise<void> {
  try {
    await userFacts.rememberFact(userId, input, now, sourceTurnId);
  } catch (err) {
    if (!(err instanceof PermanentFactRefusal)) {
      throw err;
    }
    await userFacts.rememberFact(
      userId,
      {
        ...input,
        durability: 'long_term',
        ttlDays: undefined,
        onExpiry: undefined,
        context: `${input.context ?? ''} — ${PERMANENCE_NOTE}`.replace(/^ — /, ''),
      },
      now,
      sourceTurnId,
    );
  }
}

export async function supersedeFromEpisode(
  userFacts: IUserFactsService,
  userId: string,
  input: Parameters<IUserFactsService['supersedeFact']>[1],
  evidenceAt: Date,
  now: Date,
  sourceTurnId: string | undefined,
): Promise<void> {
  try {
    await userFacts.supersedeFact(userId, input, evidenceAt, now, sourceTurnId);
  } catch (err) {
    if (!(err instanceof PermanentFactRefusal)) {
      throw err;
    }
    await userFacts.supersedeFact(
      userId,
      {
        ...input,
        durability: 'long_term',
        ttlDays: undefined,
        onExpiry: undefined,
        context: `${input.context ?? ''} — ${PERMANENCE_NOTE}`.replace(/^ — /, ''),
      },
      evidenceAt,
      now,
      sourceTurnId,
    );
  }
}
