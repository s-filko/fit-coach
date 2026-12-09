/**
 * claude-runtime-r1 D40 (orchestrator 2026-12-09, RV-48): a long-term fact stores its review interval in days.
 *
 * Contract:
 * - D40's migration is every `drizzle/*.sql` file that sorts after `PRE_D40_LAST` (the last migration before it); at
 *   least one such file must exist.
 * - After all migrations `user_facts.review_interval_days` exists as a nullable `integer`, and `user_facts` has exactly
 *   the columns `schema.ts` declares.
 * - Applied to a database holding pre-D40 rows it backfills every long-term row (active or archived) with
 *   clamp(round(days(review_after − created_at)), 14, 182) — the long-term class bounds — so no long-term fact is left
 *   without an interval; short and permanent rows stay null. Every other column of every row is unchanged.
 *
 * Each case runs on its own throwaway database (name ends in `_test`), created and dropped here, so the shared test
 * schema is never touched and the pre-D40 state can be built by applying only the earlier migrations.
 */
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';

import { FACT_LIFECYCLE_BOUNDS } from '@domain/user/services/fact-lifecycle';

import { userFacts } from '@infra/db/schema';

const PRE_D40_LAST = '0028_runtime_cleanup.sql';
const MIGRATIONS_DIR = path.resolve(process.cwd(), 'drizzle');
const ALL_SQL = readdirSync(MIGRATIONS_DIR)
  .filter(f => f.endsWith('.sql'))
  .sort();
const BEFORE_D40 = ALL_SQL.filter(f => f <= PRE_D40_LAST);
const D40_AND_LATER = ALL_SQL.filter(f => f > PRE_D40_LAST);

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const CREATED = new Date('2026-10-01T08:00:00.000Z');
const after = (ms: number) => new Date(CREATED.getTime() + ms);

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

function connection(database: string): Pool {
  return new Pool({
    host: process.env.DB_HOST!,
    user: process.env.DB_USER!,
    password: process.env.DB_PASSWORD!,
    port: Number(process.env.DB_PORT),
    database,
  });
}

async function applyMigrations(pool: Pool, files: string[]): Promise<void> {
  for (const file of files) {
    await pool.query(readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
  }
}

describeIfDb('D40 review-interval migration (RV-48)', () => {
  const baseDb = process.env.DB_NAME!;
  let admin: Pool;
  let scratchDb: string;
  let pool: Pool;

  beforeAll(() => {
    if (!baseDb.endsWith('_test')) {
      throw new Error(`Refusing to run: DB_NAME "${baseDb}" does not end in _test`);
    }
    admin = connection(baseDb);
  });

  afterAll(async () => {
    await admin.end();
  });

  beforeEach(async () => {
    scratchDb = `fitcoach_d40_${randomBytes(4).toString('hex')}_test`;
    await admin.query(`CREATE DATABASE "${scratchDb}"`);
    pool = connection(scratchDb);
  });

  afterEach(async () => {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS "${scratchDb}" WITH (FORCE)`);
  });

  it('a migration after the last pre-D40 one exists', () => {
    expect(BEFORE_D40[BEFORE_D40.length - 1]).toBe(PRE_D40_LAST);
    expect(D40_AND_LATER.length).toBeGreaterThan(0);
  });

  it('all migrations on a fresh database: review_interval_days is a nullable integer; user_facts matches schema.ts', async () => {
    await applyMigrations(pool, ALL_SQL);

    const { rows } = await pool.query<{ column_name: string; data_type: string; is_nullable: string }>(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'user_facts'`,
    );
    expect(rows.find(r => r.column_name === 'review_interval_days')).toEqual({
      column_name: 'review_interval_days',
      data_type: 'integer',
      is_nullable: 'YES',
    });
    const declared = getTableConfig(userFacts)
      .columns.map(c => c.name)
      .sort();
    expect(rows.map(r => r.column_name).sort()).toEqual(declared);
  });

  it('pre-D40 rows: every long-term row gets clamp(round(days(review_after − created_at)), 14, 182); short and permanent stay null', async () => {
    await applyMigrations(pool, BEFORE_D40);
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

    await applyMigrations(pool, D40_AND_LATER);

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
});
