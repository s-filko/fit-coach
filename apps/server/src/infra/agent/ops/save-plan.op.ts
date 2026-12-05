/**
 * Saving the user's workout plan — the one implementation (input schema included) behind the agent `save_plan`
 * tool and the LangGraph `save_workout_plan` tool (claude-runtime-r1 T11b). The stored JSON shape is unchanged
 * (the web app reads it).
 */
import { z } from 'zod';

import type { IWorkoutPlanRepository } from '@domain/training/ports';
import type { SessionTemplate } from '@domain/training/types';

import { checkPlanExercises, type PlanExerciseCheck, type PlanExerciseDeps } from '@infra/agent/ops/plan-exercises.op';
import { MUSCLE_GROUPS } from '@infra/agent/ops/search-exercises.op';

const ENERGY_COST = ['very_low', 'low', 'medium', 'high', 'very_high'] as const;

// The planner writes no targetWeight: sets × reps only, the coach sets loads during the workout.
const sessionTemplateExerciseSchema = z.object({
  exerciseId: z.string().uuid().describe('Exact exercise UUID from the list'),
  exerciseName: z.string().describe('Exercise name in English'),
  energyCost: z.enum(ENERGY_COST),
  targetSets: z.number().int().min(1),
  targetReps: z.string().describe('Rep range, e.g. "8-10" or "12"'),
  restSeconds: z.number().int().min(0),
  estimatedDuration: z.number().int().min(1).describe('Estimated minutes for this exercise block'),
  notes: z.string().optional(),
});

const sessionTemplateSchema = z.object({
  key: z.string().describe('Unique session key, e.g. "upper_a", "lower_b", "full_body_1"'),
  name: z.string().describe('Human-readable session name'),
  focus: z.string().describe('Focus description, e.g. "Push: chest, shoulders, triceps"'),
  energyCost: z.enum(ENERGY_COST),
  estimatedDuration: z.number().int().min(1).describe('Total session duration in minutes'),
  exercises: z.array(sessionTemplateExerciseSchema).min(1),
});

const restRangeSchema = z.object({ minRestDays: z.number().int().min(0), maxRestDays: z.number().int().min(0) });

const recoveryGuidelinesSchema = z.object({
  majorMuscleGroups: restRangeSchema,
  smallMuscleGroups: restRangeSchema,
  highIntensity: z.object({ minRestDays: z.number().int().min(0) }),
  cardio: restRangeSchema.optional(),
  functional: restRangeSchema.optional(),
  customRules: z.array(z.string()),
});

export const SavePlanSchema = z.object({
  name: z.string().describe('Plan name, e.g. "Upper-Lower Split — 4 days/week"'),
  goal: z.string().describe('Primary goal of the plan'),
  trainingStyle: z.string().describe('Training style, e.g. "Upper-Lower Split", "PPL"'),
  targetMuscleGroups: z.array(z.enum(MUSCLE_GROUPS)).describe('Primary muscle groups targeted'),
  recoveryGuidelines: recoveryGuidelinesSchema,
  sessionTemplates: z.array(sessionTemplateSchema).min(2).max(7),
  progressionRules: z.array(z.string()).min(1).describe('Specific, actionable progression rules'),
});

export type SavePlanInput = z.infer<typeof SavePlanSchema>;

export interface SavePlanOpDeps extends PlanExerciseDeps {
  workoutPlanRepository: IWorkoutPlanRepository;
}

export type SavePlanResult =
  | { status: 'saved'; advisory: string | null }
  | Exclude<PlanExerciseCheck<SavePlanInput['sessionTemplates'][number]['exercises'][number]>, { status: 'ok' }>;

export async function savePlanOp(
  deps: SavePlanOpDeps,
  ctx: { userId: string; now: Date },
  input: SavePlanInput,
): Promise<SavePlanResult> {
  const check = await checkPlanExercises(
    deps,
    ctx,
    input.sessionTemplates.flatMap(t => t.exercises),
  );
  if (check.status !== 'ok') {
    return check;
  }

  let i = 0;
  const sessionTemplates = input.sessionTemplates.map(t => ({
    ...t,
    exercises: t.exercises.map(() => check.corrected[i++]),
  }));

  // BR-TRAINING-046: the saved plan becomes the user's single active plan.
  await deps.workoutPlanRepository.createActiveReplacingOthers(ctx.userId, {
    name: input.name,
    planJson: {
      goal: input.goal,
      trainingStyle: input.trainingStyle,
      targetMuscleGroups: input.targetMuscleGroups,
      recoveryGuidelines: input.recoveryGuidelines,
      sessionTemplates: sessionTemplates as SessionTemplate[],
      progressionRules: input.progressionRules,
    },
    status: 'active',
  });
  return { status: 'saved', advisory: check.advisory };
}
