/**
 * The copy logic of `db:sync` (claude-runtime-r1 T13c): one user's workouts, conversation turns and closed agent
 * sessions from a source database to a target one. Side-effect free on import — no prompt, tunnel or pool; the
 * interactive CLI (`sync-user-data.ts`) wraps it.
 *
 * Rows keep their ids, so a second run copies nothing that is already in the target. `user_id` becomes the target
 * user. Only CLOSED agent sessions are copied: an open session's SDK session file exists only in the source
 * environment, and the target allows one open session per user.
 */
import { eq, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import * as schema from '@infra/db/schema';

export type SyncDb = NodePgDatabase<typeof schema>;

type Turn = typeof schema.conversationTurns.$inferSelect;
type Workout = typeof schema.workoutSessions.$inferSelect;
type SessionExercise = typeof schema.sessionExercises.$inferSelect;
type SessionSet = typeof schema.sessionSets.$inferSelect;
type AgentSession = typeof schema.agentSessions.$inferSelect;

export interface ConversationSyncPlan {
  sourceTotal: number;
  alreadySynced: number;
  toInsert: Turn[];
}

export interface SessionExerciseDetail {
  sessionExercise: SessionExercise;
  exerciseName: string;
  sets: SessionSet[];
}

export interface SessionDetail {
  session: Workout;
  exercises: SessionExerciseDetail[];
}

export interface SessionsSyncPlan {
  sourceTotal: number;
  alreadySynced: number;
  /** Source rows; a workout plan the target lacks is unlinked (`plan_id` null). */
  sessionsToInsert: Workout[];
  sourceExercises: SessionExercise[];
  sourceSets: SessionSet[];
  /** Per-workout view for the CLI preview. */
  sessionDetails: SessionDetail[];
}

export interface AgentSessionsSyncPlan {
  sourceTotal: number;
  alreadySynced: number;
  /** The source's open session, never copied. */
  skippedOpen: number;
  toInsert: AgentSession[];
}

export interface SyncPlan {
  conversation: ConversationSyncPlan;
  sessions: SessionsSyncPlan;
  agentSessions: AgentSessionsSyncPlan;
}

async function idsInTarget(
  target: SyncDb,
  table: typeof schema.conversationTurns | typeof schema.workoutSessions | typeof schema.agentSessions,
  targetUserId: string,
): Promise<Set<string>> {
  const rows = await target.select({ id: table.id }).from(table).where(eq(table.userId, targetUserId));
  return new Set(rows.map(r => r.id));
}

async function planConversation(
  source: SyncDb,
  target: SyncDb,
  sourceUserId: string,
  targetUserId: string,
): Promise<ConversationSyncPlan> {
  const sourceTurns = await source
    .select()
    .from(schema.conversationTurns)
    .where(eq(schema.conversationTurns.userId, sourceUserId))
    .orderBy(schema.conversationTurns.createdAt);
  const existing = await idsInTarget(target, schema.conversationTurns, targetUserId);
  const toInsert = sourceTurns.filter(t => !existing.has(t.id));
  return { sourceTotal: sourceTurns.length, alreadySynced: sourceTurns.length - toInsert.length, toInsert };
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const bucket = out.get(key(row)) ?? [];
    bucket.push(row);
    out.set(key(row), bucket);
  }
  return out;
}

