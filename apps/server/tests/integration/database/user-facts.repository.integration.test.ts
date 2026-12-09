import { randomUUID } from 'crypto';

import { eq } from 'drizzle-orm';

import { PermanentFactRefusal, SupersedeTargetRefusal } from '../../../src/domain/user/services/fact-lifecycle';
import { UserFactsRepository } from '../../../src/infra/db/repositories/user-facts.repository';
import { DrizzleUserRepository } from '../../../src/infra/db/repositories/user.repository';
import { db } from '../../../src/infra/db/drizzle';
import { conversationTurns, userFacts as userFactsTable } from '../../../src/infra/db/schema';
import { createTestUserData } from '../../shared/test-factories';

/**
 * UserFactsRepository Integration Tests (ADR-0009 table shape, D-B, D-C;
 * fact-lifecycle plan Task 1, AC-FL-1)
 * Runs under RUN_DB_TESTS=1 against the local compose DB (npm run test:integration).
 * Schema is managed by migrations (drizzle/); assumes the test database has been migrated.
 */

/** A `now` far in the future of every seeded row's dates — nothing is expired against it. */
const FAR_FUTURE = new Date('2030-01-01T00:00:00Z');

describe('UserFactsRepository – integration', () => {
  let repository: UserFactsRepository;
  let userRepo: DrizzleUserRepository;
  let testUserId: string;

  beforeAll(async () => {
    repository = new UserFactsRepository();
    userRepo = new DrizzleUserRepository();

    const user = await userRepo.create(
      createTestUserData({
        username: 'user_facts_test_user',
        firstName: 'Facts',
        lastName: 'Tester',
      }),
    );
    testUserId = user.id;
  });

  /** Seeds one row with full lifecycle control — upsertMany has no lifecycle input yet (Task 2/3). */
  async function seedFact(
    userId: string,
    values: Partial<typeof userFactsTable.$inferInsert> & { fact: string; category: string },
  ): Promise<void> {
    await db.insert(userFactsTable).values({
      userId,
      factKey: values.fact.toLowerCase(),
      ...values,
    });
  }

  /** rememberFact shorthand for legacy-seeding-style assertions (permanent, explicitly stated). */
  async function remember(
    userId: string,
    fact: string,
    category: string,
    extra: { muscleGroup?: string; sourceTurnId?: string } = {},
  ) {
    return repository.rememberFact(
      userId,
      { category: category as never, fact, durability: 'permanent', explicitPermanent: true, ...extra },
      FAR_FUTURE,
      extra.sourceTurnId,
    );
  }

  describe('rememberFact writes (D-C dedupe on the active partial index)', () => {
    it('the same normalised fact twice yields ONE row with confirmations = 2 (the text moves with a correction)', async () => {
      await remember(testUserId, 'Bad lower back.', 'physical_constraint');
      await remember(testUserId, 'bad lower back', 'physical_constraint');

      const facts = await repository.getForPrompt(testUserId, FAR_FUTURE);
      const matches = facts.filter(f => f.category === 'physical_constraint' && f.factKey === 'bad lower back');

      expect(matches).toHaveLength(1);
      expect(matches[0]!.confirmations).toBe(2);
      // The second write is a correction in Task-2 semantics — the text moved.
      // D-C ("the text never moves on a repeat") lives in confirmFact now
      // (the summariser's confirm op) — pinned in the fact-operations describe.
      expect(matches[0]!.fact).toBe('bad lower back');
    });

    it('a different category with the same text yields a second row', async () => {
      const fact = 'Loves squats';
      await remember(testUserId, fact, 'exercise_preference');
      await remember(testUserId, fact, 'coaching_preference');

      const facts = await repository.getForPrompt(testUserId, FAR_FUTURE);
      const matches = facts.filter(f => f.fact === fact);

      expect(matches).toHaveLength(2);
      expect(matches.map(m => m.category).sort()).toEqual(['coaching_preference', 'exercise_preference']);
    });

    it('stores an optional muscleGroup and sourceTurnId', async () => {
      // source_turn_id is a real FK — seed the turn row it cites.
      const [turn] = await db
        .insert(conversationTurns)
        .values({ userId: testUserId, mode: 'coach', role: 'user', content: 'my knee hurts' })
        .returning({ id: conversationTurns.id });
      await remember(testUserId, 'Knee pain on lunges', 'physical_constraint', {
        muscleGroup: 'quads',
        sourceTurnId: turn!.id,
      });

      const facts = await repository.getForPrompt(testUserId, FAR_FUTURE);
      const match = facts.find(f => f.fact === 'Knee pain on lunges');

      expect(match).toBeTruthy();
      expect(match!.muscleGroup).toBe('quads');
      expect(match!.sourceTurnId).toBe(turn!.id);
    });

    it('defaults a new row to status=active with its lifecycle resolved (AC-FL-1)', async () => {
      await remember(testUserId, 'Has a barbell', 'equipment');

      const facts = await repository.getForPrompt(testUserId, FAR_FUTURE);
      const match = facts.find(f => f.fact === 'Has a barbell');

      expect(match).toMatchObject({
        durability: 'permanent',
        expiresAt: null,
        reviewAfter: null,
        onExpiry: null,
        status: 'active',
        archivedAt: null,
        archivedReason: null,
        supersedesId: null,
        context: null,
      });
    });
  });

  describe('getForPrompt', () => {
    it('respects the cap and orders by category then recency', async () => {
      const userData = createTestUserData({ username: 'user_facts_cap_user' });
      const user = await userRepo.create(userData);

      await remember(user.id, 'Has a barbell', 'equipment');
      await remember(user.id, 'Has dumbbells', 'equipment');
      await remember(user.id, 'Vegetarian', 'nutrition_preference');

      const capped = await repository.getForPrompt(user.id, FAR_FUTURE, 2);
      expect(capped).toHaveLength(2);

      const all = await repository.getForPrompt(user.id, FAR_FUTURE, 50);
      expect(all).toHaveLength(3);
      // category then recency: 'equipment' sorts before 'nutrition_preference' asc
      expect(all[0]!.category).toBe('equipment');
      expect(all[1]!.category).toBe('equipment');
      expect(all[2]!.category).toBe('nutrition_preference');
    });

    it('D14: physical constraints are never cut by the cap — 60 other facts, every constraint still returned', async () => {
      const user = await userRepo.create(createTestUserData({ username: 'user_facts_constraint_cap_user' }));
      // 'coaching_preference' / 'equipment' sort before 'physical_constraint' and fill the cap on their own;
      // 'schedule_constraint' sorts after it. Constraints are the OLDEST rows.
      await seedFact(user.id, {
        category: 'physical_constraint',
        fact: 'Lower back: avoid heavy axial loading',
        muscleGroup: 'lower_back',
        createdAt: new Date('2026-01-01T00:00:00Z'),
      });
      await seedFact(user.id, {
        category: 'physical_constraint',
        fact: 'Left knee: no deep flexion',
        muscleGroup: 'quads',
        createdAt: new Date('2026-01-02T00:00:00Z'),
      });
      for (let i = 0; i < 30; i += 1) {
        await seedFact(user.id, { category: 'coaching_preference', fact: `Preference ${i}` });
        await seedFact(user.id, { category: 'equipment', fact: `Machine ${i}` });
      }
      await seedFact(user.id, { category: 'schedule_constraint', fact: 'Trains evenings' });

      const facts = await repository.getForPrompt(user.id, FAR_FUTURE);
      expect(facts).toHaveLength(50);
      const constraints = facts.filter(f => f.category === 'physical_constraint').map(f => f.fact);
      expect(constraints).toEqual(['Left knee: no deep flexion', 'Lower back: avoid heavy axial loading']);
      // Category order is kept: the constraints sit after the categories that sort before them.
      const categories = facts.map(f => f.category);
      expect(categories).toEqual([...categories].sort());
      expect(categories[categories.length - 1]).toBe('physical_constraint');

      // Below the cap: the whole set in category order, the later category after the constraints.
      const all = await repository.getForPrompt(user.id, FAR_FUTURE, 100);
      expect(all).toHaveLength(63);
      expect(all.map(f => f.category).slice(-3)).toEqual([
        'physical_constraint',
        'physical_constraint',
        'schedule_constraint',
      ]);
    });

    it('AC-FL-1: an expired short fact is not returned; the same fact is before its expiry', async () => {
      const userData = createTestUserData({ username: 'user_facts_expiry_user' });
      const user = await userRepo.create(userData);
      const NOW = new Date('2026-09-20T12:00:00Z');

      await seedFact(user.id, {
        category: 'physiological_pattern',
        fact: 'Sore legs after squats',
        durability: 'short',
        expiresAt: new Date(NOW.getTime() - 86_400_000),
        onExpiry: 'forget',
      });

      await expect(repository.getForPrompt(user.id, NOW)).resolves.toHaveLength(0);
      await expect(repository.getForPrompt(user.id, new Date(NOW.getTime() - 2 * 86_400_000))).resolves.toHaveLength(1);
    });

    it('AC-FL-1: an archived fact is never returned, whatever its dates', async () => {
      const userData = createTestUserData({ username: 'user_facts_archived_user' });
      const user = await userRepo.create(userData);

      await seedFact(user.id, {
        category: 'physical_constraint',
        fact: 'Old shoulder tweak',
        muscleGroup: 'shoulders_front',
        durability: 'short',
        expiresAt: new Date('2030-01-01T00:00:00Z'), // still "live" by date — archived anyway
        status: 'archived',
        archivedAt: new Date('2026-09-01T00:00:00Z'),
        archivedReason: 'user_closed',
        closedByUserAt: new Date('2026-09-01T00:00:00Z'),
      });

      await expect(repository.getForPrompt(user.id, new Date())).resolves.toHaveLength(0);
      await expect(repository.getConstraints(user.id, new Date())).resolves.toHaveLength(0);
    });
  });

  describe('getConstraints', () => {
    it('returns only physical_constraint rows with a non-null muscleGroup', async () => {
      const userData = createTestUserData({ username: 'user_facts_constraints_user' });
      const user = await userRepo.create(userData);

      await remember(user.id, 'Herniated disc', 'physical_constraint', { muscleGroup: 'lower_back' });
      await remember(user.id, 'Gets tired easily', 'physical_constraint'); // no muscleGroup
      await remember(user.id, 'Prefers barbell rows', 'exercise_preference', { muscleGroup: 'back_lats' });

      const constraints = await repository.getConstraints(user.id, FAR_FUTURE);

      expect(constraints).toHaveLength(1);
      expect(constraints[0]!.fact).toBe('Herniated disc');
      expect(constraints[0]!.muscleGroup).toBe('lower_back');
    });

    it('AC-FL-1: an expired short constraint no longer rejects anything', async () => {
      const userData = createTestUserData({ username: 'user_facts_expired_constraint_user' });
      const user = await userRepo.create(userData);
      const NOW = new Date('2026-09-20T12:00:00Z');

      await seedFact(user.id, {
        category: 'physical_constraint',
        fact: 'Tweaked lower back last week',
        muscleGroup: 'lower_back',
        durability: 'short',
        expiresAt: new Date(NOW.getTime() - 3_600_000),
        onExpiry: 'ask_once',
      });

      await expect(repository.getConstraints(user.id, NOW)).resolves.toHaveLength(0);
    });
  });

  describe('rememberFact (fact-lifecycle Task 2, AC-FL-2/AC-FL-3) — tool writes', () => {
    it('creates a fact with the class bounds clamped end to end (short 90d TTL -> 14d)', async () => {
      const userData = createTestUserData({ username: 'user_facts_remember_user' });
      const user = await userRepo.create(userData);
      const NOW = new Date('2026-09-21T12:00:00Z');

      const result = await repository.rememberFact(
        user.id,
        { category: 'physiological_pattern', fact: 'Sore legs after squats', durability: 'short', ttlDays: 90 },
        NOW,
      );

      expect(result.outcome).toBe('created');
      if (result.outcome !== 'created') {
        return;
      }
      expect(result.fact.expiresAt).toEqual(new Date(NOW.getTime() + 14 * 86_400_000));
      expect(result.fact.confirmations).toBe(1);
      expect(result.fact.status).toBe('active');
    });

    it('clamps a long-term review below the 2-week floor up to 14 days', async () => {
      const userData = createTestUserData({ username: 'user_facts_remember_lt_user' });
      const user = await userRepo.create(userData);
      const NOW = new Date('2026-09-21T12:00:00Z');

      const result = await repository.rememberFact(
        user.id,
        {
          category: 'physical_constraint',
          fact: 'Broken wrist',
          durability: 'long_term',
          reviewInDays: 3,
          phaseNote: 'in a cast',
        },
        NOW,
      );

      if (result.outcome !== 'created') {
        throw new Error('expected created');
      }
      expect(result.fact.reviewAfter).toEqual(new Date(NOW.getTime() + 14 * 86_400_000));
      expect(result.fact.phaseNote).toBe('in a cast');
      expect(result.fact.phaseAt).toEqual(NOW);
    });

    it('refuses permanent without the gate (PermanentFactRefusal), allows it with explicitPermanent', async () => {
      const userData = createTestUserData({ username: 'user_facts_perm_user' });
      const user = await userRepo.create(userData);
      const NOW = new Date('2026-09-21T12:00:00Z');

      await expect(
        repository.rememberFact(
          user.id,
          { category: 'equipment', fact: 'Has a prosthesis', durability: 'permanent' },
          NOW,
        ),
      ).rejects.toThrow(PermanentFactRefusal);

      const allowed = await repository.rememberFact(
        user.id,
        { category: 'equipment', fact: 'Has a prosthesis', durability: 'permanent', explicitPermanent: true },
        NOW,
      );
      expect(allowed.outcome).toBe('created');
      if (allowed.outcome !== 'created') {
        return;
      }
      expect(allowed.fact.expiresAt).toBeNull();
      expect(allowed.fact.reviewAfter).toBeNull();
    });

    it('an existing ACTIVE fact with the same key is UPDATED in place: text rewritten, confirmations bumped', async () => {
      const userData = createTestUserData({ username: 'user_facts_update_user' });
      const user = await userRepo.create(userData);
      const NOW = new Date('2026-09-21T12:00:00Z');

      const first = await repository.rememberFact(
        user.id,
        { category: 'equipment', fact: 'Has dumbbells up to 12kg', durability: 'short', ttlDays: 7 },
        NOW,
      );
      if (first.outcome !== 'created') {
        throw new Error('expected created');
      }

      // A correction: DIFFERENT text (a new factKey), referenced by id.
      const updated = await repository.rememberFact(
        user.id,
        {
          category: 'equipment',
          fact: 'Has dumbbells up to 20kg',
          durability: 'short',
          ttlDays: 7,
          factId: first.fact.id,
        },
        new Date(NOW.getTime() + 86_400_000),
      );

      expect(updated.outcome).toBe('updated');
      if (updated.outcome !== 'updated') {
        return;
      }
      expect(updated.fact.fact).toBe('Has dumbbells up to 20kg'); // a correction REWRITES the text (unlike compaction)
      expect(updated.fact.confirmations).toBe(2);
      expect(updated.fact.status).toBe('active');

      const rows = await repository.getForPrompt(user.id, NOW);
      expect(rows.filter(r => r.factKey === 'has dumbbells up to 20kg')).toHaveLength(1); // one row, not two

      // A repeat with NO id and the same wording dedupes on the unique key — an update, not a duplicate.
      const repeat = await repository.rememberFact(
        user.id,
        { category: 'equipment', fact: 'Has dumbbells up to 20kg', durability: 'short', ttlDays: 7 },
        NOW,
      );
      expect(repeat.outcome).toBe('updated');
      if (repeat.outcome !== 'updated') {
        return;
      }
      expect(repeat.fact.confirmations).toBe(3);
      expect((await repository.listFacts(user.id, false, NOW)).active).toHaveLength(1);
    });

    it('AC-FL-3: a user-closed key is NOT re-created from older evidence; newer evidence creates a NEW linked row and the closure stays intact', async () => {
      const userData = createTestUserData({ username: 'user_facts_closed_key_user' });
      const user = await userRepo.create(userData);
      const T0 = new Date('2026-09-21T09:00:00Z'); // the statement was made
      const T1 = new Date('2026-09-21T18:00:00Z'); // the user closed the fact
      const T2 = new Date('2026-09-21T20:00:00Z'); // this run's clock (always > T1)
      const T3 = new Date('2026-09-21T19:00:00Z'); // a genuinely newer statement

      await repository.rememberFact(
        user.id,
        { category: 'physical_constraint', fact: 'Shoulder hurts', durability: 'short', ttlDays: 7 },
        T0,
      );
      const closedId = (await repository.getForPrompt(user.id, T0))[0]!.id;
      const closed = await repository.retractFact(user.id, { factId: closedId }, T1);
      expect(closed).toMatchObject({ status: 'archived', archivedReason: 'user_closed', closedByUserAt: T1 });

      // FINDING 2 pin — cannot pass by accident: the RUN clock is well past the
      // closure, but the EVIDENCE predates it (a summariser replaying an old
      // turn). The comparison must use evidenceAt, not now.
      const stale = await repository.rememberFact(
        user.id,
        { category: 'physical_constraint', fact: 'Shoulder hurts', durability: 'short', ttlDays: 7, evidenceAt: T0 },
        T2,
      );
      expect(stale.outcome).toBe('skipped_stale_evidence');
      // Nothing was written: the closed row is untouched.
      const afterStale = await repository.listFacts(user.id, true, T2);
      expect(afterStale.active).toEqual([]);
      expect(afterStale.archived.map(f => f.id)).toEqual([closedId]);

      // FINDING 1 pin: evidence NEWER than the closure creates a NEW active row
      // linked via supersedes_id — the closed row is never un-archived.
      const fresh = await repository.rememberFact(
        user.id,
        { category: 'physical_constraint', fact: 'Shoulder hurts', durability: 'short', ttlDays: 7, evidenceAt: T3 },
        T2,
      );
      expect(fresh.outcome).toBe('created');
      if (fresh.outcome !== 'created') {
        return;
      }
      expect(fresh.fact.id).not.toBe(closedId); // a NEW row
      expect(fresh.fact.supersedesId).toBe(closedId); // linked to the closed one
      expect(fresh.fact.status).toBe('active');
      expect(fresh.fact.createdAt).toEqual(T2); // date arithmetic keeps the RUN clock
      expect(fresh.fact.expiresAt).toEqual(new Date(T2.getTime() + 7 * 86_400_000));

      // The closure evidence survives for wave B's recurrence promotion.
      const afterFresh = await repository.listFacts(user.id, true, T2);
      expect(afterFresh.active.map(f => f.id)).toEqual([fresh.fact.id]);
      const stillClosed = afterFresh.archived.find(f => f.id === closedId);
      expect(stillClosed).toMatchObject({ status: 'archived', archivedReason: 'user_closed', closedByUserAt: T1 });
    });

    it('AC-FL-3: without evidenceAt, the evidence defaults to the run clock — a live conversation is always newer than the closure', async () => {
      const userData = createTestUserData({ username: 'user_facts_default_evidence_user' });
      const user = await userRepo.create(userData);
      const T0 = new Date('2026-09-21T12:00:00Z');
      const T1 = new Date('2026-09-21T18:00:00Z');
      const T2 = new Date('2026-09-21T20:00:00Z');

      await repository.rememberFact(
        user.id,
        { category: 'equipment', fact: 'Borrowed a barbell', durability: 'short', ttlDays: 5 },
        T0,
      );
      const closedId = (await repository.getForPrompt(user.id, T0))[0]!.id;
      await repository.retractFact(user.id, { factId: closedId }, T1);

      const again = await repository.rememberFact(
        user.id,
        { category: 'equipment', fact: 'Borrowed a barbell', durability: 'short', ttlDays: 5 },
        T2,
      );
      expect(again.outcome).toBe('created');
      if (again.outcome !== 'created') {
        return;
      }
      expect(again.fact.supersedesId).toBe(closedId);
    });

    it('confirmFact bumps the counter WITHOUT rewriting the text (D-C) and skips non-active rows', async () => {
      const userData = createTestUserData({ username: 'user_facts_confirm_user' });
      const user = await userRepo.create(userData);
      const NOW = new Date('2026-09-21T12:00:00Z');

      const created = await remember(user.id, 'Trains at home with dumbbells only', 'equipment');
      const factId = created.outcome === 'created' ? created.fact.id : null;
      if (factId === null) {
        throw new Error('expected created');
      }
      const before = (await repository.getForPrompt(user.id, NOW))[0]!;

      await expect(repository.confirmFact(user.id, factId, NOW)).resolves.toBe(true);
      await expect(repository.confirmFact(user.id, '00000000-0000-4000-8000-0000000000ff', NOW)).resolves.toBe(false);

      const after = (await repository.getForPrompt(user.id, NOW))[0]!;
      expect(after.confirmations).toBe(before.confirmations + 1);
      expect(after.fact).toBe(before.fact); // D-C: the text never moves
      expect(after.updatedAt).toEqual(NOW); // the run clock, not the DB clock

      // An archived row is never confirmed back to life.
      await repository.retractFact(user.id, { factId }, NOW);
      await expect(repository.confirmFact(user.id, factId, NOW)).resolves.toBe(false);
    });

    it('supersedeFact archives the old row (reason superseded) and creates a NEW linked row', async () => {
      const userData = createTestUserData({ username: 'user_facts_supersede_op_user' });
      const user = await userRepo.create(userData);
      const T0 = new Date('2026-09-21T12:00:00Z');

      const created = await remember(user.id, 'Dumbbells up to 12kg', 'equipment');
      const oldId = created.outcome === 'created' ? created.fact.id : null;
      if (oldId === null) {
        throw new Error('expected created');
      }

      const result = await repository.supersedeFact(
        user.id,
        { factId: oldId, category: 'equipment', fact: 'Dumbbells up to 20kg', durability: 'short', ttlDays: 14 },
        T0,
        T0,
      );

      expect(result?.outcome).toBe('created');
      const listing = await repository.listFacts(user.id, true, T0);
      expect(listing.active.map(f => f.id)).not.toContain(oldId);
      const old = listing.archived.find(f => f.id === oldId);
      expect(old).toMatchObject({ status: 'archived', archivedReason: 'superseded', fact: 'Dumbbells up to 12kg' });
      const fresh = listing.active.find(f => f.fact === 'Dumbbells up to 20kg');
      expect(fresh?.supersedesId).toBe(oldId);
    });

    it('supersedeFact never re-adds a user-closed fact from stale evidence (AC-FL-3)', async () => {
      const userData = createTestUserData({ username: 'user_facts_supersede_stale_user' });
      const user = await userRepo.create(userData);
      const T0 = new Date('2026-09-21T09:00:00Z');
      const T1 = new Date('2026-09-21T18:00:00Z'); // closure
      const T2 = new Date('2026-09-21T20:00:00Z'); // run clock

      const created = await remember(user.id, 'Shoulder tweak', 'physical_constraint', {
        muscleGroup: 'shoulders_front',
      });
      const factId = created.outcome === 'created' ? created.fact.id : null;
      if (factId === null) {
        throw new Error('expected created');
      }
      await repository.retractFact(user.id, { factId }, T1);

      const stale = await repository.supersedeFact(
        user.id,
        { factId, category: 'physical_constraint', fact: 'Shoulder fully recovered', durability: 'short', ttlDays: 5 },
        T0, // evidence predates the closure
        T2,
      );
      expect(stale).toMatchObject({ outcome: 'skipped_stale_evidence' });
      const listing = await repository.listFacts(user.id, true, T2);
      expect(listing.active).toEqual([]);
    });

    it('retractFact stamps the closure at the EVIDENCE time (the summariser clock), updatedAt at the run clock', async () => {
      const userData = createTestUserData({ username: 'user_facts_retract_evidence_user' });
      const user = await userRepo.create(userData);
      const T0 = new Date('2026-09-21T09:00:00Z');
      const T2 = new Date('2026-09-21T20:00:00Z');

      const created = await remember(user.id, 'Knee pain when running', 'physical_constraint', {
        muscleGroup: 'quads',
      });
      const factId = created.outcome === 'created' ? created.fact.id : null;
      if (factId === null) {
        throw new Error('expected created');
      }

      const retracted = await repository.retractFact(
        user.id,
        { factId, evidenceAt: T0, reason: 'the user said the knee is fine now' },
        T2,
      );

      expect(retracted).toMatchObject({ status: 'archived', archivedReason: 'user_closed', closedByUserAt: T0 });
      expect(retracted?.updatedAt).toEqual(T2);
      expect(retracted?.context).toBe('the user said the knee is fine now');

      // The stale-evidence guard now measures against T0 (the retraction's own
      // time), not T2 — evidence from BEFORE the retraction is stale even though
      // the run clock is hours later.
      const stale = await repository.rememberFact(
        user.id,
        {
          category: 'physical_constraint',
          fact: 'Knee pain when running',
          durability: 'short',
          ttlDays: 5,
          evidenceAt: new Date(T0.getTime() - 1000),
        },
        T2,
      );
      expect(stale.outcome).toBe('skipped_stale_evidence');
    });

    it('links a genuinely new statement to the closed fact via supersedesFactId', async () => {
      const userData = createTestUserData({ username: 'user_facts_supersede_user' });
      const user = await userRepo.create(userData);
      const T0 = new Date('2026-09-21T12:00:00Z');

      await repository.rememberFact(
        user.id,
        { category: 'physical_constraint', fact: 'Right shoulder injured', durability: 'short', ttlDays: 7 },
        T0,
      );
      const closedId = (await repository.getForPrompt(user.id, T0))[0]!.id;
      await repository.retractFact(user.id, { factId: closedId }, new Date(T0.getTime() + 3_600_000));

      const replaced = await repository.rememberFact(
        user.id,
        {
          category: 'physical_constraint',
          fact: 'Left shoulder injured after the fall',
          durability: 'long_term',
          reviewInDays: 30,
          supersedesFactId: closedId,
        },
        new Date(T0.getTime() + 7_200_000),
      );

      expect(replaced.outcome).toBe('created');
      if (replaced.outcome !== 'created') {
        return;
      }
      expect(replaced.fact.supersedesId).toBe(closedId);
      expect(replaced.fact.id).not.toBe(closedId); // a NEW row — the closed one keeps its history
    });

    /**
     * claude-runtime-r1 live finding (2026-12-06): `supersedesFactId` names only an ARCHIVED fact of the same user.
     * Pointing it at an active fact used to create a second active row linked to a fact that was never closed (two
     * active knee facts). The write is refused with `SupersedeTargetRefusal` and nothing is stored.
     */
    describe('supersedesFactId must name a closed fact of this user', () => {
      const T0 = new Date('2026-12-06T10:00:00Z');
      const T1 = new Date('2026-12-06T10:05:00Z');

      async function rowsOf(userId: string) {
        return db.select().from(userFactsTable).where(eq(userFactsTable.userId, userId));
      }

      it('an ACTIVE target is refused (reason "active"): no row is written, the active fact is untouched', async () => {
        const user = await userRepo.create(createTestUserData({ username: 'user_facts_supersede_active' }));
        const seeded = await repository.rememberFact(
          user.id,
          {
            category: 'physical_constraint',
            fact: 'Left knee pain, wears a brace for squats',
            durability: 'long_term',
            reviewInDays: 30,
          },
          T0,
        );
        if (seeded.outcome !== 'created') {
          throw new Error('expected created');
        }
        const before = await rowsOf(user.id);

        const attempt = repository.rememberFact(
          user.id,
          {
            category: 'physical_constraint',
            fact: 'Right knee pain, wears a brace for squats',
            durability: 'long_term',
            reviewInDays: 30,
            supersedesFactId: seeded.fact.id,
          },
          T1,
        );

        await expect(attempt).rejects.toBeInstanceOf(SupersedeTargetRefusal);
        await expect(attempt).rejects.toMatchObject({ reason: 'active', factId: seeded.fact.id });
        expect(await rowsOf(user.id)).toEqual(before);
      });

      it('an id with no fact at all is refused (reason "not_found"): nothing is written', async () => {
        const user = await userRepo.create(createTestUserData({ username: 'user_facts_supersede_unknown' }));
        const unknownId = randomUUID();

        const attempt = repository.rememberFact(
          user.id,
          {
            category: 'physical_constraint',
            fact: 'Right knee aches after running',
            durability: 'long_term',
            reviewInDays: 30,
            supersedesFactId: unknownId,
          },
          T1,
        );

        await expect(attempt).rejects.toBeInstanceOf(SupersedeTargetRefusal);
        await expect(attempt).rejects.toMatchObject({ reason: 'not_found', factId: unknownId });
        expect(await rowsOf(user.id)).toEqual([]);
      });

      it("another user's CLOSED fact is refused as not found: nothing is written for either user", async () => {
        const owner = await userRepo.create(createTestUserData({ username: 'user_facts_supersede_owner' }));
        const other = await userRepo.create(createTestUserData({ username: 'user_facts_supersede_other' }));
        const owned = await repository.rememberFact(
          owner.id,
          { category: 'physical_constraint', fact: 'Sore wrist on push-ups', durability: 'short', ttlDays: 7 },
          T0,
        );
        if (owned.outcome !== 'created') {
          throw new Error('expected created');
        }
        await repository.retractFact(owner.id, { factId: owned.fact.id }, T0);
        const ownerBefore = await rowsOf(owner.id);

        const attempt = repository.rememberFact(
          other.id,
          {
            category: 'physical_constraint',
            fact: 'Sore wrist on push-ups again',
            durability: 'short',
            ttlDays: 7,
            supersedesFactId: owned.fact.id,
          },
          T1,
        );

        await expect(attempt).rejects.toBeInstanceOf(SupersedeTargetRefusal);
        await expect(attempt).rejects.toMatchObject({ reason: 'not_found', factId: owned.fact.id });
        expect(await rowsOf(other.id)).toEqual([]);
        expect(await rowsOf(owner.id)).toEqual(ownerBefore);
      });

      it('the re-open path is checked too: a closed key re-stated with the id of an ACTIVE fact is refused', async () => {
        const user = await userRepo.create(createTestUserData({ username: 'user_facts_supersede_reopen_active' }));
        const closed = await repository.rememberFact(
          user.id,
          { category: 'physical_constraint', fact: 'Lower back tightness', durability: 'short', ttlDays: 7 },
          T0,
        );
        const active = await repository.rememberFact(
          user.id,
          { category: 'physical_constraint', fact: 'Tight hamstrings', durability: 'long_term', reviewInDays: 30 },
          T0,
        );
        if (closed.outcome !== 'created' || active.outcome !== 'created') {
          throw new Error('expected created');
        }
        await repository.retractFact(user.id, { factId: closed.fact.id }, T0);
        const before = await rowsOf(user.id);

        // The same key as the closed row (the archived branch), but the link names the ACTIVE row.
        const attempt = repository.rememberFact(
          user.id,
          {
            category: 'physical_constraint',
            fact: 'Lower back tightness',
            durability: 'short',
            ttlDays: 7,
            supersedesFactId: active.fact.id,
          },
          T1,
        );

        await expect(attempt).rejects.toBeInstanceOf(SupersedeTargetRefusal);
        await expect(attempt).rejects.toMatchObject({ reason: 'active', factId: active.fact.id });
        expect(await rowsOf(user.id)).toEqual(before);
      });
    });
  });

  describe('retractFact / forgetFact (AC-FL-2; delete = archive, owner decision 2026-09-21)', () => {
    it('retract archives and KEEPS the row, the history and the counter; never deletes', async () => {
      const userData = createTestUserData({ username: 'user_facts_retract_user' });
      const user = await userRepo.create(userData);
      const NOW = new Date('2026-09-21T12:00:00Z');

      const created = await repository.rememberFact(
        user.id,
        { category: 'exercise_dislike', fact: 'Hates burpees', durability: 'short', ttlDays: 5 },
        NOW,
      );
      if (created.outcome !== 'created') {
        throw new Error('expected created');
      }

      const retracted = await repository.retractFact(user.id, { factId: created.fact.id }, NOW);

      expect(retracted).toMatchObject({
        status: 'archived',
        archivedReason: 'user_closed',
        closedByUserAt: NOW,
        confirmations: 1,
      });
      // The row is still there — invisible to the prompt, visible to a listing with archived.
      await expect(repository.getForPrompt(user.id, NOW)).resolves.toHaveLength(0);
      const listed = await repository.listFacts(user.id, true, NOW);
      expect(listed.archived.map(f => f.id)).toContain(created.fact.id);
    });

    it('retract is idempotent: an already-archived fact comes back unchanged', async () => {
      const userData = createTestUserData({ username: 'user_facts_retract_idem_user' });
      const user = await userRepo.create(userData);
      const NOW = new Date('2026-09-21T12:00:00Z');

      const created = await repository.rememberFact(
        user.id,
        { category: 'equipment', fact: 'Borrowed a barbell', durability: 'short', ttlDays: 5 },
        NOW,
      );
      if (created.outcome !== 'created') {
        throw new Error('expected created');
      }
      await repository.retractFact(user.id, { factId: created.fact.id }, NOW);
      const again = await repository.retractFact(
        user.id,
        { factId: created.fact.id },
        new Date(NOW.getTime() + 3_600_000),
      );

      expect(again).toMatchObject({ status: 'archived' });
      expect(again?.archivedAt).toEqual(NOW); // the first closure is kept, not re-stamped
    });

    it('retract and forget of an unknown id return null', async () => {
      const userData = createTestUserData({ username: 'user_facts_missing_user' });
      const user = await userRepo.create(userData);

      await expect(
        repository.retractFact(user.id, { factId: '00000000-0000-0000-0000-0000000000aa' }, new Date()),
      ).resolves.toBeNull();
      await expect(
        repository.forgetFact(user.id, { factId: '00000000-0000-0000-0000-0000000000ab' }, new Date()),
      ).resolves.toBeNull();
    });

    /** Raw rows of the user — the table itself, not a filtered read. */
    const rowsOf = (userId: string) => db.select().from(userFactsTable).where(eq(userFactsTable.userId, userId));

    it('forget ARCHIVES as user_deleted with the user’s word stamped — the row is never removed', async () => {
      const user = await userRepo.create(createTestUserData({ username: 'user_facts_delete_user' }));
      const NOW = new Date('2026-09-21T12:00:00Z');
      const created = await repository.rememberFact(
        user.id,
        {
          category: 'nutrition_preference',
          fact: 'Allergic to shrimp',
          durability: 'permanent',
          explicitPermanent: true,
        },
        NOW,
      );
      if (created.outcome !== 'created') {
        throw new Error('expected created');
      }

      const forgotten = await repository.forgetFact(user.id, { factId: created.fact.id }, NOW);

      expect(forgotten).toMatchObject({
        status: 'archived',
        archivedReason: 'user_deleted',
        closedByUserAt: NOW,
        archivedAt: NOW,
        confirmations: 1,
      });
      const rows = await rowsOf(user.id);
      expect(rows).toHaveLength(1); // nothing removed: the history a recurrence count reads is still there
      expect(rows[0]).toMatchObject({ fact: 'Allergic to shrimp', status: 'archived', archivedReason: 'user_deleted' });
    });

    it('a forgotten fact is invisible EVERYWHERE: prompt, hard guard, and the listing in BOTH modes', async () => {
      const user = await userRepo.create(createTestUserData({ username: 'user_facts_forget_hidden_user' }));
      const NOW = new Date('2026-09-21T12:00:00Z');
      const created = await repository.rememberFact(
        user.id,
        {
          category: 'physical_constraint',
          fact: 'Fused lumbar vertebrae',
          muscleGroup: 'lower_back',
          durability: 'permanent',
          explicitPermanent: true,
        },
        NOW,
      );
      if (created.outcome !== 'created') {
        throw new Error('expected created');
      }
      await expect(repository.getConstraints(user.id, NOW)).resolves.toHaveLength(1); // it DID bind before

      await repository.forgetFact(user.id, { factId: created.fact.id }, NOW);

      await expect(repository.getForPrompt(user.id, NOW)).resolves.toEqual([]);
      // No exercise is blocked by it any more.
      await expect(repository.getConstraints(user.id, NOW)).resolves.toEqual([]);
      await expect(repository.listFacts(user.id, false, NOW)).resolves.toEqual({ active: [], archived: [] });
      // Even when asked for archived.
      await expect(repository.listFacts(user.id, true, NOW)).resolves.toEqual({ active: [], archived: [] });
    });

    it('retract vs forget in the archived listing: user_closed still shows, user_deleted never does', async () => {
      const user = await userRepo.create(createTestUserData({ username: 'user_facts_two_roads_user' }));
      const NOW = new Date('2026-09-21T12:00:00Z');
      const make = async (fact: string) => {
        const r = await repository.rememberFact(
          user.id,
          { category: 'equipment', fact, durability: 'short', ttlDays: 5 },
          NOW,
        );
        if (r.outcome !== 'created') {
          throw new Error('expected created');
        }
        return r.fact.id;
      };
      const closedId = await make('Has a kettlebell');
      const deletedId = await make('Has a rowing machine');
      await repository.retractFact(user.id, { factId: closedId }, NOW);
      await repository.forgetFact(user.id, { factId: deletedId }, NOW);

      const { archived } = await repository.listFacts(user.id, true, NOW);

      expect(archived.map(f => [f.fact, f.archivedReason])).toEqual([['Has a kettlebell', 'user_closed']]);
    });

    it('forget is idempotent, and it UPGRADES an already-archived fact: only the reason moves, the archive stamps stay', async () => {
      const user = await userRepo.create(createTestUserData({ username: 'user_facts_forget_upgrade_user' }));
      const NOW = new Date('2026-09-21T12:00:00Z');
      const created = await repository.rememberFact(
        user.id,
        { category: 'equipment', fact: 'Borrowed a barbell', durability: 'short', ttlDays: 5 },
        NOW,
      );
      if (created.outcome !== 'created') {
        throw new Error('expected created');
      }
      await repository.retractFact(user.id, { factId: created.fact.id }, NOW); // "no longer true" first…
      const later = new Date(NOW.getTime() + 3_600_000);

      // …then "forget it entirely".
      const upgraded = await repository.forgetFact(user.id, { factId: created.fact.id }, later);

      expect(upgraded).toMatchObject({
        status: 'archived',
        archivedReason: 'user_deleted',
        archivedAt: NOW,
        closedByUserAt: NOW,
      });
      // Now hidden from the listing too.
      expect((await repository.listFacts(user.id, true, later)).archived).toEqual([]);
      const again = await repository.forgetFact(
        user.id,
        { factId: created.fact.id },
        new Date(later.getTime() + 60_000),
      );
      expect(again?.updatedAt).toEqual(later); // idempotent: not re-stamped
    });

    it('a genuinely NEWER statement after a deletion creates a NEW active fact linked to the deleted row; older evidence is refused', async () => {
      const user = await userRepo.create(createTestUserData({ username: 'user_facts_forget_restate_user' }));
      const NOW = new Date('2026-09-21T12:00:00Z');
      const first = await repository.rememberFact(
        user.id,
        {
          category: 'physical_constraint',
          fact: 'Left shoulder aches after pressing',
          durability: 'short',
          ttlDays: 5,
        },
        NOW,
      );
      if (first.outcome !== 'created') {
        throw new Error('expected created');
      }
      await repository.forgetFact(user.id, { factId: first.fact.id }, NOW);
      const input = {
        category: 'physical_constraint' as const,
        fact: 'Left shoulder aches after pressing',
        durability: 'short' as const,
        ttlDays: 5,
      };

      const stale = await repository.rememberFact(
        user.id,
        { ...input, evidenceAt: new Date(NOW.getTime() - 60_000) },
        NOW,
      );
      expect(stale.outcome).toBe('skipped_stale_evidence');

      const restated = await repository.rememberFact(user.id, input, new Date(NOW.getTime() + 2 * 86_400_000));
      expect(restated.outcome).toBe('created');
      expect(restated.fact).toMatchObject({ status: 'active', supersedesId: first.fact.id });
      expect(await rowsOf(user.id)).toHaveLength(2); // the deleted row is still there, beside the new one
    });
  });

  describe('listFacts (AC-FL-8: the review listing)', () => {
    it('returns active facts (expired excluded) and archived only when asked, with the closure reason', async () => {
      const userData = createTestUserData({ username: 'user_facts_list_user' });
      const user = await userRepo.create(userData);
      const NOW = new Date('2026-09-21T12:00:00Z');

      const live = await repository.rememberFact(
        user.id,
        { category: 'equipment', fact: 'Has a barbell', durability: 'permanent', explicitPermanent: true },
        NOW,
      );
      await repository.rememberFact(
        user.id,
        { category: 'physiological_pattern', fact: 'Sore legs', durability: 'short', ttlDays: 1 },
        new Date(NOW.getTime() - 3 * 86_400_000),
      ); // expired by NOW
      const closed = live.outcome === 'created' ? live.fact : null;
      if (!closed) {
        throw new Error('expected created');
      }
      await repository.retractFact(user.id, { factId: closed.id }, NOW);

      const activeOnly = await repository.listFacts(user.id, false, NOW);
      expect(activeOnly.active.map(f => f.id)).toEqual([]); // the expired short fact is out, the closed one is out
      expect(activeOnly.archived).toEqual([]);

      const withArchived = await repository.listFacts(user.id, true, NOW);
      expect(withArchived.active).toEqual([]);
      expect(withArchived.archived.map(f => f.id)).toEqual([closed.id]);
      expect(withArchived.archived[0]).toMatchObject({ archivedReason: 'user_closed' });
    });
  });

  describe('close-out review fixes', () => {
    it('finding 3: forgetting the TARGET of a supersede link hides it from the user but keeps the chain — the survivor still points at it', async () => {
      const userData = createTestUserData({ username: 'user_facts_fk_delete_user' });
      const user = await userRepo.create(userData);
      const T0 = new Date('2026-09-21T12:00:00Z');

      const created = await remember(user.id, 'Old knee issue', 'physical_constraint', { muscleGroup: 'quads' });
      const oldId = created.outcome === 'created' ? created.fact.id : null;
      if (oldId === null) {
        throw new Error('expected created');
      }

      const superseded = await repository.supersedeFact(
        user.id,
        {
          factId: oldId,
          category: 'physical_constraint',
          fact: 'Knee fully rehabbed',
          durability: 'short',
          ttlDays: 5,
        },
        T0,
        T0,
      );
      const survivorId = superseded?.outcome === 'created' ? superseded.fact.id : null;
      if (survivorId === null) {
        throw new Error('expected created');
      }

      // The erase-me case: a history-carrying fact is exactly what a user asks to delete. Nothing is
      // removed now, so the link survives — the chain a recurrence count reads stays intact.
      await expect(repository.forgetFact(user.id, { factId: oldId }, T0)).resolves.toMatchObject({
        archivedReason: 'user_deleted',
      });
      const listing = await repository.listFacts(user.id, true, T0);
      expect(listing.archived.map(f => f.id)).not.toContain(oldId); // hidden from the user's view…
      const survivor = listing.active.find(f => f.id === survivorId);
      expect(survivor).toBeDefined();
      expect(survivor?.supersedesId).toBe(oldId); // …but not unlinked
    });

    it('finding 2: supersedeFact with explicitPermanent stores the new row permanent', async () => {
      const userData = createTestUserData({ username: 'user_facts_supersede_perm_user' });
      const user = await userRepo.create(userData);
      const T0 = new Date('2026-09-21T12:00:00Z');

      const created = await remember(user.id, 'Recovering shoulder', 'physical_constraint', {
        muscleGroup: 'shoulders_front',
      });
      const oldId = created.outcome === 'created' ? created.fact.id : null;
      if (oldId === null) {
        throw new Error('expected created');
      }

      const result = await repository.supersedeFact(
        user.id,
        {
          factId: oldId,
          category: 'physical_constraint',
          fact: 'Shoulder permanently limited after surgery',
          durability: 'permanent',
          explicitPermanent: true,
        },
        T0,
        T0,
      );

      expect(result?.outcome).toBe('created');
      if (result?.outcome !== 'created') {
        return;
      }
      expect(result.fact.durability).toBe('permanent');
      expect(result.fact.expiresAt).toBeNull();
      expect(result.fact.reviewAfter).toBeNull();
    });

    it('advisory: a NON-short row with a stray past expires_at is still visible — the SQL filter checks durability, like isActiveForPrompt', async () => {
      const userData = createTestUserData({ username: 'user_facts_durability_filter_user' });
      const user = await userRepo.create(userData);
      const NOW = new Date('2026-09-21T12:00:00Z');

      // A malformed/legacy row: long_term with a stray expires_at in the past.
      // isActiveForPrompt ignores the date for non-short facts; the SQL must too.
      await seedFact(user.id, {
        category: 'physical_constraint',
        fact: 'Herniated disc under long recovery',
        durability: 'long_term',
        expiresAt: new Date(NOW.getTime() - 86_400_000),
        reviewAfter: new Date(NOW.getTime() + 30 * 86_400_000),
      });

      await expect(repository.getForPrompt(user.id, NOW)).resolves.toHaveLength(1);
    });
  });

  // Expiry, performed (course-check plan, expiry task): the explicit "due" read and the guarded archive.
  describe('getExpiredActive / archiveExpired', () => {
    const NOW = new Date('2026-09-21T12:00:00Z');
    const DAY = 86_400_000;

    async function freshUser(name: string): Promise<string> {
      const user = await userRepo.create(createTestUserData({ username: name, firstName: 'Exp', lastName: 'Tester' }));
      return user.id;
    }

    it('returns exactly the ACTIVE short facts whose TTL is up (<=): both on_expiry kinds, nothing else', async () => {
      const userId = await freshUser('expiry_read_user');
      const short = (fact: string, expiresAt: Date, onExpiry: 'forget' | 'ask_once', extra = {}) =>
        seedFact(userId, { category: 'physical_constraint', fact, durability: 'short', expiresAt, onExpiry, ...extra });
      await short('ask expired', new Date(NOW.getTime() - DAY), 'ask_once');
      await short('forget expired', new Date(NOW.getTime() - 2 * DAY), 'forget');
      await short('expires exactly now', NOW, 'forget');
      await short('not yet', new Date(NOW.getTime() + DAY), 'ask_once');
      await short('already archived', new Date(NOW.getTime() - DAY), 'ask_once', {
        status: 'archived',
        archivedAt: NOW,
        archivedReason: 'user_closed',
      });
      await seedFact(userId, {
        category: 'physical_constraint',
        fact: 'long-term never expires',
        durability: 'long_term',
        expiresAt: new Date(NOW.getTime() - DAY),
        reviewAfter: new Date(NOW.getTime() + DAY),
      });

      const due = await repository.getExpiredActive(userId, NOW);

      expect(due.map(f => f.fact)).toEqual(['forget expired', 'ask expired', 'expires exactly now']); // oldest expiry first
    });

    it('leaves the prompt and the guard untouched: expired rows are hidden from getForPrompt/getConstraints before AND after they are archived', async () => {
      const userId = await freshUser('expiry_hidden_user');
      await seedFact(userId, {
        category: 'physical_constraint',
        fact: 'tweaked shoulder',
        muscleGroup: 'shoulders_front',
        durability: 'short',
        expiresAt: new Date(NOW.getTime() - DAY),
        onExpiry: 'ask_once',
      });

      expect(await repository.getForPrompt(userId, NOW)).toEqual([]);
      expect(await repository.getConstraints(userId, NOW)).toEqual([]);
      const [row] = await repository.getExpiredActive(userId, NOW);
      await repository.archiveExpired(userId, row!.id, NOW);
      expect(await repository.getForPrompt(userId, NOW)).toEqual([]);
      expect(await repository.getConstraints(userId, NOW)).toEqual([]);
    });

    it('archiveExpired writes archived / expired with the run clock, NOT a user closure, and is idempotent', async () => {
      const userId = await freshUser('expiry_archive_user');
      await seedFact(userId, {
        category: 'physical_constraint',
        fact: 'sore back today',
        durability: 'short',
        expiresAt: new Date(NOW.getTime() - DAY),
        onExpiry: 'forget',
      });
      const [row] = await repository.getExpiredActive(userId, NOW);

      expect(await repository.archiveExpired(userId, row!.id, NOW)).toBe(true);
      expect(await repository.archiveExpired(userId, row!.id, new Date(NOW.getTime() + DAY))).toBe(false);

      const [after] = (await repository.listFacts(userId, true, NOW)).archived;
      expect(after).toMatchObject({ status: 'archived', archivedReason: 'expired', closedByUserAt: null });
      expect(after!.archivedAt).toEqual(NOW); // the first archive is kept, never re-stamped
      expect(await repository.getExpiredActive(userId, NOW)).toEqual([]);
    });

    it('the guard lives in the write: a fact not expired, of another user, or re-stated since is NOT archived', async () => {
      const userId = await freshUser('expiry_guard_user');
      const otherId = await freshUser('expiry_guard_other');
      await seedFact(userId, {
        category: 'physical_constraint',
        fact: 'renewed since',
        durability: 'short',
        expiresAt: new Date(NOW.getTime() + DAY), // TTL renewed after the list was read
        onExpiry: 'forget',
      });
      await seedFact(userId, {
        category: 'physical_constraint',
        fact: 'expired but someone else asks',
        durability: 'short',
        expiresAt: new Date(NOW.getTime() - DAY),
        onExpiry: 'forget',
      });
      const rows = await db.select().from(userFactsTable).where(eq(userFactsTable.userId, userId));
      const renewed = rows.find(r => r.fact === 'renewed since')!;
      const expired = rows.find(r => r.fact === 'expired but someone else asks')!;

      expect(await repository.archiveExpired(userId, renewed.id, NOW)).toBe(false);
      expect(await repository.archiveExpired(otherId, expired.id, NOW)).toBe(false);
      expect((await repository.listFacts(userId, true, NOW)).archived).toEqual([]);
    });

    it('an EXPIRED archive counts from the expiry date: a restatement made after the expiry (before the archive ran) is NEW evidence, an older one is stale', async () => {
      const userId = await freshUser('expiry_closure_user');
      const expiresAt = new Date(NOW.getTime() - 3 * DAY);
      await seedFact(userId, {
        category: 'physical_constraint',
        fact: 'shoulder ache after pressing',
        durability: 'short',
        expiresAt,
        onExpiry: 'forget',
      });
      const [row] = await repository.getExpiredActive(userId, NOW);
      await repository.archiveExpired(userId, row!.id, NOW); // archived_at = NOW, three days AFTER the expiry

      const input = {
        category: 'physical_constraint' as const,
        fact: 'shoulder ache after pressing',
        durability: 'short' as const,
      };
      // Stated one day after the expiry — after the subject ended, before the archive ran: genuinely new.
      const fresh = await repository.rememberFact(
        userId,
        { ...input, evidenceAt: new Date(NOW.getTime() - 2 * DAY) },
        NOW,
      );
      expect(fresh.outcome).toBe('created');
      expect(fresh.fact.supersedesId).toBe(row!.id);
    });

    it('…while evidence from BEFORE the expiry is old news about the ended subject and is skipped', async () => {
      const userId = await freshUser('expiry_stale_user');
      await seedFact(userId, {
        category: 'physical_constraint',
        fact: 'hip tightness',
        durability: 'short',
        expiresAt: new Date(NOW.getTime() - 3 * DAY),
        onExpiry: 'forget',
      });
      const [row] = await repository.getExpiredActive(userId, NOW);
      await repository.archiveExpired(userId, row!.id, NOW);

      const stale = await repository.rememberFact(
        userId,
        {
          category: 'physical_constraint',
          fact: 'hip tightness',
          durability: 'short',
          evidenceAt: new Date(NOW.getTime() - 4 * DAY),
        },
        NOW,
      );
      expect(stale.outcome).toBe('skipped_stale_evidence');
    });
  });

  // fact-verification plan Task 5 (D17-D19): the user's quote round-trips the
  // `user_facts.evidence` column — written on the new row by rememberFact and
  // on the SUPERSEDING row by supersedeFact (the old row keeps its own quote
  // as history); a write without a quote stores NULL.
  describe('evidence column round-trip (fact-verification Task 5, D17-D19)', () => {
    async function freshUser(name: string): Promise<string> {
      const user = await userRepo.create(
        createTestUserData({ username: name, firstName: 'Quote', lastName: 'Tester' }),
      );
      return user.id;
    }

    it('rememberFact stores the quote on the new row and reads it back; no quote → NULL', async () => {
      const userId = await freshUser('evidence_roundtrip_user');
      const NOW = new Date('2026-09-28T12:00:00Z');

      await repository.rememberFact(
        userId,
        {
          category: 'physical_constraint',
          fact: 'Knee pain for 5 days',
          durability: 'long_term',
          explicitPermanent: false,
          evidence: 'колено болит уже пять дней',
        },
        NOW,
      );
      await repository.rememberFact(
        userId,
        { category: 'equipment', fact: 'Has a barbell', durability: 'permanent', explicitPermanent: true },
        NOW,
      );

      const facts = await repository.getForPrompt(userId, NOW);
      const knee = facts.find(f => f.fact === 'Knee pain for 5 days');
      const barbell = facts.find(f => f.fact === 'Has a barbell');

      expect(knee?.evidence).toBe('колено болит уже пять дней');
      expect(barbell?.evidence).toBeNull();
    });

    it('supersedeFact puts the quote on the NEW row; the superseded row keeps its own quote (D19)', async () => {
      const userId = await freshUser('evidence_supersede_user');
      const T0 = new Date('2026-09-28T12:00:00Z');

      const created = await repository.rememberFact(
        userId,
        {
          category: 'equipment',
          fact: 'Dumbbells up to 12kg',
          durability: 'permanent',
          explicitPermanent: true,
          evidence: 'гантели до двенадцати',
        },
        T0,
      );
      const oldId = created.outcome === 'created' ? created.fact.id : null;
      if (oldId === null) {
        throw new Error('expected created');
      }

      const result = await repository.supersedeFact(
        userId,
        {
          factId: oldId,
          category: 'equipment',
          fact: 'Dumbbells up to 20kg',
          durability: 'short',
          ttlDays: 14,
          evidence: 'теперь гантели до двадцати',
        },
        T0,
        T0,
      );

      expect(result?.outcome).toBe('created');
      expect(result?.fact.evidence).toBe('теперь гантели до двадцати');

      const listing = await repository.listFacts(userId, true, T0);
      const old = listing.archived.find(f => f.id === oldId);
      expect(old?.evidence).toBe('гантели до двенадцати'); // history keeps its own
    });
  });
});
