/**
 * The live harness's setup (claude-runtime-r1 T10a): the database guard, the server child's environment, the token
 * file, the scenario set and its inventory coverage. No model, no database, no child process.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EnvSchema } from '@config/index';

import { durationMs } from '@evals/live/duration';
import { percentile } from '@evals/live/metrics';
import { assertLiveTestDatabase, DEFAULT_LIVE_DB, seedScriptEnv } from '@evals/live/prepare-db';
import { LIVE_SCENARIOS, selectScenarios } from '@evals/live/scenarios';
import { LOAD_CASES, loadExpectation } from '@evals/live/scenarios/load-cases';
import { buildServerEnv, LIVE_RUN_MUTEX_WAIT_MS, readToken, scrub } from '@evals/live/server-process';

const FILE_ENV = {
  NODE_ENV: 'test',
  PORT: '3001',
  HOST: '0.0.0.0',
  DB_HOST: 'localhost',
  DB_PORT: '5432',
  DB_USER: 'postgres',
  DB_PASSWORD: 'pw',
  DB_NAME: 'fitcoach_test',
  BOT_API_KEY: 'bot-key',
  TELEGRAM_TOKEN: 'tg-token',
  COACH_AGENT_MODEL: 'from-file-must-lose',
};

describe('AC-CR1-10a — database guard', () => {
  it('accepts only lower-case names ending in _test; the default is the harness own database', () => {
    expect(DEFAULT_LIVE_DB).toBe('fitcoach_live_test');
    expect(() => assertLiveTestDatabase('fitcoach_live_test')).not.toThrow();
    expect(() => assertLiveTestDatabase('fitcoach_dev')).toThrow("refuses database 'fitcoach_dev'");
    expect(() => assertLiveTestDatabase(undefined)).toThrow("refuses database '<unset>'");
    expect(() => assertLiveTestDatabase('x"; drop_test')).toThrow('only lower-case letters, digits and _');
  });
});

describe('AC-CR1-10a — the server child environment', () => {
  const env = buildServerEnv({
    fileEnv: FILE_ENV,
    dbName: 'fitcoach_live_test',
    port: 45678,
    token: 'sk-ant-oat-secret',
    configDir: '/tmp/fresh-agent-dir',
    agent: { model: 'sonnet', effort: 'low', maxTurns: 8, jobModel: 'haiku' },
    inherited: { PATH: '/usr/bin', HOME: '/home/u' },
  });

  it('sets every config key explicitly, so a developer .env cannot change the run', () => {
    for (const key of Object.keys(EnvSchema.shape)) {
      expect(env).toHaveProperty(key);
    }
    expect(EnvSchema.safeParse(env).success).toBe(true);
  });

  it('points at the live DB, a local free port, the token, the fresh config dir and the harness agent settings', () => {
    expect(env).toMatchObject({
      DB_NAME: 'fitcoach_live_test',
      DB_HOST: 'localhost',
      PORT: '45678',
      HOST: '127.0.0.1',
      CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-secret',
      COACH_AGENT_CONFIG_DIR: '/tmp/fresh-agent-dir',
      COACH_AGENT_MODEL: 'sonnet',
      COACH_AGENT_MAX_TURNS: '8',
      LLM_RUN_MUTEX_WAIT_MS: String(LIVE_RUN_MUTEX_WAIT_MS),
      AISTUDIO_API_KEY: '',
      PATH: '/usr/bin',
    });
  });

  it('a required key missing from the env file is a loud error', () => {
    const { BOT_API_KEY: _omit, ...without } = FILE_ENV;
    expect(() =>
      buildServerEnv({
        fileEnv: without,
        dbName: 'fitcoach_live_test',
        port: 1,
        token: 't',
        configDir: '/tmp/x',
        agent: { model: 'sonnet', effort: 'low', maxTurns: 8, jobModel: 'haiku' },
        inherited: {},
      }),
    ).toThrow('BOT_API_KEY is required by the server config and is not in the env file');
  });

  it('the seed scripts get a placeholder token, never the real one', () => {
    const seedEnv = seedScriptEnv(FILE_ENV, 'fitcoach_live_test', {});
    expect(seedEnv['DB_NAME']).toBe('fitcoach_live_test');
    expect(seedEnv['CLAUDE_CODE_OAUTH_TOKEN']).toBe('seed-scripts-do-not-call-the-model');
    expect(seedEnv['COACH_AGENT_CONFIG_DIR']!.startsWith('/')).toBe(true);
  });

  it('the token is scrubbed from server output and read trimmed from its file', () => {
    expect(scrub('auth with sk-ant-oat-secret ok sk-ant-oat-secret', 'sk-ant-oat-secret')).toBe(
      'auth with [token] ok [token]',
    );
    const dir = mkdtempSync(join(tmpdir(), 'token-'));
    writeFileSync(join(dir, 'token'), '  sk-ant-oat-secret\n');
    expect(readToken(join(dir, 'token'))).toBe('sk-ant-oat-secret');
    writeFileSync(join(dir, 'empty'), '\n');
    expect(() => readToken(join(dir, 'empty'))).toThrow('Token file is empty');
    expect(() => readToken(join(dir, 'missing'))).toThrow('Token file not found');
  });
});

describe('AC-CR1-10a — small helpers', () => {
  it('durations and percentiles', () => {
    expect(durationMs('2.5h')).toBe(9_000_000);
    expect(durationMs('4d')).toBe(4 * 86_400_000);
    expect(() => durationMs('-3d')).toThrow('Invalid duration');
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
    expect(percentile([], 50)).toBeNull();
  });
});

describe('AC-CR1-10b — the scenario set (T10b groups 1-10, LC-01…22)', () => {
  const inventory = readFileSync(
    join(__dirname, '../../../../../docs/superpowers/specs/2026-12-06-functionality-inventory.md'),
    'utf8',
  );
  const rows = new Set([...inventory.matchAll(/^\| (FI-[A-Z]+-\d+) \|/gm)].map(m => m[1]!));

  it('ids are unique and every scenario names inventory rows that exist', () => {
    expect(new Set(LIVE_SCENARIOS.map(s => s.id)).size).toBe(LIVE_SCENARIOS.length);
    const unknown = LIVE_SCENARIOS.flatMap(s => s.inventory.filter(r => !rows.has(r)).map(r => `${s.id}: ${r}`));
    expect(unknown).toEqual([]);
  });

  it('covers the ten T10b groups and every live case LC-01…LC-22', () => {
    const sources = LIVE_SCENARIOS.flatMap(s => s.source.split(', '));
    const want = [
      ...Array.from({ length: 10 }, (_, i) => `T10b-${i + 1}`),
      ...Array.from({ length: 22 }, (_, i) => `LC-${String(i + 1).padStart(2, '0')}`),
    ];
    expect(want.filter(w => !sources.includes(w))).toEqual([]);
  });

  it('the load cases expect what the oracle computes from their histories', () => {
    expect(
      Object.fromEntries(LOAD_CASES.map(c => [c.id, [loadExpectation(c).direction, loadExpectation(c).acceptableKg]])),
    ).toEqual({
      'lc-16-load-up': ['up', [82.5]],
      'lc-17-load-miss': ['down', [97.5]],
      'lc-18-load-early-stop': ['hold', [80]],
      'lc-19-load-break': ['down', [90, 97.5]],
      'lc-20-load-uneven': ['hold', [80]],
      'lc-21-load-ask': ['ask', []],
      'lc-22-load-gravitron': ['up', [20]],
    });
  });

  it('--smoke keeps a short subset; --only picks by id; an unknown id throws', () => {
    expect(selectScenarios(LIVE_SCENARIOS, { smoke: true }).map(s => s.id)).toEqual([
      'g01-onboarding',
      'lc-11-weight-shorthand',
      'lc-14-correction',
    ]);
    expect(selectScenarios(LIVE_SCENARIOS, { only: ['lc-14-correction'] }).map(s => s.id)).toEqual([
      'lc-14-correction',
    ]);
    expect(() => selectScenarios(LIVE_SCENARIOS, { only: ['nope'] })).toThrow('Unknown scenario id(s): nope');
  });
});