async function planSessions(
  source: SyncDb,
  target: SyncDb,
  sourceUserId: string,
  targetUserId: string,
): Promise<SessionsSyncPlan> {
  const sourceSessions = await source
    .select()
    .from(schema.workoutSessions)
    .where(eq(schema.workoutSessions.userId, sourceUserId))
    .orderBy(schema.workoutSessions.createdAt);
  const existing = await idsInTarget(target, schema.workoutSessions, targetUserId);

  const planIds = [...new Set(sourceSessions.flatMap(s => (s.planId === null ? [] : [s.planId])))];
  const presentPlanIds =
    planIds.length === 0
      ? new Set<string>()
      : new Set(
          (
            await target
              .select({ id: schema.workoutPlans.id })
              .from(schema.workoutPlans)
              .where(inArray(schema.workoutPlans.id, planIds))
          ).map(p => p.id),
        );

  const sessionsToInsert = sourceSessions
    .filter(s => !existing.has(s.id))
    .map(s => ({ ...s, planId: s.planId !== null && presentPlanIds.has(s.planId) ? s.planId : null }));

  const sessionIds = sessionsToInsert.map(s => s.id);
  const sourceExercises =
    sessionIds.length === 0
      ? []
      : await source
          .select()
          .from(schema.sessionExercises)
          .where(inArray(schema.sessionExercises.sessionId, sessionIds));
  const sourceSets =
    sourceExercises.length === 0
      ? []
      : await source
          .select()
          .from(schema.sessionSets)
          .where(
            inArray(
              schema.sessionSets.sessionExerciseId,
              sourceExercises.map(e => e.id),
            ),
          );

  const exerciseIds = [...new Set(sourceExercises.map(e => e.exerciseId))];
  const exerciseNames = new Map(
    exerciseIds.length === 0
      ? []
      : (
          await source
            .select({ id: schema.exercises.id, name: schema.exercises.name })
            .from(schema.exercises)
            .where(inArray(schema.exercises.id, exerciseIds))
        ).map(r => [r.id, r.name] as const),
  );
  const setsByExercise = groupBy(sourceSets, s => s.sessionExerciseId);
  const exercisesBySession = groupBy(sourceExercises, e => e.sessionId);
  const sessionDetails = sessionsToInsert.map(session => ({
    session,
    exercises: (exercisesBySession.get(session.id) ?? [])
      .sort((a, b) => a.orderIndex - b.orderIndex)
      .map(sessionExercise => ({
        sessionExercise,
        exerciseName: exerciseNames.get(sessionExercise.exerciseId) ?? `exercise#${sessionExercise.exerciseId}`,
        sets: (setsByExercise.get(sessionExercise.id) ?? []).sort((a, b) => a.setNumber - b.setNumber),
      })),
  }));

  return {
    sourceTotal: sourceSessions.length,
    alreadySynced: sourceSessions.length - sessionsToInsert.length,
    sessionsToInsert,
    sourceExercises,
    sourceSets,
    sessionDetails,
  };
}

async function planAgentSessions(
  source: SyncDb,
  target: SyncDb,
  sourceUserId: string,
  targetUserId: string,
): Promise<AgentSessionsSyncPlan> {
  const sourceSessions = await source
    .select()
    .from(schema.agentSessions)
    .where(eq(schema.agentSessions.userId, sourceUserId))
    .orderBy(schema.agentSessions.startedAt);
  const existing = await idsInTarget(target, schema.agentSessions, targetUserId);
  const closed = sourceSessions.filter(s => s.closedAt !== null);
  const toInsert = closed.filter(s => !existing.has(s.id));
  return {
    sourceTotal: sourceSessions.length,
    alreadySynced: closed.length - toInsert.length,
    skippedOpen: sourceSessions.length - closed.length,
    toInsert,
  };
}

/** What a sync from `sourceUserId` to `targetUserId` would copy; reads both databases, writes nothing. */
export async function buildSyncPlan(
  source: SyncDb,
  target: SyncDb,
  sourceUserId: string,
  targetUserId: string,
): Promise<SyncPlan> {
  return {
    conversation: await planConversation(source, target, sourceUserId, targetUserId),
    sessions: await planSessions(source, target, sourceUserId, targetUserId),
    agentSessions: await planAgentSessions(source, target, sourceUserId, targetUserId),
  };
}

/**
 * Writes the plan into the target in one transaction, workouts first (agent sessions point at them), then the
 * agent sessions, then the turns. Every user-owned row takes the target user here.
 */
export async function executeSyncPlan(target: SyncDb, plan: SyncPlan, targetUserId: string): Promise<void> {
  const owned = <T extends { userId: string }>(rows: readonly T[]): T[] =>
    rows.map(row => ({ ...row, userId: targetUserId }));
  await target.transaction(async tx => {
    const { sessions, agentSessions, conversation } = plan;
    if (sessions.sessionsToInsert.length > 0) {
      await tx.insert(schema.workoutSessions).values(owned(sessions.sessionsToInsert));
    }
    if (sessions.sourceExercises.length > 0) {
      await tx.insert(schema.sessionExercises).values(sessions.sourceExercises);
    }
    if (sessions.sourceSets.length > 0) {
      await tx.insert(schema.sessionSets).values(sessions.sourceSets);
    }
    if (agentSessions.toInsert.length > 0) {
      await tx.insert(schema.agentSessions).values(owned(agentSessions.toInsert));
    }
    if (conversation.toInsert.length > 0) {
      await tx.insert(schema.conversationTurns).values(owned(conversation.toInsert));
    }
  });
}
