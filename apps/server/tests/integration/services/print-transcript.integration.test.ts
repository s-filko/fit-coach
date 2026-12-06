/**
 * `print-transcript`'s reader (real DB) + formatter, asserted on the produced OUTPUT, not
 * internal state — this is a printing tool, its contract is what a person reads. Per the Task
 * 3/4/5 lesson (a global operation needs a global test): seeds SEVERAL distinct runs — a normal one
 * with a tool round trip, a failed one, one with already-pruned payloads, and a pre-migration run
 * with NULL seq — plus a second user and an out-of-window run, to prove the selectors scope
 * correctly rather than just "return something".
 */
import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';

import { DrizzleConversationRunService } from '@infra/conversation/drizzle-conversation-run.service';
import { DrizzleTranscriptService } from '@infra/conversation/drizzle-transcript.service';
import { db } from '@infra/db/drizzle';
import { storePromptBlob } from '@infra/db/prompt-blobs';
import { conversationRuns, conversationTurns, llmCalls, promptBlobs, workoutSessions } from '@infra/db/schema';
import { DrizzleUserRepository } from '@infra/db/repositories/user.repository';

import { formatTranscripts } from '@infra/observability/transcript-formatter';
import {
  fetchRunsForUserWindow,
  fetchRunTranscript,
  resolvePromptBlobs,
  resolveSessionWindow,
} from '@infra/observability/transcript-reader';

import { createTestUserData } from '../../shared/test-factories';
import { BASE_AGENT_RUN_RECORD } from './conversation-run-record.fixture';

const DAY_MS = 24 * 60 * 60 * 1000;

async function seedUser(tag: string) {
  return new DrizzleUserRepository().create(createTestUserData({ username: `print_transcript_${tag}_${Date.now()}` }));
}

/** A normal completed run: pre-persisted human message (INV-LLM-009), a tool round trip, two llm_calls, a run row. */
async function seedNormalRun(userId: string): Promise<string> {
  const runId = randomUUID();
  const transcript = new DrizzleTranscriptService();
  await transcript.appendRunMessages({
    userId,
    runId,
    mode: 'workout',
    at: new Date(),
    messages: [{ kind: 'human', text: 'next set' }],
  });

  // The row as the graph's call recorder stored it (the recorder left with the graph in claude-runtime-r1 T13a): the
  // system message is replaced by the hash of its blob, everything else is kept as sent.
  const systemHash = await storePromptBlob('RULES: only discuss fitness.');
  await db.insert(llmCalls).values({
    runId,
    userId,
    callIndex: 1,
    model: 'z-ai/glm-5.3',
    request: {
      model: 'z-ai/glm-5.3',
      messages: [
        { role: 'system', contentHash: systemHash },
        { role: 'user', content: 'next set' },
      ],
      temperature: 0.7,
    },
    response: {
      text: '',
      toolCalls: [{ id: 'c1', name: 'log_set', args: { reps: 8 } }],
      finishReason: 'tool_calls',
      usage: { promptTokens: 100, completionTokens: 10 },
    },
    promptHashes: [systemHash],
    inputTokens: 100,
    outputTokens: 10,
    latencyMs: 400,
  });

  await transcript.appendRunMessages({
    userId,
    runId,
    mode: 'workout',
    at: new Date(),
    messages: [
      { kind: 'human', text: 'next set' },
      { kind: 'ai', text: '', toolCalls: [{ id: 'c1', name: 'log_set', args: { reps: 8 } }] },
      { kind: 'tool_result', toolCallId: 'c1', text: 'Logged.', status: 'ok' },
      { kind: 'ai', text: 'Done! What next?' },
    ],
  });

  await new DrizzleConversationRunService().recordAgentRun({
    ...BASE_AGENT_RUN_RECORD,
    runId,
    userId,
    mode: 'workout',
    createdAt: new Date(),
    model: 'z-ai/glm-5.3',
    tokensIn: 100,
    tokensOut: 10,
    costUsd: 0.0123,
    numTurns: 2,
    latencyMs: 600,
    outcome: 'ok',
  });

  return runId;
}

/** INV-LLM-009 shape: the human message survives, the model call never answers, the run records why. */
async function seedFailedRun(userId: string): Promise<string> {
  const runId = randomUUID();
  await new DrizzleTranscriptService().appendRunMessages({
    userId,
    runId,
    mode: 'workout',
    at: new Date(),
    messages: [{ kind: 'human', text: 'added 10 kg and did another set of 12' }],
  });
  await new DrizzleConversationRunService().recordAgentRun({
    ...BASE_AGENT_RUN_RECORD,
    runId,
    userId,
    mode: 'workout',
    createdAt: new Date(),
    model: null,
    tokensIn: null,
    tokensOut: null,
    latencyMs: 50,
    outcome: 'core_error',
    errorClass: 'CoreError',
    errorMessage: 'model call threw',
  });
  return runId;
}

