/**
 * claude-runtime-r1 T7a (AC-CR1-7a, D22): the agent session and audit schema, and the repository T7b builds on,
 * over the real test database.
 */
import { randomUUID } from 'crypto';

import { eq } from 'drizzle-orm';

import type { EpisodeNoteLists } from '@domain/conversation/episode';

import { db } from '@infra/db/drizzle';
import { AgentSessionRepository } from '@infra/db/repositories/agent-session.repository';
import { agentSessions, conversationRuns, conversationTurns, users, workoutSessions } from '@infra/db/schema';

import { findInErrorCauseChain } from '@shared/pg-error-cause';

import { buildRealTrainingService, wallClock } from '../../../helpers/training-service';
import { createTestUserData } from '../../../shared/test-factories';

const T0 = new Date('2026-12-06T10:00:00.000Z');
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

/** The Postgres SQLSTATE of a failed query, wherever drizzle wrapped it. */
const sqlState = async (p: Promise<unknown>): Promise<string | null> => {
  try {
    await p;
  } catch (err) {
    return findInErrorCauseChain(err, level => (typeof level.code === 'string' ? level.code : null));
  }
  throw new Error('expected the query to fail');
};

const note = (topic: string): EpisodeNoteLists => ({
  topics: [topic],
  decisions: [],
  trainingFeedback: [],
  openItems: [],
});

