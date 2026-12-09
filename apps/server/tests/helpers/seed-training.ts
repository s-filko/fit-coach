/**
 * Training rows written straight to the database for test and harness worlds: one plan-json builder, one plan insert
 * and one workout insert (`seedWorkout`, the only writer of workout_sessions / session_exercises / session_sets rows in
 * tests and harnesses; `namedWorkoutSeeder` is its by-exercise-name front), shared by the integration suites and the
 * live harness (`evals/live/live-db.ts`). Every timestamp is explicit, so a seeded world never depends on the database
 * clock.
 *
 * Imports the app's DB pool: load it only after `DB_*` point at the target database.
 */
import type { WorkoutPlanJson } from '@domain/training/types';

import { db } from '@infra/db/drizzle';
import { sessionExercises, sessionSets, workoutPlans, workoutSessions } from '@infra/db/schema';

const MIN = 60_000;

/** A completed workout lasts this long unless the seed says otherwise. */
export const SEEDED_WORKOUT_MINUTES = 60;

export interface PlanExerciseSeed {
  exerciseId: string;
  exerciseName: string;
  sets: number;
  reps: string;
  weight?: number;
}

export interface PlanSessionSeed {
  key: string;
  title: string;
  exercises: PlanExerciseSeed[];
}

export interface PlanJsonSeed {
  goal: string;
  trainingStyle: string;
  progressionRules: string[];
  sessions: PlanSessionSeed[];
}

/** A plan in the shape `save_plan` stores. Pure. */
export function buildPlanJson(seed: PlanJsonSeed): WorkoutPlanJson {
  return {
    goal: seed.goal,
    trainingStyle: seed.trainingStyle,
    targetMuscleGroups: [],
    recoveryGuidelines: {
      majorMuscleGroups: { minRestDays: 2, maxRestDays: 3 },
      smallMuscleGroups: { minRestDays: 1, maxRestDays: 2 },
      highIntensity: { minRestDays: 3 },
      customRules: [],
    },
    progressionRules: seed.progressionRules,
    sessionTemplates: seed.sessions.map(s => ({
      key: s.key,
      name: s.title,
      focus: s.title,
      energyCost: 'high',
      estimatedDuration: 60,
      exercises: s.exercises.map(e => ({
        exerciseId: e.exerciseId,
        exerciseName: e.exerciseName,
        energyCost: 'high',
        targetSets: e.sets,
        targetReps: e.reps,
        ...(e.weight !== undefined ? { targetWeight: e.weight } : {}),
        restSeconds: 120,
        estimatedDuration: 15,
      })),
    })),
  };
}

/** Inserts an active plan created and updated at `at`; returns its id. */
export async function insertActivePlan(
  userId: string,
  name: string,
  planJson: WorkoutPlanJson,
  at: Date,
): Promise<string> {
  const [row] = await db
    .insert(workoutPlans)
    .values({ userId, name, status: 'active', planJson, createdAt: at, updatedAt: at })
    .returning({ id: workoutPlans.id });
  return row!.id;
}

export interface SetSeed {
  setData: Record<string, unknown>;
  rpe?: number;
  kind?: 'warmup' | 'working';
}

/** A strength set's stored data: reps at a weight in kg. */
export function strengthSet(reps: number, weight: number): SetSeed {
  return { setData: { type: 'strength', reps, weight, weightUnit: 'kg' } };
}

export interface WorkoutExerciseSeed {
  exerciseId: string;
  /** Stored as the exercise's target sets when given. */
  targetSets?: number;
  sets: SetSeed[];
}

/**
 * When the workout started and when its row was created. `startedAt` is also the creation moment unless `createdAt`
 * says otherwise (an imported workout); a `planning` workout stores no start. Only a skipped workout may have no start
 * at all (`startedAt: null`), and then its creation moment is required.
 */
export type WorkoutSeedTiming =
  | { status: 'planning' | 'in_progress' | 'completed' | 'skipped'; startedAt: Date; createdAt?: Date }
  | { status: 'skipped'; startedAt: null; createdAt: Date };

export type WorkoutSeed = WorkoutSeedTiming & {
  key: string;
  /** Completed workouts: minutes from start to completion (`SEEDED_WORKOUT_MINUTES` when absent). */
  minutes?: number;
  /** The workout's activity moment; when absent: the completion of a completed workout, `startedAt` otherwise. */
  lastActivityAt?: Date;
  planId?: string;
  place?: string;
  /** `session_plan_json.exercises` of the workout. */
  plan?: PlanExerciseSeed[];
  exercises?: WorkoutExerciseSeed[];
};

export interface SeededWorkout {
  id: string;
  startedAt: Date | null;
  completedAt: Date | null;
  lastActivityAt: Date;
}

