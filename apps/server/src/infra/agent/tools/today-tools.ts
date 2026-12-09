/**
 * `get_today` MCP tool for the Claude Agent SDK runtime (claude-runtime-r1 T5, AC-CR1-5): the active workout as the
 * `# Today` snapshot (T4). The workout id is closed over; no schema carries it.
 */
import { tool } from '@anthropic-ai/claude-agent-sdk';

import type { ITrainingService } from '@domain/training/ports';

import { guarded, reply, todaySnapshot } from '@infra/agent/tools/tool-support';

import { createLogger } from '@shared/logger';

const log = createLogger('today-tools');

export interface TodayToolDeps {
  trainingService: ITrainingService;
}

export interface TodayToolsParams {
  sessionId: string;
  deps: TodayToolDeps;
}

export function buildTodayTools({ sessionId, deps }: TodayToolsParams) {
  const getToday = tool('get_today', "Return today's workout: exercises with their logged sets.", {}, () =>
    guarded(log, { sessionId }, 'get_today', async () => reply(await todaySnapshot(deps.trainingService, sessionId))),
  );

  return [getToday];
}
