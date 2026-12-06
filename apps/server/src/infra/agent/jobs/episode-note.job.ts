import { z } from 'zod';

import type { AgentSession, CoachJobRunner, IAgentSessionRepository } from '@domain/conversation/ports';

import { runAuditedJob } from '@infra/agent/jobs/run-audited-job';
import { loadSessionTranscript, renderTranscript } from '@infra/agent/jobs/session-transcript';
import { EPISODE_NOTE_PROMPT } from '@infra/ai/prompts/agent/episode-note';

/** The five lists of `EpisodeNoteLists`, nothing else. */
export const EpisodeNoteOutputSchema = z
  .object({
    topics: z.array(z.string()),
    decisions: z.array(z.string()),
    userState: z.array(z.string()),
    trainingFeedback: z.array(z.string()),
    openItems: z.array(z.string()),
  })
  .strict();

export interface EpisodeNoteJobDeps {
  jobs: CoachJobRunner;
  sessions: Pick<IAgentSessionRepository, 'setNote'>;
  model: string;
  /** The run clock: the audited call's latency is measured with it. */
  now: () => Date;
}

/**
 * The episode note of a closed session (claude-runtime-r1 T12b, FI-MEM-02): the session's conversation goes to the job
 * model, the five lists it returns are stored in `agent_sessions.note`. A session without user text has nothing to
 * note: no model call, the note stays null. A failed call rejects and stores nothing.
 */
export async function runEpisodeNoteJob(session: AgentSession, deps: EpisodeNoteJobDeps): Promise<void> {
  const lines = await loadSessionTranscript(session);
  if (!lines.some(l => l.speaker === 'user')) {
    return;
  }
  const note = await runAuditedJob(
    deps.jobs,
    session,
    'note',
    {
      systemPrompt: EPISODE_NOTE_PROMPT,
      input: renderTranscript(lines),
      schema: EpisodeNoteOutputSchema,
      model: deps.model,
    },
    deps.now,
  );
  await deps.sessions.setNote(session.id, note);
}
