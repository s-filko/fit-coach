/**
 * Context loaders of the agent runtime (claude-runtime-r1 T6b): what each mode's opening `<context>` is rendered from.
 * `loadWorkoutContext` is the body of the graph's training loader, extracted; the graph's spec calls it until T13.
 * Onboarding has no loader: its context is the user alone.
 */
import type { EpisodeNote, IEpisodeNoteSource } from '@domain/conversation/episode-note';
import { isValidExerciseId } from '@domain/training/plan-exercise-id';
import type { IExerciseRepository, IWorkoutPlanRepository, IWorkoutSessionRepository } from '@domain/training/ports';
import type { Exercise, WorkoutPlan, WorkoutSessionWithDetails } from '@domain/training/types';
import type { IUserFactsService, UserFact } from '@domain/user/ports';
import { ASK_ONCE_WINDOW_MS, dueForReview, expiryAction } from '@domain/user/services/fact-lifecycle';

import {
  collectLoadsUsed,
  computeWarmupHabit,
  type ExerciseHistory,
  type TrainingFactsData,
} from '@infra/ai/prompts/blocks';

/** How many earlier performances of an exercise the History block shows. */
const PERFORMANCES_PER_EXERCISE = 3;
/** How many earlier performances are scanned for the distinct loads used (the "Loads used" line). */
const PERFORMANCES_FOR_LOADS = 60;
/** The last workouts scanned for the warm-up habit (the habit looks at the last ten with two exercises). */
const WORKOUTS_FOR_HABIT = 14;
/** The coach context shows this many of the last real workouts and episode notes. */
const RECENT_WORKOUTS = 5;
const RECENT_NOTES = 3;

export interface WorkoutContextDeps {
  exerciseRepository: IExerciseRepository;
  workoutSessionRepo: IWorkoutSessionRepository;
  userFacts: IUserFactsService;
}

export interface WorkoutContextInput {
  userId: string;
  /** The active workout, already loaded with its exercises and sets. */
  session: WorkoutSessionWithDetails;
  now: Date;
  /** The coach has already replied in this workout (the check-in line is a first-turn state, D12). */
  coachReplied: boolean;
}

/**
 * Today's session, per-exercise history (one entry per plan exercise, also the not-started ones: the Today block takes
 * their names from it), the previous real workout, the warm-up habit and the client's facts.
 */
