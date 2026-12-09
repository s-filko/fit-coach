/**
 * claude-runtime-r1 T11b (AC-CR1-11b): `save_plan` and `get_plan` called handler-by-handler over the real test
 * database. Kept from `save_workout_plan`: catalog id check, name/id check with the catalog name stored, the
 * fact-constraint guard (a permanent constraint blocks, others advise), atomic archive of the previous active plan,
 * the stored plan JSON shape the web app reads. Changed: an unknown exercise id is refused with up to three catalog
 * candidates for the entry's name; no phase transition; the reply states facts only.
 * FI: PLAN-01..06, WEB-03.
 */
import { randomUUID } from 'crypto';

import { and, eq } from 'drizzle-orm';

import { buildPlanTools } from '@infra/agent/tools/plan-tools';
import { db } from '@infra/db/drizzle';
import { ExerciseRepository } from '@infra/db/repositories/exercise.repository';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import { DrizzleUserRepository } from '@infra/db/repositories/user.repository';
import { WorkoutPlanRepository } from '@infra/db/repositories/workout-plan.repository';
import { exercises, userFacts as userFactsTable, workoutPlans } from '@infra/db/schema';

import { callTool, schemaText } from '../../../helpers/mcp-tools';
import { createTestUserData } from '../../../shared/test-factories';

import { catalogWithWordSearch, uuidsIn } from './tool-call';

const NOW = new Date('2026-12-06T10:00:00.000Z');
const DAY_MS = 86_400_000;

// Fixed ids of the per-file test catalog (src/app/test/setup.ts).
const BENCH_ID = 'c7b0899c-a0f9-47ca-a69d-4bcd531b0c95'; // Barbell Bench Press, chest primary
const SQUAT_ID = '3818f94a-0543-4241-83b4-6840d06a4e6a'; // Barbell Back Squat, quads + glutes primary
const PULLUP_ID = '8c88ebce-f5df-4d33-afdb-0b096a0dd7a8'; // Pull-ups, back_lats primary

const EXTRA_BENCH_ROWS = ['Dumbbell Bench Press', 'Incline Dumbbell Bench Press', 'Close Grip Bench Press'];

type PlanArgs = Record<string, unknown> & { sessionTemplates: Record<string, unknown>[] };

function upperLowerPlan(name = 'Upper-Lower Split, 4 days a week'): PlanArgs {
  return {
    name,
    goal: 'Build strength for mountain hiking',
    trainingStyle: 'Upper-Lower Split',
    targetMuscleGroups: ['chest', 'back_lats', 'quads'],
    recoveryGuidelines: {
      majorMuscleGroups: { minRestDays: 2, maxRestDays: 4 },
      smallMuscleGroups: { minRestDays: 1, maxRestDays: 3 },
      highIntensity: { minRestDays: 2 },
      customRules: ['Skip lower body the day before a long hike'],
    },
    sessionTemplates: [
      {
        key: 'upper_a',
        name: 'Upper A',
        focus: 'Push and pull: chest, lats',
        energyCost: 'high',
        estimatedDuration: 60,
        exercises: [
          {
            exerciseId: BENCH_ID,
            exerciseName: 'Bench Press', // partial name: stored as the catalog name
            energyCost: 'high',
            targetSets: 4,
            targetReps: '8-10',
            restSeconds: 120,
            estimatedDuration: 15,
          },
          {
            exerciseId: PULLUP_ID,
            exerciseName: 'Pull-ups',
            energyCost: 'high',
            targetSets: 3,
            targetReps: '6-8',
            restSeconds: 120,
            estimatedDuration: 12,
            notes: 'Add a band if fewer than 6 reps',
          },
        ],
      },
      {
        key: 'lower_a',
        name: 'Lower A',
        focus: 'Quads and glutes',
        energyCost: 'very_high',
        estimatedDuration: 55,
        exercises: [
          {
            exerciseId: SQUAT_ID,
            exerciseName: 'Barbell Back Squat',
            energyCost: 'very_high',
            targetSets: 5,
            targetReps: '5',
            restSeconds: 180,
            estimatedDuration: 20,
          },
        ],
      },
    ],
    progressionRules: ['Add 2.5 kg when every set reaches the top of the rep range'],
  };
}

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

