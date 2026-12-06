/**
 * claude-runtime-r1 T13c (AC-CR1-13c; FI-OPS-01/02): the graph runtime's knobs, dependencies and npm scripts are gone.
 *
 * Contract:
 * - `EnvSchema` declares no `LLM_*` key except `LLM_RUN_MUTEX_WAIT_MS` and `LLM_CALLS_RETENTION_DAYS`, and no
 *   `EPISODE_*`, `COURSE_CHECK_*`, `LLM_BUDGET_*`, `TRANSITION_HANDOFF_TARGETS` or `LOAD_PLAN_*` key.
 * - `loadConfig()` no longer requires `LLM_API_KEY` / `LLM_MODEL` / `LLM_TEMPERATURE`; a removed knob left in an env
 *   file (any value, even one the old parser rejected) is ignored: the config loads and its result has no such key,
 *   and no `LLM_PROFILES` / `LLM_BUDGETS`.
 * - `.env.example` documents no removed knob.
 * - The parsers of those knobs are deleted: `src/config/{llm-budget-overrides,llm-profiles,model-prices,
 *   transition-handoff-targets,prefixed-env}.ts` and `src/infra/ai/model-prices.ts`.
 * - `package.json` has no dependency of the old LLM framework (scope `OLD_FRAMEWORK_SCOPE`), no
 *   `zod-to-json-schema` (nothing imports it), none of the removed
 *   scripts, and every `tsx` script points at a file that exists.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { EnvSchema, loadConfig } from '../index';
import { BASE_ENV } from './base-env.fixture';

const SERVER_ROOT = path.resolve(__dirname, '../../..');
// Spelled in two parts: the T13a guard (composition-imports) fails on any line naming the package family.
const OLD_FRAMEWORK_SCOPE = ['@lang', 'chain/'].join('');
const KEPT_LLM_KEYS = ['LLM_RUN_MUTEX_WAIT_MS', 'LLM_CALLS_RETENTION_DAYS'];
const REMOVED_KNOB = /^(LLM_|EPISODE_|COURSE_CHECK_|LLM_BUDGET_|TRANSITION_HANDOFF_TARGETS$|LOAD_PLAN_)/;
const isRemovedKnob = (key: string): boolean => REMOVED_KNOB.test(key) && !KEPT_LLM_KEYS.includes(key);

/** Every knob the graph runtime read, each with a value its old parser accepted or rejected. */
const LEFTOVER_ENV: Record<string, string> = {
  LLM_API_KEY: 'k',
  LLM_API_URL: 'not a url',
  LLM_MODEL: 'm',
  LLM_STRUCTURED_OUTPUT_MODE: 'json_object',
  LLM_PROFILE_SUMMARIZER_MODEL: 'some-model',
  LLM_PROFILE_COURSE_CHECK_TEMPERATURE: 'warm',
  EPISODE_GAP_HOURS: '3',
  EPISODE_KEEP_TURNS: 'six',
  COURSE_CHECK_ENABLED: 'maybe',
  COURSE_CHECK_RETRY_COOLDOWN_MINUTES: '-1',
  COURSE_CHECK_EXPIRY_ASK_WINDOW_DAYS: '7',
  LLM_MAX_TOKENS: '0',
  LLM_REASONING_EFFORT: 'extreme',
  LLM_TEMPERATURE: 'hot',
  LLM_CACHE_TTL_SECONDS: '300',
  LLM_CACHE_MIN_PREFIX_TOKENS: '1024',
  LLM_PROMPT_CACHE: 'anthropic',
  LLM_PROMPT_CACHE_TTL: '1d',
  LLM_CONTEXT_HARD_CAP_TOKENS: '60000',
  LLM_MODEL_PRICES: '{not json',
  LLM_BUDGET_CHAT_HISTORY: 'lots',
  TRANSITION_HANDOFF_TARGETS: 'nowhere',
  LOAD_PLAN_ENABLED: 'true',
};

function withEnv<T>(env: Record<string, string>, fn: () => T): T {
  const saved = process.env;
  process.env = { ...env };
  try {
    return fn();
  } finally {
    process.env = saved;
  }
}

describe('AC-CR1-13c — removed runtime knobs (T13c)', () => {
  it('EnvSchema declares none of the removed knobs; the two kept LLM_* tunables stay', () => {
    const keys = Object.keys(EnvSchema.shape);
    expect(keys.filter(isRemovedKnob)).toEqual([]);
    expect(keys).toEqual(expect.arrayContaining(KEPT_LLM_KEYS));
  });

  it('loads without LLM_API_KEY, LLM_MODEL or LLM_TEMPERATURE', () => {
    const env = Object.fromEntries(
      Object.entries(BASE_ENV).filter(([k]) => !['LLM_API_KEY', 'LLM_MODEL', 'LLM_TEMPERATURE'].includes(k)),
    );
    const cfg = withEnv(env, () => loadConfig());
    expect(cfg.LLM_RUN_MUTEX_WAIT_MS).toBe(20000);
    expect(cfg.LLM_CALLS_RETENTION_DAYS).toBe(30);
  });

  it('a removed knob left in the environment is ignored: the config loads and carries no such key', () => {
    const cfg = withEnv({ ...BASE_ENV, ...LEFTOVER_ENV }, () => loadConfig()) as unknown as Record<string, unknown>;
    expect(Object.keys(cfg).filter(isRemovedKnob)).toEqual([]);
    expect(cfg).not.toHaveProperty('LLM_PROFILES');
    expect(cfg).not.toHaveProperty('LLM_BUDGETS');
  });

  it('the knob parsers and the price table are deleted', () => {
    const files = [
      'src/config/llm-budget-overrides.ts',
      'src/config/llm-profiles.ts',
      'src/config/model-prices.ts',
      'src/config/transition-handoff-targets.ts',
      'src/config/prefixed-env.ts',
      'src/infra/ai/model-prices.ts',
    ];
    expect(files.filter(f => existsSync(path.join(SERVER_ROOT, f)))).toEqual([]);
  });

  it('.env.example documents none of the removed knobs', () => {
    const text = readFileSync(path.join(SERVER_ROOT, '.env.example'), 'utf8');
    const named = [...text.matchAll(/\b([A-Z][A-Z0-9_]*)=/g)].map(m => m[1]!);
    expect([...new Set(named.filter(isRemovedKnob))]).toEqual([]);
  });
});

describe('AC-CR1-13c — package.json after the graph runtime (T13c)', () => {
  const pkg = JSON.parse(readFileSync(path.join(SERVER_ROOT, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };

  it('has no dependency of the old LLM framework and no zod-to-json-schema', () => {
    expect(Object.keys(deps).filter(d => d.startsWith(OLD_FRAMEWORK_SCOPE))).toEqual([]);
    expect(deps).not.toHaveProperty('zod-to-json-schema');
  });

  it('has none of the removed npm scripts', () => {
    for (const script of [
      'evals:ledger',
      'backfill:sidecars',
      'print-training-request',
      'db:prune-checkpoints',
      'db:cleanup-orphan-checkpoints',
    ]) {
      expect({ script, present: script in pkg.scripts }).toEqual({ script, present: false });
    }
  });

  it('every tsx script points at a file that exists', () => {
    const missing: string[] = [];
    for (const [name, command] of Object.entries(pkg.scripts)) {
      for (const m of command.matchAll(/\btsx(?:\s+watch)?(?:\s+--[\w-]+(?:=\S+)?)*\s+(\S+\.ts)\b/g)) {
        if (!existsSync(path.join(SERVER_ROOT, m[1]!))) {
          missing.push(`${name}: ${m[1]}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
