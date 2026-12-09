import type { WorkoutPlan, WorkoutSessionWithDetails } from '@domain/training/types';

/**
 * Context data for session planning phase
 * Provides LLM with user's training history and active plan
 */
export interface SessionPlanningContextData {
  activePlan: WorkoutPlan | null;
  recentSessions: WorkoutSessionWithDetails[];
  daysSinceLastWorkout: number | null;
}
