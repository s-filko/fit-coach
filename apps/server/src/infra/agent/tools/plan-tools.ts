/**
 * Plan MCP tools for the Claude Agent SDK runtime (claude-runtime-r1 T11b, AC-CR1-11b). The user id and the run
 * clock are closed over. Business logic lives in `../ops/save-plan.op`.
 */
import { tool } from '@anthropic-ai/claude-agent-sdk';

import type { IEmbeddingService, IExerciseRepository, IWorkoutPlanRepository } from '@domain/training/ports';
import type { IUserFactsService } from '@domain/user/ports';

import { unknownIdsOutcome } from '@infra/agent/ops/plan-exercises.op';
import { savePlanOp, SavePlanSchema } from '@infra/agent/ops/save-plan.op';
import { guarded, outcomeReply, reply } from '@infra/agent/tools/tool-support';
import { buildActivePlanSection } from '@infra/ai/prompts/blocks/session-planning-active-plan.v1';

import { createLogger } from '@shared/logger';

const log = createLogger('plan-tools');

export interface PlanToolDeps {
  workoutPlanRepository: IWorkoutPlanRepository;
  exerciseRepository: IExerciseRepository;
  embeddingService: IEmbeddingService;
  userFactsService: IUserFactsService;
  /** The run clock: constraint lifetimes are computed from it. */
  now: () => Date;
}

export interface PlanToolsParams {
  userId: string;
  deps: PlanToolDeps;
}

export function buildPlanTools({ userId, deps }: PlanToolsParams) {
  const savePlan = tool(
    'save_plan',
    "Save the user's workout plan as their active plan; the previous active plan is archived. Exercise ids must be catalog ids.",
    SavePlanSchema.shape,
    args =>
      guarded(log, { userId }, 'save_plan', async () => {
        const result = await savePlanOp(deps, { userId, now: deps.now() }, args);
        switch (result.status) {
          case 'saved':
            return reply(
              result.advisory === null ? `Plan saved: ${args.name}.` : `Plan saved: ${args.name}.\n${result.advisory}`,
            );
          case 'rejected':
            return outcomeReply(result.outcome);
          case 'unknown_ids':
            return outcomeReply(await unknownIdsOutcome(deps, result.unknown));
        }
      }),
  );

  const getPlan = tool('get_plan', "Return the user's active workout plan.", {}, () =>
    guarded(log, { userId }, 'get_plan', async () => {
      const plan = await deps.workoutPlanRepository.findActiveByUserId(userId);
      if (!plan) {
        return reply('The user has no active plan.');
      }
      return reply(buildActivePlanSection(plan.name, plan.planJson, { omitTargetWeights: true }));
    }),
  );

  return [savePlan, getPlan];
}
