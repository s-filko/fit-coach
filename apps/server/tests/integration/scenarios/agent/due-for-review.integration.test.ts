/**
 * claude-runtime-r1 T6c (AC-CR1-6c, D14): fact expiry without the course check, over the real test database.
 * `forget` facts past their TTL are archived when the context is built; `ask_once` facts and long-term facts past their
 * review date are listed as due and are marked asked once the turn completes. FI: FACT-07, FACT-08.
 */
import { eq } from 'drizzle-orm';

import { applyFactOperation } from '@domain/user/services/fact-operations';

import { loadDueForReview } from '@infra/agent/context/load-context';
import { db } from '@infra/db/drizzle';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import { userFacts as userFactsTable } from '@infra/db/schema';

import { buildRealTrainingService, wallClock } from '../../../helpers/training-service';
import { createTestUserData } from '../../../shared/test-factories';

const NOW = new Date('2026-12-06T10:00:00.000Z');
const DAY_MS = 86_400_000;
const daysFromNow = (days: number) => new Date(NOW.getTime() + days * DAY_MS);

describe('due for review (AC-CR1-6c)', () => {
  const { userRepo } = buildRealTrainingService({ now: wallClock });
  const userFacts = new UserFactsRepository();

  const newUser = async (label: string) =>
    (await userRepo.create(createTestUserData({ username: `due_${label}_${Date.now()}` }))).id;

  const insert = async (
    userId: string,
    fact: string,
    over: Partial<typeof userFactsTable.$inferInsert>,
  ): Promise<string> => {
    const [row] = await db
      .insert(userFactsTable)
      .values({ userId, category: 'injury', fact, factKey: fact.toLowerCase(), ...over })
      .returning({ id: userFactsTable.id });
    return row!.id;
  };

  const rowOf = async (id: string) => (await db.select().from(userFactsTable).where(eq(userFactsTable.id, id)))[0]!;

  it('archives expired forget facts, lists ask_once and long-term facts that are due, nothing else', async () => {
    const userId = await newUser('mix');
    const forget = await insert(userId, 'Tired legs', {
      durability: 'short',
      onExpiry: 'forget',
      expiresAt: daysFromNow(-1),
    });
    const askOnce = await insert(userId, 'Sore shoulder', {
      durability: 'short',
      onExpiry: 'ask_once',
      expiresAt: daysFromNow(-2),
    });
    const stale = await insert(userId, 'Old cold', {
      durability: 'short',
      onExpiry: 'ask_once',
      expiresAt: daysFromNow(-30),
    });
    const live = await insert(userId, 'Fresh bruise', {
      durability: 'short',
      onExpiry: 'ask_once',
      expiresAt: daysFromNow(3),
    });
    const longDue = await insert(userId, 'Knee pain on squats', {
      durability: 'long_term',
      reviewAfter: daysFromNow(-3),
    });
    const longLater = await insert(userId, 'Wrist pain on pushups', {
      durability: 'long_term',
      reviewAfter: daysFromNow(30),
    });

    const due = await loadDueForReview({ userFacts }, { userId, now: NOW });

    expect(due.map(f => f.id).sort()).toEqual([askOnce, longDue].sort());
    expect((await rowOf(forget)).status).toBe('archived');
    expect((await rowOf(forget)).archivedReason).toBe('expired');
    expect((await rowOf(stale)).status).toBe('archived');
    expect((await rowOf(askOnce)).status).toBe('active');
    expect((await rowOf(live)).status).toBe('active');
    expect((await rowOf(longLater)).status).toBe('active');
  });

  it('markReviewAsked archives an ask_once fact and stamps a long-term one, so each is raised once', async () => {
    const userId = await newUser('mark');
    const askOnce = await insert(userId, 'Sore elbow', {
      durability: 'short',
      onExpiry: 'ask_once',
      expiresAt: daysFromNow(-1),
    });
    const longDue = await insert(userId, 'Back stiffness', { durability: 'long_term', reviewAfter: daysFromNow(-1) });

    const due = await loadDueForReview({ userFacts }, { userId, now: NOW });
    expect(due).toHaveLength(2);
    await userFacts.markReviewAsked(
      userId,
      due.map(f => f.id),
      NOW,
    );

    expect((await rowOf(askOnce)).status).toBe('archived');
    expect((await rowOf(askOnce)).archivedReason).toBe('expired');
    expect((await rowOf(longDue)).status).toBe('active');
    expect((await rowOf(longDue)).reviewAskedAt).toEqual(NOW);
    expect(await loadDueForReview({ userFacts }, { userId, now: NOW })).toEqual([]);
  });

  it('a long-term fact is due again once its review date moves past the last question', async () => {
    const userId = await newUser('again');
    const id = await insert(userId, 'Hip tightness', { durability: 'long_term', reviewAfter: daysFromNow(-1) });
    await userFacts.markReviewAsked(userId, [id], NOW);
    await db
      .update(userFactsTable)
      .set({ reviewAfter: daysFromNow(10) })
      .where(eq(userFactsTable.id, id));
    expect(await loadDueForReview({ userFacts }, { userId, now: daysFromNow(11) })).toHaveLength(1);
  });

  it("another user's facts are neither listed nor touched", async () => {
    const mine = await newUser('own');
    const other = await newUser('foreign');
    const foreign = await insert(other, 'Their sore knee', {
      durability: 'short',
      onExpiry: 'ask_once',
      expiresAt: daysFromNow(-1),
    });
    expect(await loadDueForReview({ userFacts }, { userId: mine, now: NOW })).toEqual([]);
    await userFacts.markReviewAsked(mine, [foreign], NOW);
    expect((await rowOf(foreign)).status).toBe('active');
  });

  /**
   * D39 (owner direction 2026-12-06) with BR-CONV-026: a long-term fact past its review date is raised once; when it
   * is not confirmed within ASK_ONCE_WINDOW_MS (7 days) after the ask, the next turn's expiry pass archives it as
   * expired and it is never listed again. A confirmation after the ask (`rememberFact` outcome `updated`) sets a new
   * review date and keeps it active. Permanent facts never expire.
   */
  describe('D39 — an ignored long-term review expires after the ask window', () => {
    const KNEE = 'Knee pain on deep squats';
    const raised = async (label: string): Promise<{ userId: string; id: string }> => {
      const userId = await newUser(label);
      const id = await insert(userId, KNEE, {
        category: 'physical_constraint',
        durability: 'long_term',
        reviewAfter: daysFromNow(-1),
      });
      expect((await loadDueForReview({ userFacts }, { userId, now: NOW })).map(f => f.id)).toEqual([id]);
      await userFacts.markReviewAsked(userId, [id], NOW);
      return { userId, id };
    };

    it('not confirmed: still active on day 7, archived as expired on day 8, never listed again', async () => {
      const { userId, id } = await raised('ignored');

      expect(await loadDueForReview({ userFacts }, { userId, now: daysFromNow(7) })).toEqual([]);
      expect((await rowOf(id)).status).toBe('active');

      expect(await loadDueForReview({ userFacts }, { userId, now: daysFromNow(8) })).toEqual([]);
      const row = await rowOf(id);
      expect(row).toMatchObject({ status: 'archived', archivedReason: 'expired', archivedAt: daysFromNow(8) });

      expect(await loadDueForReview({ userFacts }, { userId, now: daysFromNow(60) })).toEqual([]);
      expect(await userFacts.getForPrompt(userId, daysFromNow(60))).toEqual([]);
    });

    it('confirmed after the ask: a new review date, still active on day 8 and not listed', async () => {
      const { userId, id } = await raised('confirmed');
      const confirmedAt = daysFromNow(3);

      const outcome = await userFacts.rememberFact(
        userId,
        { category: 'physical_constraint', fact: KNEE, factId: id, durability: 'long_term', reviewInDays: 30 },
        confirmedAt,
      );

      expect(outcome).toMatchObject({ outcome: 'updated', fact: { id } });
      expect((await rowOf(id)).reviewAfter).toEqual(new Date(confirmedAt.getTime() + 30 * DAY_MS));
      expect(await loadDueForReview({ userFacts }, { userId, now: daysFromNow(8) })).toEqual([]);
      expect((await rowOf(id)).status).toBe('active');
    });

    it('a permanent fact never expires, however long ago a question was stamped', async () => {
      const userId = await newUser('permanent');
      const id = await insert(userId, 'Missing left meniscus', {
        category: 'physical_constraint',
        durability: 'permanent',
        reviewAskedAt: daysFromNow(-30),
      });

      expect(await loadDueForReview({ userFacts }, { userId, now: NOW })).toEqual([]);
      expect((await rowOf(id)).status).toBe('active');
    });
  });
  /**
   * D39 confirmation rule (orchestrator 2026-12-06): the facts job's `confirm` op (`applyFactOperation` →
   * `confirmFact`) on a LONG-TERM fact sets a new review date = now + (review date − creation), clamped to 14–182 days.
   * A fact raised on day 0 and confirmed on day 3 is active and not listed on day 8 (before the rule it stayed "raised
   * and not confirmed" and expired). A short fact's confirmation leaves its TTL as it was.
   */
  describe('D39 — a confirmation through the facts job moves the review date', () => {
    /** A long-term fact created `intervalDays + 1` days ago, due since yesterday, raised today (day 0). */
    const raisedWithInterval = async (label: string, intervalDays: number) => {
      const userId = await newUser(label);
      const id = await insert(userId, 'Knee pain on deep squats', {
        category: 'physical_constraint',
        durability: 'long_term',
        createdAt: daysFromNow(-1 - intervalDays),
        reviewAfter: daysFromNow(-1),
      });
      expect((await loadDueForReview({ userFacts }, { userId, now: NOW })).map(f => f.id)).toEqual([id]);
      await userFacts.markReviewAsked(userId, [id], NOW);
      return { userId, id };
    };
    const confirmOnDay3 = (userId: string, id: string) =>
      applyFactOperation(
        userFacts,
        userId,
        { op: 'confirm', factId: id },
        null,
        daysFromNow(3),
        daysFromNow(3),
        undefined,
      );

    it('confirmed on day 3: review date = day 3 + its 28-day interval; active and not listed on day 8', async () => {
      const { userId, id } = await raisedWithInterval('confirm_job', 28);

      await confirmOnDay3(userId, id);

      expect((await rowOf(id)).reviewAfter).toEqual(daysFromNow(3 + 28));
      expect(await loadDueForReview({ userFacts }, { userId, now: daysFromNow(8) })).toEqual([]);
      expect(await rowOf(id)).toMatchObject({ status: 'active', archivedReason: null, confirmations: 2 });
    });

    it.each([
      ['below the minimum: 10 → 14 days', 10, 14],
      ['at the minimum: 14 days', 14, 14],
      ['at the maximum: 182 days', 182, 182],
      ['above the maximum: 200 → 182 days', 200, 182],
    ])('the interval is clamped to the long-term bounds, %s', async (_label, interval, expected) => {
      const { userId, id } = await raisedWithInterval(`clamp_${interval}`, interval);

      await confirmOnDay3(userId, id);

      expect((await rowOf(id)).reviewAfter).toEqual(daysFromNow(3 + expected));
    });

    it('rememberFact "updated" without reviewInDays: review date per reviewAfterOnConfirm, not expired on day 8', async () => {
      // Orchestrator decision 2026-12-06: an explicit reviewInDays wins (the day 3 + 30 case above); without one the
      // confirmation rule applies — day 3 + the fact's 28-day interval, not the 14-day class default.
      const { userId, id } = await raisedWithInterval('confirm_remember', 28);

      const outcome = await userFacts.rememberFact(
        userId,
        { category: 'physical_constraint', fact: 'Knee pain on deep squats', factId: id, durability: 'long_term' },
        daysFromNow(3),
      );

      expect(outcome).toMatchObject({ outcome: 'updated', fact: { id } });
      expect((await rowOf(id)).reviewAfter).toEqual(daysFromNow(3 + 28));
      expect(await loadDueForReview({ userFacts }, { userId, now: daysFromNow(8) })).toEqual([]);
      expect((await rowOf(id)).status).toBe('active');
    });

    it('a short fact restated as long-term without reviewInDays: class-minimum review date, never none', async () => {
      // The confirmation rule needs the fact's own long-term interval; a short row has none, so the restated fact
      // takes the resolved long-term date (day 3 + the 14-day minimum) instead of losing its review date.
      const userId = await newUser('confirm_upgrade');
      const id = await insert(userId, 'Knee pain on deep squats', {
        category: 'physical_constraint',
        durability: 'short',
        onExpiry: 'forget',
        expiresAt: daysFromNow(5),
        createdAt: daysFromNow(-2),
      });

      const outcome = await userFacts.rememberFact(
        userId,
        { category: 'physical_constraint', fact: 'Knee pain on deep squats', factId: id, durability: 'long_term' },
        daysFromNow(3),
      );

      expect(outcome).toMatchObject({ outcome: 'updated', fact: { id } });
      expect(await rowOf(id)).toMatchObject({
        durability: 'long_term',
        expiresAt: null,
        reviewAfter: daysFromNow(3 + 14),
        status: 'active',
      });
    });

    it('a short fact confirmed keeps its expiry; no review date appears', async () => {
      const userId = await newUser('confirm_short');
      const id = await insert(userId, 'Sore calf', {
        category: 'physical_constraint',
        durability: 'short',
        onExpiry: 'forget',
        expiresAt: daysFromNow(5),
      });

      await confirmOnDay3(userId, id);

      expect(await rowOf(id)).toMatchObject({ expiresAt: daysFromNow(5), reviewAfter: null, confirmations: 2 });
    });
  });
});
