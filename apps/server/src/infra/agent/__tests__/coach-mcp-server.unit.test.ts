/**
 * claude-runtime-r1 T11e (AC-CR1-11e): `buildCoachMcpServer(mode, scope, deps)` → `{server, allowedTools}`.
 * One in-process MCP server named `coach` per turn, its tools fixed by the mode (no deferral); `allowedTools` is
 * exactly `mcp__coach__<name>` for every tool the server holds — the runtime (T1) throws when the init tool list
 * differs from `allowedTools`, so the two must be built from one list. Tools are only built here, never called:
 * the deps are inert placeholders. FI: CHAT-10, FIN-05.
 */
import { z } from 'zod';

import { buildCoachMcpServer } from '@infra/agent/coach-mcp-server';

type Mode = Parameters<typeof buildCoachMcpServer>[0];
type Scope = Parameters<typeof buildCoachMcpServer>[1];
type Deps = Parameters<typeof buildCoachMcpServer>[2];

interface BuiltTool {
  name: string;
  inputSchema: z.ZodRawShape;
}

// Placeholders: building a tool must not touch its dependencies.
const deps = {
  trainingService: {},
  exerciseRepository: {},
  workoutSessionRepo: {},
  embeddingService: {},
  userFactsService: {},
  userService: {},
  workoutPlanRepository: {},
  now: () => new Date('2026-12-06T10:00:00.000Z'),
  timezone: 'UTC',
} as unknown as Deps;

const USER_ID = '11111111-1111-4111-8111-111111111111';
const WORKOUT_ID = '22222222-2222-4222-8222-222222222222';
const coachScope = { kind: 'byId', userId: USER_ID } as Scope;
const workoutScope = { kind: 'active', userId: USER_ID, workoutId: WORKOUT_ID } as Scope;

const EXPECTED: Record<Mode, string[]> = {
  onboarding: ['save_profile', 'complete_registration', 'manage_fact', 'list_facts'],
  coach: [
    'save_profile',
    'manage_fact',
    'list_facts',
    'search_exercises',
    'save_plan',
    'get_plan',
    'start_workout',
    'log_sets',
    'edit_set',
    'delete_set',
    'get_history',
  ],
  workout: [
    'log_sets',
    'edit_set',
    'delete_set',
    'get_today',
    'get_history',
    'search_exercises',
    'finish_workout',
    'manage_fact',
    'list_facts',
    'set_place',
    'save_profile',
  ],
};

const SCOPE_OF: Record<Mode, Scope> = { onboarding: coachScope, coach: coachScope, workout: workoutScope };

/** The tools the in-process server actually holds (the jest SDK stub keeps them on `instance.tools`). */
function serverTools(server: unknown): BuiltTool[] {
  return (server as { instance: { tools: BuiltTool[] } }).instance.tools;
}

const schemaText = (t: BuiltTool): string => JSON.stringify(z.toJSONSchema(z.object(t.inputSchema)));

describe('buildCoachMcpServer (AC-CR1-11e)', () => {
  describe.each(Object.keys(EXPECTED) as Mode[])('%s mode', mode => {
    const { server, allowedTools } = buildCoachMcpServer(mode, SCOPE_OF[mode], deps);

    it('is the in-process server named coach', () => {
      expect(server).toMatchObject({ type: 'sdk', name: 'coach' });
    });

    it('holds exactly the toolset of the mode', () => {
      expect(
        serverTools(server)
          .map(t => t.name)
          .sort(),
      ).toEqual([...EXPECTED[mode]].sort());
    });

    it('allows exactly mcp__coach__<name> for every tool the server holds, each once', () => {
      expect(new Set(allowedTools).size).toBe(allowedTools.length);
      expect([...allowedTools].sort()).toEqual(
        serverTools(server)
          .map(t => `mcp__coach__${t.name}`)
          .sort(),
      );
    });

    it('no tool schema takes a user or session id', () => {
      for (const t of serverTools(server)) {
        expect(schemaText(t)).not.toMatch(/"(userId|user_id|sessionId|session_id)"/);
      }
    });
  });

  it('coach mode: the set writes take a workoutId; workout mode: no tool takes one', () => {
    const coach = serverTools(buildCoachMcpServer('coach', coachScope, deps).server);
    for (const name of ['log_sets', 'edit_set', 'delete_set']) {
      expect(schemaText(coach.find(t => t.name === name)!)).toContain('"workoutId"');
    }
    const workout = serverTools(buildCoachMcpServer('workout', workoutScope, deps).server);
    for (const t of workout) {
      expect(schemaText(t)).not.toContain('"workoutId"');
    }
  });

  it('set_place takes the place in the user’s words and nothing else', () => {
    const workout = serverTools(buildCoachMcpServer('workout', workoutScope, deps).server);
    const setPlace = workout.find(t => t.name === 'set_place')!;
    expect(Object.keys(setPlace.inputSchema)).toEqual(['place']);
  });

  it('workout mode without an active workout in the scope is refused loudly', () => {
    expect(() => buildCoachMcpServer('workout', coachScope, deps)).toThrow();
  });
});