/** BR-LLM-011 already-pruned state, seeded directly (not via the prune) — one call whose whole request/response was dropped, one whose request survives but references an already-pruned blob. */
async function seedRunWithPrunedPayloads(userId: string): Promise<string> {
  const runId = randomUUID();
  const prunedHash = 'p'.repeat(64);
  await db.insert(promptBlobs).values({ hash: prunedHash, content: null }).onConflictDoNothing();

  await db.insert(llmCalls).values([
    {
      runId,
      callIndex: 1,
      model: 'z-ai/glm-5.3',
      request: null,
      response: null,
      promptHashes: [],
      latencyMs: 300,
    },
    {
      runId,
      callIndex: 2,
      model: 'z-ai/glm-5.3',
      request: { model: 'z-ai/glm-5.3', messages: [{ role: 'system', contentHash: prunedHash }] },
      response: { text: 'ok', finishReason: 'stop', usage: null },
      promptHashes: [prunedHash],
      latencyMs: 300,
    },
  ]);

  await new DrizzleConversationRunService().recordAgentRun({
    ...BASE_AGENT_RUN_RECORD,
    runId,
    userId,
    mode: 'workout',
    createdAt: new Date(),
    model: 'z-ai/glm-5.3',
    tokensIn: 10,
    tokensOut: 5,
    latencyMs: 600,
    outcome: 'ok',
  });
  return runId;
}

/** A pre-INV-LLM-010 row, written directly with seq NULL — no toTurnRows, no recordLlmCall, matching a row from before the migration. */
async function seedPreMigrationRun(userId: string): Promise<string> {
  const runId = randomUUID();
  await db.insert(conversationTurns).values([
    { userId, mode: 'coach', role: 'user', content: 'legacy message', runId, kind: 'human', seq: null },
    { userId, mode: 'coach', role: 'assistant', content: 'legacy answer', runId, kind: 'ai', seq: null },
  ]);
  await new DrizzleConversationRunService().recordAgentRun({
    ...BASE_AGENT_RUN_RECORD,
    runId,
    userId,
    mode: 'coach',
    createdAt: new Date(),
    model: 'z-ai/glm-5.3',
    tokensIn: 10,
    tokensOut: 5,
    latencyMs: 200,
    outcome: 'ok',
  });
  return runId;
}

async function transcriptFor(runId: string, includePayloads = false): Promise<string> {
  const rt = await fetchRunTranscript(runId);
  const blobs = includePayloads ? await resolvePromptBlobs(rt.llmCalls) : new Map<string, string | null>();
  return formatTranscripts([rt], blobs, { includePayloads });
}

