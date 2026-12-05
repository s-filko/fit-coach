/**
 * Starting a workout — shared by the agent `start_workout` tool and the LangGraph `start_training_session` tool
 * (claude-runtime-r1 T11c). `createWorkoutSession` is the one place a session row is created from a session plan;
 * `startWorkoutOp` adds the chat rules on top: one active workout per user, and a workout prepared in the web app
 * (`planning`) is begun instead of creating a second one (D26).
 */
import { z } from 'zod';

import { type ToolOutcome, userError } from '@domain/conversation/tool-outcome';
import { ActiveSessionExistsError } from '@domain/training/errors';
import type { ITrainingService, IWorkoutPlanRepository } from '@domain/training/ports';
import { buildSessionRecommendationSchema } from '@domain/training/session-planning.types';
import type { RecommendedExercise, SessionStatus, WorkoutSession } from '@domain/training/types';

import { checkPlanExercises, type PlanExerciseCheck, type PlanExerciseDeps } from '@infra/agent/ops/plan-exercises.op';

/** The session plan as the planner writes it (no targetWeight) plus the optional place. */
export const SessionPlanSchema = buildSessionRecommendationSchema({ dropTargetWeight: true });
export const StartTrainingSessionSchema = SessionPlanSchema.extend({ place: z.string().min(1).optional() });
export type SessionPlanInput = z.infer<typeof SessionPlanSchema>;

export interface CreateWorkoutDeps {
  trainingService: ITrainingService;
  workoutPlanRepository: IWorkoutPlanRepository;
}

export interface StartWorkoutOpDeps extends CreateWorkoutDeps, PlanExerciseDeps {}

/** Creates the session with the user's active plan id, the (catalog-named) exercises and the place if given. */
export async function createWorkoutSession(
  deps: CreateWorkoutDeps,
  userId: string,
  input: SessionPlanInput & { place?: string },
  exercises: SessionPlanInput['exercises'],
  status: Extract<SessionStatus, 'planning' | 'in_progress'>,
): Promise<WorkoutSession> {
  const activePlan = await deps.workoutPlanRepository.findActiveByUserId(userId);
  return deps.trainingService.startSession(userId, {
    planId: activePlan?.id,
    sessionKey: input.sessionKey,
    status,
    // set-kind plan Task 2 (D6): present only when the user named the place.
    ...(input.place ? { place: input.place } : {}),
    sessionPlanJson: {
      sessionKey: input.sessionKey,
      sessionName: input.sessionName,
      reasoning: input.reasoning,
      // The conditional schema's inferred type carries the dropped-variant union — the stored shape is the
      // domain one either way (targetWeight simply absent when dropped).
      exercises: exercises as RecommendedExercise[],
      estimatedDuration: input.estimatedDuration,
      timeLimit: input.timeLimit,
      warnings: input.warnings,
      modifications: input.modifications,
    },
  });
}

/** Every field is optional: a workout prepared in the app needs none of them. */
export type StartWorkoutInput = Partial<SessionPlanInput> & { place?: string };

export type StartWorkoutResult =
  | { status: 'started'; sessionId: string; source: 'created' | 'prepared'; advisory: string | null }
  | { status: 'rejected'; outcome: ToolOutcome }
  | Exclude<PlanExerciseCheck<SessionPlanInput['exercises'][number]>, { status: 'ok' }>;

const PLAN_FIELDS = ['sessionKey', 'sessionName', 'reasoning', 'exercises', 'estimatedDuration'] as const;

export async function startWorkoutOp(
  deps: StartWorkoutOpDeps,
  ctx: { userId: string; now: Date },
  input: StartWorkoutInput,
): Promise<StartWorkoutResult> {
  const { trainingService } = deps;
  const current = await trainingService.getActiveSession(ctx.userId);

  if (current?.status === 'in_progress') {
    return { status: 'rejected', outcome: userError(new ActiveSessionExistsError().message) };
  }

  if (current?.status === 'planning') {
    if (input.exercises !== undefined) {
      return {
        status: 'rejected',
        outcome: userError(
          `A workout prepared in the app exists (id: ${current.id}); it is started without exercises. Nothing was changed.`,
        ),
      };
    }
    await trainingService.beginSession(current.id);
    if (input.place) {
      await trainingService.setSessionPlace(current.id, input.place);
    }
    return { status: 'started', sessionId: current.id, source: 'prepared', advisory: null };
  }

  const missing = PLAN_FIELDS.filter(k => input[k] === undefined);
  if (missing.length > 0) {
    return {
      status: 'rejected',
      outcome: userError(`No workout is prepared in the app; a new workout needs: ${missing.join(', ')}.`),
    };
  }
  const plan = input as SessionPlanInput & { place?: string };

  const check = await checkPlanExercises(deps, ctx, plan.exercises);
  if (check.status !== 'ok') {
    return check;
  }
  const session = await createWorkoutSession(deps, ctx.userId, plan, check.corrected, 'in_progress');
  return {
    status: 'started',
    sessionId: session.id,
    source: 'created',
    advisory: check.advisory,
  };
}
