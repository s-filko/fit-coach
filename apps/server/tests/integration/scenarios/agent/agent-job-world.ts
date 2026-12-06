/**
 * Seeding and fakes for the session-close job suites (claude-runtime-r1 T12b–T12d): a closed agent session with its
 * conversation runs and transcript rows as the coach turn service (T8a) stores them:
 * `conversation_runs.agent_session_id` links a run to its session, `conversation_turns.run_id` links the rows to the
 * run. User text = role `user`, kind `human`; coach text = role `assistant`, kind `ai`; tool rows = kinds `tool_call`
 * and `tool_result`.
 *
 * `fakeJobRunner` stands in for the model only: it answers each job from a script and parses the answer with the job's
 * own schema, as the real `runJob` does, so a scripted answer that breaks the schema fails the same way. Like the real
 * runner (D27) it reports the one API call it made: an assistant event with a request id `req_job_<n>` and
 * `JOB_CALL_USAGE`, which the jobs hand to the audit importer. A failing answer becomes the runtime's typed failure:
 * a thrown answer → `AgentUnavailableError('overloaded')`, a schema mismatch → an error; both carry the call in
 * `events`, so the job can audit the failed call.
 */
import { randomUUID } from 'node:crypto';

import { asc, eq, sql } from 'drizzle-orm';

import type { EpisodeNoteLists } from '@domain/conversation/episode';
import {
  type AgentSession,
  type AgentSessionCloseReason,
  AgentUnavailableError,
  type CoachAssistantEvent,
  type CoachJob,
  type CoachJobResult,
  type CoachJobRunner,
  type CoachUsage,
} from '@domain/conversation/ports';
import type { CoachMode } from '@domain/conversation/mode';

import { db } from '@infra/db/drizzle';
import { AgentSessionRepository } from '@infra/db/repositories/agent-session.repository';
import { agentSessions, conversationRuns, conversationTurns, llmCalls } from '@infra/db/schema';

export type SeedLine = { user: string } | { coach: string } | { toolCall: string } | { toolResult: string };

export interface SeededSession {
  session: AgentSession;
  /** Id of the stored row of each user text, by its text. */
  userTurnIds: Map<string, string>;
}

const repo = new AgentSessionRepository();

/**
 * A session of `userId` started at `startedAt`, one conversation run per entry of `runs` (its lines one minute apart,
 * in order), then closed with `closeReason` one minute after the last line.
 */
export async function seedClosedSession(
  userId: string,
  runs: SeedLine[][],
  opts: { startedAt: Date; mode?: CoachMode; closeReason?: AgentSessionCloseReason },
): Promise<SeededSession> {
  const id = randomUUID();
  const mode = opts.mode ?? 'coach';
  await repo.create({ id, userId, mode, workoutSessionId: null, now: opts.startedAt });
  const userTurnIds = new Map<string, string>();
  let minute = 0;
  for (const lines of runs) {
    const runId = randomUUID();
    await db.insert(conversationRuns).values({
      runId,
      userId,
      mode,
      agentSessionId: id,
      latencyMs: 1000,
      outcome: 'ok',
    });
    let seq = 0;
    for (const line of lines) {
      minute += 1;
      seq += 1;
      const createdAt = new Date(opts.startedAt.getTime() + minute * 60_000);
      const [row] = await db
        .insert(conversationTurns)
        .values({ userId, mode, runId, seq, createdAt, ...turnFields(line) })
        .returning({ id: conversationTurns.id });
      if ('user' in line) {
        userTurnIds.set(line.user, row!.id);
      }
    }
  }
  const closedAt = new Date(opts.startedAt.getTime() + (minute + 1) * 60_000);
  await repo.close(id, opts.closeReason ?? 'gap', closedAt);
  return { session: await sessionRow(id), userTurnIds };
}

function turnFields(line: SeedLine): Pick<typeof conversationTurns.$inferInsert, 'role' | 'kind' | 'content'> {
  if ('user' in line) {
    return { role: 'user', kind: 'human', content: line.user };
  }
  if ('coach' in line) {
    return { role: 'assistant', kind: 'ai', content: line.coach };
  }
  if ('toolCall' in line) {
    return { role: 'assistant', kind: 'tool_call', content: line.toolCall };
  }
  return { role: 'assistant', kind: 'tool_result', content: line.toolResult };
}

