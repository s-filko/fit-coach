/**
 * The in-process MCP server of one coach turn (claude-runtime-r1 T11e, AC-CR1-11e, D18): the toolset is fixed by the
 * mode, every tool is loaded up front, and `allowedTools` is built from the same list the server holds (the runtime
 * throws when the init tool list differs from it). User and workout ids are closed over or, in coach mode, named by
 * the model and checked against the user in the set tools; no schema carries a user or session id.
 */
import { createSdkMcpServer, type McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';

import type { CoachMode } from '@domain/conversation/mode';

import { MCP_SERVER_NAME, MCP_TOOL_PREFIX } from '@infra/agent/agent-sdk.runtime';
import { buildFactTools } from '@infra/agent/tools/fact-tools';
import { buildPlaceTools } from '@infra/agent/tools/place-tools';
import { buildPlanTools, type PlanToolDeps } from '@infra/agent/tools/plan-tools';
import { buildProfileTools, type ProfileToolDeps } from '@infra/agent/tools/profile-tools';
import { buildSearchTools } from '@infra/agent/tools/search-tools';
import { buildSetTools, type WorkoutScope } from '@infra/agent/tools/set-tools';
import { buildStartWorkoutTools } from '@infra/agent/tools/start-workout-tools';
import { buildWorkoutTools, type WorkoutToolDeps } from '@infra/agent/workout-tools';

export type CoachMcpDeps = WorkoutToolDeps & ProfileToolDeps & PlanToolDeps;

export interface CoachMcpServer {
  server: McpSdkServerConfigWithInstance;
  allowedTools: string[];
}

export function buildCoachMcpServer(mode: CoachMode, scope: WorkoutScope, deps: CoachMcpDeps): CoachMcpServer {
  const { userId } = scope;
  const profile = buildProfileTools({ userId, deps });
  const saveProfile = profile.filter(t => t.name === 'save_profile');

  const tools = (() => {
    switch (mode) {
      case 'onboarding':
        return [...profile, ...buildFactTools({ userId, deps })];
      case 'coach':
        return [
          ...saveProfile,
          ...buildFactTools({ userId, deps }),
          ...buildSearchTools({ deps }),
          ...buildPlanTools({ userId, deps }),
          ...buildStartWorkoutTools({ userId, deps }),
          ...buildSetTools({ scope, deps }),
        ];
      case 'workout': {
        if (scope.kind !== 'active') {
          throw new Error('Workout mode needs a scope with an active workout');
        }
        return [
          ...buildWorkoutTools({ userId, sessionId: scope.workoutId, deps }),
          ...buildPlaceTools({ userId, sessionId: scope.workoutId, deps }),
          ...saveProfile,
        ];
      }
    }
  })();

  return {
    server: createSdkMcpServer({ name: MCP_SERVER_NAME, tools }),
    allowedTools: tools.map(t => `${MCP_TOOL_PREFIX}${t.name}`),
  };
}
