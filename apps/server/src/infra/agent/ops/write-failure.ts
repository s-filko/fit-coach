/**
 * The failure of a set write (`log_sets` item, `edit_set`, `delete_set`) as a tool outcome: a database failure is
 * logged and reported as a plain fact (the write did not happen, no retry instruction); anything else is the model's
 * error and its message goes back to it.
 */
import { llmError, systemError, type ToolOutcome } from '@domain/conversation/tool-outcome';

import type { Logger } from '@shared/logger';
import { isDatabaseFailure } from '@shared/pg-error-cause';

export function setWriteFailure(
  log: Logger,
  err: unknown,
  ctx: { tool: string; sessionId: string; databaseFailureText: string },
): ToolOutcome {
  if (isDatabaseFailure(err)) {
    log.error({ err, sessionId: ctx.sessionId }, `${ctx.tool} failed: repository/DB error`);
    return systemError(ctx.databaseFailureText);
  }
  log.error({ err, sessionId: ctx.sessionId }, `${ctx.tool} failed`);
  return llmError(err instanceof Error ? err.message : String(err));
}
