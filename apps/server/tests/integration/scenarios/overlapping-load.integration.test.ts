/**
 * BUG-030 (hidden-overlap half) / roadmap R0.2, AC-CB-3 — promoted from the overlapping-load repro
 * (training-exercise-history plan, Task 1).
 *
 * The old training context showed exactly one "previous session", chosen by exact session_key
 * (findLastCompletedByUserAndKey). Yesterday's hard session on OVERLAPPING muscles (Overhead
 * Press: shoulders_front + triceps; today's Bench Press works the same muscles as secondary) sat
 * under a different key, so the model never saw it — it could not factor yesterday's load into
 * today's coaching.
 *
 * The fix (D3): `training.recent_workouts` shows every real (completed, >= 1 set) workout in the
 * last 7 days regardless of key, labelling any exercise that shares a muscle group with today's
 * exercises. `training.exercise_history` still anchors Bench Press on its own last performance
 * (D2), unbounded in time — here that anchor happens to be exactly 7 days old.
 *
 * The agent's workout context over real repositories (`loadWorkoutContext`, rendered by `renderOpeningContext` —
 * the graph's training PhaseSpec it replaced left in claude-runtime-r1 T13a): this is what the model sees. Dates are
 * explicit; "now" is pinned, nothing is relative to the clock.
 */
import type { IUserFactsService } from '@domain/user/ports';

import { loadWorkoutContext } from '@infra/agent/context/load-context';
import type { TrainingFactsData } from '@infra/ai/prompts/blocks';
import { renderOpeningContext } from '@infra/ai/prompts/agent/context';
import { db } from '@infra/db/drizzle';
import { exerciseMuscleGroups, exercises } from '@infra/db/schema';
import { relativeDay } from '@infra/ai/prompts/blocks/training-facts';

import { buildRealTrainingService } from '../../helpers/training-service';
import { createTestUserData } from '../../shared/test-factories';
import { createSessionSeeder, datePattern } from './session-seed';

/** Midday UTC keeps the calendar date identical in every plausible user timezone. */
const NOW = new Date('2026-09-24T09:30:00.000Z');
const TIMEZONE = 'Asia/Manila';