describe('agent session repository (AC-CR1-7a)', () => {
  const { userRepo, service } = buildRealTrainingService({ now: wallClock });
  const repo = new AgentSessionRepository();

  const newUser = async (label: string) =>
    (await userRepo.create(createTestUserData({ username: `agent_session_${label}_${Date.now()}` }))).id;

  it('creates a session and finds it as the open one of its user only', async () => {
    const userId = await newUser('open');
    const other = await newUser('other');
    expect(await repo.findOpenByUserId(userId)).toBeNull();

    const id = randomUUID();
    const created = await repo.create({ id, userId, mode: 'coach', workoutSessionId: null, now: T0 });
    expect(created).toMatchObject({
      id,
      userId,
      mode: 'coach',
      workoutSessionId: null,
      startedAt: T0,
      lastTurnAt: T0,
      closedAt: null,
      closeReason: null,
      note: null,
      jobsFinishedAt: null,
      jobsError: null,
    });
    expect(await repo.findOpenByUserId(userId)).toEqual(created);
    expect(await repo.findOpenByUserId(other)).toBeNull();
  });

  it('allows one open session per user: a second create fails, a create after close works', async () => {
    const userId = await newUser('unique');
    const first = randomUUID();
    await repo.create({ id: first, userId, mode: 'coach', workoutSessionId: null, now: T0 });
    expect(
      await sqlState(
        repo.create({ id: randomUUID(), userId, mode: 'workout', workoutSessionId: null, now: minutes(1) }),
      ),
    ).toBe('23505');
    expect((await repo.findOpenByUserId(userId))?.id).toBe(first);

    await repo.close(first, 'gap', minutes(2));
    const second = randomUUID();
    await repo.create({ id: second, userId, mode: 'workout', workoutSessionId: null, now: minutes(3) });
    expect((await repo.findOpenByUserId(userId))?.id).toBe(second);
  });

  it('touch moves last_turn_at; close stores the reason and time and takes the session out of the open lookup', async () => {
    const userId = await newUser('close');
    const id = randomUUID();
    await repo.create({ id, userId, mode: 'coach', workoutSessionId: null, now: T0 });
    await repo.touch(id, minutes(5));
    expect((await repo.findOpenByUserId(userId))?.lastTurnAt).toEqual(minutes(5));

    await repo.close(id, 'compact', minutes(6));
    expect(await repo.findOpenByUserId(userId)).toBeNull();
    await expect(repo.close(id, 'gap', minutes(7))).rejects.toThrow(/not open/);
    await expect(repo.touch(randomUUID(), minutes(7))).rejects.toThrow(/not found/);
    await expect(repo.setNote(randomUUID(), note('lost'))).rejects.toThrow(/not found/);
    await expect(repo.recordJobsFinished(randomUUID(), minutes(7))).rejects.toThrow(/not found/);
    await expect(repo.recordJobsError(randomUUID(), 'model unavailable')).rejects.toThrow(/not found/);
  });

  it("deleting the user deletes the user's sessions", async () => {
    const userId = await newUser('cascade');
    const id = randomUUID();
    await repo.create({ id, userId, mode: 'coach', workoutSessionId: null, now: T0 });

    await db.delete(users).where(eq(users.id, userId));

    expect(await db.select().from(agentSessions).where(eq(agentSessions.id, id))).toEqual([]);
  });

  it('links a workout session; deleting the workout nulls the link', async () => {
    const userId = await newUser('workout');
    const workout = await service.startSession(userId, { status: 'in_progress' });
    const id = randomUUID();
    await repo.create({ id, userId, mode: 'workout', workoutSessionId: workout.id, now: T0 });
    expect((await repo.findOpenByUserId(userId))?.workoutSessionId).toBe(workout.id);
    await db.delete(workoutSessions).where(eq(workoutSessions.id, workout.id));
    expect((await repo.findOpenByUserId(userId))?.workoutSessionId).toBeNull();
  });

  it('stores the note and the jobs result', async () => {
    const userId = await newUser('jobs');
    const ok = randomUUID();
    await repo.create({ id: ok, userId, mode: 'coach', workoutSessionId: null, now: T0 });
    await repo.close(ok, 'gap', minutes(1));
    await repo.setNote(ok, note('shoulder'));
    await repo.recordJobsFinished(ok, minutes(2));

    const bad = randomUUID();
    await repo.create({ id: bad, userId, mode: 'coach', workoutSessionId: null, now: minutes(3) });
    await repo.close(bad, 'compact', minutes(4));
    await repo.recordJobsError(bad, 'model unavailable');

    const rowOf = async (id: string) => (await db.select().from(agentSessions).where(eq(agentSessions.id, id)))[0]!;
    expect(await rowOf(ok)).toMatchObject({ jobsFinishedAt: minutes(2), jobsError: null });
    expect(await rowOf(bad)).toMatchObject({ jobsFinishedAt: null, jobsError: 'model unavailable', note: null });
    expect(await repo.findRecentNotes(userId, 5)).toEqual([
      // T0 is the session's last turn (create sets last_turn_at); the note is dated by it, not by the close.
      { mode: 'coach', endedAt: T0, note: note('shoulder') },
    ]);
  });

  it('lists the last N notes of one user, oldest first, skipping sessions without a note', async () => {
    const userId = await newUser('notes');
    const other = await newUser('notes_other');
    for (const [i, topic] of ['a', 'b', 'c', 'd'].entries()) {
      const id = randomUUID();
      await repo.create({
        id,
        userId,
        mode: i === 3 ? 'workout' : 'coach',
        workoutSessionId: null,
        now: minutes(i * 10),
      });
      await repo.close(id, 'gap', minutes(i * 10 + 5));
      await repo.setNote(id, note(topic));
    }
    const noNote = randomUUID();
    await repo.create({ id: noNote, userId, mode: 'coach', workoutSessionId: null, now: minutes(60) });
    await repo.close(noNote, 'cleared', minutes(61));
    const foreign = randomUUID();
    await repo.create({ id: foreign, userId: other, mode: 'coach', workoutSessionId: null, now: minutes(5) });
    await repo.close(foreign, 'gap', minutes(6));
    await repo.setNote(foreign, note('foreign'));

    const last3 = await repo.findRecentNotes(userId, 3);
    expect(last3.map(n => n.note.topics[0])).toEqual(['b', 'c', 'd']);
    expect(last3.map(n => n.mode)).toEqual(['coach', 'coach', 'workout']);
  });

  /**
   * LC-05 (live rerun): a session is closed on rollover, i.e. at the NEXT message, so its close time says nothing about
   * when the conversation happened. A note is dated and ordered by the session's last turn (`last_turn_at`, what
   * `touch` updates) and carries that one time as `endedAt` (no `closedAt` on a note).
   */
  it('a note is dated by the last turn of its session, not by its close, and ordered by it', async () => {
    const userId = await newUser('notes_last_turn');
    const DAY = 24 * 60 * 60_000;
    const now = new Date(T0.getTime() + 10 * DAY);
    const at = (msBeforeNow: number) => new Date(now.getTime() - msBeforeNow);
    // Talked 4 days ago, closed only now (the next message rolled it over).
    const fourDaysAgo = randomUUID();
    await repo.create({
      id: fourDaysAgo,
      userId,
      mode: 'coach',
      workoutSessionId: null,
      now: at(4 * DAY + 60 * 60_000),
    });
    await repo.touch(fourDaysAgo, at(4 * DAY));
    await repo.close(fourDaysAgo, 'gap', now);
    await repo.setNote(fourDaysAgo, note('four days ago'));
    // Talked 6 days ago and closed 5 days ago: its close is earlier than the other one's, and so is its last turn.
    const sixDaysAgo = randomUUID();
    await repo.create({
      id: sixDaysAgo,
      userId,
      mode: 'workout',
      workoutSessionId: null,
      now: at(6 * DAY + 60 * 60_000),
    });
    await repo.touch(sixDaysAgo, at(6 * DAY));
    await repo.close(sixDaysAgo, 'mode_change', at(5 * DAY));
    await repo.setNote(sixDaysAgo, note('six days ago'));
    // Talked 2 days ago, closed 1 day ago (before the 4-days-ago one): by its last turn it is the newest.
    const twoDaysAgo = randomUUID();
    await repo.create({
      id: twoDaysAgo,
      userId,
      mode: 'coach',
      workoutSessionId: null,
      now: at(2 * DAY + 60 * 60_000),
    });
    await repo.touch(twoDaysAgo, at(2 * DAY));
    await repo.close(twoDaysAgo, 'gap', at(1 * DAY));
    await repo.setNote(twoDaysAgo, note('two days ago'));

    expect(await repo.findRecentNotes(userId, 3)).toEqual([
      { mode: 'workout', endedAt: at(6 * DAY), note: note('six days ago') },
      { mode: 'coach', endedAt: at(4 * DAY), note: note('four days ago') },
      { mode: 'coach', endedAt: at(2 * DAY), note: note('two days ago') },
    ]);
    // The limit keeps the latest by last turn: the 4-days-ago note closed last, yet the 2-days-ago one is newer.
    expect((await repo.findRecentNotes(userId, 1)).map(n => n.note.topics[0])).toEqual(['two days ago']);
  });

  it('the audit columns exist: a run with mode, session, cost and limit_reached; a turn without a phase', async () => {
    const userId = await newUser('audit');
    const sessionId = randomUUID();
    await repo.create({ id: sessionId, userId, mode: 'coach', workoutSessionId: null, now: T0 });
    const runId = randomUUID();
    await db.insert(conversationRuns).values({
      runId,
      userId,
      mode: 'coach',
      agentSessionId: sessionId,
      costUsd: '0.012345',
      numTurns: 3,
      rateLimit: { status: 'allowed', utilization: 0.4 },
      latencyMs: 1200,
      outcome: 'limit_reached',
    });
    const [run] = await db.select().from(conversationRuns).where(eq(conversationRuns.runId, runId));
    expect(run).toMatchObject({
      mode: 'coach',
      agentSessionId: sessionId,
      costUsd: '0.012345',
      numTurns: 3,
      outcome: 'limit_reached',
    });

    await db.insert(conversationTurns).values({ userId, mode: 'coach', role: 'user', content: 'hi', runId });
    const [turn] = await db.select().from(conversationTurns).where(eq(conversationTurns.runId, runId));
    expect(turn).toMatchObject({ mode: 'coach' });
    expect(turn).not.toHaveProperty('phase');

    expect(
      await sqlState(
        db.insert(conversationRuns).values({
          runId: randomUUID(),
          userId,
          mode: 'coach',
          agentSessionId: randomUUID(),
          latencyMs: 1,
          outcome: 'ok',
        }),
      ),
    ).toBe('23503');
  });
});