describe('plan tools (AC-CR1-11b)', () => {
  const userRepo = new DrizzleUserRepository();
  const workoutPlanRepository = new WorkoutPlanRepository();
  const userFactsService = new UserFactsRepository();
  const { exerciseRepository, embeddingService } = catalogWithWordSearch(new ExerciseRepository());
  // Built as a variable, not a literal: the tool may take a subset of these.
  const deps = { workoutPlanRepository, exerciseRepository, embeddingService, userFactsService, now: () => NOW };
  const extraBenchIds: string[] = [];

  beforeAll(async () => {
    const rows = EXTRA_BENCH_ROWS.map(name => ({
      id: randomUUID(),
      name,
      category: 'compound' as const,
      equipment:
        name.startsWith('Dumbbell') || name.startsWith('Incline') ? ('dumbbell' as const) : ('barbell' as const),
      exerciseType: 'strength' as const,
      weightMode: 'required' as const,
      energyCost: 'high' as const,
      complexity: 'intermediate' as const,
      typicalDurationMinutes: 12,
      requiresSpotter: false,
    }));
    await db.insert(exercises).values(rows).onConflictDoNothing({ target: exercises.name });
    const stored = await db.select({ id: exercises.id, name: exercises.name }).from(exercises);
    for (const name of EXTRA_BENCH_ROWS) {
      extraBenchIds.push(stored.find(r => r.name === name)!.id);
    }
  });

  const newUser = async (label: string) => {
    const user = await userRepo.create(createTestUserData({ username: `plan_${label}_${Date.now()}` }));
    const tools = buildPlanTools({ userId: user.id, deps });
    return {
      userId: user.id,
      tools,
      call: (name: string, args: Record<string, unknown>) => callTool(tools, name, args),
      plans: () => db.select().from(workoutPlans).where(eq(workoutPlans.userId, user.id)),
      activePlans: () =>
        db
          .select()
          .from(workoutPlans)
          .where(and(eq(workoutPlans.userId, user.id), eq(workoutPlans.status, 'active'))),
    };
  };

  const insertConstraint = async (
    userId: string,
    fact: string,
    over: Partial<typeof userFactsTable.$inferInsert>,
  ): Promise<void> => {
    await db.insert(userFactsTable).values({
      userId,
      category: 'physical_constraint',
      fact,
      factKey: fact.toLowerCase(),
      ...over,
    });
  };

  describe('tool surface', () => {
    it('builds exactly save_plan and get_plan; no schema takes a user id, a phase or a target weight', () => {
      const tools = buildPlanTools({ userId: 'u', deps });
      expect(tools.map(t => t.name).sort()).toEqual(['get_plan', 'save_plan']);
      expect(schemaText(tools, 'save_plan')).toContain('"exerciseId"'); // the walk reaches nested exercise items
      for (const t of tools) {
        expect(schemaText(tools, t.name)).not.toMatch(/"(userId|user_id|toPhase|targetWeight)"/);
      }
    });
  });

  describe('save_plan', () => {
    it('stores the plan as the active plan in the JSON shape the web app reads, catalog names corrected (PLAN-02, WEB-03)', async () => {
      const u = await newUser('save');

      const result = await u.call('save_plan', upperLowerPlan());

      expect(result.isError).toBe(false);
      expect(result.text).toContain('Upper-Lower Split, 4 days a week');
      expect(result.text).not.toMatch(/congratulate|now write/i); // facts only, no instructions to the model
      const [plan, ...others] = await u.plans();
      expect(others).toEqual([]);
      expect(plan).toMatchObject({ name: 'Upper-Lower Split, 4 days a week', status: 'active' });
      const expected = upperLowerPlan();
      const upper = expected.sessionTemplates[0] as { exercises: Record<string, unknown>[] };
      upper.exercises[0] = { ...upper.exercises[0], exerciseName: 'Barbell Bench Press' };
      const { name: _name, ...planJson } = expected;
      expect(plan!.planJson).toEqual(planJson);
    });

    it('archives the previous active plan in the same save, leaving one active plan (PLAN-05)', async () => {
      const u = await newUser('replace');
      await u.call('save_plan', upperLowerPlan('Upper-Lower Split v1'));

      const result = await u.call('save_plan', upperLowerPlan('Upper-Lower Split v2'));

      expect(result.isError).toBe(false);
      const byName = Object.fromEntries((await u.plans()).map(p => [p.name, p.status]));
      expect(byName).toEqual({ 'Upper-Lower Split v1': 'archived', 'Upper-Lower Split v2': 'active' });
    });

    it("does not archive another user's active plan", async () => {
      const a = await newUser('iso_a');
      const b = await newUser('iso_b');
      await b.call('save_plan', upperLowerPlan('Full Body 3x'));

      await a.call('save_plan', upperLowerPlan('Push Pull Legs'));

      expect((await b.activePlans()).map(p => p.name)).toEqual(['Full Body 3x']);
      expect((await a.activePlans()).map(p => p.name)).toEqual(['Push Pull Legs']);
    });

    it('refuses an unknown exercise id with at most three catalog candidates for its name; nothing stored (PLAN-03)', async () => {
      const u = await newUser('unknown_id');
      await u.call('save_plan', upperLowerPlan('Current plan'));
      const unknownId = randomUUID();
      const plan = upperLowerPlan('Plan with a made-up id');
      const upper = plan.sessionTemplates[0] as { exercises: Record<string, unknown>[] };
      upper.exercises[0] = { ...upper.exercises[0], exerciseId: unknownId, exerciseName: 'Bench Press' };

      const result = await u.call('save_plan', plan);

      expect(result.isError).toBe(true);
      expect(result.rejectedBySchema).toBe(false);
      expect(result.text).toContain(unknownId);
      // The other entries' ids may be echoed; the candidates are the remaining ids.
      const candidates = uuidsIn(result.text).filter(id => ![unknownId, PULLUP_ID, SQUAT_ID].includes(id));
      expect(candidates).toHaveLength(3);
      for (const id of candidates) {
        expect([BENCH_ID, ...extraBenchIds]).toContain(id);
      }
      const nameById = new Map<string, string>([
        [BENCH_ID, 'Barbell Bench Press'],
        ...extraBenchIds.map((id, i) => [id, EXTRA_BENCH_ROWS[i]!] as [string, string]),
      ]);
      for (const id of candidates) {
        expect(result.text).toContain(nameById.get(id)!); // each candidate is named, not only listed by id
      }
      expect((await u.plans()).map(p => [p.name, p.status])).toEqual([['Current plan', 'active']]);
    });

    it("refuses an entry whose name does not match its id's catalog row; nothing stored (PLAN-03)", async () => {
      const u = await newUser('name_mismatch');
      const plan = upperLowerPlan();
      const lower = plan.sessionTemplates[1] as { exercises: Record<string, unknown>[] };
      lower.exercises[0] = { ...lower.exercises[0], exerciseName: 'Romanian Deadlift' }; // squat's id

      const result = await u.call('save_plan', plan);

      expect(result.isError).toBe(true);
      expect(result.text).toContain(
        'Exercise name does not match its id in the catalog: "Romanian Deadlift" → id is "Barbell Back Squat". ' +
          'Catalog names are English.',
      );
      expect(result.text).not.toMatch(INSTRUCTION);
      expect(await u.plans()).toEqual([]);
    });

    it('a permanent constraint on a primary muscle blocks the save, quoting the fact; the old plan stays active (PLAN-04)', async () => {
      const u = await newUser('permanent');
      await u.call('save_plan', upperLowerPlan('Current plan'));
      await insertConstraint(u.userId, 'Knee replacement, no loaded squats ever', {
        muscleGroup: 'quads',
        durability: 'permanent',
      });

      const result = await u.call('save_plan', upperLowerPlan('Plan with squats'));

      expect(result.isError).toBe(true);
      expect(result.text).toContain(
        'Rejected: "Barbell Back Squat" primarily trains the quads, and the user has a permanent physical constraint: ' +
          '"Knee replacement, no loaded squats ever".',
      );
      expect(result.text).not.toMatch(INSTRUCTION);
      expect((await u.plans()).map(p => [p.name, p.status])).toEqual([['Current plan', 'active']]);
    });

    it('a long-term constraint does not block: the plan is saved and the reply names the fact and the exercise (PLAN-04)', async () => {
      const u = await newUser('long_term');
      await insertConstraint(u.userId, 'Sore left knee after a ski fall', {
        muscleGroup: 'quads',
        durability: 'long_term',
        reviewAfter: new Date(NOW.getTime() + 30 * DAY_MS),
      });

      const result = await u.call('save_plan', upperLowerPlan());

      expect(result.isError).toBe(false);
      expect(result.text).toContain(
        'Non-permanent physical constraints on the muscle groups these exercises primarily train:\n' +
          '- "Sore left knee after a ski fall" (long_term) vs "Barbell Back Squat" — primarily trains the quads',
      );
      expect(result.text).not.toMatch(INSTRUCTION);
      expect(await u.activePlans()).toHaveLength(1);
    });

    it('a constraint on a secondary muscle only, and a short constraint expired at the run clock, change nothing', async () => {
      const u = await newUser('no_conflict');
      await insertConstraint(u.userId, 'Tender hamstring', { muscleGroup: 'hamstrings', durability: 'permanent' });
      await insertConstraint(u.userId, 'Bruised quad from last week', {
        muscleGroup: 'quads',
        durability: 'short',
        onExpiry: 'forget',
        expiresAt: new Date(NOW.getTime() - DAY_MS),
      });

      const result = await u.call('save_plan', upperLowerPlan());

      expect(result.isError).toBe(false);
      expect(result.text).not.toContain('Tender hamstring');
      expect(result.text).not.toContain('Bruised quad');
      expect(await u.activePlans()).toHaveLength(1);
    });

    it("another user's permanent constraint does not block the caller", async () => {
      const a = await newUser('facts_a');
      const b = await newUser('facts_b');
      await insertConstraint(b.userId, 'Fused knee joint', { muscleGroup: 'quads', durability: 'permanent' });

      const result = await a.call('save_plan', upperLowerPlan());

      expect(result.isError).toBe(false);
      expect(result.text).not.toContain('Fused knee joint');
      expect(await a.activePlans()).toHaveLength(1);
    });

    it('a target weight sent anyway is not stored: the plan carries sets x reps only', async () => {
      const u = await newUser('no_weight');
      const plan = upperLowerPlan();
      const lower = plan.sessionTemplates[1] as { exercises: Record<string, unknown>[] };
      lower.exercises[0] = { ...lower.exercises[0], targetWeight: 100 };

      expect((await u.call('save_plan', plan)).isError).toBe(false);

      const [stored] = await u.activePlans();
      expect(JSON.stringify(stored!.planJson)).not.toContain('targetWeight');
    });

    it.each([
      ['a single session template', (p: PlanArgs) => ({ ...p, sessionTemplates: p.sessionTemplates.slice(0, 1) })],
      ['no progression rules', (p: PlanArgs) => ({ ...p, progressionRules: [] })],
      [
        'a template without exercises',
        (p: PlanArgs) => ({
          ...p,
          sessionTemplates: [p.sessionTemplates[0], { ...p.sessionTemplates[1], exercises: [] }],
        }),
      ],
      [
        'no recovery guidelines',
        (p: PlanArgs) => {
          const { recoveryGuidelines: _r, ...rest } = p;
          return rest;
        },
      ],
    ])('refuses an incomplete plan (%s); nothing stored (PLAN-02)', async (_label, mutate) => {
      const u = await newUser('incomplete');

      const result = await u.call('save_plan', mutate(upperLowerPlan()));

      expect(result.isError).toBe(true);
      expect(await u.plans()).toEqual([]);
    });
  });

  describe('get_plan', () => {
    it('renders the active plan: templates, exercise ids, catalog names, sets x reps (PLAN-06)', async () => {
      const u = await newUser('get');
      await u.call('save_plan', upperLowerPlan('Upper-Lower Split v1'));
      await u.call('save_plan', upperLowerPlan('Upper-Lower Split v2'));

      const result = await u.call('get_plan', {});

      expect(result.isError).toBe(false);
      expect(result.text).toContain('Plan: Upper-Lower Split v2');
      expect(result.text).not.toContain('Upper-Lower Split v1');
      expect(result.text).toContain('(key: upper_a)');
      expect(result.text).toContain(`[ID:${BENCH_ID}] Barbell Bench Press: 4x8-10`);
      expect(result.text).toContain(`[ID:${SQUAT_ID}] Barbell Back Squat: 5x5`);
    });

    it('states that there is no active plan when none is stored', async () => {
      const u = await newUser('get_none');

      const result = await u.call('get_plan', {});

      expect(result.isError).toBe(false);
      expect(result.text).toMatch(/no active plan/i);
    });

    it("never shows another user's plan", async () => {
      const a = await newUser('get_a');
      const b = await newUser('get_b');
      await b.call('save_plan', upperLowerPlan('Marathon Base Building'));

      const result = await a.call('get_plan', {});

      expect(result.text).not.toContain('Marathon Base Building');
      expect(result.text).toMatch(/no active plan/i);
    });
  });
});
