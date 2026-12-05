import { z } from 'zod';

import { FactOperationSchema } from '@domain/conversation/episode';
import type { AgentSession, CoachJobRunner } from '@domain/conversation/ports';
import type { IUserFactsService } from '@domain/user/ports';
import { applyFactOperation } from '@domain/user/services/fact-operations';

import { runAuditedJob } from '@infra/agent/jobs/run-audited-job';
import { loadSessionTranscript, renderTranscript, type TranscriptLine } from '@infra/agent/jobs/session-transcript';
import { FACTS_EXTRACTION_PROMPT } from '@infra/ai/prompts/agent/facts-extraction';
import { knownFactLine } from '@infra/ai/prompts/summarizer/v7';

/** Every operation names the user's words it rests on (D13), `confirm` included. */
const EvidencedOperationSchema = FactOperationSchema.extend({ evidence: z.string().min(1) });

export const FactsJobOutputSchema = z.object({ operations: z.array(EvidencedOperationSchema) }).strict();

export interface FactsJobDeps {
  jobs: CoachJobRunner;
  userFacts: IUserFactsService;
  model: string;
  now: () => Date;
  logger: { warn: (obj: Record<string, unknown>, msg: string) => void };
}

/**
 * The user message of the quoted evidence, or null when the quote is not inside one single user message. When several
 * messages hold the words the newest counts: it is the latest time the user said them.
 */
function quotedUserLine(evidence: string, lines: TranscriptLine[]): TranscriptLine | null {
  const holders = lines.filter(l => l.speaker === 'user' && l.text.includes(evidence));
  return holders[holders.length - 1] ?? null;
}

/**
 * The facts of a closed session (claude-runtime-r1 T12c, D13, FI-FACT-01/02/06): the job model reads the session and
 * the user's known facts and returns operations; the code applies only those whose `evidence` is a verbatim span of one
 * user message of that session. The others are dropped with a `warn` that names the session and the operation, never
 * the words. A session without user text makes no model call; a failed call rejects and writes nothing.
 */
export async function runFactsJob(session: AgentSession, deps: FactsJobDeps): Promise<void> {
  const lines = await loadSessionTranscript(session);
  if (!lines.some(l => l.speaker === 'user')) {
    return;
  }
  const now = deps.now();
  const { active } = await deps.userFacts.listFacts(session.userId, false, now);
  const known =
    active.length > 0
      ? `KNOWN ACTIVE FACTS (reference these by their id, verbatim):\n${active.map(knownFactLine).join('\n')}`
      : 'KNOWN ACTIVE FACTS: none yet.';
  const input = `Session date: ${session.startedAt.toISOString().slice(0, 10)}\n\n${known}\n\nTRANSCRIPT:\n${renderTranscript(lines)}`;

  const { operations } = await runAuditedJob(deps.jobs, session, 'facts', {
    systemPrompt: FACTS_EXTRACTION_PROMPT,
    input,
    schema: FactsJobOutputSchema,
    model: deps.model,
  });

  for (const op of operations) {
    const line = quotedUserLine(op.evidence, lines);
    if (line === null) {
      deps.logger.warn(
        { sessionId: session.id, op: op.op },
        'Fact operation dropped: its evidence is not a verbatim span of one user message',
      );
      continue;
    }
    await applyFactOperation(deps.userFacts, session.userId, op, op.evidence, line.createdAt, now, line.turnId);
  }
}
