/**
 * `set_place` MCP tool for the Claude Agent SDK runtime (claude-runtime-r1 T11e, D18, FI-FIN-05). Stores the place on
 * the active workout, in the user's words; user and workout ids are closed over. Logic lives in `../ops/set-place.op`.
 */
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import type { ITrainingService } from '@domain/training/ports';

import { setPlaceOp } from '@infra/agent/ops/set-place.op';
import { guarded, outcomeReply } from '@infra/agent/tools/tool-support';

import { createLogger } from '@shared/logger';

const log = createLogger('place-tools');

export interface PlaceToolDeps {
  trainingService: ITrainingService;
}

export interface PlaceToolsParams {
  userId: string;
  sessionId: string;
  deps: PlaceToolDeps;
}

export function buildPlaceTools({ userId, sessionId, deps }: PlaceToolsParams) {
  const setPlace = tool(
    'set_place',
    "Record where this workout happens. Call only when the user names or corrects the place; free text in the user's own words.",
    { place: z.string().min(1).describe("Where the workout happens, in the user's own words.") },
    args =>
      guarded(log, { userId, sessionId }, 'set_place', async () =>
        outcomeReply(await setPlaceOp(deps, { userId, sessionId }, args)),
      ),
  );

  return [setPlace];
}
