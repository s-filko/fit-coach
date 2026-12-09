/**
 * The live harness CLI (claude-runtime-r1 T10a/T10b; `npm run evals`, `npm run smoke`): the real server, the real
 * model on the personal subscription token, a dedicated test database, the scenario set driven through the bot API.
 *
 *   npm run evals -- --report-dir <dir> [--only <id,id>] [--db <name>_test] [--token-file <path>]
 *                    [--model sonnet] [--effort low] [--max-turns 8] [--job-model haiku]
 *   npm run smoke -- --report-dir <dir>          (the scenarios marked smoke)
 *   npm run evals -- --list                      (the scenarios and their inventory rows; no DB, no model)
 *
 * Steps: refuse unless the database name ends in `_test` → drop/create it, `vector`, migrations, catalog and
 * embeddings → start `src/index.ts` as a child (`.env.test`, the live DB, a free port, the token from the token file, a
 * fresh `COACH_AGENT_CONFIG_DIR`) → per scenario a fresh user registered through `/api/bot/user` → the report
 * (`report.json`, `report.md`, `transcripts/`, `server.log`) in the report directory. Exit code 1 when any scenario
 * failed.
 */
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { flagValue } from '@evals/lib/cli-args';

import { createHttpCoachApi } from './http-client';
import {
  assertLiveTestDatabase,
  connectionOf,
  DEFAULT_LIVE_DB,
  prepareLiveDatabase,
  seedScriptEnv,
} from './prepare-db';
import { buildReport, formatReportMarkdown, writeReport } from './report';
import { runScenario } from './runner';
import { LIVE_SCENARIOS, selectScenarios } from './scenarios';
import {
  type AgentSettings,
  buildServerEnv,
  freePort,
  inheritedEnv,
  loadEnvFile,
  readToken,
  schemaDefault,
  startServer,
} from './server-process';
import { createSessionFiles } from './session-files';
import type { ScenarioResult } from './types';

type AgentSettingKey = 'COACH_AGENT_MODEL' | 'COACH_AGENT_EFFORT' | 'COACH_AGENT_MAX_TURNS' | 'COACH_AGENT_JOB_MODEL';

/** An agent setting: its flag, else the server config's default for the key; a key without a default throws. */
function agentSetting(name: string, key: AgentSettingKey): string {
  const value = flagValue(process.argv, name) ?? schemaDefault(key);
  if (value === undefined) {
    throw new Error(`${name} is required: ${key} has no default in the server config`);
  }
  return value;
}

const log = (line: string): void => {
  process.stdout.write(`[live] ${line}\n`);
};

/**
 * Embeds every catalog exercise in this process and checks none is left without an embedding. Runs after
 * `process.env` points at the live DB (the modules read the config on load).
 */
async function seedLiveEmbeddings(): Promise<void> {
  const { EmbeddingService } = await import('@infra/ai/embedding.service');
  const { embedPendingExercises } = await import('@infra/db/seeds/embed-pending-exercises');
  const { pool } = await import('@infra/db/drizzle');
  const service = new EmbeddingService();
  try {
    log(`seeding the exercise embeddings: ${await embedPendingExercises(service)} row(s)`);
  } finally {
    await service.dispose();
  }
  const { rows } = await pool.query<{ missing: string }>(
    'SELECT count(*) AS missing FROM exercises WHERE embedding IS NULL',
  );
  if (Number(rows[0]?.missing) !== 0) {
    throw new Error(`${rows[0]?.missing} exercise(s) still have no embedding after seeding`);
  }
}

