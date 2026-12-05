/**
 * Record where a workout happens — the one implementation behind the LangGraph `set_session_place` tool and the agent
 * `set_place` tool (claude-runtime-r1 T11e, D18). Free text in the user's own words; no inference.
 */
import { llmError, ok, type ToolOutcome } from '@domain/conversation/tool-outcome';
import type { ITrainingService } from '@domain/training/ports';

import { createLogger } from '@shared/logger';

const log = createLogger('training-tools');

export interface SetPlaceOpDeps {
  trainingService: ITrainingService;
}

export async function setPlaceOp(
  deps: SetPlaceOpDeps,
  ctx: { userId: string; sessionId: string },
  input: { place: string },
): Promise<ToolOutcome> {
  const { userId, sessionId } = ctx;
  try {
    const session = await deps.trainingService.setSessionPlace(sessionId, input.place);
    log.info({ audit: 'set_session_place', userId, sessionId, place: session.place }, 'AUDIT: session place set');
    return ok(`Place recorded for this session: ${session.place}.`);
  } catch (err) {
    log.error({ err, sessionId }, 'set_session_place failed');
    return llmError(err instanceof Error ? err.message : 'Unknown error');
  }
}
