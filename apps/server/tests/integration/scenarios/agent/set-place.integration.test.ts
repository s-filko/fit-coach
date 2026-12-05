/**
 * claude-runtime-r1 T11e (AC-CR1-11e, D18, FI-FIN-05): `set_place` in workout mode, reached through the server
 * `buildCoachMcpServer('workout', scope, deps)` builds (the wiring the runtime gets), over the real test database.
 * The place is stored on the active workout only, in the user's words; a later call replaces it; the reply states
 * the stored place and gives the model no instructions.
 */
import { eq } from 'drizzle-orm';

import { UserService } from '@domain/user/services/user.service';

import { buildCoachMcpServer } from '@infra/agent/coach-mcp-server';
import { db } from '@infra/db/drizzle';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import { WorkoutPlanRepository } from '@infra/db/repositories/workout-plan.repository';
import { workoutSessions } from '@infra/db/schema';

import { buildRealTrainingService } from '../../../helpers/training-service';
import { createTestUserData } from '../../../shared/test-factories';

import { callTool, catalogWithWordSearch, type ToolDefinitionLike } from './tool-call';

const NOW = new Date('2026-12-06T10:00:00.000Z');

describe('set_place in workout mode (AC-CR1-11e, FIN-05)', () => {
  const { service, userRepo, exerciseRepo, sessionRepo } = buildRealTrainingService();
  const { exerciseRepository, embeddingService } = catalogWithWordSearch(exerciseRepo);
  const deps = {
    trainingService: service,
    exerciseRepository,
    workoutSessionRepo: sessionRepo,
    embeddingService,
    userFactsService: new UserFactsRepository(),
    userService: new UserService(userRepo),
    workoutPlanRepository: new WorkoutPlanRepository(),
    now: () => NOW,
    timezone: 'UTC',
  };

  const placeOf = async (workoutId: string): Promise<string | null> => {
    const [row] = await db.select().from(workoutSessions).where(eq(workoutSessions.id, workoutId));
    return row!.place;
  };

  /** A user with a completed workout at home yesterday and an active workout now; tools built for the active one. */
  const world = async (label: string) => {
    const user = await userRepo.create(createTestUserData({ username: `set_place_${label}_${Date.now()}` }));
    const [yesterday] = await db
      .insert(workoutSessions)
      .values({
        userId: user.id,
        sessionKey: 'home_day',
        status: 'completed',
        place: 'Home',
        startedAt: new Date('2026-12-05T12:00:00.000Z'),
        completedAt: new Date('2026-12-05T13:00:00.000Z'),
      })
      .returning();
    const active = await service.startSession(user.id, {});
    const { server } = buildCoachMcpServer('workout', { kind: 'active', userId: user.id, workoutId: active.id }, deps);
    const { tools } = (server as unknown as { instance: { tools: ToolDefinitionLike[] } }).instance;
    return {
      activeId: active.id,
      yesterdayId: yesterday!.id,
      setPlace: (args: Record<string, unknown>) => callTool(tools, 'set_place', args),
    };
  };

  it('stores the place on the active workout in the user’s words; the reply states it, no instructions', async () => {
    const w = await world('store');

    const result = await w.setPlace({ place: 'Iron Temple gym on Main Street' });

    expect(result.isError).toBe(false);
    expect(await placeOf(w.activeId)).toBe('Iron Temple gym on Main Street');
    expect(await placeOf(w.yesterdayId)).toBe('Home');
    expect(result.text).toContain('Iron Temple gym on Main Street');
    expect(result.text).not.toMatch(/acknowledge|user's language|briefly|you should/i);
  });

  it('a later call replaces the place', async () => {
    const w = await world('replace');
    await w.setPlace({ place: 'Home' });

    const result = await w.setPlace({ place: 'Riverside outdoor gym' });

    expect(result.isError).toBe(false);
    expect(await placeOf(w.activeId)).toBe('Riverside outdoor gym');
    expect(result.text).toContain('Riverside outdoor gym');
  });

  it('an empty place is refused by the schema and nothing is stored', async () => {
    const w = await world('empty');

    const result = await w.setPlace({ place: '' });

    expect(result.rejectedBySchema).toBe(true);
    expect(await placeOf(w.activeId)).toBeNull();
  });

  it("never reaches another user's workout: a workoutId argument is not part of the tool", async () => {
    const a = await world('owner_a');
    const b = await world('owner_b');

    const result = await a.setPlace({ place: 'Downtown gym', workoutId: b.activeId });

    expect(result.isError).toBe(false);
    expect(await placeOf(a.activeId)).toBe('Downtown gym');
    expect(await placeOf(b.activeId)).toBeNull();
  });
});
