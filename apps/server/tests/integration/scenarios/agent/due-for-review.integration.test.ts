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
        reviewIntervalDays: 14,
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
      expect(await rowOf(id)).toMatchObject({
        reviewAfter: new Date(confirmedAt.getTime() + 30 * DAY_MS),
        reviewIntervalDays: 30,
      });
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
   * D40 (orchestrator 2026-12-09, replaces the D39 interval formula — RV-48): a long-term fact stores its review
   * interval (`review_interval_days`). Every confirmation without an explicit `reviewInDays` — the facts job's
   * `confirm` (`applyFactOperation` → `confirmFact`), `rememberFact` outcome `updated`, a facts-job `update` rewrite
   * (`supersedeFact`) — sets the review date to now + the stored interval and never lengthens it; an explicit
   * `reviewInDays` sets both. A change to long-term takes the class minimum (14). A long-term row without an interval
   * fails loudly. The rows below are created long ago on purpose: the age of a fact must not count.
   */
  describe('D40 — a confirmation keeps the stored review interval', () => {
    const KNEE = 'Knee pain on deep squats';
    /** A long-term fact with a stored interval, created 100 days ago, due since yesterday, raised today (day 0). */
    const raisedWithInterval = async (label: string, reviewIntervalDays: number) => {
      const userId = await newUser(label);
      const id = await insert(userId, KNEE, {
        category: 'physical_constraint',
        durability: 'long_term',
        reviewIntervalDays,
        createdAt: daysFromNow(-100),
        reviewAfter: daysFromNow(-1),
      });
      expect((await loadDueForReview({ userFacts }, { userId, now: NOW })).map(f => f.id)).toEqual([id]);
      await userFacts.markReviewAsked(userId, [id], NOW);
      return { userId, id };
    };
    const jobConfirm = (userId: string, id: string, day: number) =>
      applyFactOperation(
        userFacts,
        userId,
        { op: 'confirm', factId: id },
        null,
        daysFromNow(day),
        daysFromNow(day),
        undefined,
      );
    const jobRewrite = (userId: string, id: string, day: number, reviewInDays?: number) =>
      applyFactOperation(
        userFacts,
        userId,
        {
          op: 'update',
          factId: id,
          category: 'physical_constraint',
          fact: 'Knee pain on deep squats, easing',
          durability: 'long_term',
          ...(reviewInDays !== undefined ? { reviewInDays } : {}),
        },
        'the knee is a bit better',
        daysFromNow(day),
        daysFromNow(day),
        undefined,
      );
    const activeOf = async (userId: string) =>
      (await db.select().from(userFactsTable).where(eq(userFactsTable.userId, userId))).filter(
        r => r.status === 'active',
      );

    it('two job confirmations: 28 days → confirmed day 3 → day 31; again on day 33 → day 61; the interval stays 28', async () => {
      const { userId, id } = await raisedWithInterval('d40_twice', 28);

      await jobConfirm(userId, id, 3);
      expect(await rowOf(id)).toMatchObject({
        reviewAfter: daysFromNow(31),
        reviewIntervalDays: 28,
        status: 'active',
        confirmations: 2,
      });
      expect(await loadDueForReview({ userFacts }, { userId, now: daysFromNow(8) })).toEqual([]);

      await jobConfirm(userId, id, 33);
      expect(await rowOf(id)).toMatchObject({
        reviewAfter: daysFromNow(61),
        reviewIntervalDays: 28,
        status: 'active',
        confirmations: 3,
      });
    });

    it('rememberFact "updated" without reviewInDays: now + the stored interval, the interval unchanged', async () => {
      const { userId, id } = await raisedWithInterval('d40_remember', 28);

      const outcome = await userFacts.rememberFact(
        userId,
        { category: 'physical_constraint', fact: KNEE, factId: id, durability: 'long_term' },
        daysFromNow(3),
      );

      expect(outcome).toMatchObject({ outcome: 'updated', fact: { id } });
      expect(await rowOf(id)).toMatchObject({ reviewAfter: daysFromNow(31), reviewIntervalDays: 28 });
    });

    it('an explicit reviewInDays sets both; a later job confirmation keeps the new interval', async () => {
      const { userId, id } = await raisedWithInterval('d40_explicit', 28);

      await userFacts.rememberFact(
        userId,
        { category: 'physical_constraint', fact: KNEE, factId: id, durability: 'long_term', reviewInDays: 60 },
        daysFromNow(3),
      );
      expect(await rowOf(id)).toMatchObject({ reviewAfter: daysFromNow(63), reviewIntervalDays: 60 });

      await jobConfirm(userId, id, 70);
      expect(await rowOf(id)).toMatchObject({ reviewAfter: daysFromNow(130), reviewIntervalDays: 60 });
    });

    it('a facts-job update rewrite without reviewInDays: the new row gets now + the old row’s interval', async () => {
      const { userId, id } = await raisedWithInterval('d40_rewrite', 28);

      await jobRewrite(userId, id, 3);

      expect(await rowOf(id)).toMatchObject({ status: 'archived', archivedReason: 'superseded' });
      const active = await activeOf(userId);
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({
        fact: 'Knee pain on deep squats, easing',
        supersedesId: id,
        durability: 'long_term',
        reviewAfter: daysFromNow(31),
        reviewIntervalDays: 28,
      });
    });

    it('a facts-job update rewrite with an explicit reviewInDays: the new row stores that interval', async () => {
      const { userId, id } = await raisedWithInterval('d40_rewrite_explicit', 28);

      await jobRewrite(userId, id, 3, 90);

      const active = await activeOf(userId);
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({ supersedesId: id, reviewAfter: daysFromNow(93), reviewIntervalDays: 90 });
    });

    /**
     * Round 8 R3 advisory, current behaviour under D40 pinned: a facts-job `update` rewrite of an ARCHIVED
     * (user-closed) long-term fact, from evidence newer than the closure, is applied — and, being a rewrite, it is a
     * confirmation: the new row carries the closed row's stored interval (now + 28), not the class minimum.
     */
    it('a facts-job update rewrite of a user-closed fact with newer evidence: the new row keeps the stored interval', async () => {
      const userId = await newUser('d40_rewrite_closed');
      const id = await insert(userId, KNEE, {
        category: 'physical_constraint',
        durability: 'long_term',
        reviewIntervalDays: 28,
        createdAt: daysFromNow(-100),
        reviewAfter: daysFromNow(-1),
        status: 'archived',
        archivedReason: 'user_closed',
        archivedAt: daysFromNow(1),
        closedByUserAt: daysFromNow(1),
      });

      await jobRewrite(userId, id, 3);

      expect((await rowOf(id)).status).toBe('archived');
      const active = await activeOf(userId);
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({
        fact: 'Knee pain on deep squats, easing',
        supersedesId: id,
        durability: 'long_term',
        reviewAfter: daysFromNow(31),
        reviewIntervalDays: 28,
      });
    });

    it('creation stores the interval it set: stated, the class minimum when none, null for short', async () => {
      const userId = await newUser('d40_create');
      const remember = (fact: string, over: { durability: 'long_term' | 'short'; reviewInDays?: number }) =>
        userFacts.rememberFact(userId, { category: 'physical_constraint', fact, ...over }, NOW);

      const stated = await remember('Shoulder rehab after surgery', { durability: 'long_term', reviewInDays: 45 });
      const unstated = await remember('Lower back stiffness', { durability: 'long_term' });
      const short = await remember('Sore calves', { durability: 'short' });

      expect(await rowOf(stated.fact.id)).toMatchObject({ reviewAfter: daysFromNow(45), reviewIntervalDays: 45 });
      expect(await rowOf(unstated.fact.id)).toMatchObject({ reviewAfter: daysFromNow(14), reviewIntervalDays: 14 });
      expect(await rowOf(short.fact.id)).toMatchObject({ reviewAfter: null, reviewIntervalDays: null });
    });

    it('a short fact restated as long-term without reviewInDays: the class minimum, stored as its interval', async () => {
      const userId = await newUser('d40_upgrade');
      const id = await insert(userId, KNEE, {
        category: 'physical_constraint',
        durability: 'short',
        onExpiry: 'forget',
        expiresAt: daysFromNow(5),
        createdAt: daysFromNow(-2),
      });

      const outcome = await userFacts.rememberFact(
        userId,
        { category: 'physical_constraint', fact: KNEE, factId: id, durability: 'long_term' },
        daysFromNow(3),
      );

      expect(outcome).toMatchObject({ outcome: 'updated', fact: { id } });
      expect(await rowOf(id)).toMatchObject({
        durability: 'long_term',
        expiresAt: null,
        reviewAfter: daysFromNow(3 + 14),
        reviewIntervalDays: 14,
        status: 'active',
      });
    });

    it('a long-term fact restated as short drops its interval', async () => {
      const { userId, id } = await raisedWithInterval('d40_downgrade', 28);

      await userFacts.rememberFact(
        userId,
        { category: 'physical_constraint', fact: KNEE, factId: id, durability: 'short', ttlDays: 5 },
        daysFromNow(3),
      );

      expect(await rowOf(id)).toMatchObject({
        durability: 'short',
        expiresAt: daysFromNow(8),
        reviewAfter: null,
        reviewIntervalDays: null,
      });
    });

    it('a short fact confirmed keeps its expiry; no review date or interval appears', async () => {
      const userId = await newUser('d40_short');
      const id = await insert(userId, 'Sore calf', {
        category: 'physical_constraint',
        durability: 'short',
        onExpiry: 'forget',
        expiresAt: daysFromNow(5),
      });

      await jobConfirm(userId, id, 3);

      expect(await rowOf(id)).toMatchObject({
        expiresAt: daysFromNow(5),
        reviewAfter: null,
        reviewIntervalDays: null,
        confirmations: 2,
      });
    });

    it('a long-term row without a stored interval: the confirmation fails loudly and writes nothing', async () => {
      const userId = await newUser('d40_no_interval');
      const id = await insert(userId, KNEE, {
        category: 'physical_constraint',
        durability: 'long_term',
        reviewAfter: daysFromNow(-1),
      });

      await expect(jobConfirm(userId, id, 3)).rejects.toThrow(/review interval/);

      expect(await rowOf(id)).toMatchObject({ reviewAfter: daysFromNow(-1), confirmations: 1, status: 'active' });
    });
  });
});
