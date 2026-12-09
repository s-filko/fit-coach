/**
 * claude-runtime-r1 T12b (AC-CR1-12b): the episode note job over the real test database. It reads the closed session's
 * user and coach texts (`conversation_turns` of the runs whose `agent_session_id` is that session), asks the job model
 * for the four lists of the note and stores them in `agent_sessions.note`. FI: MEM-02, AUD-07.
 *
 * Decided here (test agent 2026-12-06): a session with no user text makes no model call and leaves the note null; the
 * session-close jobs still count as finished (T12d). The note job itself never writes `jobs_finished_at` or
 * `jobs_error`.
 *
 * INV-LLM-008: every model call is audited, jobs included. The job hands the calls `runJob` reports
 * to the audit importer: `llm_calls` rows under a fresh run id per job execution, `job = 'note'`, the closed
 * session's id in `request.agentSessionId`, the job input as the request input, the note prompt by hash. A failed job
 * call is audited too: the calls its error carries, then one row with `error_class` / `error_message`, then the job
 * rejects with that error.
 */
import { createHash } from 'node:crypto';

import { z } from 'zod';

import type { EpisodeNoteLists } from '@domain/conversation/episode';

import { EpisodeNoteOutputSchema, runEpisodeNoteJob } from '@infra/agent/jobs/episode-note.job';
import { EPISODE_NOTE_PROMPT } from '@infra/ai/prompts/agent/episode-note';
import { db } from '@infra/db/drizzle';
import { AgentSessionRepository } from '@infra/db/repositories/agent-session.repository';
import { conversationRuns } from '@infra/db/schema';

import { buildRealTrainingService, wallClock } from '../../../helpers/training-service';
import { createTestUserData } from '../../../shared/test-factories';

import {
  EMPTY_NOTE,
  fakeJobRunner,
  JOB_CALL_USAGE,
  jobCallRows,
  seedClosedSession,
  sessionRow,
  steppingClock,
} from './agent-job-world';

const T0 = new Date('2026-12-06T07:00:00.000Z');
const JOB_MODEL = 'job-model-under-test';
/** The run clock's step (INV-CONV-010): the latency a failed job call is recorded with. */
const CLOCK_STEP_MS = 4321;

const NOTE: EpisodeNoteLists = {
  topics: ['Shoulder warm-up before pressing'],
  decisions: ['Bench press stays at 60 kg next week'],
  trainingFeedback: ['Last set of bench felt heavy'],
  openItems: ['Check the left shoulder on Friday'],
};

