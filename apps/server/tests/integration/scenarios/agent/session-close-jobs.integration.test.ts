/**
 * claude-runtime-r1 T12d (AC-CR1-12d, D21): `AgentSessionCloseJobs`, the `SessionCloseJobs` port T7b calls with every
 * closed session, over the real test database. For every close reason except `cleared` it runs the episode note job
 * and the facts job in parallel. Both succeeded → `jobs_finished_at`. A failed job → its error stored in `jobs_error`,
 * logged at `error`, and `run` still resolves (the user's turn goes on, D21); the other job's result is kept.
 * FI: BG-01, MEM-02.
 *
 * Contract fixed here (test agent 2026-12-06): `new AgentSessionCloseJobs({jobs, sessions, userFacts, model, now,
 * logger: {warn, error}})`; `jobs_error` names the failed job(s) (`note`, `facts`) with each error message; on a
 * failure `jobs_finished_at` stays null; a session without user text makes no model call and is finished. D27: each
 * job's model call is in `llm_calls` (`job` = `note` / `facts`, a run id per job execution); a failed one adds an
 * error row.
 */
import { eq } from 'drizzle-orm';

import type { EpisodeNoteLists } from '@domain/conversation/episode';
import type { AgentSessionCloseReason, CoachJob } from '@domain/conversation/ports';

import { EpisodeNoteOutputSchema } from '@infra/agent/jobs/episode-note.job';
import { FactsJobOutputSchema } from '@infra/agent/jobs/facts.job';
import { AgentSessionCloseJobs } from '@infra/agent/jobs/session-close-jobs';
import { db } from '@infra/db/drizzle';
import { AgentSessionRepository } from '@infra/db/repositories/agent-session.repository';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import { userFacts as userFactsTable } from '@infra/db/schema';

import { buildRealTrainingService } from '../../../helpers/training-service';
import { createTestUserData } from '../../../shared/test-factories';

import {
  fakeJobRunner,
  jobCallRows,
  recordingLogger,
  type SeedLine,
  seedClosedSession,
  sessionRow,
} from './agent-job-world';

const T0 = new Date('2026-12-06T07:00:00.000Z');
const NOW = new Date('2026-12-06T11:00:00.000Z');
const JOB_MODEL = 'job-model-under-test';

const NOTE: EpisodeNoteLists = {
  topics: ['Home training with dumbbells'],
  decisions: [],
  userState: [],
  trainingFeedback: [],
  openItems: [],
};
const QUOTE = 'I only have dumbbells at home';
const RUNS: SeedLine[][] = [[{ user: `${QUOTE}, up to 20 kg.` }, { coach: 'Then we plan dumbbell work.' }]];
const ADD_EQUIPMENT = {
  operations: [
    {
      op: 'add',
      category: 'equipment',
      fact: 'Dumbbells at home, up to 20 kg',
      durability: 'long_term',
      reviewInDays: 90,
      evidence: QUOTE,
    },
  ],
};

type Answer = (job: CoachJob<unknown>) => unknown;
/** Answers the note job and the facts job, told apart by the schema each job hands over. */
const byJob =
  (note: Answer, facts: Answer): Answer =>
  job => {
    if (job.schema === EpisodeNoteOutputSchema) {
      return note(job);
    }
    if (job.schema === FactsJobOutputSchema) {
      return facts(job);
    }
    throw new Error('test: unexpected job schema');
  };