describe('print-transcript', () => {
  it('a normal run with a tool round trip prints human, tool call/result and answer in order', async () => {
    const user = await seedUser('normal');
    const runId = await seedNormalRun(user.id);

    const out = await transcriptFor(runId);

    expect(out).toContain('outcome: ok');
    // T13c: the run header names the coach mode and the runtime's cost; the graph's phases are gone.
    expect(out).toContain('mode: workout');
    expect(out).toContain('cost: $0.0123');
    expect(out).not.toContain('phase:');
    expect(out).toContain('HUMAN: next set');
    expect(out).toContain('TOOL_CALL log_set({"reps":8})');
    expect(out).toContain('TOOL_RESULT [ok] Logged.');
    expect(out).toContain('AI: Done! What next?');
    expect(out).not.toContain('NO ANSWER');
    const order = ['HUMAN:', 'TOOL_CALL', 'TOOL_RESULT', 'Done!'].map(s => out.indexOf(s));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('a failed run prints as failed, with the error, and the missing answer is visibly flagged (BUG-022)', async () => {
    const user = await seedUser('failed');
    const runId = await seedFailedRun(user.id);

    const out = await transcriptFor(runId);

    expect(out).toContain('RUN FAILED: core_error — CoreError: model call threw');
    expect(out).toContain('HUMAN: added 10 kg and did another set of 12');
    expect(out).toContain('NO ANSWER RECORDED');
    expect(out).toContain('BUG-022');
  });

  it('BR-LLM-011: a run with pruned payloads prints "aged out" for both a fully pruned call and a pruned blob reference — never empty or a crash', async () => {
    const user = await seedUser('pruned');
    const runId = await seedRunWithPrunedPayloads(user.id);

    const out = await transcriptFor(runId, true);

    expect(out).toContain('request: [aged out — retention pruned this payload]');
    expect(out).toMatch(/payload aged out — retention pruned this prompt, hash p{10,}/);
    expect(out).toContain('response: "ok" finishReason=stop');
  });

  it('INV-LLM-010: a pre-migration run with NULL seq is warned about, not dropped or silently reordered', async () => {
    const user = await seedUser('legacy');
    const runId = await seedPreMigrationRun(user.id);

    const out = await transcriptFor(runId);

    expect(out).toContain('predate INV-LLM-010');
    expect(out).toContain('legacy message');
    expect(out).toContain('legacy answer');
    expect(out).toContain('seq —');
  });

  it('a run with no llm_calls or conversation_turns rows still prints, not crashing', async () => {
    const runId = randomUUID();
    const out = await transcriptFor(runId);
    expect(out).toContain(`=== RUN ${runId} ===`);
    expect(out).toContain('no conversation_runs row');
  });

  describe('multi-run selectors — scoping across several runs, not one', () => {
    it('fetchRunsForUserWindow returns only this user’s runs inside the window, oldest first, excluding a run just outside it and a same-time run for a different user', async () => {
      const user = await seedUser('windowed');
      const other = await seedUser('other');
      const since = new Date('2026-09-21T00:00:00.000Z');
      const until = new Date('2026-09-21T23:59:59.000Z');

      const inWindowRun1 = await seedFailedRun(user.id); // createdAt defaults to now() — override below
      const inWindowRun2 = await seedNormalRun(user.id);
      const outsideRun = await seedNormalRun(user.id);
      const otherUserRun = await seedNormalRun(other.id);

      // Pin created_at explicitly: two of this user's runs inside the window (in produced order),
      // one for the same user just outside it, one inside the window but for a DIFFERENT user.
      await db
        .update(conversationRuns)
        .set({ createdAt: new Date('2026-09-21T08:00:00.000Z') })
        .where(eq(conversationRuns.runId, inWindowRun1));
      await db
        .update(conversationRuns)
        .set({ createdAt: new Date('2026-09-21T09:00:00.000Z') })
        .where(eq(conversationRuns.runId, inWindowRun2));
      await db
        .update(conversationRuns)
        .set({ createdAt: new Date('2026-09-22T00:00:01.000Z') }) // just past `until`
        .where(eq(conversationRuns.runId, outsideRun));
      await db
        .update(conversationRuns)
        .set({ createdAt: new Date('2026-09-21T10:00:00.000Z') })
        .where(eq(conversationRuns.runId, otherUserRun));

      const runs = await fetchRunsForUserWindow(user.id, since, until);

      expect(runs.map(r => r.runId)).toEqual([inWindowRun1, inWindowRun2]);
    });

    it('resolveSessionWindow resolves a workout session to its user and time span, then that span finds the run inside it', async () => {
      const user = await seedUser('session');
      const runId = await seedNormalRun(user.id);
      await db
        .update(conversationRuns)
        .set({ createdAt: new Date('2026-09-21T12:30:00.000Z') })
        .where(eq(conversationRuns.runId, runId));

      const [session] = await db
        .insert(workoutSessions)
        .values({
          userId: user.id,
          status: 'completed',
          startedAt: new Date('2026-09-21T12:00:00.000Z'),
          completedAt: new Date('2026-09-21T13:00:00.000Z'),
        })
        .returning();

      const window = await resolveSessionWindow(session!.id);
      expect(window).toEqual({
        userId: user.id,
        since: new Date('2026-09-21T12:00:00.000Z'),
        until: new Date('2026-09-21T13:00:00.000Z'),
      });

      const runs = await fetchRunsForUserWindow(window!.userId, window!.since, window!.until);
      expect(runs.map(r => r.runId)).toEqual([runId]);
    });

    it('resolveSessionWindow returns null for a session id that does not exist', async () => {
      await expect(resolveSessionWindow(randomUUID())).resolves.toBeNull();
    });

    it('fetchRunsForUserWindow also finds a run whose conversation_runs row was never written, interleaved in order with rows that were', async () => {
      const user = await seedUser('orphan');
      const since = new Date('2026-09-21T00:00:00.000Z');
      const until = new Date('2026-09-21T23:59:59.000Z');

      // A normal run, pinned to the middle of the window.
      const normalRunId = await seedNormalRun(user.id);
      await db
        .update(conversationRuns)
        .set({ createdAt: new Date('2026-09-21T12:00:00.000Z') })
        .where(eq(conversationRuns.runId, normalRunId));

      // INV-LLM-009's preservation case: the inbound message was persisted (transcript.appendRunMessages,
      // before the graph ran), but the process was killed before commit.node.ts's recordRun — no
      // conversation_runs row ever exists for this run_id. Pinned earlier in the window than the
      // normal run, to prove ordering interleaves them rather than always sorting orphans last.
      const orphanRunId = randomUUID();
      await new DrizzleTranscriptService().appendRunMessages({
        userId: user.id,
        runId: orphanRunId,
        mode: 'workout',
        at: new Date(),
        messages: [{ kind: 'human', text: 'cut off in the middle' }],
      });
      await db
        .update(conversationTurns)
        .set({ createdAt: new Date('2026-09-21T08:00:00.000Z') })
        .where(eq(conversationTurns.runId, orphanRunId));

      const runs = await fetchRunsForUserWindow(user.id, since, until);

      expect(runs.map(r => r.runId)).toEqual([orphanRunId, normalRunId]);
      const orphan = runs.find(r => r.runId === orphanRunId)!;
      expect(orphan.run).toBeNull();
      expect(orphan.turns.map(t => t.content)).toEqual(['cut off in the middle']);
    });
  });
});
