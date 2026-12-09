/**
 * claude-runtime-r1 T13b (AC-CR1-13b; FI-MEM-06, FI-BG-03, FI-AUD-05): the destructive migration that removes what the
 * graph runtime left in the database.
 *
 * Contract:
 * - T13b's migration is every `drizzle/*.sql` file that sorts after `PRE_T13B_LAST` (the last migration before it);
 *   at least one such file must exist.
 * - Applied to a database (fresh, or holding pre-T13b rows) it drops `checkpoints`, `checkpoint_blobs`,
 *   `checkpoint_writes`, `checkpoint_migrations` (LangGraph created them at runtime, so they may be absent),
 *   `conversation_summaries`, `load_recommendations`; backfills `conversation_turns.mode` from `phase` and
 *   `conversation_runs.mode` from `phase_in` where `mode` is null (registration → onboarding; chat, plan_creation,
 *   session_planning → coach; training → workout) and makes both NOT NULL; drops `conversation_turns.phase`,
 *   `conversation_runs.{phase_in, phase_out, prompt_versions, transition, budget_report, tokens_reasoning}`; deletes
 *   `summary` turn rows (a `user_facts` row citing one as `source_turn_id` survives with the link set to NULL) and
 *   recreates `conversation_turn_kind` / `conversation_role` without `summary`; maps outcome
 *   `budget_exhausted` → `core_error` and recreates `conversation_run_outcome` without it; drops the
 *   `conversation_phase` type; drops `llm_calls.reasoning_tokens` and the six cache attribution columns
 *   (`cache_expected`, `cache_diverged_at`, `cache_shared_prefix_tokens`, `cache_gap_ms`, `cache_break`,
 *   `cache_break_lost_tokens`). Rows of every other kind survive unchanged.
 * - After all migrations the three conversation / audit tables have exactly the columns `schema.ts` declares.
 *
 * Each case runs on its own throwaway database (name ends in `_test`), created and dropped here, so the shared test
 * schema is never touched and the pre-T13b state can be built by applying only the earlier migrations.
 */
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';

import { conversationRuns, conversationTurns, llmCalls } from '@infra/db/schema';

const PRE_T13B_LAST = '0027_amusing_sabretooth.sql';
const MIGRATIONS_DIR = path.resolve(process.cwd(), 'drizzle');
const ALL_SQL = readdirSync(MIGRATIONS_DIR)
  .filter(f => f.endsWith('.sql'))
  .sort();
const BEFORE_T13B = ALL_SQL.filter(f => f <= PRE_T13B_LAST);
const T13B_AND_LATER = ALL_SQL.filter(f => f > PRE_T13B_LAST);

const CHECKPOINT_TABLES = ['checkpoints', 'checkpoint_blobs', 'checkpoint_writes', 'checkpoint_migrations'];
const DROPPED_TABLES = [...CHECKPOINT_TABLES, 'conversation_summaries', 'load_recommendations'];
const DROPPED_COLUMNS: Record<string, string[]> = {
  conversation_turns: ['phase'],
  conversation_runs: ['phase_in', 'phase_out', 'prompt_versions', 'transition', 'budget_report', 'tokens_reasoning'],
  llm_calls: [
    'reasoning_tokens',
    'cache_expected',
    'cache_diverged_at',
    'cache_shared_prefix_tokens',
    'cache_gap_ms',
    'cache_break',
    'cache_break_lost_tokens',
  ],
};
const KEPT_COLUMNS: Record<string, string[]> = {
  conversation_turns: ['mode', 'kind', 'role', 'run_id', 'seq'],
  conversation_runs: ['mode', 'agent_session_id', 'cost_usd', 'num_turns', 'tokens_cached', 'tokens_cache_write'],
  llm_calls: ['cache_read_tokens', 'cache_write_tokens', 'input_tokens', 'output_tokens', 'job', 'prompt_hashes'],
};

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

async function tableExists(pool: Pool, table: string): Promise<boolean> {
  const { rows } = await pool.query('SELECT to_regclass($1) AS oid', [`public.${table}`]);
  return rows[0].oid !== null;
}

async function columnsOf(pool: Pool, table: string): Promise<Map<string, { nullable: boolean }>> {
  const { rows } = await pool.query<{ column_name: string; is_nullable: string }>(
    "SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
    [table],
  );
  return new Map(rows.map(r => [r.column_name, { nullable: r.is_nullable === 'YES' }]));
}

async function enumValues(pool: Pool, typeName: string): Promise<string[] | null> {
  const { rows } = await pool.query<{ label: string }>(
    `SELECT e.enumlabel AS label FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
     JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'public' AND t.typname = $1 ORDER BY e.enumsortorder`,
    [typeName],
  );
  if (rows.length > 0) {
    return rows.map(r => r.label);
  }
  const exists = await pool.query('SELECT 1 FROM pg_type WHERE typname = $1', [typeName]);
  return exists.rowCount === 0 ? null : [];
}

