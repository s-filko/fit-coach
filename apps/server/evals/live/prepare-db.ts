/**
 * The live harness's own database (claude-runtime-r1 T10a): dropped and created fresh every run, `vector` extension,
 * the migrations deploy applies, then the exercise catalog through the production seed script. The embeddings are
 * seeded in the harness process afterwards (`seedLiveEmbeddings` in run-live.ts): the `seed-embeddings.ts` child
 * aborts on macOS at exit (ONNX runtime, exit 134) after it has written every row, which a child exit code cannot
 * tell apart from a real failure.
 *
 * Refuses any database whose name does not end in `_test`. The seed scripts load the full server config, which
 * requires the agent settings; they never call the model, so they get dummy agent values (a placeholder token and a
 * throwaway config dir), never the real token.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';

/** The database the live harness owns unless `--db` names another `_test` one. */
export const DEFAULT_LIVE_DB = 'fitcoach_live_test';

export function assertLiveTestDatabase(dbName: string | undefined): asserts dbName is string {
  if (typeof dbName !== 'string' || !dbName.endsWith('_test')) {
    throw new Error(
      `The live harness refuses database '${dbName ?? '<unset>'}': the name must end in _test. ` +
        'It drops and recreates that database on every run.',
    );
  }
  if (!/^[a-z0-9_]+$/.test(dbName)) {
    throw new Error(`The live harness refuses database '${dbName}': only lower-case letters, digits and _ are allowed`);
  }
}

export interface DbConnection {
  host: string;
  port: number;
  user: string;
  password: string;
}

export function connectionOf(fileEnv: Record<string, string>): DbConnection {
  for (const key of ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD'] as const) {
    if (fileEnv[key] === undefined) {
      throw new Error(`${key} is missing from the env file`);
    }
  }
  return {
    host: fileEnv['DB_HOST']!,
    port: Number(fileEnv['DB_PORT']),
    user: fileEnv['DB_USER']!,
    password: fileEnv['DB_PASSWORD']!,
  };
}

/** Environment of the seed scripts: the env file, the live DB, placeholder agent settings (never the real token). */
export function seedScriptEnv(
  fileEnv: Record<string, string>,
  dbName: string,
  inherited: Record<string, string>,
): Record<string, string> {
  return {
    ...inherited,
    ...fileEnv,
    DB_NAME: dbName,
    CLAUDE_CODE_OAUTH_TOKEN: 'seed-scripts-do-not-call-the-model',
    COACH_AGENT_CONFIG_DIR: mkdtempSync(join(tmpdir(), 'fitcoach-seed-agent-')),
  };
}

function runSeed(serverRoot: string, script: string, env: Record<string, string>): void {
  const res = spawnSync(join(serverRoot, 'node_modules', '.bin', 'tsx'), [script], {
    cwd: serverRoot,
    env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    const tail = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim().split('\n').slice(-30).join('\n');
    throw new Error(`Seed script ${script} failed (exit ${String(res.status)}):\n${tail}`);
  }
}

export async function prepareLiveDatabase(opts: {
  conn: DbConnection;
  dbName: string;
  serverRoot: string;
  seedEnv: Record<string, string>;
  log: (line: string) => void;
}): Promise<void> {
  const { conn, dbName, serverRoot, log } = opts;
  assertLiveTestDatabase(dbName);

  const admin = new Client({ ...conn, database: 'postgres' });
  await admin.connect();
  try {
    log(`dropping and creating ${dbName}`);
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.end();
  }

  const client = new Client({ ...conn, database: dbName });
  await client.connect();
  try {
    await client.query('CREATE EXTENSION IF NOT EXISTS vector');
    log('applying migrations');
    await migrate(drizzle(client), { migrationsFolder: join(serverRoot, 'drizzle') });
  } finally {
    await client.end();
  }

  log('seeding the exercise catalog');
  runSeed(serverRoot, 'src/infra/db/seeds/exercises.seed.ts', opts.seedEnv);
}
