/**
 * Complete the session — shared by the LangGraph `finish_training` tool and the agent `finish_workout` tool
 * (claude-runtime-r1 T5). A stale session is completed at its last activity (BUG-043).
 */
import { llmError, ok, type ToolOutcome } from '@domain/conversation/tool-outcome';
import type { ITrainingService } from '@domain/training/ports';
import { isStale, lastActivityOf } from '@domain/training/session-timing';

import { createLogger } from '@shared/logger';

const log = createLogger('training-tools');

export async function finishWorkoutOp(
  deps: { trainingService: ITrainingService },
  ctx: { userId: string; sessionId: string },
  input: { feedback?: string },
): Promise<ToolOutcome> {
  const { trainingService } = deps;
  const { userId, sessionId } = ctx;
  try {
    const currentSession = await trainingService.getSessionDetails(sessionId);
    const stale = currentSession ? isStale(currentSession, new Date()) : false;
    // BUG-043: completeSession clamps completedAt to startedAt.
    const completedAt = stale && currentSession ? lastActivityOf(currentSession) : undefined;
    const session = await trainingService.completeSession(sessionId, undefined, completedAt);
    const duration = session.durationMinutes ?? 0;

    log.info(
      {
        audit: 'finish_training',
        userId,
        sessionId,
        durationMinutes: duration,
        isStale: stale,
        completedAt: completedAt ?? null,
        feedback: input.feedback ?? null,
      },
      'AUDIT: training session finished',
    );

    const feedbackNote = input.feedback ? ` Feedback: "${input.feedback}".` : '';
    return ok(`Session completed in ${duration} min.${feedbackNote}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    log.error({ err, sessionId }, 'finish_training failed');
    return llmError(message);
  }
}
