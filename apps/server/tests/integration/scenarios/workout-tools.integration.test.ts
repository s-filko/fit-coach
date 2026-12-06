/**
 * claude-runtime-r1 T5 (AC-CR1-5): the workout MCP tools called handler-by-handler on a seeded world over the real
 * test database. The user and session ids are closed over, so a tool built for session A can never reach session B.
 */
import { randomUUID } from 'crypto';

import { z } from 'zod';

import { RETRO_SET_OFFSET_MS } from '@domain/training/session-timing';

import { UserService } from '@domain/user/services/user.service';

import { MCP_TOOL_PREFIX } from '@infra/agent/agent-sdk.runtime';
import { buildCoachMcpServer, type CoachMcpDeps } from '@infra/agent/coach-mcp-server';
import { db } from '@infra/db/drizzle';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import { WorkoutPlanRepository } from '@infra/db/repositories/workout-plan.repository';
import { exercises } from '@infra/db/schema';

import { namedWorkoutSeeder } from '../../helpers/seed-training';
import { buildRealTrainingService } from '../../helpers/training-service';
import { createTestUserData } from '../../shared/test-factories';

import { serverTools } from './agent/tool-call';

interface ToolResult {
  content: { type: string; text?: string }[];
  isError?: boolean;
}

const NOW = new Date('2026-12-06T10:00:00.000Z');

// Semantic search cannot run on the test database: the local ONNX embedding model does not load inside jest's vm
// context (its Float32Array check fails) and the seeded exercises carry no stored vectors, which is why existing
// scenario tests stub the embedding service too. The vector step is replaced by a name filter over the real catalog
// rows; the tool's own filtering arguments, row formatting and reply wiring run for real.
const embeddingService = { embed: async () => [0], embedBatch: async () => [[0]] };

