import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, or } from 'drizzle-orm';

import type {
  FactCategory,
  FactsListing,
  IUserFactsService,
  RememberFactInput,
  RememberFactOutcome,
  SupersedeFactInput,
  UserFact,
} from '@domain/user/ports';
import { computeFactKey } from '@domain/user/services/fact-key';
import {
  ASK_ONCE_WINDOW_MS,
  closureMoment,
  expiryAction,
  isActiveForPrompt,
  resolveLifecycle,
  reviewScheduleOnConfirm,
  SupersedeTargetRefusal,
} from '@domain/user/services/fact-lifecycle';

import { db } from '@infra/db/drizzle';
import { userFacts } from '@infra/db/schema';

function toUserFact(row: typeof userFacts.$inferSelect): UserFact {
  return {
    id: row.id,
    userId: row.userId,
    category: row.category as FactCategory,
    fact: row.fact,
    factKey: row.factKey,
    muscleGroup: row.muscleGroup,
    confirmations: row.confirmations,
    sourceTurnId: row.sourceTurnId,
    durability: row.durability,
    expiresAt: row.expiresAt,
    reviewAfter: row.reviewAfter,
    reviewIntervalDays: row.reviewIntervalDays,
    phaseNote: row.phaseNote,
    phaseAt: row.phaseAt,
    onExpiry: row.onExpiry,
    status: row.status,
    archivedAt: row.archivedAt,
    archivedReason: row.archivedReason,
    closedByUserAt: row.closedByUserAt,
    supersedesId: row.supersedesId,
    context: row.context,
    evidence: row.evidence,
    reviewAskedAt: row.reviewAskedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * The AC-FL-1 read filter (the SQL twin of `isActiveForPrompt`): active rows
 * only, and nothing whose TTL is up at the caller's `now` (the run clock —
 * passed in as data, never the DB clock or a fresh `new Date()`). Expiry is a
 * SHORT-class property in the twin, so the SQL checks durability too — the two
 * cannot drift apart on a stray expires_at on a non-short row.
 */
function visibleAt(now: Date) {
  return and(
    eq(userFacts.status, 'active'),
    or(isNull(userFacts.expiresAt), ne(userFacts.durability, 'short'), gt(userFacts.expiresAt, now)),
  );
}

/**
 * The rows whose expiry may be due at `now`: an ACTIVE short fact whose TTL is up (<=), or an ACTIVE long-term fact
 * whose review was raised. A superset only: which of them is expired is decided by the domain's `expiryAction`, the
 * one definition, so this SQL cannot drift from it.
 */
function expiryCandidatesAt(now: Date) {
  return and(
    eq(userFacts.status, 'active'),
    or(
      and(eq(userFacts.durability, 'short'), lte(userFacts.expiresAt, now)),
      and(eq(userFacts.durability, 'long_term'), isNotNull(userFacts.reviewAskedAt)),
    ),
  );
}

/** Expired at `now` by the domain rule, with the ask window of the expiry pass. */
function isExpiredRow(fact: UserFact, now: Date): boolean {
  return expiryAction(fact, now, ASK_ONCE_WINDOW_MS) !== null;
}

/** Postgres unique-violation (the partial unique index) — matched by code, never message text. */
function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

const CONSTRAINT: FactCategory = 'physical_constraint';

/** Drizzle implementation of {@link IUserFactsService} (ADR-0009 table shape, D-B/D-C). */
export class UserFactsRepository implements IUserFactsService {
  /**
   * Visible facts ordered by category, then newest first, at most `cap` rows — except that physical constraints are
   * never cut (coach-simplification D14): they are fetched without a limit and the other categories fill what is left
   * of the cap. Below the cap the result is exactly the single ordered query's.
   */
  async getForPrompt(userId: string, now: Date, cap = 50): Promise<UserFact[]> {
    const constraints = await db
      .select()
      .from(userFacts)
      .where(and(eq(userFacts.userId, userId), eq(userFacts.category, CONSTRAINT), visibleAt(now)))
      .orderBy(desc(userFacts.createdAt));
    const others = await db
      .select()
      .from(userFacts)
      .where(and(eq(userFacts.userId, userId), ne(userFacts.category, CONSTRAINT), visibleAt(now)))
      .orderBy(asc(userFacts.category), desc(userFacts.createdAt))
      .limit(Math.max(cap - constraints.length, 0));
    // Back into category order: the constraint block goes before the first category that sorts after it (the
    // categories are fixed lowercase ids, so JS order and the column's collation agree).
    const at = others.findIndex(row => row.category > CONSTRAINT);
    const split = at === -1 ? others.length : at;
    return [...others.slice(0, split), ...constraints, ...others.slice(split)].map(toUserFact);
  }

  async getExpiredActive(userId: string, now: Date): Promise<UserFact[]> {
    const rows = await db
      .select()
      .from(userFacts)
      .where(and(eq(userFacts.userId, userId), expiryCandidatesAt(now)))
      .orderBy(asc(userFacts.expiresAt));
    return rows.map(toUserFact).filter(fact => isExpiredRow(fact, now));
  }

  async archiveExpired(userId: string, factId: string, now: Date): Promise<boolean> {
    return db.transaction(async tx => {
      // The guard lives in the write: the row is locked and re-checked, so a fact re-stated since (TTL renewed, review
      // confirmed) or already archived is not touched.
      const [row] = await tx
        .select()
        .from(userFacts)
        .where(and(eq(userFacts.id, factId), eq(userFacts.userId, userId), expiryCandidatesAt(now)))
        .for('update');
      if (row === undefined || !isExpiredRow(toUserFact(row), now)) {
        return false;
      }
      await tx
        .update(userFacts)
        .set({ status: 'archived', archivedAt: now, archivedReason: 'expired', updatedAt: now })
        .where(eq(userFacts.id, factId));
      return true;
    });
  }

  async markReviewAsked(userId: string, factIds: string[], now: Date): Promise<void> {
    if (factIds.length === 0) {
      return;
    }
    const mine = and(eq(userFacts.userId, userId), inArray(userFacts.id, factIds), eq(userFacts.status, 'active'));
    await db.transaction(async tx => {
      await tx
        .update(userFacts)
        .set({ status: 'archived', archivedAt: now, archivedReason: 'expired', updatedAt: now })
        .where(and(mine, eq(userFacts.durability, 'short'), eq(userFacts.onExpiry, 'ask_once')));
      await tx
        .update(userFacts)
        .set({ reviewAskedAt: now, updatedAt: now })
        .where(and(mine, eq(userFacts.durability, 'long_term')));
    });
  }

  async getConstraints(userId: string, now: Date): Promise<UserFact[]> {
    const rows = await db
      .select()
      .from(userFacts)
      .where(and(eq(userFacts.userId, userId), eq(userFacts.category, 'physical_constraint'), visibleAt(now)));
    return rows.filter(row => row.muscleGroup !== null).map(toUserFact);
  }

  /** The key lookup: prefer the ACTIVE row (the dedupe/update target), fall back to the newest closed row. */
  private async rowsForKey(userId: string, category: string, factKey: string): Promise<UserFact[]> {
    return (
      await db
        .select()
        .from(userFacts)
        .where(and(eq(userFacts.userId, userId), eq(userFacts.category, category), eq(userFacts.factKey, factKey)))
        .orderBy(desc(userFacts.createdAt))
    ).map(toUserFact);
  }

  private async rowById(userId: string, factId: string): Promise<UserFact | null> {
    const [row] = await db
      .select()
      .from(userFacts)
      .where(and(eq(userFacts.id, factId), eq(userFacts.userId, userId)));
    return row === undefined ? null : toUserFact(row);
  }

  async rememberFact(
    userId: string,
    input: RememberFactInput,
    now: Date,
    sourceTurnId?: string,
  ): Promise<RememberFactOutcome> {
    // claude-runtime-r1 live finding (2026-12-06): the link names only a CLOSED fact of this user. Checked once,
    // before any write and on every branch below — an active target would leave two active rows for one subject.
    if (input.supersedesFactId !== undefined) {
      const target = await this.rowById(userId, input.supersedesFactId);
      if (target === null) {
        throw new SupersedeTargetRefusal('not_found', input.supersedesFactId);
      }
      if (target.status === 'active') {
        throw new SupersedeTargetRefusal('active', input.supersedesFactId);
      }
    }
    const factKey = computeFactKey(input.fact);
    // A correction references the row by id (the corrected text normalises to a
    // NEW key); without an id, the key lookup is the dedupe.
    const rows = input.factId
      ? [await this.rowById(userId, input.factId)].filter((row): row is UserFact => row !== null)
      : await this.rowsForKey(userId, input.category, factKey);
    const existing = rows.find(row => row.status === 'active') ?? rows[0] ?? null;

    // Code owns the bounds (fact-lifecycle plan): clamping per class, and the
    // `permanent` gate — the existing counter is the fact's confirmation history.
    const lifecycle = resolveLifecycle(input, now, {
      explicit: input.explicitPermanent,
      confirmations: existing?.confirmations ?? 0,
    });

    // AC-FL-3 (review finding 2): the user's word wins — a closed fact key is
    // only re-created from evidence NEWER than the closure. The comparison uses
    // the EVIDENCE clock (input.evidenceAt, defaulting to `now` — a live
    // conversation is its own evidence), never the DB clock; `now` stays the
    // clock for every date written below.
    if (existing?.status === 'archived') {
      const closureAt = closureMoment(existing);
      const evidenceAt = input.evidenceAt ?? now;
      if (closureAt !== null && evidenceAt.getTime() <= closureAt.getTime()) {
        return { outcome: 'skipped_stale_evidence', fact: existing };
      }
    }

    const lifecycleValues = {
      durability: lifecycle.durability,
      expiresAt: lifecycle.expiresAt,
      reviewAfter: lifecycle.reviewAfter,
      reviewIntervalDays: lifecycle.reviewIntervalDays,
      onExpiry: lifecycle.onExpiry,
      phaseNote: input.phaseNote ?? null,
      phaseAt: input.phaseNote != null ? now : null,
    };

    // The ACTIVE-row correction, shared by the direct path and the race
    // recovery below: a conversational correction REWRITES the text (unlike a
    // confirm, D-C) and bumps the counter.
    const updateInPlace = async (row: UserFact): Promise<RememberFactOutcome> => {
      const [updated] = await db
        .update(userFacts)
        .set({
          fact: input.fact,
          // A correction can change the normalised key too — the row moves with its text.
          factKey,
          muscleGroup: input.muscleGroup ?? null,
          confirmations: row.confirmations + 1,
          context: input.context ?? row.context,
          evidence: input.evidence ?? row.evidence,
          ...lifecycleValues,
          // D40: the correction confirms the fact — a long-term result takes the domain's confirmation schedule.
          ...reviewScheduleOnConfirm(row, now, input),
          updatedAt: now,
        })
        .where(eq(userFacts.id, row.id))
        .returning();
      return { outcome: 'updated', fact: toUserFact(updated) };
    };

    // Close-out finding 1: select-then-branch is not atomic — the partial
    // unique index is the only guard. If a concurrent writer wins the INSERT,
    // the loser's 23505 is caught, the row is re-read and the call falls
    // through to the same UPDATE path: the caller still gets a normal outcome,
    // never a raw DB error.
    const insertOr = async (values: typeof userFacts.$inferInsert): Promise<RememberFactOutcome | null> => {
      try {
        const [row] = await db.insert(userFacts).values(values).returning();
        return { outcome: 'created', fact: toUserFact(row) };
      } catch (err) {
        if (!isUniqueViolation(err)) {
          throw err;
        }
        return null; // lost the race — the caller re-reads and updates
      }
    };

    if (existing === null) {
      const created = await insertOr({
        userId,
        category: input.category,
        fact: input.fact,
        factKey,
        muscleGroup: input.muscleGroup ?? null,
        confirmations: 1,
        // A genuinely new statement replacing a KNOWN closed fact keeps the link (AC-FL-3).
        supersedesId: input.supersedesFactId ?? null,
        context: input.context ?? null,
        evidence: input.evidence ?? null,
        sourceTurnId: sourceTurnId ?? null,
        ...lifecycleValues,
        createdAt: now,
        updatedAt: now,
      });
      if (created !== null) {
        return created;
      }
      const raced = (await this.rowsForKey(userId, input.category, factKey)).find(row => row.status === 'active');
      if (raced === undefined) {
        throw new Error('unique violation on user_facts insert, but no active row found on re-read');
      }
      return updateInPlace(raced);
    }

    // A genuinely new statement re-opening a CLOSED key creates a NEW row linked
    // via supersedes_id (AC-FL-3, review finding 1): the closed row keeps its
    // archive — wave B's recurrence promotion counts exactly that evidence — and
    // the partial unique index (active rows only) leaves room for both.
    if (existing.status === 'archived') {
      const created = await insertOr({
        userId,
        category: input.category,
        fact: input.fact,
        factKey,
        muscleGroup: input.muscleGroup ?? null,
        confirmations: 1,
        supersedesId: input.supersedesFactId ?? existing.id,
        context: input.context ?? null,
        evidence: input.evidence ?? null,
        sourceTurnId: sourceTurnId ?? null,
        ...lifecycleValues,
        createdAt: now,
        updatedAt: now,
      });
      if (created !== null) {
        return created;
      }
      const raced = (await this.rowsForKey(userId, input.category, factKey)).find(row => row.status === 'active');
      if (raced === undefined) {
        throw new Error('unique violation on user_facts insert, but no active row found on re-read');
      }
      return updateInPlace(raced);
    }

    return updateInPlace(existing);
  }

  async retractFact(
    userId: string,
    input: { factId: string; evidenceAt?: Date; reason?: string },
    now: Date,
  ): Promise<UserFact | null> {
    const [existingRow] = await db
      .select()
      .from(userFacts)
      .where(and(eq(userFacts.id, input.factId), eq(userFacts.userId, userId)));
    if (existingRow === undefined) {
      return null;
    }
    const existing = toUserFact(existingRow);
    if (existing.status === 'archived') {
      // Idempotent: the first closure is kept, never re-stamped.
      return existing;
    }
    // AC-FL-3/AC-FL-4: the closure is stamped WHEN THE RETRACTION WAS STATED —
    // the quoted user line's time on the facts-job path, `now` in live conversation —
    // so the stale-evidence guard compares against the right moment. `now`
    // stays the clock for updatedAt.
    const closureAt = input.evidenceAt ?? now;
    const [row] = await db
      .update(userFacts)
      .set({
        status: 'archived',
        archivedAt: now,
        archivedReason: 'user_closed',
        closedByUserAt: closureAt,
        // The operation's rationale is "how we learned this" — the retraction.
        ...(input.reason != null ? { context: input.reason } : {}),
        updatedAt: now,
      })
      .where(eq(userFacts.id, existing.id))
      .returning();
    return toUserFact(row);
  }

  async confirmFact(userId: string, factId: string, now: Date): Promise<boolean> {
    // The row is read under a lock so the one active check below holds until the write.
    return db.transaction(async tx => {
      const [row] = await tx
        .select()
        .from(userFacts)
        .where(and(eq(userFacts.id, factId), eq(userFacts.userId, userId)))
        .for('update');
      // Active rows only: a closed fact is never confirmed back to life.
      if (row === undefined || row.status !== 'active') {
        return false;
      }
      await tx
        .update(userFacts)
        .set({
          confirmations: row.confirmations + 1,
          updatedAt: now,
          // D40: a long-term fact's review date moves by its stored interval (null for short/permanent = unchanged).
          ...reviewScheduleOnConfirm(row, now),
        })
        // D-C: the counter, timestamp and review date move — the text is never rewritten.
        .where(eq(userFacts.id, row.id));
      return true;
    });
  }

  async supersedeFact(
    userId: string,
    input: SupersedeFactInput,
    evidenceAt: Date,
    now: Date,
    sourceTurnId?: string,
  ): Promise<RememberFactOutcome | null> {
    const [existingRow] = await db
      .select()
      .from(userFacts)
      .where(and(eq(userFacts.id, input.factId), eq(userFacts.userId, userId)));
    if (existingRow === undefined) {
      return null;
    }
    const existing = toUserFact(existingRow);

    // A user-closed fact is never re-added (AC-FL-3): superseding it from an
    // episode no newer than the closure is stale evidence — skip.
    if (existing.status === 'archived') {
      const closureAt = closureMoment(existing);
      if (closureAt !== null && evidenceAt.getTime() <= closureAt.getTime()) {
        return { outcome: 'skipped_stale_evidence', fact: existing };
      }
    }

    const lifecycle = resolveLifecycle(input, now, {
      explicit: input.explicitPermanent,
      confirmations: 1, // a superseding statement starts its own history
    });
    // D40: the rewrite confirms the old fact — a long-term result takes the domain's confirmation schedule. Decided
    // before any write: a long-term row without a stored interval throws with nothing archived.
    const schedule = reviewScheduleOnConfirm(existing, now, input);

    // The old row is archived with its text and history intact — only its
    // status/reason move; the new row below carries the corrected statement.
    await db
      .update(userFacts)
      .set({
        status: 'archived',
        archivedAt: now,
        archivedReason: 'superseded',
        updatedAt: now,
      })
      .where(eq(userFacts.id, existing.id));

    const factKey = computeFactKey(input.fact);
    const [newRow] = await db
      .insert(userFacts)
      .values({
        userId,
        category: input.category,
        fact: input.fact,
        factKey,
        muscleGroup: input.muscleGroup ?? null,
        confirmations: 1,
        supersedesId: existing.id,
        context: input.context ?? null,
        evidence: input.evidence ?? null,
        sourceTurnId: sourceTurnId ?? null,
        durability: lifecycle.durability,
        expiresAt: lifecycle.expiresAt,
        reviewAfter: lifecycle.reviewAfter,
        reviewIntervalDays: lifecycle.reviewIntervalDays,
        ...schedule,
        onExpiry: lifecycle.onExpiry,
        phaseNote: input.phaseNote ?? null,
        phaseAt: input.phaseNote != null ? now : null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return { outcome: 'created', fact: toUserFact(newRow) };
  }

  async forgetFact(userId: string, input: { factId: string; evidenceAt?: Date }, now: Date): Promise<UserFact | null> {
    const [existingRow] = await db
      .select()
      .from(userFacts)
      .where(and(eq(userFacts.id, input.factId), eq(userFacts.userId, userId)));
    if (existingRow === undefined) {
      return null;
    }
    const existing = toUserFact(existingRow);
    if (existing.archivedReason === 'user_deleted') {
      return existing; // idempotent: the first deletion is kept, never re-stamped
    }
    // The user's word, stamped WHEN IT WAS STATED (same evidence clock as retractFact).
    const closureAt = input.evidenceAt ?? now;
    const [row] = await db
      .update(userFacts)
      .set(
        existing.status === 'archived'
          ? // Already archived (retracted, expired, superseded): only the reason moves — the archive
            // stamps stay — and the user's word is recorded if it was not already.
            { archivedReason: 'user_deleted', closedByUserAt: existing.closedByUserAt ?? closureAt, updatedAt: now }
          : {
              status: 'archived',
              archivedAt: now,
              archivedReason: 'user_deleted',
              closedByUserAt: closureAt,
              updatedAt: now,
            },
      )
      .where(eq(userFacts.id, existing.id))
      .returning();
    return toUserFact(row);
  }

  async listFacts(userId: string, includeArchived: boolean, now: Date): Promise<FactsListing> {
    const rows = await db
      .select()
      .from(userFacts)
      .where(eq(userFacts.userId, userId))
      .orderBy(asc(userFacts.category), desc(userFacts.createdAt));
    const facts = rows.map(toUserFact);
    return {
      active: facts.filter(fact => isActiveForPrompt(fact, now)),
      // A user_deleted row is never listed, archived listing included: the promise "it does not surface again".
      archived: includeArchived
        ? facts.filter(fact => fact.status === 'archived' && fact.archivedReason !== 'user_deleted')
        : [],
    };
  }
}