describe('session close jobs (AC-CR1-12d)', () => {
  const { userRepo } = buildRealTrainingService();
  const sessions = new AgentSessionRepository();
  const userFacts = new UserFactsRepository();

  const newUser = async (label: string): Promise<string> =>
    (await userRepo.create(createTestUserData({ username: `close_jobs_${label}_${Date.now()}` }))).id;
  const factsOf = async (userId: string) => db.select().from(userFactsTable).where(eq(userFactsTable.userId, userId));

  const build = (answer: Answer) => {
    const { runner, jobs } = fakeJobRunner(answer);
    const log = recordingLogger();
    const closeJobs = new AgentSessionCloseJobs({
      jobs: runner,
      sessions,
      userFacts,
      model: JOB_MODEL,
      now: () => NOW,
      logger: log.logger,
    });
    return { closeJobs, jobs, ...log };
  };

  const successAnswer = byJob(
    () => NOTE,
    () => ADD_EQUIPMENT,
  );

  it.each<AgentSessionCloseReason>(['gap', 'mode_change', 'workout_changed', 'compact', 'missing'])(
    'a session closed as %s gets its note and facts, and the jobs are finished',
    async reason => {
      const userId = await newUser(`ok_${reason}`);
      const { session } = await seedClosedSession(userId, RUNS, { startedAt: T0, closeReason: reason });
      const { closeJobs, jobs, error } = build(successAnswer);

      await closeJobs.run(session);

      expect(jobs).toHaveLength(2);
      expect(jobs.some(j => j.schema === EpisodeNoteOutputSchema)).toBe(true);
      expect(jobs.some(j => j.schema === FactsJobOutputSchema)).toBe(true);
      expect(jobs.every(j => j.model === JOB_MODEL)).toBe(true);
      const stored = await sessionRow(session.id);
      expect(stored).toMatchObject({ note: NOTE, jobsFinishedAt: NOW, jobsError: null });
      expect((await factsOf(userId)).map(f => f.fact)).toEqual(['Dumbbells at home, up to 20 kg']);
      expect(error).toEqual([]);
      // D27: each job's model call is audited under its own run id.
      const audit = await jobCallRows(session.id);
      expect(audit.map(r => r.job).sort()).toEqual(['facts', 'note']);
      expect(new Set(audit.map(r => r.runId)).size).toBe(2);
    },
  );

  it('a session closed as cleared runs no job and stays unfinished', async () => {
    const userId = await newUser('cleared');
    const { session } = await seedClosedSession(userId, RUNS, { startedAt: T0, closeReason: 'cleared' });
    const { closeJobs, jobs } = build(successAnswer);

    await closeJobs.run(session);

    expect(jobs).toEqual([]);
    expect(await sessionRow(session.id)).toMatchObject({ note: null, jobsFinishedAt: null, jobsError: null });
    expect(await factsOf(userId)).toEqual([]);
  });

  it('runs the two jobs in parallel: both are asked before either answers', async () => {
    const userId = await newUser('parallel');
    const { session } = await seedClosedSession(userId, RUNS, { startedAt: T0 });
    const releases: (() => void)[] = [];
    const gate = (value: unknown) =>
      new Promise<unknown>(resolve => {
        releases.push(() => resolve(value));
      });
    const { closeJobs, jobs } = build(
      byJob(
        () => gate(NOTE),
        () => gate(ADD_EQUIPMENT),
      ),
    );

    const running = closeJobs.run(session);
    const deadline = Date.now() + 2000;
    while (jobs.length < 2 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const askedBeforeAnyAnswer = jobs.length;
    releases.forEach(release => release());
    await running;

    expect(askedBeforeAnyAnswer).toBe(2);
    expect(await sessionRow(session.id)).toMatchObject({ note: NOTE, jobsFinishedAt: NOW });
  });

  it('a failed note job is stored and logged, the facts are still applied, and run resolves', async () => {
    const userId = await newUser('note_fails');
    const { session } = await seedClosedSession(userId, RUNS, { startedAt: T0 });
    const { closeJobs, error } = build(
      byJob(
        () => {
          throw new Error('note model overloaded');
        },
        () => ADD_EQUIPMENT,
      ),
    );

    await expect(closeJobs.run(session)).resolves.toBeUndefined();

    const stored = await sessionRow(session.id);
    expect(stored.note).toBeNull();
    expect(stored.jobsFinishedAt).toBeNull();
    expect(stored.jobsError).toMatch(/note/i);
    expect(stored.jobsError).toContain('note model overloaded');
    expect(stored.jobsError).not.toMatch(/facts/i);
    expect((await factsOf(userId)).map(f => f.fact)).toEqual(['Dumbbells at home, up to 20 kg']);
    expect(error).toHaveLength(1);
    expect(error[0]!.obj).toMatchObject({ sessionId: session.id, userId });
    const audit = await jobCallRows(session.id);
    expect(audit.filter(r => r.job === 'note').map(r => r.errorClass)).toEqual([null, 'AgentUnavailableError']);
    expect(audit.filter(r => r.job === 'facts').map(r => r.errorClass)).toEqual([null]);
  });

  it('a failed facts job is stored and logged, the note is still stored, and run resolves', async () => {
    const userId = await newUser('facts_fail');
    const { session } = await seedClosedSession(userId, RUNS, { startedAt: T0 });
    const { closeJobs, error } = build(
      byJob(
        () => NOTE,
        () => {
          throw new Error('facts model overloaded');
        },
      ),
    );

    await expect(closeJobs.run(session)).resolves.toBeUndefined();

    const stored = await sessionRow(session.id);
    expect(stored.note).toEqual(NOTE);
    expect(stored.jobsFinishedAt).toBeNull();
    expect(stored.jobsError).toMatch(/facts/i);
    expect(stored.jobsError).toContain('facts model overloaded');
    expect(await factsOf(userId)).toEqual([]);
    expect(error).toHaveLength(1);
    expect(error[0]!.obj).toMatchObject({ sessionId: session.id });
  });

  it('when both jobs fail, both errors are stored', async () => {
    const userId = await newUser('both_fail');
    const { session } = await seedClosedSession(userId, RUNS, { startedAt: T0 });
    const { closeJobs, error } = build(
      byJob(
        () => {
          throw new Error('note model overloaded');
        },
        () => ({ operations: [{ op: 'confirm' }] }),
      ),
    );

    await expect(closeJobs.run(session)).resolves.toBeUndefined();

    const stored = await sessionRow(session.id);
    expect(stored.jobsFinishedAt).toBeNull();
    expect(stored.jobsError).toContain('note model overloaded');
    expect(stored.jobsError).toMatch(/facts/i);
    expect(error.length).toBeGreaterThanOrEqual(1);
  });

  it('a session without user text makes no model call and is finished with a null note', async () => {
    const userId = await newUser('empty');
    const { session } = await seedClosedSession(userId, [], { startedAt: T0 });
    const { closeJobs, jobs, error } = build(successAnswer);

    await closeJobs.run(session);

    expect(jobs).toEqual([]);
    expect(await sessionRow(session.id)).toMatchObject({ note: null, jobsFinishedAt: NOW, jobsError: null });
    expect(error).toEqual([]);
    expect(await jobCallRows(session.id)).toEqual([]);
  });

  it('a workout session is handled like a coach session', async () => {
    const userId = await newUser('workout');
    const { session } = await seedClosedSession(userId, RUNS, {
      startedAt: T0,
      mode: 'workout',
      closeReason: 'workout_changed',
    });
    const { closeJobs, jobs } = build(successAnswer);

    await closeJobs.run(session);

    expect(jobs).toHaveLength(2);
    expect(await sessionRow(session.id)).toMatchObject({ note: NOTE, jobsFinishedAt: NOW });
  });
});
