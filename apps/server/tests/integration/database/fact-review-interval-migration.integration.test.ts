/**
 * claude-runtime-r1 D40 (orchestrator 2026-12-09, RV-48): a long-term fact stores its review interval in days.
 *
 * Contract:
 * - D40's migration is every `drizzle/*.sql` file that sorts after `0028_runtime_cleanup.sql` (the last migration
 *   before it); at least one such file must exist.
 * - After all migrations `user_facts.review_interval_days` exists as a nullable `integer`, and `user_facts` has exactly
 *   the columns `schema.ts` declares.
 * - Applied to a database holding pre-D40 rows it backfills every long-term row (active or archived) that has a
 *   review date with clamp(round(days(review_after − created_at)), 14, 182) — the long-term class bounds; a long-term
 *   row without a review date stays null (no interval is implied, a confirmation then fails loudly); short and
 *   permanent rows stay null. Every other column of every row is unchanged.
 *
 * Each case runs on its own scratch database (`tests/helpers/scratch-db.ts`), so the shared test schema is never
 * touched and the pre-D40 state can be built by applying only the earlier migrations.
 */
import { getTableConfig } from 'drizzle-orm/pg-core';

import { FACT_LIFECYCLE_BOUNDS } from '@domain/user/services/fact-lifecycle';

import { userFacts } from '@infra/db/schema';

import {
  ALL_MIGRATIONS,
  applyMigrations,
  columnsOf,
  itHasMigrationAfter,
  splitMigrations,
  useScratchDatabase,
} from '@tests/helpers/scratch-db';

const D40 = splitMigrations('0028_runtime_cleanup.sql');

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const CREATED = new Date('2026-10-01T08:00:00.000Z');
const after = (ms: number) => new Date(CREATED.getTime() + ms);

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

describeIfDb('D40 review-interval migration (RV-48)', () => {
  const scratch = useScratchDatabase('fitcoach_d40', 'each');

  itHasMigrationAfter(D40, 'D40');

  it('all migrations on a fresh database: review_interval_days is a nullable integer; user_facts matches schema.ts', async () => {
    const pool = scratch.pool();
    await applyMigrations(pool, ALL_MIGRATIONS);

    const columns = await columnsOf(pool, 'user_facts');
    expect(columns.get('review_interval_days')).toEqual({ nullable: true, dataType: 'integer' });
    const declared = getTableConfig(userFacts)
      .columns.map(c => c.name)
      .sort();
    expect([...columns.keys()].sort()).toEqual(declared);
  });

  it('pre-D40 rows: every long-term row with a review date gets clamp(round(days(review_after − created_at)), 14, 182); short and permanent stay null', async () => {
    const pool = scratch.pool();
    await applyMigrations(pool, D40.before);
    const { rows: userRows } = await pool.query<{ id: string }>(
      "INSERT INTO users (first_name) VALUES ('Legacy') RETURNING id",
    );
    const userId = userRows[0]!.id;

    const { minDays, maxDays } = FACT_LIFECYCLE_BOUNDS.longTerm;
    // [fact key, durability, review_after, status, the interval expected after the migration]
    const seeded: [string, string, Date | null, string, number | null][] = [
      ['lt_28', 'long_term', after(28 * DAY_MS), 'active', 28],
      ['lt_28_14h', 'long_term', after(28 * DAY_MS + 14 * HOUR_MS), 'active', 29],
      ['lt_30_5h', 'long_term', after(30 * DAY_MS + 5 * HOUR_MS), 'active', 30],
      ['lt_10', 'long_term', after(10 * DAY_MS), 'active', minDays],
      ['lt_min', 'long_term', after(minDays * DAY_MS), 'active', minDays],
      ['lt_max', 'long_term', after(maxDays * DAY_MS), 'active', maxDays],
      ['lt_200', 'long_term', after(200 * DAY_MS), 'active', maxDays],
      ['lt_archived_90', 'long_term', after(90 * DAY_MS), 'archived', 90],
      ['short', 'short', null, 'active', null],
      ['permanent', 'permanent', null, 'active', null],
    ];
    for (const [key, durability, reviewAfter, status] of seeded) {
      await pool.query(
        `INSERT INTO user_facts (user_id, category, fact, fact_key, durability, review_after, expires_at, status,
           created_at, updated_at)
         VALUES ($1, 'physical_constraint', $2, $2, $3, $4, $5, $6, $7, $7)`,
        [userId, key, durability, reviewAfter, durability === 'short' ? after(5 * DAY_MS) : null, status, CREATED],
      );
    }
    const before = await pool.query('SELECT * FROM user_facts WHERE user_id = $1 ORDER BY fact_key', [userId]);

    await applyMigrations(pool, D40.fromChange);

    const { rows } = await pool.query<{ fact_key: string; review_interval_days: number | null }>(
      'SELECT fact_key, review_interval_days FROM user_facts WHERE user_id = $1 ORDER BY fact_key',
      [userId],
    );
    expect(Object.fromEntries(rows.map(r => [r.fact_key, r.review_interval_days]))).toEqual(
      Object.fromEntries(seeded.map(([key, , , , expected]) => [key, expected])),
    );
    // Nothing else moves: every pre-D40 column of every row reads back as it was.
    const afterRows = await pool.query('SELECT * FROM user_facts WHERE user_id = $1 ORDER BY fact_key', [userId]);
    expect(afterRows.rows.map(({ review_interval_days: _interval, ...rest }) => rest)).toEqual(before.rows);
  });

  /**
   * Round 8 R3: LEAST / GREATEST ignore NULL, so clamp(NULL) would be 14 — an interval nothing implies. A long-term row
   * without a review date (active or archived) keeps a null interval: a later confirmation of it then fails loudly
   * (D40: "a long-term fact without an interval is a loud error, never a guess").
   */
  it('a pre-D40 long-term row without a review date keeps a null interval, never the class minimum', async () => {
    const pool = scratch.pool();
    await applyMigrations(pool, D40.before);
    const { rows: userRows } = await pool.query<{ id: string }>(
      "INSERT INTO users (first_name) VALUES ('Legacy') RETURNING id",
    );
    for (const [key, status] of [
      ['lt_no_review_active', 'active'],
      ['lt_no_review_archived', 'archived'],
    ]) {
      await pool.query(
        `INSERT INTO user_facts (user_id, category, fact, fact_key, durability, review_after, status, created_at,
           updated_at)
         VALUES ($1, 'physical_constraint', $2, $2, 'long_term', NULL, $3, $4, $4)`,
        [userRows[0]!.id, key, status, CREATED],
      );
    }

    await applyMigrations(pool, D40.fromChange);

    const { rows } = await pool.query<{ fact_key: string; review_interval_days: number | null }>(
      'SELECT fact_key, review_interval_days FROM user_facts ORDER BY fact_key',
    );
    expect(rows).toEqual([
      { fact_key: 'lt_no_review_active', review_interval_days: null },
      { fact_key: 'lt_no_review_archived', review_interval_days: null },
    ]);
  });
});
