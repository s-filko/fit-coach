/**
 * claude-runtime-r1 T7b (AC-CR1-7b, D15, D16): `AgentSessionService` over the real test database. It picks the agent
 * session of a turn (resume or new), closes the open one by the rules of `decideSession` and hands every closed session
 * to the injected close jobs, except one closed as `cleared`. A session whose SDK file is gone is the one designed
 * recovery path: closed as `missing`, logged at `warn`, and a new session starts. FI: MEM-01, BOT-14, BOT-15, FIN-06.
 *
 * Collaborators that are not under test are fakes with observable state: the runtime's session files are a set of ids,
 * the close jobs record what they received together with the row as stored at that moment.
 */
import { eq } from 'drizzle-orm';

import { COACH_SESSION_GAP_MS } from '@domain/conversation/agent-session-rules';
import type { AgentSession, SessionCloseJobs } from '@domain/conversation/ports';

import { AgentSessionService } from '@infra/agent/agent-session.service';
import { db } from '@infra/db/drizzle';
import { AgentSessionRepository } from '@infra/db/repositories/agent-session.repository';
import { agentSessions } from '@infra/db/schema';

import { buildRealTrainingService, wallClock } from '../../../helpers/training-service';
import { createTestUserData } from '../../../shared/test-factories';

const T0 = new Date('2026-12-06T08:00:00.000Z');
const HOUR_MS = 3_600_000;
const at = (ms: number): Date => new Date(T0.getTime() + ms);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Row = typeof agentSessions.$inferSelect;

