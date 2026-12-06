/**
 * log a set — the implementation behind the agent `log_sets` tool
 * (claude-runtime-r1 T5). Same validation, same retro timing, same weight-mode rules (those live in TrainingService).
 */
import { llmError, ok, type ToolOutcome } from '@domain/conversation/tool-outcome';
import type { ITrainingService } from '@domain/training/ports';
import { isRetroLog, lastActivityOf, RETRO_SET_OFFSET_MS } from '@domain/training/session-timing';
import { SetDataSchema } from '@domain/training/set-data.types';

import { formatExerciseSummary } from '@infra/agent/ops/format-exercise-summary';
import { flatSetData, type FlatSetFields } from '@infra/agent/ops/set-input';
import { setWriteFailure } from '@infra/agent/ops/write-failure';
import { formatSet } from '@infra/ai/prompts/blocks/set-format';

import { createLogger } from '@shared/logger';
import { roundRpeToHalf } from '@shared/rpe';

const log = createLogger('training-tools');

export interface LogSetInput extends FlatSetFields {
  exerciseId?: string;
  exerciseName?: string;
  rpe?: number;
  feedback?: string;
  setKind?: 'warmup' | 'working';
  weightBasis?: 'total';
}

export interface LogSetOpDeps {
  trainingService: ITrainingService;
}

export async function logSetOp(
  deps: LogSetOpDeps,
  ctx: { userId: string; sessionId: string; now: Date },
  input: LogSetInput,
): Promise<ToolOutcome> {
  const { trainingService } = deps;
  const { userId, sessionId } = ctx;
  const rpe = input.rpe != null ? roundRpeToHalf(input.rpe) : undefined;

  try {
    const baseSetData = flatSetData(input);

    const session = await trainingService.getSessionDetails(sessionId);

    const parsed = SetDataSchema.safeParse(baseSetData);
    if (!parsed.success) {
      return llmError(`Invalid set data: ${parsed.error.message}`);
    }
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }
    const lastActivityDate = lastActivityOf(session);
    // A finished workout is edited in place (AC-SSA-5): every set added to it is retro-dated (BR-TRAINING-049) and
    // the workout stays finished. Otherwise BUG-043: retro only for a session that already holds sets; a late
    // start is live.
    const finishedSession = session.status === 'completed';
    const isRetro = finishedSession || isRetroLog(session, ctx.now);

    let retroCreatedAt: Date | undefined;
    if (isRetro) {
      retroCreatedAt = new Date(lastActivityDate.getTime() + RETRO_SET_OFFSET_MS);
    }

    const { set, setNumber, autoCompleted } = await trainingService.logSetWithContext(sessionId, {
      exerciseId: input.exerciseId,
      exerciseName: input.exerciseName,
      setData: parsed.data,
      rpe,
      feedback: input.feedback,
      createdAt: retroCreatedAt,
      skipActivityUpdate: isRetro,
      finishedSession,
      setKind: input.setKind,
      weightBasis: input.weightBasis,
      // AC-PTF-7: the service judges reps-without-weight by the exercise's weight_mode.
      weightOmitted: input.reps != null && input.weight == null,
    });

    // Named for every later reader of this confirmation (the model on later turns, the close
    // jobs reading the transcript, a human reading print-transcript) — a UUID names nothing.
    // The set is already saved at this point: a failure resolving the name degrades the
    // confirmation text, it must never turn a successful write into a reported error.
    let exerciseName = input.exerciseName ?? '';
    let resolvedExerciseId = input.exerciseId;
    try {
      const finalSession = await trainingService.getSessionDetails(sessionId);
      const row = finalSession?.exercises.find(se => se.id === set.sessionExerciseId);
      exerciseName = row?.exercise.name ?? exerciseName;
      resolvedExerciseId = row?.exerciseId ?? resolvedExerciseId;
    } catch (nameErr) {
      log.warn({ err: nameErr, sessionId }, 'log_sets: could not resolve exercise name for confirmation');
    }

    // The confirmation's set text is the one every set listing prints (formatSet), warm-up mark in its long form.
    const retroNote = isRetro ? ' (retro-logged)' : '';
    const namePart = exerciseName ? ` — ${exerciseName}` : '';
    const setConfirmation = `Set ${setNumber} logged${namePart}: ${formatSet(set, 'long')}${retroNote}.`;

    log.info(
      {
        audit: 'log_sets',
        userId,
        sessionId,
        setId: set.id,
        exerciseId: resolvedExerciseId,
        setNumber,
        setData: set.setData,
        rpe: set.rpe,
        isRetro,
        retroCreatedAt: retroCreatedAt ?? null,
        autoCompleted: autoCompleted ?? null,
      },
      'AUDIT: set logged',
    );

    if (autoCompleted) {
      const prevSummary = formatExerciseSummary(autoCompleted);
      return ok(`${setConfirmation}\n\n${prevSummary}`);
    }

    return ok(setConfirmation);
  } catch (err) {
    return setWriteFailure(log, err, {
      tool: 'log_sets',
      sessionId,
      databaseFailureText: 'Could not save the set — a database error occurred.',
    });
  }
}
