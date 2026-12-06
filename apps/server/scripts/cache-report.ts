/**
 * Zero-LLM cache and cost report of one user's window (claude-runtime-r1 T13c): hit rate, uncached / read / written /
 * output tokens per model from `llm_calls`, and the cost the runtime reported per turn (`conversation_runs.cost_usd`).
 * Read-only.
 *
 * Run: npm run cache-report -- <userId> <from ISO> <to ISO> [--env-file <path>]
 *
 * `--env-file` works as in print-transcript: the imports that open a database connection are dynamic, so they
 * resolve only after the override has loaded its file.
 */
import path from 'node:path';

import dotenv from 'dotenv';

function usageError(message: string): never {
  console.error(`${message}\n`);
  console.error('Usage: npm run cache-report -- <userId> <from ISO> <to ISO> [--env-file <path>]');
  process.exit(2);
}

function argValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx === -1 ? undefined : args[idx + 1];
}

async function run(): Promise<void> {
  const args = process.argv.slice(2);
  const [userId, fromRaw, toRaw] = args;
  if (!userId || !fromRaw || !toRaw || userId.startsWith('--')) {
    usageError('<userId> <from> <to> are required');
  }
  const from = new Date(fromRaw);
  const to = new Date(toRaw);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    usageError('<from> and <to> must be ISO dates');
  }
  const envFile = argValue(args, '--env-file');
  if (envFile) {
    dotenv.config({ path: path.resolve(process.cwd(), envFile), override: true });
  }

  const [{ pool }, { buildCacheReport, formatCacheReport }, { formatDatabaseTarget, describeSchemaError }] =
    await Promise.all([
      import('@infra/db/drizzle'),
      import('@infra/observability/cache-report'),
      import('@infra/observability/db-target'),
    ]);

  const target = {
    host: String(pool.options.host),
    port: Number(pool.options.port),
    database: String(pool.options.database),
  };
  console.log(formatDatabaseTarget(target));
  try {
    const report = await buildCacheReport({ userId, from, to });
    console.log(formatCacheReport(report));
  } catch (err) {
    const friendly = describeSchemaError(err, target);
    if (friendly) {
      console.error(friendly);
      process.exitCode = 1;
      return;
    }
    throw err;
  } finally {
    await pool.end();
  }
}

run().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
