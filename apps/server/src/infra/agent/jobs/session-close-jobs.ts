import type {
  AgentSession,
  CoachJobRunner,
  IAgentSessionRepository,
  SessionCloseJobs,
} from '@domain/conversation/ports';
import type { IUserFactsService } from '@domain/user/ports';

import { runEpisodeNoteJob } from '@infra/agent/jobs/episode-note.job';
import { runFactsJob } from '@infra/agent/jobs/facts.job';

export interface AgentSessionCloseJobsDeps {
  jobs: CoachJobRunner;
  sessions: IAgentSessionRepository;
  userFacts: IUserFactsService;
  model: string;
  now: () => Date;
  logger: {
    warn: (obj: Record<string, unknown>, msg: string) => void;
    error: (obj: Record<string, unknown>, msg: string) => void;
  };
}

/**
 * What runs when an agent session closes (claude-runtime-r1 T12d, D21): the episode note job and the facts job, in
 * parallel, whatever the close reason (that a `cleared` session is never handed here is `AgentSessionService`'s rule).
 * Both succeeded: `jobs_finished_at`. A failed job never fails the caller (the user's turn goes on): its name and
 * message are stored in `jobs_error` and logged at `error`, and the other job's result stays.
 */
export class AgentSessionCloseJobs implements SessionCloseJobs {
  constructor(private readonly deps: AgentSessionCloseJobsDeps) {}

  async run(session: AgentSession): Promise<void> {
    const { jobs, sessions, userFacts, model, now, logger } = this.deps;
    const settled = await Promise.allSettled([
      runEpisodeNoteJob(session, { jobs, sessions, model, now }),
      runFactsJob(session, { jobs, userFacts, model, now, logger }),
    ]);
    const failures = (['note', 'facts'] as const).flatMap((name, i) => {
      const outcome = settled[i];
      if (outcome.status !== 'rejected') {
        return [];
      }
      const err: unknown = outcome.reason;
      return [{ name, err }];
    });
    if (failures.length === 0) {
      await sessions.recordJobsFinished(session.id, now());
      return;
    }
    for (const { name, err } of failures) {
      logger.error({ err, job: name, sessionId: session.id, userId: session.userId }, 'Session close job failed');
    }
    await sessions.recordJobsError(
      session.id,
      failures.map(({ name, err }) => `${name}: ${err instanceof Error ? err.message : String(err)}`).join('; '),
    );
  }
}
