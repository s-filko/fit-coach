/**
 * Export redacted production runs as draft eval cases.
 * Usage: npm run evals:export -- --since 2026-09-01 [--limit 200]
 *
 * Output is a DRAFT: each record has no `expect` block. A human turns a draft
 * into a live scenario (evals/live/scenarios/) when it is worth one. Redaction:
 * BR-EVAL-003 (docs/PROMPT_EVAL_FRAMEWORK.md § 6).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { argValue } from './lib/cli-args';
import { buildDraftCase } from './lib/draft-case';
import { fetchRunsSince } from './lib/export-query';

async function main(): Promise<void> {
  const sinceArg = argValue('--since', '');
  if (!sinceArg) {
    process.stderr.write('Usage: npm run evals:export -- --since YYYY-MM-DD [--limit 200]\n');
    process.exit(2);
  }
  const since = new Date(sinceArg);
  if (Number.isNaN(since.getTime())) {
    process.stderr.write(`Not a date: ${sinceArg}\n`);
    process.exit(2);
  }
  const limit = Number(argValue('--limit', '200'));

  const runs = await fetchRunsSince(since, limit);

  const { db } = await import('@infra/db/drizzle');
  const { users } = await import('@infra/db/schema');
  const userRows = await db.select().from(users);
  const usersById = new Map(userRows.map(u => [u.id, u as unknown as Record<string, unknown>]));

  const lines: string[] = [];
  let skippedEmpty = 0;

  for (const run of runs) {
    if (run.turns.length === 0) {
      skippedEmpty += 1;
      continue;
    }
    const user = usersById.get(run.userId) ?? {};
    const draft = buildDraftCase(run, user);
    if (!draft) {
      skippedEmpty += 1;
      continue;
    }
    lines.push(JSON.stringify(draft));
  }

  const outDir = join(import.meta.dirname, 'exports');
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, `${new Date().toISOString().slice(0, 10)}.jsonl`);
  writeFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');

  // Counts and paths only — never message content (LOGGING_GUIDE).
  process.stdout.write(
    `Exported ${lines.length} draft cases to ${outPath} (${skippedEmpty} runs skipped: no usable turns)\n`,
  );
}

void main();
