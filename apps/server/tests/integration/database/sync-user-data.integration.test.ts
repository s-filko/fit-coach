/**
 * claude-runtime-r1 T13c (AC-CR1-13c; FI-OPS): `db:sync` copies one user's data between environments, now with the
 * agent sessions and without the graph's summaries.
 *
 * Contract: the copy logic lives in a side-effect-free module `src/infra/db/scripts/sync-user-data.core.ts`
 * (`sync-user-data.ts` stays the interactive CLI around it; importing the core opens no prompt, tunnel or pool):
 *   buildSyncPlan(source, target, sourceUserId, targetUserId): Promise<SyncPlan>
 *   executeSyncPlan(target, plan, targetUserId): Promise<void>
 *   SyncPlan = {
 *     conversation:  { sourceTotal, alreadySynced, toInsert: conversation_turns rows },
 *     sessions:      { sourceTotal, alreadySynced, sessionsToInsert, sourceExercises, sourceSets, … },
 *     agentSessions: { sourceTotal, alreadySynced, skippedOpen, toInsert: agent_sessions rows },
 *   }
 * `source` / `target` are drizzle node-postgres databases over `@infra/db/schema`. Rows keep their ids; `user_id`
 * becomes the target user. Only CLOSED agent sessions are copied (`skippedOpen` counts the open one): an open
 * session's SDK session file exists only in the source environment, and the target allows one open session per
 * user. A copied agent session keeps its `workout_session_id` (the workout is copied in the same plan). Running
 * the plan again copies nothing (ids already present).
 *
 * Source = the shared test database; target = a throwaway database (name ends in `_test`) with all migrations.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { db } from '@infra/db/drizzle';
import * as schema from '@infra/db/schema';
import { buildSyncPlan, executeSyncPlan } from '@infra/db/scripts/sync-user-data.core';

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

const BENCH_ID = 'c7b0899c-a0f9-47ca-a69d-4bcd531b0c95';

function connection(database: string): Pool {
  return new Pool({
    host: process.env.DB_HOST!,
    user: process.env.DB_USER!,
    password: process.env.DB_PASSWORD!,
    port: Number(process.env.DB_PORT),
    database,
  });
}

describeIfDb('AC-CR1-13c — db:sync copies turns, workouts and closed agent sessions (T13c)', () => {
  const baseDb = process.env.DB_NAME!;
  const targetDbName = `fitcoach_sync_${randomBytes(4).toString('hex')}_test`;
  let admin: Pool;
  let targetPool: Pool;
  let target: ReturnType<typeof drizzle<typeof schema>>;
  let sourceUserId: string;
  let targetUserId: string;
  let workoutId: string;
  const closedAgentSessionId = randomUUID();
  const openAgentSessionId = randomUUID();

  beforeAll(async () => {
    if (!baseDb.endsWith('_test')) {
      throw new Error(`Refusing to run: DB_NAME "${baseDb}" does not end in _test`);
    }
    admin = connection(baseDb);
    await admin.query(`CREATE DATABASE "${targetDbName}"`);
    targetPool = connection(targetDbName);
    const dir = path.resolve(process.cwd(), 'drizzle');
    for (const file of readdirSync(dir)
      .filter(f => f.endsWith('.sql'))
      .sort()) {
      await targetPool.query(readFileSync(path.join(dir, file), 'utf8'));
    }
    target = drizzle(targetPool, { schema });

    // The catalog row the copied workout points at exists in every environment.
    const [bench] = await db.select().from(schema.exercises).where(eq(schema.exercises.id, BENCH_ID));
    await target.insert(schema.exercises).values(bench!);

    const [src] = await db.insert(schema.users).values({ firstName: 'Source' }).returning();
    sourceUserId = src!.id;
    const [tgt] = await target.insert(schema.users).values({ firstName: 'Target' }).returning();
    targetUserId = tgt!.id;

    const t0 = new Date('2026-11-01T10:00:00Z');
    const [workout] = await db
      .insert(schema.workoutSessions)
      .values({ userId: sourceUserId, status: 'completed', startedAt: t0, completedAt: new Date(t0.getTime() + 3.6e6) })
      .returning();
    workoutId = workout!.id;
    const [se] = await db
      .insert(schema.sessionExercises)
      .values({ sessionId: workoutId, exerciseId: BENCH_ID, orderIndex: 0, status: 'completed' })
      .returning();
    await db.insert(schema.sessionSets).values({
      sessionExerciseId: se!.id,
      setNumber: 1,
      setData: { type: 'strength', reps: 8, weight: 60, weightUnit: 'kg' },
    });

    await db.insert(schema.agentSessions).values([
      {
        id: closedAgentSessionId,
        userId: sourceUserId,
        mode: 'workout',
        workoutSessionId: workoutId,
        startedAt: t0,
        lastTurnAt: new Date(t0.getTime() + 3.6e6),
        closedAt: new Date(t0.getTime() + 3.7e6),
        closeReason: 'workout_changed',
        note: { done: ['bench press 1x8 at 60 kg'] },
      },
      {
        id: openAgentSessionId,
        userId: sourceUserId,
        mode: 'coach',
        startedAt: new Date(t0.getTime() + 4e6),
        lastTurnAt: new Date(t0.getTime() + 4e6),
      },
    ]);

    const runId = randomUUID();
    await db.insert(schema.conversationTurns).values([
      { userId: sourceUserId, mode: 'workout', role: 'user', kind: 'human', content: 'bench 60 for 8', runId, seq: 1 },
      { userId: sourceUserId, mode: 'workout', role: 'assistant', kind: 'ai', content: 'Logged.', runId, seq: 2 },
    ] as never);
  });

  afterAll(async () => {
    await targetPool.end();
    await admin.query(`DROP DATABASE IF EXISTS "${targetDbName}" WITH (FORCE)`);
    await admin.end();
  });

  it('plans the user’s turns, the workout with its exercise and set, and the closed agent session only', async () => {
    const plan = await buildSyncPlan(db, target, sourceUserId, targetUserId);

    expect(plan.conversation.toInsert.map(t => t.content).sort()).toEqual(['Logged.', 'bench 60 for 8']);
    expect(plan.sessions.sessionsToInsert.map(s => s.id)).toEqual([workoutId]);
    expect(plan.sessions.sourceSets).toHaveLength(1);
    expect(plan.agentSessions.sourceTotal).toBe(2);
    expect(plan.agentSessions.skippedOpen).toBe(1);
    expect(plan.agentSessions.toInsert.map(s => s.id)).toEqual([closedAgentSessionId]);
  });

  it('executing the plan writes the rows under the target user; a second plan copies nothing', async () => {
    await executeSyncPlan(target, await buildSyncPlan(db, target, sourceUserId, targetUserId), targetUserId);

    const turns = await target
      .select()
      .from(schema.conversationTurns)
      .where(eq(schema.conversationTurns.userId, targetUserId));
    expect(turns.map(t => [t.content, t.mode]).sort()).toEqual([
      ['Logged.', 'workout'],
      ['bench 60 for 8', 'workout'],
    ]);

    const agentRows = await target.select().from(schema.agentSessions);
    expect(agentRows).toHaveLength(1);
    expect(agentRows[0]).toMatchObject({
      id: closedAgentSessionId,
      userId: targetUserId,
      mode: 'workout',
      workoutSessionId: workoutId,
      closeReason: 'workout_changed',
      note: { done: ['bench press 1x8 at 60 kg'] },
    });

    const workouts = await target.select().from(schema.workoutSessions);
    expect(workouts.map(w => [w.id, w.userId, w.status])).toEqual([[workoutId, targetUserId, 'completed']]);
    expect(await target.select().from(schema.sessionSets)).toHaveLength(1);

    const again = await buildSyncPlan(db, target, sourceUserId, targetUserId);
    expect(again.conversation.toInsert).toEqual([]);
    expect(again.sessions.sessionsToInsert).toEqual([]);
    expect(again.agentSessions.toInsert).toEqual([]);
    expect(again.agentSessions.alreadySynced).toBe(1);
  });
});
