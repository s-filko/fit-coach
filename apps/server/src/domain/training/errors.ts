/**
 * Typed training errors. Pure domain: no imports.
 */

/** Codes of the training refusals the app routes answer with (API_SPEC § 4.4). */
export type TrainingErrorCode = 'ACTIVE_SESSION_EXISTS' | 'SESSION_NOT_PLANNING';

/**
 * INV-TRAINING-002: the user already has an `in_progress` session, so another one cannot be started
 * or begun. One class and one message for every path that refuses it — the service's ordinary check
 * and the repository's translation of the database's partial unique index (the race loser) — so the
 * two orderings are indistinguishable from outside.
 */
export class ActiveSessionExistsError extends Error {
  readonly code: TrainingErrorCode = 'ACTIVE_SESSION_EXISTS';

  constructor() {
    super('You already have an active session. Please complete or skip it first.');
    this.name = 'ActiveSessionExistsError';
  }
}

/** A session is begun only from `planning` (API_SPEC § 4.4): it was already begun or is finished. */
export class SessionNotPlanningError extends Error {
  readonly code: TrainingErrorCode = 'SESSION_NOT_PLANNING';

  constructor(status: string) {
    super(`Cannot begin session in '${status}' status`);
    this.name = 'SessionNotPlanningError';
  }
}

/**
 * `TrainingService.resolveExerciseIdByName` found nothing for the given name — neither an exact
 * (ilike) match nor a semantic one. A distinct class (close-out review item 4, training-history-
 * lookup plan) so callers can tell a genuine miss apart from a systemic failure (DB/embedding
 * error) without parsing the message: `log_sets`' callers relay the message as-is either way, but
 * `get_exercise_history` needs the difference to choose `llm_error` (miss, model can recover via
 * search_exercises) vs `system_error` (nothing the model can do).
 */
export class ExerciseNotFoundError extends Error {
  constructor(exerciseName: string) {
    super(`Exercise "${exerciseName}" not found in DB. Cannot log set for unknown exercise.`);
    this.name = 'ExerciseNotFoundError';
  }
}

/**
 * plan-and-tool-fixes review pass 5 (AC-PTF-7): reps were logged without a weight on an exercise
 * whose catalog `weight_mode` is `required`. Raised by `TrainingService.logSetWithContext` on the
 * catalog row it already resolves; the message is the fact the model reads.
 */
export class WeightRequiredError extends Error {
  constructor(exerciseName: string) {
    super(`${exerciseName}: weight is required`);
    this.name = 'WeightRequiredError';
  }
}

/**
 * claude-runtime-r1 T3: a set addressed by exercise id + set number does not exist in the session. The message is the
 * fact the caller reads.
 */
export class SetNotFoundError extends Error {
  constructor(sessionId: string, exerciseId: string, setNumber: number) {
    super(`Set ${setNumber} not found for exercise ${exerciseId} in session ${sessionId}`);
    this.name = 'SetNotFoundError';
  }
}