async function main(): Promise<number> {
  const smoke = process.argv.includes('--smoke');
  const only = flagValue(process.argv, '--only')
    ?.split(',')
    .map(s => s.trim())
    .filter(s => s !== '');
  const scenarios = selectScenarios(LIVE_SCENARIOS, { smoke, ...(only !== undefined ? { only } : {}) });

  if (process.argv.includes('--list')) {
    for (const s of scenarios) {
      process.stdout.write(`${s.id}${s.smoke ? ' [smoke]' : ''} — ${s.source} — ${s.inventory.join(', ')}\n`);
    }
    return 0;
  }

  const reportDirArg = flagValue(process.argv, '--report-dir');
  if (reportDirArg === undefined) {
    throw new Error('--report-dir <dir> is required');
  }
  const reportDir = resolve(reportDirArg);
  const serverRoot = process.cwd();
  if (!existsSync(join(serverRoot, 'src', 'index.ts'))) {
    throw new Error(`Run from apps/server (no src/index.ts under ${serverRoot})`);
  }
  const dbName = flagValue(process.argv, '--db') ?? DEFAULT_LIVE_DB;
  assertLiveTestDatabase(dbName);
  const fileEnv = loadEnvFile(flagValue(process.argv, '--env-file') ?? join(serverRoot, '.env.test'));
  const token = readToken(
    flagValue(process.argv, '--token-file') ?? join(homedir(), '.config', 'fitcoach', 'claude-oauth-token'),
  );
  const agent: AgentSettings = {
    model: agentSetting('--model', 'COACH_AGENT_MODEL'),
    effort: agentSetting('--effort', 'COACH_AGENT_EFFORT'),
    maxTurns: Number(agentSetting('--max-turns', 'COACH_AGENT_MAX_TURNS')),
    jobModel: agentSetting('--job-model', 'COACH_AGENT_JOB_MODEL'),
  };
  mkdirSync(reportDir, { recursive: true });
  const startedAt = new Date().toISOString();
  log(`${scenarios.length} scenario(s), report → ${reportDir}`);

  const inherited = inheritedEnv();
  await prepareLiveDatabase({
    conn: connectionOf(fileEnv),
    dbName,
    serverRoot,
    seedEnv: seedScriptEnv(fileEnv, dbName, inherited),
    log,
  });

  // This process reads and writes the live DB through the app's pool: point it there before the pool module loads.
  // It never calls the model, so its own agent settings are placeholders.
  Object.assign(process.env, fileEnv, {
    DB_NAME: dbName,
    CLAUDE_CODE_OAUTH_TOKEN: 'live-harness-process-does-not-call-the-model',
    COACH_AGENT_CONFIG_DIR: mkdtempSync(join(tmpdir(), 'fitcoach-live-harness-')),
  });
  const { createLiveDb } = await import('./live-db');
  const { pool } = await import('@infra/db/drizzle');
  await seedLiveEmbeddings();

  const configDir = mkdtempSync(join(tmpdir(), 'fitcoach-live-agent-'));
  const port = await freePort();
  const server = await startServer({
    serverRoot,
    env: buildServerEnv({ fileEnv, dbName, port, token, configDir, agent, inherited }),
    port,
    logPath: join(reportDir, 'server.log'),
    token,
  });
  log(`server up at ${server.baseUrl}; agent config dir ${configDir}`);

  const results: ScenarioResult[] = [];
  try {
    const apiKey = fileEnv['BOT_API_KEY'];
    if (apiKey === undefined || apiKey === '') {
      throw new Error('BOT_API_KEY is missing from the env file');
    }
    const deps = {
      api: createHttpCoachApi(server.baseUrl, apiKey),
      db: createLiveDb(),
      sessionFiles: createSessionFiles(configDir),
      now: () => new Date(),
      nextTelegramId: (() => {
        let next = 7_000_000_000;
        return () => (next += 1);
      })(),
      log,
    };
    for (const scenario of scenarios) {
      results.push(await runScenario(scenario, deps));
    }
  } finally {
    await server.stop();
  }

  const report = buildReport(
    {
      startedAt,
      finishedAt: new Date().toISOString(),
      run: smoke ? 'smoke' : 'evals',
      database: dbName,
      model: agent.model,
      jobModel: agent.jobModel,
      effort: agent.effort,
      maxTurns: agent.maxTurns,
    },
    results,
  );
  writeReport(reportDir, report);
  await pool.end();
  process.stdout.write(`${formatReportMarkdown(report)}\n`);
  log(`written: ${join(reportDir, 'report.md')}`);
  return results.every(r => r.passed) ? 0 : 1;
}

main().then(
  code => {
    process.exitCode = code;
  },
  err => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  },
);
