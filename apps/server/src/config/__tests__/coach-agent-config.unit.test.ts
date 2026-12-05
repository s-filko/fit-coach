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

  it('loadConfig throws naming the missing variable', () => {
    const saved = process.env;
    process.env = without('CLAUDE_CODE_OAUTH_TOKEN') as NodeJS.ProcessEnv;
    try {
      expect(() => loadConfig()).toThrow(/CLAUDE_CODE_OAUTH_TOKEN/);
    } finally {
      process.env = saved;
    }
  });

  it('rejects a non-positive max turns', () => {
    expect(() => EnvSchema.parse({ ...BASE_ENV, COACH_AGENT_MAX_TURNS: '0' })).toThrow(/COACH_AGENT_MAX_TURNS/);
  });
});