/** Test-local exercise (setup.ts seeds four only); fixed UUID, idempotent insert. */
const OVERHEAD_PRESS_ID = '2f2f7a26-1bd0-4702-829a-71d4a3f5e001';

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('training context: hidden overlapping load (BUG-030, AC-CB-3/AC-EH-4, R0.2)', () => {
  // One wiring for the whole file; the repositories are stateless, so building it at describe time is safe.
  const {
    service: trainingService,
    userRepo,
    exerciseRepo,
    sessionRepo,
    sessionExerciseRepo,
    sessionSetRepo,
  } = buildRealTrainingService();
  /** The user has no facts: only the history and the today blocks are under test. */
  const NO_FACTS = { getForPrompt: async () => [] } as unknown as IUserFactsService;
  let userId: string;
  let todayId: string;

  beforeAll(async () => {
    // Overhead Press: shoulders_front primary, triceps secondary — overlaps Bench Press
    // (triceps + shoulders_front secondary, per setup.ts). Column set copied from the seed rows.
    await db
      .insert(exercises)
      .values({
        id: OVERHEAD_PRESS_ID,
        name: 'Overhead Press',
        category: 'compound',
        equipment: 'barbell',
        exerciseType: 'strength',
        description: 'Shoulder compound movement',
        energyCost: 'high',
        complexity: 'intermediate',
        typicalDurationMinutes: 12,
        requiresSpotter: true,
      })
      .onConflictDoNothing();
    await db
      .insert(exerciseMuscleGroups)
      .values([
        { exerciseId: OVERHEAD_PRESS_ID, muscleGroup: 'shoulders_front', involvement: 'primary' },
        { exerciseId: OVERHEAD_PRESS_ID, muscleGroup: 'triceps', involvement: 'secondary' },
      ])
      .onConflictDoNothing();

    const exerciseIds = new Map<string, string>();
    const all = await exerciseRepo.findAll();
    for (const name of ['Barbell Bench Press', 'Overhead Press']) {
      const found = all.find(e => e.name === name);
      if (!found) {
        throw new Error(
          `Seed exercise "${name}" not found — run with RUN_DB_TESTS=1 against an initialised fitcoach_test`,
        );
      }
      exerciseIds.set(name, found.id);
    }

    userId = (await userRepo.create(createTestUserData({ username: `overlap_load_repro_${Date.now()}` }))).id;
    await userRepo.updateProfileData(userId, { timezone: TIMEZONE });
    const seedSession = createSessionSeeder({ userId, exerciseIds, sessionExerciseRepo, sessionSetRepo });
    // The exercise-history anchor: last completed Bench Press, exactly 7 days before NOW.
    await seedSession('completed', {
      key: 'upper_a',
      date: '2026-09-17',
      exercises: [{ name: 'Barbell Bench Press', sets: Array.from({ length: 3 }, () => ({ reps: 8, weight: 80 })) }],
    });
    // Yesterday's hard session on overlapping muscles, under a different key — the old lookup
    // never saw it; the new fatigue-context block always includes every real workout in 7 days.
    await seedSession('completed', {
      key: 'shoulders_b',
      date: '2026-09-23',
      exercises: [{ name: 'Overhead Press', sets: Array.from({ length: 5 }, () => ({ reps: 6, weight: 55 })) }],
    });
    // Today: upper_a in progress, Bench Press its current exercise.
    todayId = await seedSession('in_progress', {
      key: 'upper_a',
      date: '2026-09-24',
      exercises: [{ name: 'Barbell Bench Press', sets: [] }],
    });
    const [bench] = await sessionExerciseRepo.findBySessionId(todayId);
    await sessionExerciseRepo.update(bench.id, { status: 'in_progress' });
  });

  /** Everything the model sees at the start of a workout: the opening context of the agent's workout mode. */
  const loadAndRender = async (): Promise<{ data: TrainingFactsData; context: string }> => {
    const session = await trainingService.getSessionDetails(todayId);
    if (!session) {
      throw new Error(`seeded workout ${todayId} not found`);
    }
    const data = await loadWorkoutContext(
      { exerciseRepository: exerciseRepo, workoutSessionRepo: sessionRepo, userFacts: NO_FACTS },
      { userId, session, now: NOW, coachReplied: false },
    );
    const user = await userRepo.getById(userId);
    if (!user) {
      throw new Error(`seeded user ${userId} not found`);
    }
    const context = renderOpeningContext({ mode: 'workout', data, user, now: NOW, gapMs: null, dueForReview: [] });
    return { data, context };
  };

  it('control: the exercise-history anchor (Bench Press, 2026-09-17) is what the context shows', async () => {
    const { data, context } = await loadAndRender();

    const benchEntry = data.history.find(e => e.exerciseName === 'Barbell Bench Press');
    expect(benchEntry?.performances[0]?.completedAt.toISOString().slice(0, 10)).toBe('2026-09-17');
    expect(context).toContain('Barbell Bench Press');
  });

  it("names yesterday's session (a different key) and its exercise in the Previous workout line", async () => {
    const { data, context } = await loadAndRender();

    expect(data.lastWorkout?.exerciseNames).toContain('Overhead Press');
    expect(context).toContain('Previous workout:');
    expect(context).toContain('Overhead Press');
  });

  it("says when yesterday's session was (2026-09-23 / its relative form)", async () => {
    const { data, context } = await loadAndRender();
    const when = relativeDay(data.lastWorkout!.completedAt, NOW, TIMEZONE);

    expect(context).toMatch(new RegExp(`${datePattern('2026-09-23').source}|${escapeRegExp(when)}`));
  });
});
