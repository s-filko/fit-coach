/**
 * Training rows written straight to the database for test and harness worlds: one plan-json builder, one plan insert
 * and one workout insert, shared by the coach turn suites (`tests/integration/scenarios/agent/coach-turn-harness.ts`)
 * and the live harness (`evals/live/live-db.ts`). Every timestamp is explicit, so a seeded world never depends on the
 * database clock.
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

export interface WorkoutSeed {
  key: string;
  status: 'planning' | 'in_progress' | 'completed' | 'skipped';
  /** Creation moment; also `started_at` unless the workout is still `planning`. */
  startedAt: Date;
  /** Completed workouts: minutes from start to completion (`SEEDED_WORKOUT_MINUTES` when absent). */
  minutes?: number;
  /** A workout that is not completed: its activity moment (`startedAt` when absent). */
  lastActivityAt?: Date;
  planId?: string;
  place?: string;
  /** `session_plan_json.exercises` of the workout. */
  plan?: PlanExerciseSeed[];
  exercises?: WorkoutExerciseSeed[];
}

export interface SeededWorkout {
  id: string;
  startedAt: Date;
  completedAt: Date | null;
  lastActivityAt: Date;
}

/**
 * One workout row with its exercises and sets. A completed workout's activity is its completion; every set is stamped
 * at the workout's activity moment. Exercises are `completed`, except the last one of an `in_progress` workout.
 */
export async function seedWorkout(userId: string, w: WorkoutSeed): Promise<SeededWorkout> {
  const minutes = w.minutes ?? SEEDED_WORKOUT_MINUTES;
  const completedAt = w.status === 'completed' ? new Date(w.startedAt.getTime() + minutes * MIN) : null;
  const lastActivityAt = completedAt ?? w.lastActivityAt ?? w.startedAt;
  const [row] = await db
    .insert(workoutSessions)
    .values({
      userId,
      planId: w.planId ?? null,
      sessionKey: w.key,
      status: w.status,
      startedAt: w.status === 'planning' ? null : w.startedAt,
      completedAt,
      durationMinutes: completedAt ? minutes : null,
      place: w.place ?? null,
      lastActivityAt,
      createdAt: w.startedAt,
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
        createdAt: w.startedAt,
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
  return { id: row!.id, startedAt: w.startedAt, completedAt, lastActivityAt };
}
