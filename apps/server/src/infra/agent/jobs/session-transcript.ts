import { and, asc, eq } from 'drizzle-orm';

import type { AgentSession } from '@domain/conversation/ports';

import { db } from '@infra/db/drizzle';
import { conversationRuns, conversationTurns } from '@infra/db/schema';

export interface TranscriptLine {
  speaker: 'user' | 'coach';
  text: string;
  turnId: string;
  createdAt: Date;
}

/**
 * The conversation of one agent session in order: the user's and the coach's texts of the runs linked to it by
 * `conversation_runs.agent_session_id`. Tool rows are not conversation and stay out.
 */
export async function loadSessionTranscript(session: AgentSession): Promise<TranscriptLine[]> {
  const rows = await db
    .select({
      id: conversationTurns.id,
      kind: conversationTurns.kind,
      content: conversationTurns.content,
      createdAt: conversationTurns.createdAt,
    })
    .from(conversationTurns)
    .innerJoin(conversationRuns, eq(conversationRuns.runId, conversationTurns.runId))
    .where(and(eq(conversationRuns.agentSessionId, session.id), eq(conversationTurns.userId, session.userId)))
    .orderBy(asc(conversationTurns.createdAt), asc(conversationTurns.seq));
  return rows.flatMap(row =>
    row.kind === 'human' || row.kind === 'ai'
      ? [
          {
            speaker: row.kind === 'human' ? ('user' as const) : ('coach' as const),
            text: row.content,
            turnId: row.id,
            createdAt: row.createdAt,
          },
        ]
      : [],
  );
}

/** One `User: <text>` / `Coach: <text>` line per message. */
export function renderTranscript(lines: TranscriptLine[]): string {
  return lines.map(l => `${l.speaker === 'user' ? 'User' : 'Coach'}: ${l.text}`).join('\n');
}