describeIfDb('T13b destructive migration (AC-CR1-13b)', () => {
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
    scratchDb = `fitcoach_t13b_${randomBytes(4).toString('hex')}_test`;
    await admin.query(`CREATE DATABASE "${scratchDb}"`);
    pool = connection(scratchDb);
  });

  afterEach(async () => {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS "${scratchDb}" WITH (FORCE)`);
  });

  it('a migration after the last pre-T13b one exists', () => {
    expect(BEFORE_T13B[BEFORE_T13B.length - 1]).toBe(PRE_T13B_LAST);
    expect(T13B_AND_LATER.length).toBeGreaterThan(0);
  });

  it('all migrations on a fresh database: the old runtime tables, columns, enum values and the phase type are gone', async () => {
    await applyMigrations(pool, ALL_SQL);

    for (const table of DROPPED_TABLES) {
      expect({ table, exists: await tableExists(pool, table) }).toEqual({ table, exists: false });
    }
    for (const [table, dropped] of Object.entries(DROPPED_COLUMNS)) {
      const cols = await columnsOf(pool, table);
      expect({ table, present: dropped.filter(c => cols.has(c)) }).toEqual({ table, present: [] });
      expect({ table, missing: KEPT_COLUMNS[table].filter(c => !cols.has(c)) }).toEqual({ table, missing: [] });
    }
    expect((await columnsOf(pool, 'conversation_turns')).get('mode')).toEqual({ nullable: false });
    expect((await columnsOf(pool, 'conversation_runs')).get('mode')).toEqual({ nullable: false });

    expect(await enumValues(pool, 'conversation_turn_kind')).toEqual([
      'human',
      'ai',
      'tool_call',
      'tool_result',
      'system_note',
    ]);
    expect(await enumValues(pool, 'conversation_role')).toEqual(['user', 'assistant', 'system']);
    expect(await enumValues(pool, 'conversation_run_outcome')).toEqual([
      'ok',
      'llm_unavailable',
      'core_error',
      'limit_reached',
    ]);
    expect(await enumValues(pool, 'conversation_phase')).toBeNull();
  });

  it('after all migrations conversation_turns, conversation_runs and llm_calls have exactly the columns schema.ts declares', async () => {
    await applyMigrations(pool, ALL_SQL);

    const tables: PgTable[] = [conversationTurns, conversationRuns, llmCalls];
    for (const table of tables) {
      const config = getTableConfig(table);
      const declared = config.columns.map(c => c.name).sort();
      const actual = [...(await columnsOf(pool, config.name)).keys()].sort();
      expect({ table: config.name, columns: actual }).toEqual({ table: config.name, columns: declared });
    }
  });

  it('pre-T13b rows: mode backfilled from phase, summary rows deleted (a fact citing one keeps the fact, link nulled), budget_exhausted → core_error, other rows kept, checkpoint tables dropped', async () => {
    await applyMigrations(pool, BEFORE_T13B);
    // LangGraph created its tables at runtime (never through a migration); dev holds them.
    for (const table of CHECKPOINT_TABLES) {
      await pool.query(`CREATE TABLE "${table}" (thread_id text NOT NULL)`);
    }
    await pool.query("INSERT INTO checkpoints (thread_id) VALUES ('legacy-thread')");

    const { rows: userRows } = await pool.query<{ id: string }>(
      "INSERT INTO users (first_name) VALUES ('Legacy') RETURNING id",
    );
    const userId = userRows[0].id;

    const phases = ['registration', 'chat', 'plan_creation', 'session_planning', 'training'] as const;
    for (const phase of phases) {
      await pool.query(
        "INSERT INTO conversation_turns (user_id, phase, role, content, kind) VALUES ($1, $2, 'user', $3, 'human')",
        [userId, phase, `turn:${phase}`],
      );
      await pool.query(
        `INSERT INTO conversation_runs (run_id, user_id, phase_in, latency_ms, outcome)
         VALUES (gen_random_uuid(), $1, $2, 10, 'ok')`,
        [userId, phase],
      );
    }
    // An agent-era row: mode already set, no phase — must keep its mode.
    await pool.query(
      "INSERT INTO conversation_turns (user_id, mode, role, content, kind) VALUES ($1, 'workout', 'assistant', 'turn:agent', 'ai')",
      [userId],
    );
    await pool.query(
      `INSERT INTO conversation_runs (run_id, user_id, mode, latency_ms, outcome, cost_usd)
       VALUES (gen_random_uuid(), $1, 'onboarding', 10, 'ok', 0.0123)`,
      [userId],
    );
    // A compaction summary turn — removed with the kind. Old compaction stored its id as the source of the facts it
    // extracted (`user_facts.source_turn_id`, FK ON DELETE NO ACTION): the fact must survive with the link nulled.
    const { rows: summaryRows } = await pool.query<{ id: string }>(
      `INSERT INTO conversation_turns (user_id, phase, role, content, kind) VALUES ($1, 'chat', 'summary', 'turn:summary', 'summary')
       RETURNING id`,
      [userId],
    );
    const summaryTurnId = summaryRows[0].id;
    await pool.query(
      `INSERT INTO user_facts (user_id, category, fact, fact_key, source_turn_id)
       VALUES ($1, 'injury', 'Left knee pain on deep squats', 'left_knee', $2)`,
      [userId, summaryTurnId],
    );
    // Non-ok outcomes: budget_exhausted is remapped, llm_unavailable is kept.
    await pool.query(
      `INSERT INTO conversation_runs (run_id, user_id, phase_in, latency_ms, outcome, error_class)
       VALUES (gen_random_uuid(), $1, 'training', 10, 'budget_exhausted', 'budget'),
              (gen_random_uuid(), $1, 'chat', 10, 'llm_unavailable', 'outage')`,
      [userId],
    );
    await pool.query(
      `INSERT INTO conversation_summaries (user_id, episode_id, phase_at_end, structured, rendered)
       VALUES ($1, gen_random_uuid(), 'chat', '{}'::jsonb, 'old summary')`,
      [userId],
    );
    await pool.query(
      `INSERT INTO llm_calls (run_id, user_id, call_index, model, latency_ms, input_tokens, cache_read_tokens,
         cache_write_tokens, reasoning_tokens, cache_break, cache_break_lost_tokens)
       VALUES (gen_random_uuid(), $1, 1, 'legacy-model', 50, 100, 80, 20, 7, 'none', 0)`,
      [userId],
    );

    await applyMigrations(pool, T13B_AND_LATER);

    const turns = await pool.query<{ content: string; mode: string }>(
      'SELECT content, mode::text AS mode FROM conversation_turns WHERE user_id = $1 ORDER BY content',
      [userId],
    );
    expect(turns.rows).toEqual([
      { content: 'turn:agent', mode: 'workout' },
      { content: 'turn:chat', mode: 'coach' },
      { content: 'turn:plan_creation', mode: 'coach' },
      { content: 'turn:registration', mode: 'onboarding' },
      { content: 'turn:session_planning', mode: 'coach' },
      { content: 'turn:training', mode: 'workout' },
    ]);

    const runs = await pool.query<{ mode: string; outcome: string; error_class: string | null; cost_usd: string }>(
      `SELECT mode::text AS mode, outcome::text AS outcome, error_class, cost_usd::text AS cost_usd
       FROM conversation_runs WHERE user_id = $1`,
      [userId],
    );
    const byOutcomeAndMode = runs.rows.map(r => `${r.outcome}:${r.mode}`).sort();
    expect(byOutcomeAndMode).toEqual(
      [
        'ok:onboarding', // registration
        'ok:coach', // chat
        'ok:coach', // plan_creation
        'ok:coach', // session_planning
        'ok:workout', // training
        'ok:onboarding', // agent-era row, mode kept
        'core_error:workout', // budget_exhausted, training
        'llm_unavailable:coach', // chat
      ].sort(),
    );
    expect(runs.rows.find(r => r.outcome === 'core_error')!.error_class).toBe('budget');
    expect(runs.rows.filter(r => r.cost_usd !== null).map(r => Number(r.cost_usd))).toEqual([0.0123]);

    const summaryLeft = await pool.query('SELECT id FROM conversation_turns WHERE id = $1', [summaryTurnId]);
    expect(summaryLeft.rowCount).toBe(0);
    const facts = await pool.query<{ fact_key: string; source_turn_id: string | null }>(
      'SELECT fact_key, source_turn_id FROM user_facts WHERE user_id = $1',
      [userId],
    );
    expect(facts.rows).toEqual([{ fact_key: 'left_knee', source_turn_id: null }]);

    const calls = await pool.query(
      'SELECT model, input_tokens, cache_read_tokens, cache_write_tokens FROM llm_calls WHERE user_id = $1',
      [userId],
    );
    expect(calls.rows).toEqual([
      { model: 'legacy-model', input_tokens: 100, cache_read_tokens: 80, cache_write_tokens: 20 },
    ]);

    for (const table of DROPPED_TABLES) {
      expect({ table, exists: await tableExists(pool, table) }).toEqual({ table, exists: false });
    }
    expect(await enumValues(pool, 'conversation_phase')).toBeNull();
  });
});