/**
 * One workout row with its exercises and sets. A completed workout's activity is its completion; every set is stamped
 * at the workout's activity moment. Exercises are `completed`, except the last one of an `in_progress` workout.
 */
export async function seedWorkout(userId: string, w: WorkoutSeed): Promise<SeededWorkout> {
  const minutes = w.minutes ?? SEEDED_WORKOUT_MINUTES;
  const createdAt: Date = w.startedAt === null ? w.createdAt : (w.createdAt ?? w.startedAt);
  const startedAt = w.status === 'planning' ? null : w.startedAt;
  const completedAt = w.status === 'completed' ? new Date(w.startedAt.getTime() + minutes * MIN) : null;
  const lastActivityAt = w.lastActivityAt ?? completedAt ?? w.startedAt ?? createdAt;
  const [row] = await db
    .insert(workoutSessions)
    .values({
      userId,
      planId: w.planId ?? null,
      sessionKey: w.key,
      status: w.status,
      startedAt,
      completedAt,
      durationMinutes: completedAt ? minutes : null,
      place: w.place ?? null,
      lastActivityAt,
      createdAt,
      updatedAt: lastActivityAt,
      sessionPlanJson: w.plan
        ? {
            sessionKey: w.key,
            sessionName: w.key,
            reasoning: 'seed',
            estimatedDuration: 45,
            exercises: w.plan.map(p => ({
              exerciseId: p.exerciseId,
              exerciseName: p.exerciseName,
              targetSets: p.sets,
              targetReps: p.reps,
              restSeconds: 90,
            })),
          }
        : null,
    })
    .returning({ id: workoutSessions.id });
  const exercises = w.exercises ?? [];
  for (const [orderIndex, ex] of exercises.entries()) {
    const current = w.status === 'in_progress' && orderIndex === exercises.length - 1;
    const [se] = await db
      .insert(sessionExercises)
      .values({
        sessionId: row!.id,
        exerciseId: ex.exerciseId,
        orderIndex,
        status: current ? 'in_progress' : 'completed',
        targetSets: ex.targetSets ?? null,
        createdAt,
      })
      .returning({ id: sessionExercises.id });
    for (const [i, set] of ex.sets.entries()) {
      await db.insert(sessionSets).values({
        sessionExerciseId: se!.id,
        setNumber: i + 1,
        rpe: set.rpe ?? null,
        setKind: set.kind ?? null,
        createdAt: lastActivityAt,
        completedAt: lastActivityAt,
        setData: set.setData,
      });
    }
  }
  return { id: row!.id, startedAt, completedAt, lastActivityAt };
}

/** A workout by exercise names: strength sets as reps × kg, planned exercises by name. */
export interface NamedWorkoutSeed {
  key: string;
  /** The day (`YYYY-MM-DD`): the workout starts at 12:00 UTC, a completed one lasts `SEEDED_WORKOUT_MINUTES`. */
  date: string;
  exercises?: { name: string; sets: { reps: number; weight: number }[] }[];
  /** `session_plan_json.exercises`: planned exercises the loaders see even without a session_exercises row. */
  plan?: { name: string; targetSets?: number; targetReps?: string }[];
}

export type NamedWorkoutSeeder = (status: 'completed' | 'in_progress', s: NamedWorkoutSeed) => Promise<string>;

/**
 * `seedWorkout` for one user over the caller's exercise name → id map; returns the workout id. The workout's last
 * activity is its start (12:00 UTC), so a set added to it later is dated inside the workout; every set is stamped then.
 * A name missing from the map throws.
 */
export function namedWorkoutSeeder(userId: string, exerciseIds: ReadonlyMap<string, string>): NamedWorkoutSeeder {
  const idOf = (name: string): string => {
    const id = exerciseIds.get(name);
    if (id === undefined) {
      throw new Error(`test setup: exercise "${name}" is not in the seeder's name map`);
    }
    return id;
  };
  return async (status, s) => {
    const startedAt = new Date(`${s.date}T12:00:00.000Z`);
    const seeded = await seedWorkout(userId, {
      key: s.key,
      status,
      startedAt,
      lastActivityAt: startedAt,
      ...(s.plan
        ? {
            plan: s.plan.map(p => ({
              exerciseId: idOf(p.name),
              exerciseName: p.name,
              sets: p.targetSets ?? 3,
              reps: p.targetReps ?? '8-10',
            })),
          }
        : {}),
      exercises: (s.exercises ?? []).map(ex => ({
        exerciseId: idOf(ex.name),
        sets: ex.sets.map(set => strengthSet(set.reps, set.weight)),
      })),
    });
    return seeded.id;
  };
}
