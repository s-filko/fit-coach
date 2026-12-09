import type { AgentRunRecord, IConversationRunService } from '@domain/conversation/ports';

export class DrizzleConversationRunService implements IConversationRunService {
  /** One coach turn of the agent runtime (claude-runtime-r1 T8a). */
  async recordAgentRun(record: AgentRunRecord): Promise<void> {
    const { db } = await import('@infra/db/drizzle');
    const { conversationRuns } = await import('@infra/db/schema');

    await db.insert(conversationRuns).values({
      ...record,
      costUsd: record.costUsd === null ? null : String(record.costUsd),
    });
  }
}
