import { randomUUID } from 'node:crypto';

import { type AgentSession, callsOfFailure, type CoachJob, type CoachJobRunner } from '@domain/conversation/ports';

import { type AgentJobKind, importAgentCalls } from '@infra/agent/audit-importer';

import { classifyError } from '@shared/classify-error';

/**
 * Runs one session close job and audits its model calls (INV-LLM-008): a fresh run id per execution, one `llm_calls`
 * row per call, and on a failure the calls the error carries plus one error row before the error is rethrown. The job
 * is about a closed session, so its rows carry that session's id and never resume anything.
 */
export async function runAuditedJob<T>(
  runner: CoachJobRunner,
  session: AgentSession,
  kind: AgentJobKind,
  job: CoachJob<T>,
  now: () => Date,
): Promise<T> {
  const audit = { runId: randomUUID(), userId: session.userId, agentSessionId: session.id, resume: false, job: kind };
  const base = { ...audit, systemPrompt: job.systemPrompt, userMessage: job.input };
  const startedAt = now().getTime();
  let result;
  try {
    result = await runner.runJob(job);
  } catch (err) {
    await importAgentCalls({
      ...base,
      events: callsOfFailure(err),
      failure: { model: job.model, ...classifyError(err), latencyMs: now().getTime() - startedAt },
    });
    throw err;
  }
  await importAgentCalls({ ...base, events: result.events });
  return result.output;
}
