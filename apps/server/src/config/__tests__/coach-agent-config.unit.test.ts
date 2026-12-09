import { EnvSchema, loadConfig } from '../index';

import { BASE_ENV } from './base-env.fixture';

function without(key: string): Record<string, string> {
  const env = { ...BASE_ENV };
  delete env[key];
  return env;
}

describe('coach agent config (claude-runtime-r1 T2b, AC-CR1-2b)', () => {
  it('has no runtime flag', () => {
    const env = EnvSchema.parse(BASE_ENV);
    expect('COACH_WORKOUT_RUNTIME' in env).toBe(false);
  });

  it('keeps the tunables at their defaults', () => {
    const env = EnvSchema.parse(BASE_ENV);
    expect(env.COACH_AGENT_MODEL).toBe('sonnet');
    expect(env.COACH_AGENT_EFFORT).toBe('low');
    expect(env.COACH_AGENT_MAX_TURNS).toBe(8);
  });

  it('accepts overridden tunables', () => {
    const env = EnvSchema.parse({
      ...BASE_ENV,
      COACH_AGENT_MODEL: 'opus',
      COACH_AGENT_EFFORT: 'high',
      COACH_AGENT_MAX_TURNS: '12',
    });
    expect(env.COACH_AGENT_MODEL).toBe('opus');
    expect(env.COACH_AGENT_EFFORT).toBe('high');
    expect(env.COACH_AGENT_MAX_TURNS).toBe(12);
  });

  it('the model of the awaited session close jobs (BR-CONV-022) defaults to haiku (AC-CR1-12a)', () => {
    expect(EnvSchema.parse(BASE_ENV).COACH_AGENT_JOB_MODEL).toBe('haiku');
  });

  it('accepts an overridden close-job model', () => {
    expect(EnvSchema.parse({ ...BASE_ENV, COACH_AGENT_JOB_MODEL: 'sonnet' }).COACH_AGENT_JOB_MODEL).toBe('sonnet');
  });

  it('rejects an empty close-job model naming COACH_AGENT_JOB_MODEL', () => {
    expect(() => EnvSchema.parse({ ...BASE_ENV, COACH_AGENT_JOB_MODEL: '' })).toThrow(/COACH_AGENT_JOB_MODEL/);
  });

  it('a missing token fails naming CLAUDE_CODE_OAUTH_TOKEN', () => {
    expect(() => EnvSchema.parse(without('CLAUDE_CODE_OAUTH_TOKEN'))).toThrow(/CLAUDE_CODE_OAUTH_TOKEN/);
  });

  it('a missing config dir fails naming COACH_AGENT_CONFIG_DIR', () => {
    expect(() => EnvSchema.parse(without('COACH_AGENT_CONFIG_DIR'))).toThrow(/COACH_AGENT_CONFIG_DIR/);
  });

  it('a relative config dir fails naming COACH_AGENT_CONFIG_DIR', () => {
    expect(() => EnvSchema.parse({ ...BASE_ENV, COACH_AGENT_CONFIG_DIR: 'relative/dir' })).toThrow(
      /COACH_AGENT_CONFIG_DIR.*absolute/,
    );
  });

  it('an empty token fails naming CLAUDE_CODE_OAUTH_TOKEN', () => {
    expect(() => EnvSchema.parse({ ...BASE_ENV, CLAUDE_CODE_OAUTH_TOKEN: '' })).toThrow(/CLAUDE_CODE_OAUTH_TOKEN/);
  });

  it('loadConfig names every missing agent variable at once', () => {
    const saved = process.env;
    const env = without('CLAUDE_CODE_OAUTH_TOKEN');
    delete env.COACH_AGENT_CONFIG_DIR;
    process.env = env as NodeJS.ProcessEnv;
    try {
      expect(() => loadConfig()).toThrow(
        /CLAUDE_CODE_OAUTH_TOKEN.*COACH_AGENT_CONFIG_DIR|COACH_AGENT_CONFIG_DIR.*CLAUDE_CODE_OAUTH_TOKEN/s,
      );
    } finally {
      process.env = saved;
    }
  });

  it('rejects an unknown effort level naming COACH_AGENT_EFFORT', () => {
    expect(() => EnvSchema.parse({ ...BASE_ENV, COACH_AGENT_EFFORT: 'extreme' })).toThrow(/COACH_AGENT_EFFORT/);
  });

  it('rejects a non-positive max turns', () => {
    expect(() => EnvSchema.parse({ ...BASE_ENV, COACH_AGENT_MAX_TURNS: '0' })).toThrow(/COACH_AGENT_MAX_TURNS/);
  });
});
