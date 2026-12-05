import { randomUUID } from 'node:crypto';

import { decideSession } from '@domain/conversation/agent-session-rules';
import type { CoachMode } from '@domain/conversation/mode';
import type { AgentSession, IAgentSessionRepository, SessionCloseJobs } from '@domain/conversation/ports';

export interface AgentSessionServiceDeps {
  repo: IAgentSessionRepository;
  /** Whether the SDK still has the session file (`AgentSdkRuntime.hasSession`). */
  runtime: { hasSession(id: string): Promise<boolean> };
  closeJobs: SessionCloseJobs;
  logger: { warn(obj: Record<string, unknown>, msg: string): void };
}

export interface SessionTurnInput {
  mode: CoachMode;
  workoutId: string | null;
  now: Date;
}

export interface ResolvedSession {
  id: string;
  /** True when the SDK session already exists and the turn continues it. */
  resume: boolean;
  /** True when the session was just created: the turn is its first. */
  opening: boolean;
}

type CloseReason = Parameters<IAgentSessionRepository['close']>[1];

/**
 * Picks the agent session of a turn (claude-runtime-r1 T7b, D15, D16): resumes the open one or closes it by the rules
 * of `decideSession` and opens a new one. Every closed session goes through the close jobs, except `cleared`.
 */
export class AgentSessionService {
  constructor(private readonly deps: AgentSessionServiceDeps) {}

  async resolveForTurn(userId: string, turn: SessionTurnInput): Promise<ResolvedSession> {
    const open = await this.deps.repo.findOpenByUserId(userId);
    const decision = decideSession(open, turn);
    if (decision.action === 'resume') {
      const session = open as AgentSession;
      if (await this.deps.runtime.hasSession(session.id)) {
        return { id: session.id, resume: true, opening: false };
      }
      this.deps.logger.warn({ userId, sessionId: session.id }, 'Agent session file is missing; starting a new session');
      await this.closeAndRun(session, 'missing', turn.now);
    } else if (decision.action === 'close') {
      await this.closeAndRun(open as AgentSession, decision.reason, turn.now);
    }
    const id = randomUUID();
    await this.deps.repo.create({ id, userId, mode: turn.mode, workoutSessionId: turn.workoutId, now: turn.now });
    return { id, resume: false, opening: true };
  }

  touch(id: string, now: Date): Promise<void> {
    return this.deps.repo.touch(id, now);
  }

  /** Closes the user's open session (`/compact`, `/clear_context`); false when none is open. */
  async close(userId: string, reason: 'compact' | 'cleared', now: Date): Promise<boolean> {
    const open = await this.deps.repo.findOpenByUserId(userId);
    if (open === null) {
      return false;
    }
    await this.closeAndRun(open, reason, now);
    return true;
  }

  private async closeAndRun(session: AgentSession, reason: CloseReason, now: Date): Promise<void> {
    await this.deps.repo.close(session.id, reason, now);
    if (reason !== 'cleared') {
      await this.deps.closeJobs.run({ ...session, closedAt: now, closeReason: reason });
    }
  }
}
