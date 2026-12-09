/**
 * claude-runtime-r1 T12c (AC-CR1-12c, D13): the facts job over the real test database. When a session closes, the job
 * model reads that session's conversation plus the user's known facts (with ids) and returns fact operations; each
 * operation must quote the user verbatim. The code keeps an operation only when its `evidence` is a substring of one
 * user message of THAT session — a coach line, a paraphrase, a quote stitched from two messages or a quote from another
 * session is dropped and logged at `warn`, and changes nothing. Kept operations are applied through the fact service
 * (add / confirm / update / retract). FI: FACT-01, FACT-02, FACT-06.
 *
 * Contract fixed here (test agent 2026-12-06): `runFactsJob(session, {jobs, userFacts, model, now, logger})`;
 * `FactsJobOutputSchema` = `{operations: FactOperation[]}` with `evidence` required on every operation (confirm
 * included, D13); a kept add / update stores the quote in `user_facts.evidence` and the id of the quoted user turn in
 * `source_turn_id`; the `warn` names the session and the operation but never carries the user's words.
 * INV-LLM-008: the job's model call is audited like the note job's, with `job = 'facts'`; a failed call adds an error
 * row.
 */
import { and, eq } from 'drizzle-orm';

import type { FactOperation } from '@domain/conversation/episode';

import { FactsJobOutputSchema, runFactsJob } from '@infra/agent/jobs/facts.job';
import { FACTS_EXTRACTION_PROMPT } from '@infra/ai/prompts/agent/facts-extraction';
import { db } from '@infra/db/drizzle';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import { userFacts as userFactsTable } from '@infra/db/schema';

import { recordingLogger } from '../../../helpers/recording-logger';
import { buildRealTrainingService } from '../../../helpers/training-service';
import { createTestUserData } from '../../../shared/test-factories';

import { fakeJobRunner, JOB_CALL_USAGE, jobCallRows, type SeedLine, seedClosedSession } from './agent-job-world';

const T0 = new Date('2026-12-06T07:00:00.000Z');
const NOW = new Date('2026-12-06T09:00:00.000Z');
const DAY_MS = 86_400_000;
const JOB_MODEL = 'job-model-under-test';

type FactRow = typeof userFactsTable.$inferSelect;

