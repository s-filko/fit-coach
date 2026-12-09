/**
 * claude-runtime-r1 T11c (AC-CR1-11c): `start_workout` called handler-by-handler over the real test database.
 * Kept from `start_training_session`: catalog id check, name/id check with the catalog name stored, the
 * fact-constraint guard, the session plan stored on the session, the plan id of the active plan, the optional place.
 * Changed (D17): the workout is created `in_progress` directly, not `planning`; an unknown exercise id is refused with
 * up to three catalog candidates; no phase transition; the reply is the workout id and the `# Today` snapshot.
 * FI: SPL-02..05.
 */
import { randomUUID } from 'crypto';

import { eq } from 'drizzle-orm';

import { buildStartWorkoutTools } from '@infra/agent/tools/start-workout-tools';
import { db } from '@infra/db/drizzle';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import { WorkoutPlanRepository } from '@infra/db/repositories/workout-plan.repository';
import { exercises, userFacts as userFactsTable, workoutSessions } from '@infra/db/schema';

import { callTool, schemaText } from '../../../helpers/mcp-tools';
import { buildRealTrainingService } from '../../../helpers/training-service';
import { createTestUserData } from '../../../shared/test-factories';

import { catalogWithWordSearch, uuidsIn } from './tool-call';

const NOW = new Date('2026-12-06T10:00:00.000Z');
const DAY_MS = 86_400_000;

const BENCH_ID = 'c7b0899c-a0f9-47ca-a69d-4bcd531b0c95'; // Barbell Bench Press, chest primary
const SQUAT_ID = '3818f94a-0543-4241-83b4-6840d06a4e6a'; // Barbell Back Squat, quads + glutes primary

const EXTRA_BENCH_ROWS = ['Dumbbell Bench Press', 'Incline Dumbbell Bench Press', 'Close Grip Bench Press'];

type SessionArgs = Record<string, unknown> & { exercises: Record<string, unknown>[] };

function lowerBodyDay(): SessionArgs {
  return {
    sessionKey: 'lower_a',
    sessionName: 'Lower A',
    reasoning: 'Legs are rested after three days; upper body was trained yesterday.',
    exercises: [
      {
        exerciseId: SQUAT_ID,
        exerciseName: 'Back Squat', // partial name: stored as the catalog name
        targetSets: 5,
        targetReps: '5',
        restSeconds: 180,
      },
      {
        exerciseId: BENCH_ID,
        exerciseName: 'Barbell Bench Press',
        targetSets: 3,
        targetReps: '8-10',
        restSeconds: 120,
        notes: 'Pause one second on the chest',
      },
    ],
    estimatedDuration: 55,
    timeLimit: 60,
  };
}

const PLAN_JSON = {
  goal: 'Build strength for mountain hiking',
  trainingStyle: 'Upper-Lower Split',
  targetMuscleGroups: ['quads', 'chest'],
  recoveryGuidelines: {
    majorMuscleGroups: { minRestDays: 2, maxRestDays: 4 },
    smallMuscleGroups: { minRestDays: 1, maxRestDays: 3 },
    highIntensity: { minRestDays: 2 },
    customRules: [],
  },
  sessionTemplates: [],
  progressionRules: ['Add 2.5 kg when every set reaches the top of the rep range'],
};

/**
 * Rule 3 (claude-runtime-r1 T13a): a refusal or a constraint note states the facts, never what the model should do.
 * These are the phrasings the graph-era texts used to instruct the model with.
 */
const INSTRUCTION = new RegExp(
  [
    'remove or replace',
    'explain the substitution',
    'must address',
    'ask whether',
    'offer a replacement',
    'search_exercises',
    'use the english',
    'fix the id',
  ].join('|'),
  'i',
);