describe('workout MCP tools (AC-CR1-5)', () => {
  const { service, userRepo, exerciseRepo, sessionRepo } = buildRealTrainingService({ now: () => NOW });
  const catalogWithoutVectors = Object.assign(Object.create(exerciseRepo) as typeof exerciseRepo, {
    searchByEmbedding: async (_vector: number[], opts: { limit: number }) =>
      (await exerciseRepo.findAllWithMuscles()).filter(e => e.name.includes('Bench Press')).slice(0, opts.limit),
  });
  const deps: CoachMcpDeps = {
    trainingService: service,
    exerciseRepository: catalogWithoutVectors,
    workoutSessionRepo: sessionRepo,
    embeddingService,
    userFactsService: new UserFactsRepository(),
    userService: new UserService(userRepo),
    workoutPlanRepository: new WorkoutPlanRepository(),
    now: () => NOW,
    timezone: 'UTC',
  };
  /** The workout-mode MCP server of one workout: the toolset the runtime gets (INV-CONV-008). */
  const workoutServer = (userId: string, workoutId: string) =>
    buildCoachMcpServer('workout', { kind: 'active', userId, workoutId }, deps);
  let benchId: string;
  let squatId: string;
  let curlId: string;
  let plankId: string;

  beforeAll(async () => {
    // The per-file test catalog holds barbell, bodyweight and cardio rows only; a dumbbell and an isometric exercise
    // are added for the per-hand and hold rules.
    const row = { category: 'isolation', energyCost: 'low', complexity: 'beginner', requiresSpotter: false } as const;
    await db
      .insert(exercises)
      .values([
        {
          ...row,
          id: randomUUID(),
          name: 'Dumbbell Bicep Curl',
          equipment: 'dumbbell',
          exerciseType: 'strength',
          weightMode: 'required',
          typicalDurationMinutes: 8,
        },
        {
          ...row,
          id: randomUUID(),
          name: 'Plank',
          category: 'functional',
          equipment: 'none',
          exerciseType: 'isometric',
          weightMode: 'none',
          typicalDurationMinutes: 5,
        },
      ])
      .onConflictDoNothing({ target: exercises.name });
    const all = await exerciseRepo.findAll();
    const find = (name: string): string => {
      const found = all.find(e => e.name === name);
      if (!found) {
        throw new Error(`Seed exercise "${name}" not found`);
      }
      return found.id;
    };
    benchId = find('Barbell Bench Press');
    squatId = find('Barbell Back Squat');
    curlId = find('Dumbbell Bicep Curl');
    plankId = find('Plank');
  });

  const world = async (label: string) => {
    const user = await userRepo.create(createTestUserData({ username: `workout_tools_${label}_${Date.now()}` }));
    const session = await service.startSession(user.id, {});
    const tools = serverTools(workoutServer(user.id, session.id).server);
    const call = async (name: string, args: Record<string, unknown>) => {
      const found = tools.find(t => t.name === name);
      if (!found) {
        throw new Error(`No tool ${name}`);
      }
      const handler = found.handler as (a: Record<string, unknown>, extra: unknown) => Promise<ToolResult>;
      const result = await handler(args, {});
      return { text: result.content.map(c => c.text ?? '').join('\n'), isError: result.isError === true };
    };
    return { userId: user.id, sessionId: session.id, call };
  };

  const storedSets = async (sessionId: string, exerciseId: string) => {
    const details = await service.getSessionDetails(sessionId);
    return (details?.exercises.find(e => e.exerciseId === exerciseId)?.sets ?? [])
      .sort((a, b) => a.setNumber - b.setNumber)
      .map(s => ({ n: s.setNumber, weight: (s.setData as { weight?: number }).weight }));
  };

  it('exposes every tool under the coach server name and no schema, nested ones included, takes a user or session id', () => {
    const { server, allowedTools } = workoutServer('u', 's');
    const tools = serverTools(server);
    expect(tools.map(t => t.name).sort()).toEqual(
      [
        'delete_set',
        'edit_set',
        'finish_workout',
        'get_history',
        'get_today',
        'list_facts',
        'log_sets',
        'manage_fact',
        'save_profile',
        'search_exercises',
        'set_place',
      ].sort(),
    );
    // The server allows exactly these tools, each by its prefixed name.
    expect(allowedTools).toEqual(tools.map(t => `${MCP_TOOL_PREFIX}${t.name}`));
    const schemaText = (name: string): string =>
      JSON.stringify(z.toJSONSchema(z.object(tools.find(t => t.name === name)!.inputSchema as z.ZodRawShape)));
    // The walk reaches nested item schemas: the log_sets array items are visible to it.
    expect(schemaText('log_sets')).toContain('"exerciseId"');
    for (const t of tools) {
      expect(schemaText(t.name)).not.toMatch(/"(userId|sessionId|user_id|session_id|workoutId)"/);
    }
  });

  it('four sets in one log_sets call are four rows in order and the snapshot lists them', async () => {
    const w = await world('four');
    const result = await w.call('log_sets', {
      sets: [50, 60, 70, 80].map(weight => ({ exerciseId: benchId, reps: 8, weight })),
    });

    expect(result.isError).toBe(false);
    expect(await storedSets(w.sessionId, benchId)).toEqual([
      { n: 1, weight: 50 },
      { n: 2, weight: 60 },
      { n: 3, weight: 70 },
      { n: 4, weight: 80 },
    ]);
    expect(result.text).toContain('# Today');
    expect(result.text).toContain(`Barbell Bench Press [exercise id: ${benchId}]`);
    expect(result.text).toContain('Set 4');
  });

  it('a failing item reports what was stored and why the rest were not, with the snapshot', async () => {
    const w = await world('partial');
    const result = await w.call('log_sets', {
      sets: [
        { exerciseId: benchId, reps: 8, weight: 50 },
        { exerciseId: benchId, reps: 8 }, // a barbell exercise without a weight is refused by the weight mode
        { exerciseId: benchId, reps: 8, weight: 70 },
      ],
    });

    expect(result.isError).toBe(true);
    expect(result.text).toContain('Stored 1 of 3 sets.');
    expect(result.text).toContain('Item 2 failed');
    expect(result.text).toContain('Item 3 was not attempted');
    expect(result.text).toContain('not attempted');
    expect(result.text).toContain('# Today');
    expect(await storedSets(w.sessionId, benchId)).toEqual([{ n: 1, weight: 50 }]);
  });

  it('the stored state is not shifted by a failed item: the next call continues the numbering', async () => {
    const w = await world('after_failure');
    await w.call('log_sets', {
      sets: [
        { exerciseId: benchId, reps: 8, weight: 50 },
        { exerciseId: benchId, reps: 8 },
      ],
    });

    const retry = await w.call('log_sets', { sets: [{ exerciseId: benchId, reps: 8, weight: 55 }] });

    expect(retry.isError).toBe(false);
    expect(retry.text).toContain('Set 2 logged');
    expect(await storedSets(w.sessionId, benchId)).toEqual([
      { n: 1, weight: 50 },
      { n: 2, weight: 55 },
    ]);
  });

  it('logs mixed kinds in one call: dumbbell per hand, total weight, warm-up, rounded RPE, comment, isometric', async () => {
    const w = await world('kinds');
    const result = await w.call('log_sets', {
      sets: [
        { exerciseId: benchId, reps: 10, weight: 40, setKind: 'warmup' },
        { exerciseId: curlId, reps: 12, weight: 14, rpe: 7.3 },
        { exerciseId: curlId, reps: 10, weight: 28, weightBasis: 'total', feedback: 'grip gave out' },
        { exerciseId: plankId, durationSeconds: 60 },
      ],
    });

    expect(result.isError).toBe(false);
    const details = (await service.getSessionDetails(w.sessionId))!;
    const setsOf = (id: string) =>
      details.exercises
        .find(e => e.exerciseId === id)!
        .sets.sort((a, b) => a.setNumber - b.setNumber)
        .map(s => ({ data: s.setData, kind: s.setKind, rpe: s.rpe, note: s.userFeedback }));
    expect(setsOf(benchId)).toEqual([
      {
        data: expect.objectContaining({ type: 'strength', reps: 10, weight: 40 }),
        kind: 'warmup',
        rpe: null,
        note: null,
      },
    ]);
    expect(setsOf(curlId)).toEqual([
      {
        data: expect.objectContaining({ type: 'strength', reps: 12, weight: 14, perHand: true }),
        kind: 'working',
        rpe: 7.5,
        note: null,
      },
      {
        data: expect.objectContaining({ type: 'strength', reps: 10, weight: 28, perHand: false }),
        kind: 'working',
        rpe: null,
        note: 'grip gave out',
      },
    ]);
    expect(setsOf(plankId)).toEqual([
      { data: { type: 'isometric', duration: 60 }, kind: 'working', rpe: null, note: null },
    ]);
    expect(result.text).toContain('(warm-up)');
    expect(result.text).toContain('14 kg per hand');
    expect(result.text).toContain('60s hold');
  });

  it('a catch-up report after more than 2 h idle is retro-stamped and does not move the activity clock', async () => {
    const w = await world('retro');
    await w.call('log_sets', { sets: [{ exerciseId: benchId, reps: 8, weight: 60 }] });
    // Times relative to the run clock NOW, which the tools and the service share (D29).
    const lastActivityAt = new Date(NOW.getTime() - 3 * 3_600_000);
    await sessionRepo.update(w.sessionId, { startedAt: new Date(NOW.getTime() - 4 * 3_600_000), lastActivityAt });

    const result = await w.call('log_sets', { sets: [{ exerciseId: benchId, reps: 8, weight: 62.5 }] });

    expect(result.isError).toBe(false);
    expect(result.text).toContain('(retro-logged)');
    const details = (await service.getSessionDetails(w.sessionId))!;
    const set2 = details.exercises.find(e => e.exerciseId === benchId)!.sets.find(s => s.setNumber === 2)!;
    expect(set2.createdAt.getTime()).toBe(lastActivityAt.getTime() + RETRO_SET_OFFSET_MS);
    expect(details.lastActivityAt?.getTime()).toBe(lastActivityAt.getTime());
  });

  it('a late first set on an idle empty workout is live, not retro', async () => {
    const w = await world('late_start');
    await sessionRepo.update(w.sessionId, {
      startedAt: new Date(NOW.getTime() - 3 * 3_600_000),
      lastActivityAt: new Date(NOW.getTime() - 3 * 3_600_000),
    });
    // A live set row is stamped by the database (row bookkeeping, not the run clock).
    const before = Date.now();

    const result = await w.call('log_sets', { sets: [{ exerciseId: benchId, reps: 8, weight: 60 }] });

    expect(result.isError).toBe(false);
    expect(result.text).not.toContain('retro');
    const details = (await service.getSessionDetails(w.sessionId))!;
    expect(details.exercises[0]!.sets[0]!.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    // BUG-043 late start: the workout is re-anchored at the run clock, and the set is activity at the run clock (D29).
    expect(details.startedAt?.getTime()).toBe(NOW.getTime());
    expect(details.lastActivityAt?.getTime()).toBe(NOW.getTime());
  });

  it('an item with neither exercise nor measure stores nothing', async () => {
    const w = await world('invalid');
    const result = await w.call('log_sets', {
      sets: [{ exerciseId: benchId, reps: 8, weight: 50 }, { weight: 20 }],
    });

    expect(result.isError).toBe(true);
    expect(result.text).toContain('No sets were stored');
    expect(result.text).toContain('Item 2');
    expect(await storedSets(w.sessionId, benchId)).toEqual([]);
  });

  it('edit_set and delete_set address a set by exercise id and number', async () => {
    const w = await world('edit');
    await w.call('log_sets', { sets: [50, 60, 70].map(weight => ({ exerciseId: benchId, reps: 8, weight })) });

    const edited = await w.call('edit_set', { exerciseId: benchId, setNumber: 2, weight: 65, rpe: 8.3 });
    expect(edited.isError).toBe(false);
    expect(edited.text).toContain('Set 2 updated');
    expect(edited.text).toContain('# Today');
    const rpeOfSet2 = (await service.getSessionDetails(w.sessionId))!.exercises[0]!.sets.find(
      s => s.setNumber === 2,
    )!.rpe;
    expect(rpeOfSet2).toBe(8.5);
    expect(await storedSets(w.sessionId, benchId)).toEqual([
      { n: 1, weight: 50 },
      { n: 2, weight: 65 },
      { n: 3, weight: 70 },
    ]);

    const deleted = await w.call('delete_set', { exerciseId: benchId, setNumber: 3 });
    expect(deleted.isError).toBe(false);
    expect((await storedSets(w.sessionId, benchId)).map(s => s.n)).toEqual([1, 2]);
    expect(deleted.text).toContain('# Today');

    const missing = await w.call('edit_set', { exerciseId: benchId, setNumber: 9, reps: 3 });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('Set 9 not found');

    const empty = await w.call('edit_set', { exerciseId: benchId, setNumber: 1 });
    expect(empty.isError).toBe(true);
    expect(empty.text).toContain('Nothing changed');
    expect(await storedSets(w.sessionId, benchId)).toEqual([
      { n: 1, weight: 50 },
      { n: 2, weight: 65 },
    ]);
  });

  it("another user's session is unreachable", async () => {
    const a = await world('owner_a');
    const b = await world('owner_b');
    await b.call('log_sets', { sets: [{ exerciseId: benchId, reps: 5, weight: 100 }] });
    await b.call('log_sets', { sets: [{ exerciseId: squatId, reps: 5, weight: 120 }] });

    // A has no sets at all; B's set 1 of the same exercise must not be reachable through A's tools.
    const edit = await a.call('edit_set', { exerciseId: benchId, setNumber: 1, weight: 1 });
    const del = await a.call('delete_set', { exerciseId: benchId, setNumber: 1 });

    expect(edit.isError).toBe(true);
    expect(del.isError).toBe(true);
    expect(await storedSets(b.sessionId, benchId)).toEqual([{ n: 1, weight: 100 }]);
    expect((await a.call('get_today', {})).text).not.toContain('100');

    // History, facts and finishing are scoped to the caller as well.
    await b.call('manage_fact', {
      operation: 'save',
      category: 'preference',
      fact: 'Prefers low-bar squats',
      durability: 'long_term',
      reviewInDays: 60,
    });
    await b.call('finish_workout', {});
    expect((await a.call('get_history', { exerciseId: squatId })).text).toContain('no completed record');
    expect((await a.call('list_facts', {})).text).not.toContain('low-bar');
    const retract = await a.call('manage_fact', { operation: 'retract', factQuery: 'low-bar squats' });
    expect(retract.text).not.toContain('Fact archived');
    expect((await b.call('list_facts', {})).text).toContain('Prefers low-bar squats');

    await a.call('finish_workout', {});
    expect((await service.getSessionDetails(a.sessionId))?.status).toBe('completed');
  });

  it('get_today returns the snapshot', async () => {
    const w = await world('today');
    await w.call('log_sets', { sets: [{ exerciseId: squatId, reps: 5, weight: 90 }] });

    const today = await w.call('get_today', {});

    expect(today.isError).toBe(false);
    expect(today.text).toContain(`Barbell Back Squat [exercise id: ${squatId}]`);
    expect(today.text).toContain('90');
  });

  it('finish_workout completes the session', async () => {
    const w = await world('finish');
    await w.call('log_sets', { sets: [{ exerciseId: benchId, reps: 8, weight: 50 }] });

    const result = await w.call('finish_workout', { feedback: 'felt good' });

    expect(result.isError).toBe(false);
    expect(result.text).toContain('Session completed');
    expect(result.text).toContain('felt good');
    expect((await service.getSessionDetails(w.sessionId))?.status).toBe('completed');
    expect(result.text).toContain('# Today');
  });

  it('finish_workout on a stale workout stamps the completion at the last activity', async () => {
    const w = await world('finish_stale');
    await w.call('log_sets', { sets: [{ exerciseId: benchId, reps: 8, weight: 50 }] });
    const startedAt = new Date(NOW.getTime() - 5 * 3_600_000);
    const lastActivityAt = new Date(NOW.getTime() - 4 * 3_600_000);
    await sessionRepo.update(w.sessionId, { startedAt, lastActivityAt });

    const result = await w.call('finish_workout', {});

    expect(result.isError).toBe(false);
    const finished = (await service.getSessionDetails(w.sessionId))!;
    expect(finished.status).toBe('completed');
    expect(finished.completedAt?.getTime()).toBe(lastActivityAt.getTime());
    expect(finished.durationMinutes).toBe(60);
    expect(result.text).toContain('Session completed in 60 min.');
  });

  it('get_history returns completed performances and excludes the current session', async () => {
    const w = await world('history');
    const exerciseIds = new Map([['Barbell Bench Press', benchId]]);
    const seed = namedWorkoutSeeder(w.userId, exerciseIds);
    await seed('completed', {
      key: 'wt_hist_1',
      date: '2026-12-01',
      exercises: [{ name: 'Barbell Bench Press', sets: [{ reps: 8, weight: 77 }] }],
    });
    await w.call('log_sets', { sets: [{ exerciseId: benchId, reps: 8, weight: 95 }] });

    const byId = await w.call('get_history', { exerciseId: benchId });
    expect(byId.isError).toBe(false);
    expect(byId.text).toContain('last 1 performance(s)');
    expect(byId.text).toContain('77 kg');
    expect(byId.text).not.toContain('95 kg');

    const none = await w.call('get_history', { exerciseId: squatId });
    expect(none.isError).toBe(false);
    expect(none.text).toContain('no completed record');

    const neither = await w.call('get_history', {});
    expect(neither.isError).toBe(true);
  });

  it('search_exercises returns catalog rows formatted with ids', async () => {
    const w = await world('search');

    const result = await w.call('search_exercises', { query: 'barbell bench press chest', limit: 5 });

    expect(result.isError).toBe(false);
    expect(result.text).toContain('Found');
    expect(result.text).toContain(`ID:${benchId}`);
  });

  it('manage_fact saves a fact and list_facts shows it', async () => {
    const w = await world('facts');

    const saved = await w.call('manage_fact', {
      operation: 'save',
      category: 'preference',
      fact: 'Prefers training in the morning',
      durability: 'long_term',
      reviewInDays: 60,
    });
    expect(saved.isError).toBe(false);
    expect(saved.text).toContain('Fact saved');

    const listed = await w.call('list_facts', {});
    expect(listed.isError).toBe(false);
    expect(listed.text).toContain('Prefers training in the morning');

    const retract = await w.call('manage_fact', { operation: 'retract', factQuery: 'morning' });
    expect(retract.isError).toBe(false);
    expect((await w.call('list_facts', {})).text).toContain('Nothing is remembered');
  });

  /**
   * Rule 3 (claude-runtime-r1 T13a): a refusal states what is true — what was not found, what was not stored and why —
   * and never tells the model what to call or ask next. The texts are pinned whole.
   */
  describe('refusals state facts, no advice (T13a)', () => {
    const INSTRUCTION = /\b(call|retry|try again|ask the user|use the exact|copy the id|never invent|pass )/i;

    it('manage_fact: a query that matches no active fact', async () => {
      const w = await world('fact_nomatch');

      const result = await w.call('manage_fact', { operation: 'retract', factQuery: 'kettlebell swings' });

      expect(result).toEqual({ text: 'No active fact matches "kettlebell swings".', isError: true });
    });

    it('manage_fact: a query that matches several active facts lists them, nothing is changed', async () => {
      const w = await world('fact_several');
      for (const fact of ['Left knee clicks on lunges', 'Right knee aches after running']) {
        await w.call('manage_fact', {
          operation: 'save',
          category: 'physical_constraint',
          fact,
          durability: 'long_term',
        });
      }
      const listed = await new UserFactsRepository().listFacts(w.userId, false, NOW);
      const byText = new Map(listed.active.map(f => [f.fact, f.id]));

      const result = await w.call('manage_fact', { operation: 'delete', factQuery: 'knee' });

      expect(result.isError).toBe(true);
      expect(result.text.split('\n')[0]).toBe('Several active facts match "knee":');
      expect(result.text).toContain(`- id ${byText.get('Left knee clicks on lunges')}: Left knee clicks on lunges`);
      expect(result.text).toContain(
        `- id ${byText.get('Right knee aches after running')}: Right knee aches after running`,
      );
      expect(result.text).not.toMatch(INSTRUCTION);
      expect((await new UserFactsRepository().listFacts(w.userId, false, NOW)).active).toHaveLength(2);
    });

    it("manage_fact: an id that is not one of the user's facts", async () => {
      const w = await world('fact_unknown_id');
      const factId = randomUUID();

      for (const operation of ['retract', 'delete']) {
        const result = await w.call('manage_fact', { operation, factId });

        expect(result).toEqual({ text: `No fact with id "${factId}" for this user.`, isError: true });
      }
    });

    it('manage_fact: supersedesFactId naming an ACTIVE fact stores nothing; a save with its factId corrects it in place', async () => {
      const w = await world('fact_supersede_active');
      const knee = {
        operation: 'save',
        category: 'physical_constraint',
        durability: 'long_term',
        reviewInDays: 30,
      } as const;
      await w.call('manage_fact', { ...knee, fact: 'Left knee pain, wears a brace for squats' });
      const [left] = (await new UserFactsRepository().listFacts(w.userId, false, NOW)).active;

      const refused = await w.call('manage_fact', {
        ...knee,
        fact: 'Right knee pain, wears a brace for squats',
        supersedesFactId: left!.id,
      });

      expect(refused).toEqual({
        text:
          `Not saved: fact "${left!.id}" is still active; supersedesFactId names a closed fact only. ` +
          `A correction of an active fact is a save with factId "${left!.id}": it rewrites that fact in place.`,
        isError: true,
      });
      expect(refused.text).not.toMatch(INSTRUCTION);
      const afterRefusal = await new UserFactsRepository().listFacts(w.userId, true, NOW);
      expect(afterRefusal.active.map(f => [f.id, f.fact])).toEqual([
        [left!.id, 'Left knee pain, wears a brace for squats'],
      ]);
      expect(afterRefusal.archived).toEqual([]);

      const corrected = await w.call('manage_fact', {
        ...knee,
        fact: 'Right knee pain, wears a brace for squats',
        factId: left!.id,
      });

      expect(corrected.isError).toBe(false);
      expect(corrected.text).toContain('Fact updated: "Right knee pain, wears a brace for squats"');
      const afterCorrection = await new UserFactsRepository().listFacts(w.userId, false, NOW);
      expect(afterCorrection.active.map(f => [f.id, f.fact])).toEqual([
        [left!.id, 'Right knee pain, wears a brace for squats'],
      ]);
    });

    it('manage_fact: supersedesFactId naming no fact of this user stores nothing', async () => {
      const w = await world('fact_supersede_unknown');
      const unknownId = randomUUID();

      const result = await w.call('manage_fact', {
        operation: 'save',
        category: 'physical_constraint',
        fact: 'Right knee aches after running',
        durability: 'long_term',
        reviewInDays: 30,
        supersedesFactId: unknownId,
      });

      expect(result).toEqual({ text: `Not saved: no fact with id "${unknownId}" for this user.`, isError: true });
      expect(await new UserFactsRepository().listFacts(w.userId, true, NOW)).toEqual({ active: [], archived: [] });
    });

    it('manage_fact: neither an id nor a query', async () => {
      const w = await world('fact_no_target');

      const result = await w.call('manage_fact', { operation: 'retract' });

      expect(result).toEqual({ text: 'Neither factId nor factQuery was given.', isError: true });
    });

    it("manage_fact: a permanent fact without the user's explicit statement is not saved — the rule, no advice", async () => {
      const w = await world('fact_permanent');

      const result = await w.call('manage_fact', {
        operation: 'save',
        category: 'physical_constraint',
        fact: 'Torn ACL on the left knee',
        durability: 'permanent',
      });

      expect(result).toEqual({
        text:
          'Not saved: "permanent" needs an explicit statement from the user (e.g. an amputation or an irreversible ' +
          'diagnosis) or repeated confirmations of the same fact.',
        isError: true,
      });
      expect((await new UserFactsRepository().listFacts(w.userId, false, NOW)).active).toEqual([]);
    });

    it('get_history: a name that is not in the catalog', async () => {
      const w = await world('history_unknown_name');

      const result = await w.call('get_history', { exerciseName: 'Zercher Squat' });

      expect(result).toEqual({ text: 'Exercise "Zercher Squat" not found in the catalog.', isError: true });
    });

    it('log_sets: an exercise id that is in neither the catalog nor the workout; nothing is stored', async () => {
      const w = await world('unknown_exercise_id');
      const invented = randomUUID();

      const result = await w.call('log_sets', { sets: [{ exerciseId: invented, reps: 5, weight: 100 }] });

      expect(result.isError).toBe(true);
      expect(result.text).toContain(
        `Item 1 failed: Unknown exerciseId ${invented}: not in the exercise catalog, the workout or its plan.`,
      );
      expect(result.text).not.toMatch(INSTRUCTION);
      expect((await service.getSessionDetails(w.sessionId))?.exercises ?? []).toEqual([]);
    });
  });
});