/** The session as stored now. */
export async function sessionRow(id: string): Promise<AgentSession> {
  const [row] = await db.select().from(agentSessions).where(eq(agentSessions.id, id));
  if (!row) {
    throw new Error(`test setup: agent session ${id} not found`);
  }
  return { ...row, note: row.note as EpisodeNoteLists | null };
}

export interface RecordedJob {
  systemPrompt: string;
  input: string;
  model: string;
  schema: unknown;
}

/** A job runner whose answers come from `answer`; every job it received is recorded. */
export function fakeJobRunner(answer: (job: CoachJob<unknown>) => unknown | Promise<unknown>): {
  runner: CoachJobRunner;
  jobs: RecordedJob[];
} {
  const jobs: RecordedJob[] = [];
  const runner: CoachJobRunner = {
    runJob: async <T>(job: CoachJob<T>): Promise<CoachJobResult<T>> => {
      jobs.push({ systemPrompt: job.systemPrompt, input: job.input, model: job.model, schema: job.schema });
      const n = jobs.length;
      const startedAt = new Date('2026-12-06T12:00:00.000Z');
      const callEvent = (raw: unknown): CoachAssistantEvent => ({
        kind: 'assistant',
        messageId: `msg_job_${n}`,
        requestId: `req_job_${n}`,
        model: job.model,
        text: '',
        toolUses: [{ id: `toolu_job_${n}`, name: 'StructuredOutput', input: raw }],
        usage: JOB_CALL_USAGE,
        stopReason: 'tool_use',
        startedAt,
        firstContentAt: new Date(startedAt.getTime() + 300),
        completedAt: new Date(startedAt.getTime() + 1200),
      });
      let raw: unknown;
      try {
        raw = await answer(job as CoachJob<unknown>);
      } catch (err) {
        // The model call was made and failed: the runtime's typed error carries it (T7c).
        throw new AgentUnavailableError((err as Error).message, 'overloaded', [callEvent(null)]);
      }
      const parsed = job.schema.safeParse(raw);
      if (!parsed.success) {
        // A schema mismatch after a completed call: the error carries that call too.
        throw Object.assign(new Error(`Job output does not match the schema: ${parsed.error.message}`), {
          events: [callEvent(raw)],
        });
      }
      return {
        output: parsed.data,
        events: [callEvent(raw)],
        totalUsage: JOB_CALL_USAGE,
        costUsd: 0.0005,
        durationMs: 1300,
      };
    },
  };
  return { runner, jobs };
}

/** Usage of every API call the fake runner reports. */
/**
 * A run clock for a job (D29): every reading is `stepMs` later than the one before, starting at `start`. A job reads it
 * once before its model call and once after, so a failure row's latency is exactly `stepMs`.
 */
export function steppingClock(stepMs: number, start = new Date('2026-12-06T12:00:00.000Z')): () => Date {
  let t = start.getTime() - stepMs;
  return () => new Date((t += stepMs));
}

export const JOB_CALL_USAGE: CoachUsage = {
  inputTokens: 1200,
  outputTokens: 80,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreation5mInputTokens: 0,
  cacheCreation1hInputTokens: 0,
};

/** The `llm_calls` rows a job wrote for agent session `agentSessionId` (D27), in call order (error row last). */
export async function jobCallRows(agentSessionId: string) {
  return db
    .select()
    .from(llmCalls)
    .where(sql`${llmCalls.request}->>'agentSessionId' = ${agentSessionId} AND ${llmCalls.job} IS NOT NULL`)
    .orderBy(asc(llmCalls.callIndex), asc(llmCalls.createdAt));
}

export const EMPTY_NOTE: EpisodeNoteLists = {
  topics: [],
  decisions: [],
  userState: [],
  trainingFeedback: [],
  openItems: [],
};

/** A logger that keeps what it was given. */
export function recordingLogger() {
  const warn: { obj: Record<string, unknown>; msg: string }[] = [];
  const error: { obj: Record<string, unknown>; msg: string }[] = [];
  return {
    logger: {
      warn: (obj: Record<string, unknown>, msg: string) => warn.push({ obj, msg }),
      error: (obj: Record<string, unknown>, msg: string) => error.push({ obj, msg }),
    },
    warn,
    error,
  };
}