describe('episode note job (AC-CR1-12b)', () => {
  const { userRepo } = buildRealTrainingService({ now: wallClock });
  const sessions = new AgentSessionRepository();

  const newUser = async (label: string): Promise<string> =>
    (await userRepo.create(createTestUserData({ username: `note_job_${label}_${Date.now()}` }))).id;

  it('sends the session texts in order, labelled by speaker, and stores the returned note', async () => {
    const userId = await newUser('basic');
    const { session } = await seedClosedSession(
      userId,
      [
        [
          { user: 'My left shoulder clicks when I press.' },
          { toolCall: 'list_facts {}' },
          { toolResult: 'No facts stored.' },
          { coach: 'Noted. We will warm the shoulder up first.' },
        ],
        [{ user: 'Bench felt heavy on the last set.' }, { coach: 'Then 60 kg stays for next week.' }],
      ],
      { startedAt: T0 },
    );
    const { runner, jobs } = fakeJobRunner(() => NOTE);

    await runEpisodeNoteJob(session, { jobs: runner, sessions, model: JOB_MODEL, now: steppingClock(CLOCK_STEP_MS) });

    expect(jobs).toHaveLength(1);
    const job = jobs[0]!;
    expect(job.systemPrompt).toBe(EPISODE_NOTE_PROMPT);
    expect(job.model).toBe(JOB_MODEL);
    expect(job.schema).toBe(EpisodeNoteOutputSchema);
    const order = [
      'User: My left shoulder clicks when I press.',
      'Coach: Noted. We will warm the shoulder up first.',
      'User: Bench felt heavy on the last set.',
      'Coach: Then 60 kg stays for next week.',
    ].map(line => job.input.indexOf(line));
    expect(order.every(i => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Tool traffic is not conversation.
    expect(job.input).not.toContain('list_facts');
    expect(job.input).not.toContain('No facts stored.');

    const stored = await sessionRow(session.id);
    expect(stored.note).toEqual(NOTE);
    expect(stored.jobsFinishedAt).toBeNull();
    expect(stored.jobsError).toBeNull();
  });

  it('audits the job model call as an llm_calls row of kind note (INV-LLM-008)', async () => {
    const userId = await newUser('audit');
    const { session } = await seedClosedSession(
      userId,
      [[{ user: 'Squats felt easy today.' }, { coach: 'Then we add 5 kg next time.' }]],
      { startedAt: T0 },
    );
    const { runner, jobs } = fakeJobRunner(() => NOTE);

    await runEpisodeNoteJob(session, { jobs: runner, sessions, model: JOB_MODEL, now: steppingClock(CLOCK_STEP_MS) });

    const rows = await jobCallRows(session.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId,
      job: 'note',
      callIndex: 1,
      model: JOB_MODEL,
      request: { agentSessionId: session.id, resume: false, input: [{ type: 'text', text: jobs[0]!.input }] },
      response: { requestId: 'req_job_1', usage: JOB_CALL_USAGE },
      promptHashes: [createHash('sha256').update(EPISODE_NOTE_PROMPT).digest('hex')],
      inputTokens: JOB_CALL_USAGE.inputTokens,
      outputTokens: JOB_CALL_USAGE.outputTokens,
      latencyMs: 1200,
    });
    // A run id of its own, not one of the session's conversation runs.
    const sessionRunIds = (await db.select({ runId: conversationRuns.runId }).from(conversationRuns)).map(r => r.runId);
    expect(rows[0]!.runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(sessionRunIds).not.toContain(rows[0]!.runId);
  });

  it('reads only the closed session: texts of the same user in another session and of other users stay out', async () => {
    const userId = await newUser('isolation');
    const otherUserId = await newUser('isolation_other');
    await seedClosedSession(userId, [[{ user: 'Earlier session: my knee hurts.' }, { coach: 'Earlier reply.' }]], {
      startedAt: new Date(T0.getTime() - 86_400_000),
    });
    await seedClosedSession(otherUserId, [[{ user: 'Another user talking.' }, { coach: 'Another coach reply.' }]], {
      startedAt: T0,
    });
    const { session } = await seedClosedSession(
      userId,
      [[{ user: 'Today I only did rows.' }, { coach: 'Rows logged.' }]],
      { startedAt: T0 },
    );
    const { runner, jobs } = fakeJobRunner(() => EMPTY_NOTE);

    await runEpisodeNoteJob(session, { jobs: runner, sessions, model: JOB_MODEL, now: steppingClock(CLOCK_STEP_MS) });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.input).toContain('User: Today I only did rows.');
    expect(jobs[0]!.input).toContain('Coach: Rows logged.');
    for (const foreign of ['Earlier session', 'Earlier reply', 'Another user', 'Another coach']) {
      expect(jobs[0]!.input).not.toContain(foreign);
    }
    expect((await sessionRow(session.id)).note).toEqual(EMPTY_NOTE);
  });

  it('a session where the coach never answered is still noted from the user text', async () => {
    const userId = await newUser('no_reply');
    const { session } = await seedClosedSession(userId, [[{ user: 'Can we move training to Sunday?' }]], {
      startedAt: T0,
    });
    const note = { ...EMPTY_NOTE, openItems: ['Move training to Sunday'] };
    const { runner, jobs } = fakeJobRunner(() => note);

    await runEpisodeNoteJob(session, { jobs: runner, sessions, model: JOB_MODEL, now: steppingClock(CLOCK_STEP_MS) });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.input).toContain('User: Can we move training to Sunday?');
    expect((await sessionRow(session.id)).note).toEqual(note);
  });

  it('a session without any user text makes no model call and leaves the note null', async () => {
    const userId = await newUser('empty');
    const { session } = await seedClosedSession(userId, [], { startedAt: T0 });
    const { runner, jobs } = fakeJobRunner(() => NOTE);

    await runEpisodeNoteJob(session, { jobs: runner, sessions, model: JOB_MODEL, now: steppingClock(CLOCK_STEP_MS) });

    expect(jobs).toEqual([]);
    expect((await sessionRow(session.id)).note).toBeNull();
    expect(await jobCallRows(session.id)).toEqual([]);
  });

  it('a session whose runs hold only tool rows counts as empty', async () => {
    const userId = await newUser('tools_only');
    const { session } = await seedClosedSession(
      userId,
      [[{ toolCall: 'get_today {}' }, { toolResult: '# Today\n(empty)' }]],
      { startedAt: T0 },
    );
    const { runner, jobs } = fakeJobRunner(() => NOTE);

    await runEpisodeNoteJob(session, { jobs: runner, sessions, model: JOB_MODEL, now: steppingClock(CLOCK_STEP_MS) });

    expect(jobs).toEqual([]);
    expect((await sessionRow(session.id)).note).toBeNull();
    expect(await jobCallRows(session.id)).toEqual([]);
  });

  it('an answer outside the note schema rejects and stores nothing', async () => {
    const userId = await newUser('bad_output');
    const { session } = await seedClosedSession(userId, [[{ user: 'Hi coach.' }, { coach: 'Hi!' }]], {
      startedAt: T0,
    });
    const { runner } = fakeJobRunner(() => ({ ...NOTE, facts: [] }));

    await expect(
      runEpisodeNoteJob(session, { jobs: runner, sessions, model: JOB_MODEL, now: steppingClock(CLOCK_STEP_MS) }),
    ).rejects.toThrow(/schema/);

    expect((await sessionRow(session.id)).note).toBeNull();
    const rows = await jobCallRows(session.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ job: 'note', errorClass: null, response: { requestId: 'req_job_1' } });
    expect(rows[1]).toMatchObject({ job: 'note', runId: rows[0]!.runId, response: null, model: JOB_MODEL });
    expect(rows[1]!.errorMessage).toMatch(/schema/);
    // INV-CONV-010: the failure row's latency is measured on the job's run clock, not the wall clock.
    expect(rows[1]!.latencyMs).toBe(CLOCK_STEP_MS);
  });

  it('a failing model call rejects with its error and stores nothing', async () => {
    const userId = await newUser('model_down');
    const { session } = await seedClosedSession(userId, [[{ user: 'Hi coach.' }, { coach: 'Hi!' }]], {
      startedAt: T0,
    });
    const { runner } = fakeJobRunner(() => {
      throw new Error('job model overloaded');
    });

    await expect(
      runEpisodeNoteJob(session, { jobs: runner, sessions, model: JOB_MODEL, now: steppingClock(CLOCK_STEP_MS) }),
    ).rejects.toThrow('job model overloaded');

    expect((await sessionRow(session.id)).note).toBeNull();
    const rows = await jobCallRows(session.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ job: 'note', errorClass: null, inputTokens: JOB_CALL_USAGE.inputTokens });
    expect(rows[1]).toMatchObject({
      job: 'note',
      runId: rows[0]!.runId,
      response: null,
      errorClass: 'AgentUnavailableError',
      errorMessage: expect.stringContaining('job model overloaded'),
    });
    // INV-CONV-010: the failure row's latency is measured on the job's run clock, not the wall clock.
    expect(rows[1]!.latencyMs).toBe(CLOCK_STEP_MS);
  });

  /**
   * LC-05 (final live run): the note's user state copied a short fact ("Slept badly last night") and kept it after the
   * fact expired. User state belongs to user_facts and its lifecycle (the facts job); the note has four lists. The
   * output is strict: an answer that still carries `userState` is rejected, not trimmed.
   */
  it('the note schema is exactly the four lists: no userState, strict', () => {
    expect(EpisodeNoteOutputSchema.parse(NOTE)).toEqual(NOTE);
    expect(() => EpisodeNoteOutputSchema.parse({ ...NOTE, facts: [] })).toThrow();
    expect(() => EpisodeNoteOutputSchema.parse({ ...NOTE, userState: ['Slept badly last night'] })).toThrow();
    const { openItems: _dropped, ...missing } = NOTE;
    expect(() => EpisodeNoteOutputSchema.parse(missing)).toThrow();

    const sent = z.toJSONSchema(EpisodeNoteOutputSchema, { target: 'draft-7' }) as {
      properties: Record<string, unknown>;
      required: string[];
      additionalProperties: unknown;
    };
    const LISTS = ['decisions', 'openItems', 'topics', 'trainingFeedback'];
    expect(Object.keys(sent.properties).sort()).toEqual(LISTS);
    expect([...sent.required].sort()).toEqual(LISTS);
    expect(sent.additionalProperties).toBe(false);
  });

  it('the note prompt is English (ASCII only)', () => {
    expect(EPISODE_NOTE_PROMPT).toMatch(/^[\n -~]+$/);
  });

  it('the note prompt asks for the four lists and never for user state', () => {
    for (const field of ['topics', 'decisions', 'trainingFeedback', 'openItems']) {
      expect(EPISODE_NOTE_PROMPT).toContain(`- ${field}:`);
    }
    expect(EPISODE_NOTE_PROMPT).toContain('four fields');
    expect(EPISODE_NOTE_PROMPT).not.toMatch(/userState|user state|five/i);
  });
});