describe('facts job (AC-CR1-12c)', () => {
  const { userRepo } = buildRealTrainingService({ now: () => NOW });
  const userFacts = new UserFactsRepository();

  const newUser = async (label: string): Promise<string> =>
    (await userRepo.create(createTestUserData({ username: `facts_job_${label}_${Date.now()}` }))).id;

  const insertFact = async (
    userId: string,
    fact: string,
    over: Partial<typeof userFactsTable.$inferInsert> = {},
  ): Promise<string> => {
    const [row] = await db
      .insert(userFactsTable)
      .values({
        userId,
        category: 'physical_constraint',
        fact,
        factKey: fact.toLowerCase(),
        durability: 'long_term',
        reviewAfter: new Date(NOW.getTime() + 60 * DAY_MS),
        // D40: a long-term row stores the interval its review date was set from.
        reviewIntervalDays: 60,
        ...over,
      })
      .returning({ id: userFactsTable.id });
    return row!.id;
  };

  const factsOf = async (userId: string): Promise<FactRow[]> =>
    db.select().from(userFactsTable).where(eq(userFactsTable.userId, userId));
  const factRow = async (id: string): Promise<FactRow> =>
    (await db.select().from(userFactsTable).where(eq(userFactsTable.id, id)))[0]!;

  const CONVERSATION: SeedLine[][] = [
    [
      { user: 'I broke my left wrist last month, it is in a cast for three more weeks.' },
      { coach: 'Sorry to hear that. I guess you prefer machines over free weights for now.' },
    ],
    [{ user: 'My knee is completely fine now, no pain at all.' }, { coach: 'Great news.' }],
  ];

  /** One run of the job over a fresh user and session; `operations` is what the job model answers. */
  const runWith = async (
    label: string,
    operations: (ids: { userId: string; known: Record<string, string> }) => FactOperation[],
    setup: {
      runs?: SeedLine[][];
      known?: Record<string, Partial<typeof userFactsTable.$inferInsert> & { fact: string }>;
    } = {},
  ) => {
    const userId = await newUser(label);
    const known: Record<string, string> = {};
    for (const [name, { fact, ...over }] of Object.entries(setup.known ?? {})) {
      known[name] = await insertFact(userId, fact, over);
    }
    const seeded = await seedClosedSession(userId, setup.runs ?? CONVERSATION, { startedAt: T0 });
    const { runner, jobs } = fakeJobRunner(() => ({ operations: operations({ userId, known }) }));
    const log = recordingLogger();
    await runFactsJob(seeded.session, {
      jobs: runner,
      userFacts,
      model: JOB_MODEL,
      now: () => NOW,
      logger: log.logger,
    });
    return { userId, known, seeded, jobs, warn: log.warn };
  };

  it("applies an add whose evidence is the user's verbatim words, with the quote and its turn as provenance", async () => {
    const quote = 'I broke my left wrist last month';
    const { userId, seeded, jobs, warn } = await runWith('add', () => [
      {
        op: 'add',
        category: 'physical_constraint',
        fact: 'Left wrist broken, in a cast',
        muscleGroup: 'forearms',
        durability: 'long_term',
        reviewInDays: 30,
        evidence: quote,
      },
    ]);

    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.systemPrompt).toBe(FACTS_EXTRACTION_PROMPT);
    expect(jobs[0]!.model).toBe(JOB_MODEL);
    expect(jobs[0]!.schema).toBe(FactsJobOutputSchema);
    expect(jobs[0]!.input).toContain('User: I broke my left wrist last month, it is in a cast for three more weeks.');
    expect(jobs[0]!.input).toContain('Coach: Great news.');

    const rows = await factsOf(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      category: 'physical_constraint',
      fact: 'Left wrist broken, in a cast',
      muscleGroup: 'forearms',
      durability: 'long_term',
      status: 'active',
      evidence: quote,
      sourceTurnId: seeded.userTurnIds.get('I broke my left wrist last month, it is in a cast for three more weeks.'),
      reviewAfter: new Date(NOW.getTime() + 30 * DAY_MS),
    });
    expect(warn).toEqual([]);
    const audit = await jobCallRows(seeded.session.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      userId,
      job: 'facts',
      model: JOB_MODEL,
      request: { agentSessionId: seeded.session.id, input: [{ type: 'text', text: jobs[0]!.input }] },
      response: { requestId: 'req_job_1', usage: JOB_CALL_USAGE },
      inputTokens: JOB_CALL_USAGE.inputTokens,
    });
  });

  it.each([
    ['a paraphrase of the user', 'My left wrist was broken a month ago'],
    ['a quote of the coach', 'I guess you prefer machines over free weights'],
    ['a quote stitched from two user messages', 'three more weeks. My knee is completely fine'],
  ])('drops an add whose evidence is %s, logs a warn without the words, and writes nothing', async (_label, quote) => {
    const { userId, seeded, warn } = await runWith(`drop_${quote.length}_${quote.charCodeAt(0)}`, () => [
      {
        op: 'add',
        category: 'exercise_preference',
        fact: 'Prefers machines over free weights',
        durability: 'long_term',
        reviewInDays: 60,
        evidence: quote,
      },
    ]);

    expect(await factsOf(userId)).toEqual([]);
    expect(warn).toHaveLength(1);
    expect(warn[0]!.obj).toMatchObject({ sessionId: seeded.session.id, op: 'add' });
    expect(warn[0]!.msg).toMatch(/evidence/i);
    expect(JSON.stringify(warn[0])).not.toContain(quote);
  });

  it('drops an operation quoting the same user in another session', async () => {
    const userId = await newUser('other_session');
    await seedClosedSession(userId, [[{ user: 'I hate burpees, never give me burpees.' }]], {
      startedAt: new Date(T0.getTime() - 2 * DAY_MS),
    });
    const { session } = await seedClosedSession(userId, CONVERSATION, { startedAt: T0 });
    const { runner } = fakeJobRunner(() => ({
      operations: [
        {
          op: 'add',
          category: 'exercise_dislike',
          fact: 'Dislikes burpees',
          durability: 'long_term',
          reviewInDays: 60,
          evidence: 'I hate burpees',
        },
      ],
    }));
    const log = recordingLogger();

    await runFactsJob(session, { jobs: runner, userFacts, model: JOB_MODEL, now: () => NOW, logger: log.logger });

    expect(await factsOf(userId)).toEqual([]);
    expect(log.warn).toHaveLength(1);
  });

  it('keeps the supported operations of an answer and drops only the unsupported one', async () => {
    const { userId, warn } = await runWith('mixed', () => [
      {
        op: 'add',
        category: 'exercise_preference',
        fact: 'Prefers machines over free weights',
        durability: 'long_term',
        reviewInDays: 60,
        evidence: 'prefer machines over free weights',
      },
      {
        op: 'add',
        category: 'physical_constraint',
        fact: 'Left wrist broken, in a cast',
        muscleGroup: 'forearms',
        durability: 'long_term',
        reviewInDays: 30,
        evidence: 'it is in a cast for three more weeks',
      },
    ]);

    const rows = await factsOf(userId);
    expect(rows.map(r => r.fact)).toEqual(['Left wrist broken, in a cast']);
    expect(warn).toHaveLength(1);
  });

  // D32 (2026-12-06): the agent-level guard the deleted graph suites review-memory-delete (AC-RRP-6 point 3) and
  // fact-lifecycle journey (b) proved through compaction: a fact the user deleted or closed is never brought back by
  // evidence older than the closure, while a statement made after it is applied.
  it('a deleted or closed fact is not restored from a quote older than its closure; a newer statement is applied', async () => {
    const userId = await newUser('stale_evidence');
    const remember = async (fact: string, muscleGroup: string): Promise<string> => {
      const result = await userFacts.rememberFact(
        userId,
        { category: 'physical_constraint', fact, muscleGroup, durability: 'long_term', reviewInDays: 30 },
        T0,
      );
      if (result.outcome !== 'created') {
        throw new Error(`expected created, got ${result.outcome}`);
      }
      return result.fact.id;
    };
    const wristId = await remember('Left wrist broken, in a cast', 'forearms');
    const kneeId = await remember('Right knee pain on squats', 'quads');
    // Lines at T0 + 1..6 min. The user deletes the wrist fact and closes the knee fact at T0 + 4.5 min: after the
    // two statements, before the third one.
    const closure = new Date(T0.getTime() + 4.5 * 60_000);
    const seeded = await seedClosedSession(
      userId,
      [
        [{ user: 'I broke my left wrist last month, it is in a cast.' }, { coach: 'Noted.' }],
        [{ user: 'My right knee hurts on squats.' }, { coach: 'Noted.' }],
        [{ user: 'I have a pull-up bar at home.' }, { coach: 'Good to know.' }],
      ],
      { startedAt: T0 },
    );
    await userFacts.forgetFact(userId, { factId: wristId }, closure);
    await userFacts.retractFact(userId, { factId: kneeId }, closure);

    const { runner } = fakeJobRunner(() => ({
      operations: [
        {
          op: 'add',
          category: 'physical_constraint',
          fact: 'Left wrist broken, in a cast',
          muscleGroup: 'forearms',
          durability: 'long_term',
          reviewInDays: 30,
          evidence: 'I broke my left wrist last month',
        },
        {
          op: 'add',
          category: 'physical_constraint',
          fact: 'Right knee pain on squats',
          muscleGroup: 'quads',
          durability: 'long_term',
          reviewInDays: 30,
          evidence: 'My right knee hurts on squats',
        },
        {
          op: 'add',
          category: 'equipment',
          fact: 'Has a pull-up bar at home',
          durability: 'long_term',
          reviewInDays: 30,
          evidence: 'I have a pull-up bar at home',
        },
      ],
    }));
    await runFactsJob(seeded.session, {
      jobs: runner,
      userFacts,
      model: JOB_MODEL,
      now: () => NOW,
      logger: recordingLogger().logger,
    });

    const rows = await factsOf(userId);
    const byText = (fact: string) => rows.filter(r => r.fact === fact);
    expect(byText('Left wrist broken, in a cast')).toEqual([
      expect.objectContaining({ id: wristId, status: 'archived', archivedReason: 'user_deleted' }),
    ]);
    expect(byText('Right knee pain on squats')).toEqual([
      expect.objectContaining({ id: kneeId, status: 'archived', archivedReason: 'user_closed' }),
    ]);
    expect(byText('Has a pull-up bar at home')).toEqual([expect.objectContaining({ status: 'active' })]);
    expect(rows.filter(r => r.status === 'active')).toHaveLength(1);
  });

  it('confirm bumps the confirmations of a known fact and keeps its text', async () => {
    const { known, warn } = await runWith(
      'confirm',
      ({ known: k }) => [{ op: 'confirm', factId: k.wrist, evidence: 'I broke my left wrist last month' }],
      { known: { wrist: { fact: 'Left wrist injury' } } },
    );

    expect(await factRow(known.wrist!)).toMatchObject({
      fact: 'Left wrist injury',
      confirmations: 2,
      status: 'active',
    });
    expect(warn).toEqual([]);
  });

  it('update archives the known fact as superseded and stores the corrected one linked to it', async () => {
    const quote = 'it is in a cast for three more weeks';
    const { userId, known } = await runWith(
      'update',
      ({ known: k }) => [
        {
          op: 'update',
          factId: k.wrist,
          category: 'physical_constraint',
          fact: 'Left wrist in a cast for three more weeks',
          muscleGroup: 'forearms',
          durability: 'long_term',
          reviewInDays: 21,
          evidence: quote,
        },
      ],
      { known: { wrist: { fact: 'Left wrist injury', muscleGroup: 'forearms' } } },
    );

    expect(await factRow(known.wrist!)).toMatchObject({ status: 'archived', archivedReason: 'superseded' });
    const active = await db
      .select()
      .from(userFactsTable)
      .where(and(eq(userFactsTable.userId, userId), eq(userFactsTable.status, 'active')));
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      fact: 'Left wrist in a cast for three more weeks',
      supersedesId: known.wrist,
      evidence: quote,
    });
  });

  it('retract archives the known fact as closed by the user', async () => {
    const { known, warn } = await runWith(
      'retract',
      ({ known: k }) => [
        {
          op: 'retract',
          factId: k.knee,
          reason: 'The user says the knee is fine now',
          evidence: 'My knee is completely fine now',
        },
      ],
      { known: { knee: { fact: 'Right knee pain on squats', muscleGroup: 'quads' } } },
    );

    const row = await factRow(known.knee!);
    expect(row.status).toBe('archived');
    expect(row.closedByUserAt).not.toBeNull();
    expect(warn).toEqual([]);
  });

  it('a retract with a coach quote leaves the known fact active', async () => {
    const { known, warn } = await runWith(
      'retract_coach_quote',
      ({ known: k }) => [{ op: 'retract', factId: k.knee, reason: 'Fine now', evidence: 'Great news.' }],
      { known: { knee: { fact: 'Right knee pain on squats' } } },
    );

    expect(await factRow(known.knee!)).toMatchObject({ status: 'active', closedByUserAt: null });
    expect(warn).toHaveLength(1);
    expect(warn[0]!.obj).toMatchObject({ op: 'retract' });
  });

  it("an operation on another user's fact id changes nothing", async () => {
    const strangerId = await newUser('stranger');
    const strangersFact = await insertFact(strangerId, 'Right knee pain on squats');

    await runWith('foreign_id', () => [
      { op: 'retract', factId: strangersFact, reason: 'Fine now', evidence: 'My knee is completely fine now' },
      { op: 'confirm', factId: strangersFact, evidence: 'My knee is completely fine now' },
    ]);

    expect(await factRow(strangersFact)).toMatchObject({ status: 'active', confirmations: 1, closedByUserAt: null });
  });

  it('a permanent add without the user stating permanence is stored as long-term, not lost', async () => {
    const { userId } = await runWith('permanent_gate', () => [
      {
        op: 'add',
        category: 'physical_constraint',
        fact: 'Left wrist broken',
        muscleGroup: 'forearms',
        durability: 'permanent',
        evidence: 'I broke my left wrist last month',
      },
    ]);

    const rows = await factsOf(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ fact: 'Left wrist broken', durability: 'long_term', status: 'active' });
  });

  it("the job input lists the user's active facts with their ids, not archived or foreign ones", async () => {
    const strangerId = await newUser('input_stranger');
    const foreign = await insertFact(strangerId, 'Stranger fact about elbows');
    const { known, jobs } = await runWith('input', () => [], {
      known: {
        active: { fact: 'Trains at home with dumbbells', category: 'equipment' },
        archived: { fact: 'Old shoulder strain', status: 'archived', archivedReason: 'expired' },
      },
    });

    const { input } = jobs[0]!;
    expect(input).toContain(known.active!);
    expect(input).toContain('Trains at home with dumbbells');
    expect(input).not.toContain(known.archived!);
    expect(input).not.toContain('Old shoulder strain');
    expect(input).not.toContain(foreign);
  });

  it('an empty answer changes nothing and logs nothing', async () => {
    const { userId, known, warn } = await runWith('empty_answer', () => [], {
      known: { wrist: { fact: 'Left wrist injury' } },
    });

    expect(await factsOf(userId)).toEqual([expect.objectContaining({ id: known.wrist, confirmations: 1 })]);
    expect(warn).toEqual([]);
  });

  it('a session without any user text makes no model call', async () => {
    const userId = await newUser('empty_session');
    const { session } = await seedClosedSession(userId, [], { startedAt: T0 });
    const { runner, jobs } = fakeJobRunner(() => ({ operations: [] }));

    await runFactsJob(session, {
      jobs: runner,
      userFacts,
      model: JOB_MODEL,
      now: () => NOW,
      logger: recordingLogger().logger,
    });

    expect(jobs).toEqual([]);
    expect(await factsOf(userId)).toEqual([]);
    expect(await jobCallRows(session.id)).toEqual([]);
  });

  it('a failing model call rejects with its error and writes nothing', async () => {
    const userId = await newUser('model_down');
    const { session } = await seedClosedSession(userId, CONVERSATION, { startedAt: T0 });
    const { runner } = fakeJobRunner(() => {
      throw new Error('job model overloaded');
    });

    await expect(
      runFactsJob(session, {
        jobs: runner,
        userFacts,
        model: JOB_MODEL,
        now: () => NOW,
        logger: recordingLogger().logger,
      }),
    ).rejects.toThrow('job model overloaded');
    expect(await factsOf(userId)).toEqual([]);
    const rows = await jobCallRows(session.id);
    expect(rows.map(r => [r.job, r.errorClass])).toEqual([
      ['facts', null],
      ['facts', 'AgentUnavailableError'],
    ]);
    expect(rows[1]).toMatchObject({ response: null, errorMessage: expect.stringContaining('job model overloaded') });
  });

  it('the output schema requires evidence on every operation, confirm included', () => {
    const id = '33333333-3333-4333-8333-333333333333';
    expect(() => FactsJobOutputSchema.parse({ operations: [{ op: 'confirm', factId: id }] })).toThrow();
    expect(() =>
      FactsJobOutputSchema.parse({
        operations: [{ op: 'add', category: 'equipment', fact: 'Has a bench', durability: 'long_term' }],
      }),
    ).toThrow();
    expect(
      FactsJobOutputSchema.parse({ operations: [{ op: 'confirm', factId: id, evidence: 'I still have it' }] }),
    ).toEqual({ operations: [{ op: 'confirm', factId: id, evidence: 'I still have it' }] });
  });

  it('the facts prompt is English (ASCII only) and demands a verbatim user quote', () => {
    expect(FACTS_EXTRACTION_PROMPT).toMatch(/^[\n -~]+$/);
    expect(FACTS_EXTRACTION_PROMPT).toMatch(/verbatim/i);
  });
});
