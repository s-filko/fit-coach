import { EnvSchema, loadConfig } from '../index';

import { BASE_ENV } from './base-env.fixture';

describe('COACH_WORKOUT_RUNTIME config (claude-runtime-r1 T2, AC-CR1-2)', () => {
  it('defaults to graph with the agent tunables at their defaults', () => {
    const env = EnvSchema.parse(BASE_ENV);
    expect(env.COACH_WORKOUT_RUNTIME).toBe('graph');
    expect(env.COACH_AGENT_MODEL).toBe('sonnet');
    expect(env.COACH_AGENT_EFFORT).toBe('low');
    expect(env.COACH_AGENT_MAX_TURNS).toBe(8);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(env.COACH_AGENT_CONFIG_DIR).toBeUndefined();
  });

  it('accepts agent with token and absolute config dir', () => {
    const env = EnvSchema.parse({
      ...BASE_ENV,
      COACH_WORKOUT_RUNTIME: 'agent',
      CLAUDE_CODE_OAUTH_TOKEN: 'tok',
      COACH_AGENT_CONFIG_DIR: '/var/coach-agent',
      COACH_AGENT_MODEL: 'opus',
      COACH_AGENT_EFFORT: 'high',
      COACH_AGENT_MAX_TURNS: '12',
    });
    expect(env.COACH_WORKOUT_RUNTIME).toBe('agent');
    expect(env.COACH_AGENT_MODEL).toBe('opus');
    expect(env.COACH_AGENT_EFFORT).toBe('high');
    expect(env.COACH_AGENT_MAX_TURNS).toBe(12);
  });

  it('rejects an unknown runtime value', () => {
    expect(() => EnvSchema.parse({ ...BASE_ENV, COACH_WORKOUT_RUNTIME: 'both' })).toThrow(/COACH_WORKOUT_RUNTIME/);
  });

  it('agent without the token fails naming CLAUDE_CODE_OAUTH_TOKEN', () => {
    expect(() =>
      EnvSchema.parse({ ...BASE_ENV, COACH_WORKOUT_RUNTIME: 'agent', COACH_AGENT_CONFIG_DIR: '/var/x' }),
    ).toThrow(/CLAUDE_CODE_OAUTH_TOKEN/);
  });

  it('agent without the config dir fails naming COACH_AGENT_CONFIG_DIR', () => {
    expect(() =>
      EnvSchema.parse({ ...BASE_ENV, COACH_WORKOUT_RUNTIME: 'agent', CLAUDE_CODE_OAUTH_TOKEN: 't' }),
    ).toThrow(/COACH_AGENT_CONFIG_DIR/);
  });

  it('agent with a relative config dir fails naming COACH_AGENT_CONFIG_DIR', () => {
    expect(() =>
      EnvSchema.parse({
        ...BASE_ENV,
        COACH_WORKOUT_RUNTIME: 'agent',
        CLAUDE_CODE_OAUTH_TOKEN: 't',
        COACH_AGENT_CONFIG_DIR: 'relative/dir',
      }),
    ).toThrow(/COACH_AGENT_CONFIG_DIR.*absolute/);
  });

  it('loadConfig throws naming the missing variable', () => {
    const saved = process.env;
    process.env = { ...BASE_ENV, COACH_WORKOUT_RUNTIME: 'agent' } as NodeJS.ProcessEnv;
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
