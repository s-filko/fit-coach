import { eq } from 'drizzle-orm';

import { db } from '../../../src/infra/db/drizzle';
import { conversationTurns } from '../../../src/infra/db/schema';
import { DrizzleTranscriptService } from '../../../src/infra/conversation/drizzle-transcript.service';
import { DrizzleUserRepository } from '../../../src/infra/db/repositories/user.repository';
import { createTestUserData } from '../../shared/test-factories';

/**
 * Transcript DB round-trips (refactor-p4-episode-memory Task 3; the summary half left with the graph in
 * claude-runtime-r1 T13a).
 * Runs under RUN_DB_TESTS=1 against the local compose DB (npm run test:integration).
 */
describe('AC-CR1-13a — DrizzleTranscriptService – integration', () => {
  let userId: string;
  const transcript = new DrizzleTranscriptService();

  beforeAll(async () => {
    const user = await new DrizzleUserRepository().create(
      createTestUserData({ username: `p4_transcript_${Date.now()}` }),
    );
    userId = user.id;
  });

  afterAll(async () => {
    await db.delete(conversationTurns).where(eq(conversationTurns.userId, userId));
  });

  it('appendRunMessages writes one row per message plus one per tool call (D-K, BUG-016: run_id set)', async () => {
    const runId = '11111111-1111-4111-8111-111111111110';
    await transcript.appendRunMessages({
      userId,
      runId,
      mode: 'coach',
      at: new Date('2026-12-01T10:00:00.000Z'),
      messages: [
        { kind: 'human', text: 'make me a plan' },
        { kind: 'ai', text: '', toolCalls: [{ id: 'call-1', name: 'search_exercises', args: { query: 'chest' } }] },
        { kind: 'tool_result', toolCallId: 'call-1', text: 'Found 1 exercises:', status: 'ok' },
        { kind: 'ai', text: 'I suggest the bench press' },
      ],
    });

    const rows = await db.select().from(conversationTurns).where(eq(conversationTurns.runId, runId));
    expect(rows.map(r => r.kind)).toEqual(['human', 'ai', 'tool_call', 'tool_result', 'ai']);
    expect(rows.every(r => r.runId === runId)).toBe(true);
    const roles = new Map(rows.map(r => [r.kind, r.role]));
    expect(roles.get('human')).toBe('user');
    expect(roles.get('tool_call')).toBe('system');
    expect(roles.get('tool_result')).toBe('system');
    // The textless AI message (tool-call carrier) derives role system, the
    // closing text message derives assistant (D-K).
    expect(rows.filter(r => r.kind === 'ai').map(r => r.role)).toEqual(['system', 'assistant']);
    expect(rows.every(r => r.mode === 'coach')).toBe(true);
  });

  it('appendSystemNote writes a system_note row without a run id', async () => {
    await transcript.appendSystemNote({
      userId,
      mode: 'coach',
      at: new Date('2026-12-01T10:00:00.000Z'),
      text: 'Context cleared',
    });
    const rows = await db.select().from(conversationTurns).where(eq(conversationTurns.userId, userId));
    const note = rows.find(r => r.kind === 'system_note');
    expect(note).toMatchObject({ role: 'system', content: 'Context cleared', mode: 'coach' });
    expect(note?.runId).toBeNull();
  });
});
