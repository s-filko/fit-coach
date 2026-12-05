import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';

import type { EpisodeNoteLists } from '@domain/conversation/episode';
import type { EpisodeNote } from '@domain/conversation/episode-note';
import type {
  AgentSession,
  AgentSessionCloseReason,
  CreateAgentSessionInput,
  IAgentSessionRepository,
} from '@domain/conversation/ports';

import { db } from '@infra/db/drizzle';
import { agentSessions } from '@infra/db/schema';

function toAgentSession(row: typeof agentSessions.$inferSelect): AgentSession {
  return { ...row, note: row.note as EpisodeNoteLists | null };
}

/** Drizzle implementation of {@link IAgentSessionRepository} (claude-runtime-r1 D22). */
export class AgentSessionRepository implements IAgentSessionRepository {
  async findOpenByUserId(userId: string): Promise<AgentSession | null> {
    const [row] = await db
      .select()
      .from(agentSessions)
      .where(and(eq(agentSessions.userId, userId), isNull(agentSessions.closedAt)));
    return row === undefined ? null : toAgentSession(row);
  }

  async create(input: CreateAgentSessionInput): Promise<AgentSession> {
    const [row] = await db
      .insert(agentSessions)
      .values({
        id: input.id,
        userId: input.userId,
        mode: input.mode,
        workoutSessionId: input.workoutSessionId,
        startedAt: input.now,
        lastTurnAt: input.now,
      })
      .returning();
    return toAgentSession(row);
  }

  async touch(id: string, now: Date): Promise<void> {
    await this.updateExisting(id, { lastTurnAt: now }, 'touch');
  }

  async close(id: string, reason: AgentSessionCloseReason, now: Date): Promise<void> {
    const rows = await db
      .update(agentSessions)
      .set({ closedAt: now, closeReason: reason })
      .where(and(eq(agentSessions.id, id), isNull(agentSessions.closedAt)))
      .returning({ id: agentSessions.id });
    if (rows.length === 0) {
      throw new Error(`Agent session ${id} is not open: it cannot be closed`);
    }
  }

  async setNote(id: string, note: EpisodeNoteLists): Promise<void> {
    await this.updateExisting(id, { note }, 'setNote');
  }

  async recordJobsFinished(id: string, now: Date): Promise<void> {
    await this.updateExisting(id, { jobsFinishedAt: now, jobsError: null }, 'recordJobsFinished');
  }

  async recordJobsError(id: string, message: string): Promise<void> {
    await this.updateExisting(id, { jobsError: message }, 'recordJobsError');
  }

  async findRecentNotes(userId: string, limit: number): Promise<EpisodeNote[]> {
    const rows = await db
      .select({ mode: agentSessions.mode, closedAt: agentSessions.closedAt, note: agentSessions.note })
      .from(agentSessions)
      .where(and(eq(agentSessions.userId, userId), isNotNull(agentSessions.closedAt), isNotNull(agentSessions.note)))
      .orderBy(desc(agentSessions.closedAt))
      .limit(limit);
    return rows
      .map(row => ({ mode: row.mode, closedAt: row.closedAt as Date, note: row.note as EpisodeNoteLists }))
      .sort((a, b) => a.closedAt.getTime() - b.closedAt.getTime());
  }

  private async updateExisting(
    id: string,
    set: Partial<typeof agentSessions.$inferInsert>,
    operation: string,
  ): Promise<void> {
    const rows = await db
      .update(agentSessions)
      .set(set)
      .where(eq(agentSessions.id, id))
      .returning({ id: agentSessions.id });
    if (rows.length === 0) {
      throw new Error(`Agent session ${id} not found (${operation})`);
    }
  }
}
