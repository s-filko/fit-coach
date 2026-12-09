/**
 * The seeded world and the turn helper of the T8a journeys (claude-runtime-r1): the ports of the graph scenarios onto
 * the scripted SDK query through `CoachTurnService.run`. The world is journey B's (the deleted graph-era
 * evals/scenarios/b-full-workout): a registered user (Alex, English, Europe/Berlin) with an active Upper/Lower split,
 * two completed workouts (−4 d `upper_a` with bench 2×8×80, −2 d `lower_a` with squat 2×10×100) and one
 * coaching-preference fact.
 */
import { randomUUID } from 'node:crypto';

import { db } from '@infra/db/drizzle';
import { exercises, exerciseMuscleGroups } from '@infra/db/schema';

import { type PlanSessionSeed, seedWorkout, strengthSet } from '../../../../helpers/seed-training';

import {
  BENCH_ID,
  type CoachTurnHarness,
  HOUR,
  newUser,
  PULL_UPS_ID,
  seedFact,
  seedPlan,
  SQUAT_ID,
} from '../coach-turn-harness';

const DAY = 24 * HOUR;

export const UPPER_A: PlanSessionSeed = {
  key: 'upper_a',
  title: 'Upper A',
  exercises: [
    { exerciseId: BENCH_ID, exerciseName: 'Barbell Bench Press', sets: 3, reps: '8-10' },
    { exerciseId: PULL_UPS_ID, exerciseName: 'Pull-ups', sets: 3, reps: '6-8' },
  ],
};

export interface JourneyWorld {
  userId: string;
  planId: string;
  /** The seeded −4 d upper_a and −2 d lower_a workouts. */
  pastUpperId: string;
  pastLowerId: string;
}

/** Journey B's world, dated relative to `t0`. */
export async function seedSharedPast(h: CoachTurnHarness, label: string, t0: Date): Promise<JourneyWorld> {
  const userId = await newUser(h, label);
  const planId = await seedPlan(userId, 'Upper/Lower Split', [
    UPPER_A,
    {
      key: 'lower_a',
      title: 'Lower A',
      exercises: [{ exerciseId: SQUAT_ID, exerciseName: 'Barbell Back Squat', sets: 3, reps: '8-10' }],
    },
  ]);
  const pastUpperId = (
    await seedWorkout(userId, {
      key: 'upper_a',
      status: 'completed',
      startedAt: new Date(t0.getTime() - 4 * DAY),
      exercises: [
        {
          exerciseId: BENCH_ID,
          sets: [strengthSet(8, 80), strengthSet(8, 80)],
        },
      ],
    })
  ).id;
  const pastLowerId = (
    await seedWorkout(userId, {
      key: 'lower_a',
      status: 'completed',
      startedAt: new Date(t0.getTime() - 2 * DAY),
      exercises: [
        {
          exerciseId: SQUAT_ID,
          sets: [strengthSet(10, 100), strengthSet(10, 100)],
        },
      ],
    })
  ).id;
  await seedFact(userId, 'Prefers short, direct replies without long intros', { category: 'coaching_preference' });
  return { userId, planId, pastUpperId, pastLowerId };
}

/** `start_workout` arguments for the plan's Upper A day. */
export const START_UPPER_A = {
  sessionKey: 'upper_a',
  sessionName: 'Upper A',
  reasoning: 'Upper day per the active split; chest is recovered, quads are still sore.',
  exercises: UPPER_A.exercises.map(e => ({
    exerciseId: e.exerciseId,
    exerciseName: e.exerciseName,
    targetSets: e.sets,
    targetReps: e.reps,
    restSeconds: 120,
  })),
  estimatedDuration: 60,
};

export { turn, type TurnOutcome } from '../coach-turn-harness';

/** Catalog rows the test setup lacks (isometric and cardio-duration exercises), inserted once per file. */
export async function ensureCatalogRows(
  rows: { name: string; exerciseType: 'isometric' | 'cardio_duration'; category: string; muscle: string }[],
): Promise<Map<string, string>> {
  for (const r of rows) {
    await db
      .insert(exercises)
      .values({
        id: randomUUID(),
        name: r.name,
        category: r.category,
        equipment: 'none',
        exerciseType: r.exerciseType,
        weightMode: 'none',
        description: 'Journey seed exercise',
        energyCost: 'medium',
        complexity: 'beginner',
        typicalDurationMinutes: 10,
        requiresSpotter: false,
      } as typeof exercises.$inferInsert)
      .onConflictDoNothing({ target: exercises.name });
  }
  const stored = await db.select({ id: exercises.id, name: exercises.name }).from(exercises);
  const ids = new Map<string, string>();
  for (const r of rows) {
    const { id } = stored.find(s => s.name === r.name)!;
    ids.set(r.name, id);
    await db
      .insert(exerciseMuscleGroups)
      .values({
        exerciseId: id,
        muscleGroup: r.muscle,
        involvement: 'primary',
      } as typeof exerciseMuscleGroups.$inferInsert)
      .onConflictDoNothing();
  }
  return ids;
}