describe('start_workout (AC-CR1-11c)', () => {
  const { service: trainingService, userRepo, exerciseRepo } = buildRealTrainingService({ now: () => NOW });
  const workoutPlanRepository = new WorkoutPlanRepository();
  const userFactsService = new UserFactsRepository();
  const { exerciseRepository, embeddingService } = catalogWithWordSearch(exerciseRepo);
  // Built as a variable, not a literal: the tool may take a subset of these.
  const deps = {
    trainingService,
    workoutPlanRepository,
    exerciseRepository,
    embeddingService,
    userFactsService,
    now: () => NOW,
  };
  const extraBenchIds: string[] = [];

  beforeAll(async () => {
    await db
      .insert(exercises)
      .values(
        EXTRA_BENCH_ROWS.map(name => ({
          id: randomUUID(),
          name,
          category: 'compound' as const,
          equipment: name.includes('Dumbbell') ? ('dumbbell' as const) : ('barbell' as const),
          exerciseType: 'strength' as const,
          weightMode: 'required' as const,
          energyCost: 'high' as const,
          complexity: 'intermediate' as const,
          typicalDurationMinutes: 12,
          requiresSpotter: false,
        })),
      )
      .onConflictDoNothing({ target: exercises.name });
    const stored = await db.select({ id: exercises.id, name: exercises.name }).from(exercises);
    for (const name of EXTRA_BENCH_ROWS) {
      extraBenchIds.push(stored.find(r => r.name === name)!.id);
    }
  });

  const newUser = async (label: string) => {
    const user = await userRepo.create(createTestUserData({ username: `start_${label}_${Date.now()}` }));
    const tools = buildStartWorkoutTools({ userId: user.id, deps });
    return {
      userId: user.id,
      call: (args: Record<string, unknown>) => callTool(tools, 'start_workout', args),
      sessions: () => db.select().from(workoutSessions).where(eq(workoutSessions.userId, user.id)),
    };
  };

  const insertConstraint = async (
    userId: string,
    fact: string,
    over: Partial<typeof userFactsTable.$inferInsert>,
  ): Promise<void> => {
    await db
      .insert(userFactsTable)
      .values({ userId, category: 'physical_constraint', fact, factKey: fact.toLowerCase(), ...over });
  };

  it('builds exactly start_workout; its schema takes no user id, status, phase or target weight', () => {
    const tools = buildStartWorkoutTools({ userId: 'u', deps });
    expect(tools.map(t => t.name)).toEqual(['start_workout']);
    const text = schemaText(tools, 'start_workout');
    expect(text).toContain('"exerciseId"');
    expect(text).toContain('"place"');
    expect(text).not.toMatch(/"(userId|user_id|status|toPhase|targetWeight)"/);
  });

  it('creates the workout in progress with the session plan, the active plan id and no place (SPL-02, D17)', async () => {
    const u = await newUser('start');
    const plan = await workoutPlanRepository.createActiveReplacingOthers(u.userId, {
      name: 'Upper-Lower Split',
      planJson: PLAN_JSON as never,
      status: 'active',
    });

    const result = await u.call(lowerBodyDay());

    expect(result.isError).toBe(false);
    const [session, ...others] = await u.sessions();
    expect(others).toEqual([]);
    expect(session).toMatchObject({ status: 'in_progress', planId: plan.id, sessionKey: 'lower_a', place: null });
    expect(session!.startedAt).not.toBeNull();
    const expectedPlan = lowerBodyDay();
    expectedPlan.exercises[0] = { ...expectedPlan.exercises[0], exerciseName: 'Barbell Back Squat' };
    expect(session!.sessionPlanJson).toEqual(expectedPlan);
    expect(result.text).toContain(session!.id);
    expect(result.text).toContain('# Today');
    expect(result.text).not.toMatch(/now write|motivate/i); // facts only
  });

  it('records the place only when it is given (SPL-03)', async () => {
    const withPlace = await newUser('place');
    const withoutPlace = await newUser('no_place');

    await withPlace.call({ ...lowerBodyDay(), place: 'Iron Temple gym on Main Street' });
    await withoutPlace.call(lowerBodyDay());

    expect((await withPlace.sessions())[0]!.place).toBe('Iron Temple gym on Main Street');
    expect((await withoutPlace.sessions())[0]!.place).toBeNull();
  });

  it("leaves the plan id empty without an active plan and never takes another user's plan", async () => {
    const a = await newUser('no_plan_a');
    const b = await newUser('no_plan_b');
    await workoutPlanRepository.createActiveReplacingOthers(b.userId, {
      name: 'Marathon Base Building',
      planJson: PLAN_JSON as never,
      status: 'active',
    });

    expect((await a.call(lowerBodyDay())).isError).toBe(false);

    expect((await a.sessions())[0]!.planId).toBeNull();
  });

  it('refuses a second start while a workout is in progress; the first stays the only active one (SPL-05)', async () => {
    const u = await newUser('second');
    await u.call(lowerBodyDay());
    const [first] = await u.sessions();

    const result = await u.call({ ...lowerBodyDay(), sessionKey: 'upper_a', sessionName: 'Upper A' });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/active/i);
    const sessions = await u.sessions();
    expect(sessions.map(s => [s.id, s.status])).toEqual([[first!.id, 'in_progress']]);
  });

  it("another user's workout in progress does not block the caller", async () => {
    const a = await newUser('iso_a');
    const b = await newUser('iso_b');
    await b.call(lowerBodyDay());

    const result = await a.call(lowerBodyDay());

    expect(result.isError).toBe(false);
    expect((await a.sessions()).map(s => s.status)).toEqual(['in_progress']);
    expect((await b.sessions()).map(s => s.status)).toEqual(['in_progress']);
  });

  it('a permanent constraint on a primary muscle blocks the start, quoting the fact; no workout is created (SPL-04)', async () => {
    const u = await newUser('permanent');
    await insertConstraint(u.userId, 'Knee replacement, no loaded squats ever', {
      muscleGroup: 'quads',
      durability: 'permanent',
    });

    const result = await u.call(lowerBodyDay());

    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      'Rejected: "Barbell Back Squat" primarily trains the quads, and the user has a permanent physical constraint: ' +
        '"Knee replacement, no loaded squats ever".',
    );
    expect(result.text).not.toMatch(INSTRUCTION);
    expect(await u.sessions()).toEqual([]);
  });

  it('a short constraint does not block: the workout starts and the reply names the fact and the exercise (SPL-04)', async () => {
    const u = await newUser('short');
    await insertConstraint(u.userId, 'Tight quads after yesterday hike', {
      muscleGroup: 'quads',
      durability: 'short',
      onExpiry: 'forget',
      expiresAt: new Date(NOW.getTime() + 2 * DAY_MS),
    });

    const result = await u.call(lowerBodyDay());

    expect(result.isError).toBe(false);
    expect(result.text).toContain(
      'Non-permanent physical constraints on the muscle groups these exercises primarily train:\n' +
        '- "Tight quads after yesterday hike" (short) vs "Barbell Back Squat" — primarily trains the quads',
    );
    expect(result.text).not.toMatch(INSTRUCTION);
    expect((await u.sessions()).map(s => s.status)).toEqual(['in_progress']);
  });

  it("refuses an entry whose name does not match its id's catalog row; no workout is created (SPL-04)", async () => {
    const u = await newUser('name_mismatch');
    const args = lowerBodyDay();
    args.exercises[1] = { ...args.exercises[1], exerciseName: 'Lat Pulldown' }; // bench's id

    const result = await u.call(args);

    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      'Exercise name does not match its id in the catalog: "Lat Pulldown" → id is "Barbell Bench Press". ' +
        'Catalog names are English.',
    );
    expect(result.text).not.toMatch(INSTRUCTION);
    expect(await u.sessions()).toEqual([]);
  });

  it('refuses an unknown exercise id with at most three catalog candidates for its name; no workout is created', async () => {
    const u = await newUser('unknown_id');
    const unknownId = randomUUID();
    const args = lowerBodyDay();
    args.exercises[1] = { ...args.exercises[1], exerciseId: unknownId, exerciseName: 'Bench Press' };

    const result = await u.call(args);

    expect(result.isError).toBe(true);
    expect(result.rejectedBySchema).toBe(false);
    expect(result.text).toContain(unknownId);
    // The other entries' ids may be echoed; the candidates are the remaining ids.
    const candidates = uuidsIn(result.text).filter(id => ![unknownId, SQUAT_ID].includes(id));
    expect(candidates).toHaveLength(3);
    const nameById = new Map<string, string>([
      [BENCH_ID, 'Barbell Bench Press'],
      ...extraBenchIds.map((id, i) => [id, EXTRA_BENCH_ROWS[i]!] as [string, string]),
    ]);
    for (const id of candidates) {
      expect(nameById.has(id)).toBe(true);
      expect(result.text).toContain(nameById.get(id)!);
    }
    expect(await u.sessions()).toEqual([]);
  });

  it('a target weight sent anyway is not stored: the session plan carries sets x reps only', async () => {
    const u = await newUser('no_weight');
    const args = lowerBodyDay();
    args.exercises[0] = { ...args.exercises[0], targetWeight: 100 };

    expect((await u.call(args)).isError).toBe(false);

    expect(JSON.stringify((await u.sessions())[0]!.sessionPlanJson)).not.toContain('targetWeight');
  });

  it('refuses a session plan without exercises; no workout is created', async () => {
    const u = await newUser('empty');

    const result = await u.call({ ...lowerBodyDay(), exercises: [] });

    expect(result.isError).toBe(true);
    expect(await u.sessions()).toEqual([]);
  });

  describe('a workout prepared in the web app (BR-TRAINING-054)', () => {
    const prepare = async (userId: string) =>
      trainingService.startSession(userId, {
        status: 'planning',
        sessionKey: 'upper_a',
        sessionPlanJson: {
          sessionKey: 'upper_a',
          sessionName: 'Upper A',
          reasoning: 'Reordered in the app before the gym.',
          exercises: [
            {
              exerciseId: BENCH_ID,
              exerciseName: 'Barbell Bench Press',
              targetSets: 4,
              targetReps: '8-10',
              restSeconds: 120,
            },
          ],
          estimatedDuration: 45,
        },
      });

    it('begins the prepared workout instead of creating a second one, applying the place', async () => {
      const u = await newUser('prepared');
      const prepared = await prepare(u.userId);

      const result = await u.call({ place: 'Home garage gym' });

      expect(result.isError).toBe(false);
      const sessions = await u.sessions();
      expect(sessions).toHaveLength(1);
      expect(sessions[0]).toMatchObject({ id: prepared.id, status: 'in_progress', place: 'Home garage gym' });
      expect(sessions[0]!.startedAt).not.toBeNull();
      expect(sessions[0]!.sessionPlanJson).toEqual(prepared.sessionPlanJson); // the app's plan is kept
      expect(result.text).toContain(prepared.id);
      expect(result.text).toMatch(/prepared/i);
      expect(result.text).toMatch(/app/i);
      expect(result.text).toContain('# Today');
    });

    it('BR-TRAINING-008: beginning a workout prepared days earlier stamps started_at and last_activity_at with one begin time', async () => {
      const u = await newUser('prepared_long_ago');
      const prepared = await prepare(u.userId);
      const preparedAt = new Date('2026-11-01T08:00:00.000Z'); // before NOW and before any wall clock of the run
      await db
        .update(workoutSessions)
        .set({ createdAt: preparedAt, updatedAt: preparedAt, lastActivityAt: preparedAt })
        .where(eq(workoutSessions.id, prepared.id));

      const result = await u.call({});

      expect(result.isError).toBe(false);
      const [row] = await u.sessions();
      expect(row!.status).toBe('in_progress');
      expect(row!.startedAt!.getTime()).toBeGreaterThan(preparedAt.getTime());
      expect(row!.lastActivityAt.getTime()).toBe(row!.startedAt!.getTime());
    });

    it('refuses exercises while a prepared workout exists; nothing changes', async () => {
      const u = await newUser('prepared_with_exercises');
      const prepared = await prepare(u.userId);

      const result = await u.call(lowerBodyDay());

      expect(result.isError).toBe(true);
      expect(result.rejectedBySchema).toBe(false);
      expect(result.text).toMatch(/prepared/i);
      expect((await u.sessions()).map(s => [s.id, s.status, s.place])).toEqual([[prepared.id, 'planning', null]]);
    });

    it('a workout in progress still refuses a start without exercises; nothing changes', async () => {
      const u = await newUser('in_progress_no_exercises');
      await u.call(lowerBodyDay());
      const before = await u.sessions();

      const result = await u.call({});

      expect(result.isError).toBe(true);
      expect(result.text).toMatch(/active/i);
      expect(await u.sessions()).toEqual(before);
    });
  });
});
