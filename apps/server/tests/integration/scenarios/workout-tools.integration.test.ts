/**
 * claude-runtime-r1 T5 (AC-CR1-5): the workout MCP tools called handler-by-handler on a seeded world over the real
 * test database. The user and session ids are closed over, so a tool built for session A can never reach session B.
 */
import { buildWorkoutTools, WORKOUT_ALLOWED_TOOLS, type WorkoutToolDeps } from '@infra/agent/workout-tools';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';

import { buildRealTrainingService } from '../../helpers/training-service';
import { createTestUserData } from '../../shared/test-factories';

import { createSessionSeeder } from './session-seed';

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
  const { service, userRepo, exerciseRepo, sessionRepo, sessionExerciseRepo, sessionSetRepo } =
    buildRealTrainingService();
  const catalogWithoutVectors = Object.assign(Object.create(exerciseRepo) as typeof exerciseRepo, {
    searchByEmbedding: async (_vector: number[], opts: { limit: number }) =>
      (await exerciseRepo.findAllWithMuscles()).filter(e => e.name.includes('Bench Press')).slice(0, opts.limit),
  });
  const deps: WorkoutToolDeps = {
    trainingService: service,
    exerciseRepository: catalogWithoutVectors,
    workoutSessionRepo: sessionRepo,
    embeddingService,
    userFactsService: new UserFactsRepository(),
    now: () => NOW,
    timezone: 'UTC',
  };
  let benchId: string;
  let squatId: string;

  beforeAll(async () => {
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
  });

  const world = async (label: string) => {
    const user = await userRepo.create(createTestUserData({ username: `workout_tools_${label}_${Date.now()}` }));
    const session = await service.startSession(user.id, {});
    const tools = buildWorkoutTools({ userId: user.id, sessionId: session.id, deps });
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

  it('exposes every tool under the coach server name and none with an id in its schema', () => {
    const tools = buildWorkoutTools({ userId: 'u', sessionId: 's', deps });
    expect(tools.map(t => t.name).sort()).toEqual(WORKOUT_ALLOWED_TOOLS.map(n => n.replace('mcp__coach__', '')).sort());
    for (const t of tools) {
      expect(Object.keys(t.inputSchema)).not.toEqual(expect.arrayContaining(['userId']));
      expect(Object.keys(t.inputSchema)).not.toEqual(expect.arrayContaining(['sessionId']));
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
  });

  it('get_history returns completed performances and excludes the current session', async () => {
    const w = await world('history');
    const exerciseIds = new Map([['Barbell Bench Press', benchId]]);
    const seed = createSessionSeeder({ userId: w.userId, exerciseIds, sessionExerciseRepo, sessionSetRepo });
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
});
