import { buildDraftCase } from '@evals/lib/draft-case';
import type { ExportedRun } from '@evals/lib/export-query';

const RUN_UUID = '3f2a1b8c-9d4e-4f5a-8b6c-1d2e3f4a5b6c';
const RAW_USER_ID = '11111111-2222-4333-8444-555555555555';
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const run: ExportedRun = {
  runId: RUN_UUID,
  userId: RAW_USER_ID,
  mode: 'coach',
  createdAt: new Date('2026-09-14T10:00:00Z'),
  model: 'glm-5.3',
  turns: [
    // Real dev-data shape (BUG-016 kin): kind defaults to 'human' on every row,
    // role is the reliable human/assistant discriminator.
    { role: 'user', kind: 'human', content: 'hi, John Smith', createdAt: new Date('2026-09-14T09:59:58Z') },
    {
      role: 'assistant',
      kind: 'human',
      content: `session ${RUN_UUID} opened`,
      createdAt: new Date('2026-09-14T09:59:59Z'),
    },
    { role: 'user', kind: 'human', content: 'bench 80 for 8', createdAt: new Date('2026-09-14T10:00:00Z') },
  ],
};

const user = { id: RAW_USER_ID, firstName: 'John', lastName: 'Smith', languageCode: 'en', timezone: 'Europe/Berlin' };

describe('buildDraftCase', () => {
  it('leaks no raw UUID or user id anywhere in the record', () => {
    const record = buildDraftCase(run, user);
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain(RUN_UUID);
    expect(serialized).not.toContain(RAW_USER_ID);
    expect(serialized).not.toMatch(UUID_RE);
    expect((record as Record<string, unknown>)['provenance']).not.toHaveProperty('runId');
  });

  it('labels the draft with the run’s coach mode, not a graph phase (T13c)', () => {
    const record = buildDraftCase(run, user) as Record<string, unknown> & { state: Record<string, unknown> };
    expect(record['mode']).toBe('coach');
    expect(record.state['mode']).toBe('coach');
    expect(record).not.toHaveProperty('phase');
    expect(record.state).not.toHaveProperty('phase');
  });

  it('takes the last user-role turn as input and everything before it as state', () => {
    const record = buildDraftCase(run, user) as {
      input: { text: string };
      state: { messages: Array<{ role: string; text: string }> };
    };
    expect(record.input.text).toBe('bench 80 for 8');
    expect(record.state.messages).toHaveLength(2);
    expect(record.state.messages[0]?.text).toBe('hi, [NAME] [NAME]');
    expect(record.state.messages[0]?.role).toBe('human');
    expect(record.state.messages[1]?.text).toContain('[ID]');
    expect(record.state.messages[1]?.role).toBe('ai');
  });

  it('returns null when the run has no user-role turn', () => {
    const aiOnly: ExportedRun = {
      ...run,
      turns: [run.turns[1] ?? { role: 'assistant', kind: 'ai', content: 'x', createdAt: new Date() }],
    };
    expect(buildDraftCase(aiOnly, user)).toBeNull();
  });
});
