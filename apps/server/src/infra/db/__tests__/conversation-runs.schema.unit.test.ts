import { conversationRuns, conversationTurns, llmCalls } from '@infra/db/schema';

describe('conversation_runs / conversation_turns / llm_calls schema (ADR-0013 §8, claude-runtime-r1 T13b)', () => {
  it('a run row carries the agent runtime’s facts', () => {
    expect(Object.keys(conversationRuns)).toEqual(
      expect.arrayContaining([
        'id',
        'runId',
        'userId',
        'mode',
        'agentSessionId',
        'trigger',
        'client',
        'model',
        'tokensIn',
        'tokensOut',
        'tokensCached',
        'tokensCacheWrite',
        'costUsd',
        'numTurns',
        'rateLimit',
        'latencyMs',
        'toolCalls',
        'outcome',
        'errorClass',
        'errorMessage',
        'createdAt',
      ]),
    );
  });

  it('T13b: the graph’s run columns are gone', () => {
    const columns = Object.keys(conversationRuns);
    for (const gone of ['phaseIn', 'phaseOut', 'promptVersions', 'transition', 'budgetReport', 'tokensReasoning']) {
      expect({ gone, present: columns.includes(gone) }).toEqual({ gone, present: false });
    }
  });

  it('requires the fields every run has; mode is NOT NULL on runs and turns (T13b)', () => {
    expect(conversationRuns.runId.notNull).toBe(true);
    expect(conversationRuns.latencyMs.notNull).toBe(true);
    expect(conversationRuns.outcome.notNull).toBe(true);
    expect(conversationRuns.mode.notNull).toBe(true);
    expect(conversationTurns.mode.notNull).toBe(true);
  });

  it('turns carry run_id, kind and payload, and no phase (T13b)', () => {
    const columns = Object.keys(conversationTurns);
    expect(columns).toEqual(expect.arrayContaining(['runId', 'kind', 'payload', 'seq']));
    expect(columns).not.toContain('phase');
    expect(conversationTurns.kind.notNull).toBe(true);
  });

  it('enums no longer know summary or budget_exhausted (T13b)', () => {
    expect(conversationTurns.kind.enumValues).toEqual(['human', 'ai', 'tool_call', 'tool_result', 'system_note']);
    expect(conversationTurns.role.enumValues).toEqual(['user', 'assistant', 'system']);
    expect(conversationRuns.outcome.enumValues).toEqual(['ok', 'llm_unavailable', 'core_error', 'limit_reached']);
  });

  it('llm_calls keeps the cache read/write counts, drops reasoning and the cache attribution (T13b)', () => {
    const columns = Object.keys(llmCalls);
    expect(columns).toEqual(expect.arrayContaining(['cacheReadTokens', 'cacheWriteTokens', 'job']));
    for (const gone of [
      'reasoningTokens',
      'cacheExpected',
      'cacheDivergedAt',
      'cacheSharedPrefixTokens',
      'cacheGapMs',
      'cacheBreak',
      'cacheBreakLostTokens',
    ]) {
      expect({ gone, present: columns.includes(gone) }).toEqual({ gone, present: false });
    }
  });
});