export async function loadWorkoutContext(
  deps: WorkoutContextDeps,
  input: WorkoutContextInput,
): Promise<TrainingFactsData> {
  const { session, userId, now } = input;
  const plan = session.sessionPlanJson;

  // Today's exercises: plan order first, then off-plan exercises the user actually started — an exercise that
  // is only planned still gets its history. A bad legacy plan row is filtered out here, before it reaches a DB
  // query.
  const validPlanExercises = (plan?.exercises ?? []).filter(p => isValidExerciseId(p.exerciseId));
  const planExerciseIds = validPlanExercises.map(p => p.exerciseId);
  const offPlanStartedIds = session.exercises
    .filter(ex => !planExerciseIds.includes(ex.exerciseId))
    .map(ex => ex.exerciseId);
  const todayExerciseIds = [...new Set([...planExerciseIds, ...offPlanStartedIds])];

  const nameById = new Map<string, string>();
  // plan-and-tool-fixes T7 (AC-PTF-7): each today-exercise's weight contract, for the plan
  // line's mode note — the catalog row of a started exercise, a lookup for a planned one.
  const weightModeById = new Map<string, Exercise['weightMode']>();
  for (const p of validPlanExercises) {
    nameById.set(p.exerciseId, p.exerciseName ?? 'Exercise');
  }
  // The catalog name is the truth for an id (D19): a plan's exerciseName can disagree with its exerciseId
  // (live 2026-09-25: "Treadmill" carrying Rowing Machine's id).
  const startedById = new Map(session.exercises.map(ex => [ex.exerciseId, ex]));
  for (const ex of session.exercises) {
    nameById.set(ex.exerciseId, ex.exercise.name);
    weightModeById.set(ex.exerciseId, ex.exercise.weightMode);
  }
  const notStartedPlanIds = planExerciseIds.filter(id => !startedById.has(id));
  if (notStartedPlanIds.length > 0) {
    for (const ex of await deps.exerciseRepository.findByIdsWithMuscles(notStartedPlanIds)) {
      if (ex.name) {
        nameById.set(ex.id, ex.name);
      }
      weightModeById.set(ex.id, ex.weightMode);
    }
  }
  const plannedTextById = new Map(validPlanExercises.map(p => [p.exerciseId, `${p.targetSets}×${p.targetReps}`]));

  const [performancesById, skips, recent, allFacts] = await Promise.all([
    Promise.all(
      todayExerciseIds.map(id =>
        deps.workoutSessionRepo.findRecentPerformancesForExercise(userId, id, session.id, PERFORMANCES_FOR_LOADS),
      ),
    ),
    todayExerciseIds.length > 0
      ? deps.workoutSessionRepo.findLastSkipsByExercise(userId, todayExerciseIds, session.id)
      : Promise.resolve([]),
    deps.workoutSessionRepo.findRecentByUserIdWithDetails(userId, WORKOUTS_FOR_HABIT, { realWorkoutsOnly: true }),
    deps.userFacts.getForPrompt(userId, now),
  ]);
  const skipById = new Map(skips.map(sk => [sk.exerciseId, sk.skippedAt]));

  const history: ExerciseHistory[] = todayExerciseIds.map((exerciseId, i) => ({
    exerciseId,
    exerciseName: nameById.get(exerciseId) ?? 'Exercise',
    plannedText: plannedTextById.get(exerciseId) ?? null,
    weightMode: weightModeById.get(exerciseId) ?? null,
    performances: (performancesById[i] ?? []).slice(0, PERFORMANCES_PER_EXERCISE),
    loadsUsed: collectLoadsUsed(performancesById[i] ?? []),
    lastSkippedAt: skipById.get(exerciseId) ?? null,
  }));

  const previous = recent.find(s => s.id !== session.id && s.completedAt != null);
  const lastWorkout = previous?.completedAt
    ? { completedAt: previous.completedAt, exerciseNames: previous.exercises.map(ex => ex.exercise.name) }
    : null;

  const warmupHabit = computeWarmupHabit(recent.filter(s => s.id !== session.id));

  // D13: a fact created after the workout started is today's report, not the standing profile (which stays
  // byte-stable for the prompt cache); `Today` renders it. Facts, their service and the categories are untouched.
  const startedAt = session.startedAt ?? session.createdAt;
  const isToday = (f: UserFact): boolean => f.createdAt > startedAt;

  return {
    session,
    history,
    lastWorkout,
    warmupHabit,
    profileFacts: allFacts.filter(f => !isToday(f)),
    reportedToday: allFacts.filter(isToday),
    coachReplied: input.coachReplied,
  };
}

export interface CoachContextData {
  facts: UserFact[];
  activePlan: WorkoutPlan | null;
  /** The last real workouts (skipped, empty and unfinished ones excluded, BUG-031), newest first. */
  recentWorkouts: WorkoutSessionWithDetails[];
  /** The last episode notes, oldest first. */
  notes: EpisodeNote[];
}

export interface CoachContextDeps {
  userFacts: IUserFactsService;
  workoutPlanRepo: IWorkoutPlanRepository;
  workoutSessionRepo: IWorkoutSessionRepository;
  episodeNotes: IEpisodeNoteSource;
}

export async function loadCoachContext(
  deps: CoachContextDeps,
  input: { userId: string; now: Date },
): Promise<CoachContextData> {
  const { userId, now } = input;
  const [facts, activePlan, recentWorkouts, notes] = await Promise.all([
    deps.userFacts.getForPrompt(userId, now),
    deps.workoutPlanRepo.findActiveByUserId(userId),
    deps.workoutSessionRepo.findRecentByUserIdWithDetails(userId, RECENT_WORKOUTS, { realWorkoutsOnly: true }),
    deps.episodeNotes.findRecentNotes(userId, RECENT_NOTES),
  ]);
  return { facts, activePlan, recentWorkouts, notes };
}

/**
 * Fact expiry, performed (D14) at the start of a coach or workout turn: expired facts that are not worth a question
 * (`forget`, or `ask_once` past the ask window) are archived; what is left to raise with the user is returned. The
 * caller marks the result asked (`markReviewAsked`) when the turn completes.
 */
export async function loadDueForReview(
  deps: { userFacts: IUserFactsService },
  input: { userId: string; now: Date },
): Promise<UserFact[]> {
  const { userId, now } = input;
  const expired = await deps.userFacts.getExpiredActive(userId, now);
  for (const fact of expired) {
    if (expiryAction(fact, now, ASK_ONCE_WINDOW_MS) === 'forget') {
      await deps.userFacts.archiveExpired(userId, fact.id, now);
    }
  }
  const active = await deps.userFacts.getForPrompt(userId, now);
  return dueForReview([...active, ...expired], now);
}
