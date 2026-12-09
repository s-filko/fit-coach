/**
 * Throwaway Postgres databases for tests that need a database of their own: migration tests (apply only the
 * migrations before a change, seed, apply the rest) and `db:sync` (a target environment). One harness, shared by
 * every such suite (round 8 R2).
 *
 * A scratch database is created next to the shared test database through an admin connection to it, named
 * `<prefix>_<random>_test`, and dropped with `WITH (FORCE)` after the case (`'each'`) or the suite (`'all'`). It
 * refuses to run unless `DB_NAME` ends in `_test`, so no other database is ever touched.
 */
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Pool } from 'pg';

export const MIGRATIONS_DIR = path.resolve(process.cwd(), 'drizzle');

/** Every migration file, in the order drizzle applies them. */
export const ALL_MIGRATIONS: string[] = readdirSync(MIGRATIONS_DIR)
  .filter(f => f.endsWith('.sql'))
  .sort();

/** The migrations up to and including `lastBefore`, and the ones after it (the change under test and later). */
export interface MigrationSplit {
  lastBefore: string;
  before: string[];
  fromChange: string[];
}

export function splitMigrations(lastBefore: string): MigrationSplit {
  return {
    lastBefore,
    before: ALL_MIGRATIONS.filter(f => f <= lastBefore),
    fromChange: ALL_MIGRATIONS.filter(f => f > lastBefore),
  };
}

/** The case every migration suite opens with: `lastBefore` exists and at least one migration follows it. */
export function itHasMigrationAfter(split: MigrationSplit, label: string): void {
  it(`a migration after the last pre-${label} one exists`, () => {
    expect(split.before[split.before.length - 1]).toBe(split.lastBefore);
    expect(split.fromChange.length).toBeGreaterThan(0);
  });
}

/** A pool on `database` with the test environment's credentials. */
export function connection(database: string): Pool {
  return new Pool({
    host: process.env.DB_HOST!,
    user: process.env.DB_USER!,
    password: process.env.DB_PASSWORD!,
    port: Number(process.env.DB_PORT),
    database,
  });
}

export async function applyMigrations(pool: Pool, files: string[]): Promise<void> {
  for (const file of files) {
    await pool.query(readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
  }
}

/** The columns of a `public` table, by name. */
export async function columnsOf(
  pool: Pool,
  table: string,
): Promise<Map<string, { nullable: boolean; dataType: string }>> {
  const { rows } = await pool.query<{ column_name: string; is_nullable: string; data_type: string }>(
    `SELECT column_name, is_nullable, data_type FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1`,
    [table],
  );
  return new Map(rows.map(r => [r.column_name, { nullable: r.is_nullable === 'YES', dataType: r.data_type }]));
}

/**
 * Registers the hooks of a scratch database: created empty before each case (`'each'`) or once before the suite
 * (`'all'`), dropped after it. `pool()` is the connection to it, valid inside the cases and the suite's own hooks
 * registered after this call.
 */
export function useScratchDatabase(prefix: string, per: 'each' | 'all'): { pool: () => Pool } {
  const baseDb = process.env.DB_NAME!;
  let admin: Pool | null = null;
  let name: string | null = null;
  let scratch: Pool | null = null;

  const create = async (): Promise<void> => {
    name = `${prefix}_${randomBytes(4).toString('hex')}_test`;
    await admin!.query(`CREATE DATABASE "${name}"`);
    scratch = connection(name);
  };
  const drop = async (): Promise<void> => {
    await scratch?.end();
    scratch = null;
    if (name !== null) {
      await admin!.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      name = null;
    }
  };

  beforeAll(async () => {
    if (!baseDb.endsWith('_test')) {
      throw new Error(`Refusing to run: DB_NAME "${baseDb}" does not end in _test`);
    }
    admin = connection(baseDb);
    if (per === 'all') {
      await create();
    }
  });
  afterAll(async () => {
    if (per === 'all') {
      await drop();
    }
    await admin?.end();
  });
  if (per === 'each') {
    beforeEach(create);
    afterEach(drop);
  }

  return {
    pool: () => {
      if (scratch === null) {
        throw new Error('scratch database: no database is open here (outside its hooks or cases)');
      }
      return scratch;
    },
  };
}