describe('agent session service (AC-CR1-7b)', () => {
  const { userRepo, service: training } = buildRealTrainingService({ now: wallClock });
  const repo = new AgentSessionRepository();

  const rowOf = async (id: string): Promise<Row | undefined> =>
    (await db.select().from(agentSessions).where(eq(agentSessions.id, id)))[0];

  /** A service with fake collaborators: session files on disk, close jobs, a logger. */
  const build = () => {
    const files = new Set<string>();
    const jobs: { session: AgentSession; storedAtCall: Row | undefined }[] = [];
    const warnings: { obj: Record<string, unknown>; msg: string }[] = [];
    const closeJobs: SessionCloseJobs = {
      run: async session => {
        jobs.push({ session, storedAtCall: await rowOf(session.id) });
      },
    };
    const sessions = new AgentSessionService({
      repo,
      runtime: { hasSession: async id => files.has(id) },
      closeJobs,
      logger: { warn: (obj, msg) => warnings.push({ obj, msg }) },
    });
    return { sessions, files, jobs, warnings };
  };

  const newUser = async (label: string): Promise<string> =>
    (await userRepo.create(createTestUserData({ username: `agent_sess_svc_${label}_${Date.now()}` }))).id;

  const newWorkout = async (userId: string): Promise<string> =>
    (await training.startSession(userId, { status: 'in_progress' })).id;

  it('the first turn of a user opens a new session and stores it', async () => {
    const { sessions, jobs } = build();
    const userId = await newUser('first');

    const turn = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now: T0 });

    expect(turn).toEqual({ id: expect.stringMatching(UUID), resume: false, opening: true });
    expect(await rowOf(turn.id)).toMatchObject({
      userId,
      mode: 'coach',
      workoutSessionId: null,
      startedAt: T0,
      lastTurnAt: T0,
      closedAt: null,
    });
    expect(jobs).toEqual([]);
  });

  it('a later turn inside the gap resumes the same session and closes nothing', async () => {
    const { sessions, files, jobs } = build();
    const userId = await newUser('resume');
    const first = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now: T0 });
    files.add(first.id);

    const next = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now: at(HOUR_MS) });

    expect(next).toEqual({ id: first.id, resume: true, opening: false });
    expect((await rowOf(first.id))?.closedAt).toBeNull();
    expect(jobs).toEqual([]);
  });

  it('a coach turn after more than 3 h closes the session as gap, runs the close jobs, then opens a new one', async () => {
    const { sessions, files, jobs } = build();
    const userId = await newUser('gap');
    const first = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now: T0 });
    files.add(first.id);
    const now = at(COACH_SESSION_GAP_MS + 60_000);

    const next = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now });

    expect(next).toEqual({ id: expect.stringMatching(UUID), resume: false, opening: true });
    expect(next.id).not.toBe(first.id);
    expect(await rowOf(first.id)).toMatchObject({ closedAt: now, closeReason: 'gap' });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.session).toMatchObject({ id: first.id, userId, mode: 'coach', closeReason: 'gap' });
    // The jobs read a session that is already closed in the database.
    expect(jobs[0]!.storedAtCall).toMatchObject({ closedAt: now, closeReason: 'gap' });
    expect((await repo.findOpenByUserId(userId))?.id).toBe(next.id);
  });

  it('a coach turn exactly 3 h after the last one still resumes', async () => {
    const { sessions, files, jobs } = build();
    const userId = await newUser('gap_edge');
    const first = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now: T0 });
    files.add(first.id);

    const next = await sessions.resolveForTurn(userId, {
      mode: 'coach',
      workoutId: null,
      now: at(COACH_SESSION_GAP_MS),
    });

    expect(next).toEqual({ id: first.id, resume: true, opening: false });
    expect(jobs).toEqual([]);
  });

  it('a touch of the row (repository) moves the gap clock: a turn 2 h after the touched one resumes', async () => {
    const { sessions, files } = build();
    const userId = await newUser('touch');
    const first = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now: T0 });
    files.add(first.id);

    // RV-10: the service has no touch pass-through; the coach turn touches the row through the repository.
    await repo.touch(first.id, at(2 * HOUR_MS));

    expect((await rowOf(first.id))?.lastTurnAt).toEqual(at(2 * HOUR_MS));
    const next = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now: at(4 * HOUR_MS) });
    expect(next).toEqual({ id: first.id, resume: true, opening: false });
  });

  it('a workout session is resumed after any idle time', async () => {
    const { sessions, files, jobs } = build();
    const userId = await newUser('workout_idle');
    const workoutId = await newWorkout(userId);
    const first = await sessions.resolveForTurn(userId, { mode: 'workout', workoutId, now: T0 });
    files.add(first.id);

    const next = await sessions.resolveForTurn(userId, { mode: 'workout', workoutId, now: at(10 * HOUR_MS) });

    expect(next).toEqual({ id: first.id, resume: true, opening: false });
    expect(jobs).toEqual([]);
  });

  it('coach to workout closes the coach session as mode_change and opens a workout session linked to the workout', async () => {
    const { sessions, files, jobs } = build();
    const userId = await newUser('to_workout');
    const coach = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now: T0 });
    files.add(coach.id);
    const workoutId = await newWorkout(userId);

    const next = await sessions.resolveForTurn(userId, { mode: 'workout', workoutId, now: at(60_000) });

    expect(next).toMatchObject({ resume: false, opening: true });
    expect(await rowOf(coach.id)).toMatchObject({ closedAt: at(60_000), closeReason: 'mode_change' });
    expect(await rowOf(next.id)).toMatchObject({ mode: 'workout', workoutSessionId: workoutId, closedAt: null });
    expect(jobs.map(j => [j.session.id, j.session.closeReason])).toEqual([[coach.id, 'mode_change']]);
  });

  it('after a finished workout the next coach turn closes the workout session and returns to coaching', async () => {
    const { sessions, files, jobs } = build();
    const userId = await newUser('after_finish');
    const workoutId = await newWorkout(userId);
    const workout = await sessions.resolveForTurn(userId, { mode: 'workout', workoutId, now: T0 });
    files.add(workout.id);
    await training.completeSession(workoutId);

    const next = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now: at(HOUR_MS) });

    expect(await rowOf(workout.id)).toMatchObject({ closeReason: 'mode_change' });
    expect(await rowOf(next.id)).toMatchObject({ mode: 'coach', workoutSessionId: null, closedAt: null });
    expect(jobs.map(j => j.session.id)).toEqual([workout.id]);
  });

  it('a turn of another workout closes the session as workout_changed', async () => {
    const { sessions, files, jobs } = build();
    const userId = await newUser('workout_changed');
    const workoutA = await newWorkout(userId);
    const first = await sessions.resolveForTurn(userId, { mode: 'workout', workoutId: workoutA, now: T0 });
    files.add(first.id);
    await training.completeSession(workoutA);
    const workoutB = await newWorkout(userId);

    const next = await sessions.resolveForTurn(userId, { mode: 'workout', workoutId: workoutB, now: at(HOUR_MS) });

    expect(await rowOf(first.id)).toMatchObject({ closeReason: 'workout_changed' });
    expect(await rowOf(next.id)).toMatchObject({ mode: 'workout', workoutSessionId: workoutB });
    expect(jobs.map(j => [j.session.id, j.session.closeReason])).toEqual([[first.id, 'workout_changed']]);
  });

  it('a lost session file closes the session as missing, warns, runs the close jobs and starts a new session', async () => {
    const { sessions, jobs, warnings } = build();
    const userId = await newUser('missing');
    const first = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now: T0 });
    // The runtime never stored a file for it (or the volume was lost).

    const next = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now: at(HOUR_MS) });

    expect(next).toEqual({ id: expect.stringMatching(UUID), resume: false, opening: true });
    expect(next.id).not.toBe(first.id);
    expect(await rowOf(first.id)).toMatchObject({ closedAt: at(HOUR_MS), closeReason: 'missing' });
    expect(jobs.map(j => [j.session.id, j.session.closeReason])).toEqual([[first.id, 'missing']]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.obj).toMatchObject({ userId, sessionId: first.id });
  });

  it('close(compact) closes the open session, runs the close jobs and the next turn opens a new session', async () => {
    const { sessions, files, jobs } = build();
    const userId = await newUser('compact');
    const first = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now: T0 });
    files.add(first.id);

    expect(await sessions.close(userId, 'compact', at(60_000))).toBe(true);

    expect(await rowOf(first.id)).toMatchObject({ closedAt: at(60_000), closeReason: 'compact' });
    expect(jobs.map(j => [j.session.id, j.session.closeReason])).toEqual([[first.id, 'compact']]);
    expect(jobs[0]!.storedAtCall?.closedAt).toEqual(at(60_000));
    const next = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now: at(120_000) });
    expect(next).toMatchObject({ resume: false, opening: true });
    expect(next.id).not.toBe(first.id);
  });

  it('close(cleared) closes the open session without running any job', async () => {
    const { sessions, files, jobs } = build();
    const userId = await newUser('cleared');
    const first = await sessions.resolveForTurn(userId, { mode: 'coach', workoutId: null, now: T0 });
    files.add(first.id);

    expect(await sessions.close(userId, 'cleared', at(60_000))).toBe(true);

    expect(await rowOf(first.id)).toMatchObject({ closedAt: at(60_000), closeReason: 'cleared', note: null });
    expect(jobs).toEqual([]);
    expect(await repo.findOpenByUserId(userId)).toBeNull();
  });

  it('close without an open session reports false and runs nothing', async () => {
    const { sessions, jobs } = build();
    const userId = await newUser('nothing_open');

    expect(await sessions.close(userId, 'compact', T0)).toBe(false);
    expect(await sessions.close(userId, 'cleared', T0)).toBe(false);
    expect(jobs).toEqual([]);
  });

  it("one user's turn never closes or resumes another user's session", async () => {
    const { sessions, files, jobs } = build();
    const mine = await newUser('iso_mine');
    const other = await newUser('iso_other');
    const theirs = await sessions.resolveForTurn(other, { mode: 'coach', workoutId: null, now: T0 });
    files.add(theirs.id);

    const own = await sessions.resolveForTurn(mine, { mode: 'coach', workoutId: null, now: at(5 * HOUR_MS) });
    await sessions.close(mine, 'cleared', at(5 * HOUR_MS + 1));

    expect(own.id).not.toBe(theirs.id);
    expect(own.opening).toBe(true);
    expect(await rowOf(theirs.id)).toMatchObject({ closedAt: null, lastTurnAt: T0 });
    expect(jobs).toEqual([]);
  });
});
