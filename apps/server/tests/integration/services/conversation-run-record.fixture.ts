import type { AgentRunRecord } from '@domain/conversation/ports';

/**
 * The fields every `AgentRunRecord` literal in this directory's tests sets identically — `runId`/`userId`/`mode`/
 * `model`/tokens/`latencyMs`/`outcome`/`createdAt` vary per scenario; everything else here does not.
 */
export const BASE_AGENT_RUN_RECORD: Pick<
  AgentRunRecord,
  | 'agentSessionId'
  | 'tokensCached'
  | 'tokensCacheWrite'
  | 'costUsd'
  | 'numTurns'
  | 'rateLimit'
  | 'toolCalls'
  | 'errorClass'
  | 'errorMessage'
> = {
  agentSessionId: null,
  tokensCached: null,
  tokensCacheWrite: null,
  costUsd: null,
  numTurns: null,
  rateLimit: null,
  toolCalls: [],
  errorClass: null,
  errorMessage: null,
};
