/**
 * The coach turn service (claude-runtime-r1 T8a, AC-CR1-8a): one client message → one Agent SDK turn. It derives the
 * mode from the user's state, picks the agent session (resume or rollover with the close jobs), renders the mode's
 * `<context>`, builds the mode's MCP server, runs the turn and persists it: the transcript rows in stream order, one
 * `llm_calls` row per API call, one `conversation_runs` row. A failed turn keeps what it streamed and fails typed.
 *
 * Clock (INV-CONV-010): every timestamp the turn writes that stale or rollover logic reads comes from `deps.now`.
 */
import { randomUUID } from 'node:crypto';

import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';

import { COACH_SESSION_GAP_MS } from '@domain/conversation/agent-session-rules';
import { type CoachMode, deriveMode } from '@domain/conversation/mode';
import {
  AgentLimitError,
  type AgentRunRecord,
  AgentUnavailableError,
  type CoachCallEvent,
  type CoachRuntime,
  type CoachTurn,
  type CoachTurnEvent,
  type CoachTurnResult,
  type CompactOutcome,
  type ConversationRunPort,
  CoreError,
  eventsOfFailure,
  type IAgentSessionRepository,
  type IConversationRunService,
  isCallEvent,
  LimitReachedError,
  LlmUnavailableError,
  type LogPort,
  type RunInput,
  type RunResult,
  type TranscriptMessage,
  type TranscriptPort,
  UserNotFoundError,
} from '@domain/conversation/ports';
import type { User } from '@domain/user/services/user.service';

import { shortToolName } from '@infra/agent/agent-sdk.runtime';
import type { AgentSessionService, ResolvedSession } from '@infra/agent/agent-session.service';
import { importAgentCalls } from '@infra/agent/audit-importer';
import { buildCoachMcpServer, type CoachMcpDeps } from '@infra/agent/coach-mcp-server';
import { loadDueForReview } from '@infra/agent/context/load-context';
import { buildOpeningContext, type OpeningContextState } from '@infra/agent/context/opening-context';
import type { WorkoutScope } from '@infra/agent/tools/set-tools';
import { langOf, t } from '@infra/ai/messages';
import { AGENT_SYSTEM_PROMPTS } from '@infra/ai/prompts/agent';
import { renderTurnContext, type TurnContextInput } from '@infra/ai/prompts/agent/context';

import { classifyError } from '@shared/classify-error';

export interface CoachTurnSettings {
  model: string;
  effort: CoachTurn['effort'];
  maxTurns: number;
}

export interface CoachTurnServiceDeps extends Omit<CoachMcpDeps, 'timezone'> {
  runtime: CoachRuntime<McpSdkServerConfigWithInstance>;
  sessions: AgentSessionService;
  /** The agent-session repository: the episode notes of the opening context; a completed turn touches its row. */
  agentSessions: Pick<IAgentSessionRepository, 'findRecentNotes' | 'touch'>;
  transcript: TranscriptPort;
  runs: IConversationRunService;
  settings: CoachTurnSettings;
  logger: LogPort;
}

/** The user's state a turn runs in: the mode and, in workout mode, the workout in progress. */
type TurnState = OpeningContextState;

/** What a turn sent: the facts its run row and audit rows are built from. */
interface SentTurn {
  runId: string;
  userId: string;
  mode: CoachMode;
  startedAt: Date;
  session: ResolvedSession | null;
  /** The runtime was called: the model calls (and a failure) are audited. */
  request: { systemPrompt: string; context: string; userText: string } | null;
}

export class CoachTurnService implements ConversationRunPort {
  constructor(private readonly deps: CoachTurnServiceDeps) {}

  async run(input: RunInput): Promise<RunResult> {
    const { userId, text } = input;
    const startedAt = this.deps.now();
    const user = await this.requireUser(userId);
    // FI-FIN-04: the user's stale workout is auto-closed before the mode is derived.
    const state = await this.turnState(user);
    const gapMs = await this.gapBefore(userId, startedAt);

    // INV-LLM-009: the client's message is stored before anything can fail.
    const sent: SentTurn = { runId: randomUUID(), userId, mode: state.mode, startedAt, session: null, request: null };
    await this.deps.transcript.appendRunMessages({
      userId,
      runId: sent.runId,
      mode: state.mode,
      at: startedAt,
      messages: [{ kind: 'human', text }],
    });

    let turn: { session: ResolvedSession; result: CoachTurnResult; dueIds: string[] };
    try {
      turn = await this.send(sent, { user, state, gapMs, text });
    } catch (err) {
      await this.recordFailure(sent, err);
      throw toConversationError(err);
    }
    await this.recordSuccess(sent, turn);

    const texts = turn.result.events.flatMap(e => (e.kind === 'assistant' && e.text !== '' ? [e.text] : []));
    const reply = texts.length > 0 ? texts.join('\n\n') : t('empty_reply', langOf(user.languageCode));
    this.deps.logger.info(
      { runId: sent.runId, userId, mode: state.mode, agentSessionId: turn.session.id, latencyMs: this.latencyOf(sent) },
      'Coach turn finished',
    );
    return { text: reply, runId: sent.runId, mode: state.mode };
  }

  /** `/compact` (D15): closes the open session with its close jobs (the episode note among them). */
  async compact(userId: string): Promise<CompactOutcome> {
    await this.requireUser(userId);
    const closed = await this.deps.sessions.close(userId, 'compact', this.deps.now());
    const outcome: CompactOutcome = closed ? 'compacted' : 'nothing_to_compact';
    this.deps.logger.info({ userId, outcome }, 'Manual compaction finished');
    return outcome;
  }

  /** `/clear_context` (D15): closes the open session without a note and leaves the catalog note in the transcript. */
  async clearContext(userId: string): Promise<void> {
    const user = await this.requireUser(userId);
    const now = this.deps.now();
    const { mode } = await this.turnState(user);
    await this.deps.sessions.close(userId, 'cleared', now);
    await this.deps.transcript.appendSystemNote({
      userId,
      mode,
      at: now,
      text: t('context_cleared', langOf(user.languageCode)),
    });
    this.deps.logger.info({ userId, mode }, 'Context cleared');
  }

  /** Resolves the agent session, renders the context, builds the toolset and runs the turn. */
  private async send(
    sent: SentTurn,
    input: { user: User; state: TurnState; gapMs: number | null; text: string },
  ): Promise<{ session: ResolvedSession; result: CoachTurnResult; dueIds: string[] }> {
    const { user, state, gapMs, text } = input;
    const { mode, workout } = state;
    const { userId, startedAt: now } = sent;
    const session = await this.deps.sessions.resolveForTurn(userId, { mode, workoutId: workout?.id ?? null, now });
    sent.session = session;
    const dueForReview =
      mode === 'onboarding' ? [] : await loadDueForReview({ userFacts: this.deps.userFactsService }, { userId, now });
    const base: TurnContextInput = { user, now, gapMs, dueForReview };
    const context = session.opening
      ? await buildOpeningContext(
          {
            userFacts: this.deps.userFactsService,
            workoutPlanRepo: this.deps.workoutPlanRepository,
            workoutSessionRepo: this.deps.workoutSessionRepo,
            exerciseRepository: this.deps.exerciseRepository,
            episodeNotes: this.deps.agentSessions,
          },
          base,
          state,
        )
      : renderTurnContext(base);
    const scope: WorkoutScope = workout ? { kind: 'active', userId, workoutId: workout.id } : { kind: 'byId', userId };
    const { server, allowedTools } = buildCoachMcpServer(mode, scope, {
      ...this.deps,
      timezone: user.timezone ?? null,
    });
    sent.request = { systemPrompt: AGENT_SYSTEM_PROMPTS[mode], context, userText: text };
    const result = await this.deps.runtime.run({
      sessionId: session.id,
      resume: session.resume,
      systemPrompt: sent.request.systemPrompt,
      context,
      userText: text,
      mcpServer: server,
      allowedTools,
      ...this.deps.settings,
    });
    return { session, result, dueIds: dueForReview.map(f => f.id) };
  }

  /** A completed turn: its rows, its calls, its run row; the session is touched and the due facts marked asked. */
  private async recordSuccess(
    sent: SentTurn,
    turn: { session: ResolvedSession; result: CoachTurnResult; dueIds: string[] },
  ): Promise<void> {
    const { session, result, dueIds } = turn;
    await this.persistEvents(sent, result.events);
    await this.audit(sent, result.events);
    await this.deps.runs.recordAgentRun({
      ...this.runFacts(sent, result.events, result.totalUsage.outputTokens),
      model: modelOf(result.events),
      costUsd: result.costUsd,
      numTurns: result.numTurns,
      rateLimit: result.rateLimit,
      outcome: 'ok',
      errorClass: null,
      errorMessage: null,
    });
    await this.deps.agentSessions.touch(session.id, this.deps.now());
    if (dueIds.length > 0) {
      await this.deps.userFactsService.markReviewAsked(sent.userId, dueIds, this.deps.now());
    }
  }

  private async requireUser(userId: string): Promise<User> {
    const user = await this.deps.userService.getUser(userId);
    if (!user) {
      throw new UserNotFoundError(userId);
    }
    return user;
  }

  /** `getActiveSession` auto-closes the user's timed-out workout first; a `planning` workout is not in progress. */
  private async turnState(user: User): Promise<TurnState> {
    const active = await this.deps.trainingService.getActiveSession(user.id);
    const inProgress = active?.status === 'in_progress' ? active : null;
    const mode = deriveMode({
      needsRegistration: this.deps.userService.needsRegistration(user),
      workoutInProgress: inProgress !== null,
    });
    return { mode, workout: mode === 'workout' ? inProgress : null };
  }

  /** Time since the client's previous message when it is at least the episode gap; null otherwise. */
  private async gapBefore(userId: string, now: Date): Promise<number | null> {
    const previous = await this.deps.transcript.lastHumanTurnAt(userId);
    if (previous === null) {
      return null;
    }
    const gapMs = now.getTime() - previous.getTime();
    return gapMs >= COACH_SESSION_GAP_MS ? gapMs : null;
  }

  /** The turn's rows after the human one, in stream order: text, tool calls (short names), tool results. */
  private async persistEvents(sent: SentTurn, events: CoachTurnEvent[]): Promise<void> {
    const ran = new Set(events.flatMap(e => (e.kind === 'tool_result' ? [e.toolUseId] : [])));
    const toolCall = (u: { id: string; name: string; input: unknown }): TranscriptMessage => ({
      kind: 'tool_call',
      id: u.id,
      name: shortToolName(u.name),
      args: u.input,
    });
    const messages = events.flatMap((e): TranscriptMessage[] => {
      switch (e.kind) {
        case 'assistant':
          return [...(e.text !== '' ? [{ kind: 'ai' as const, text: e.text }] : []), ...e.toolUses.map(toolCall)];
        case 'abandoned_call':
          // An attempt that never completed (retried by the CLI, or open when the turn ended or failed): its text is
          // not the turn's, but a tool use it delivered that ran (its result arrived) is an executed call, recorded
          // before its result (RV-46).
          return e.toolUses.filter(u => ran.has(u.id)).map(toolCall);
        case 'tool_result':
          return [{ kind: 'tool_result', toolCallId: e.toolUseId, text: e.result, status: e.isError ? 'error' : 'ok' }];
      }
    });
    await this.deps.transcript.appendRunMessages({
      userId: sent.userId,
      runId: sent.runId,
      mode: sent.mode,
      at: this.deps.now(),
      messages,
    });
  }

  /** One `llm_calls` row per API call (T12a), plus the failed call when `failure` is given. */
  private async audit(
    sent: SentTurn,
    events: CoachTurnEvent[],
    failure?: { errorClass: string; errorMessage: string },
  ): Promise<void> {
    const { session, request } = sent;
    if (session === null || request === null) {
      return;
    }
    await importAgentCalls({
      runId: sent.runId,
      userId: sent.userId,
      agentSessionId: session.id,
      resume: session.resume,
      systemPrompt: request.systemPrompt,
      userMessage: [request.context, request.userText],
      events,
      // The failed call is the one the turn asked for: the configured model.
      ...(failure && { failure: { model: this.deps.settings.model, ...failure, latencyMs: this.latencyOf(sent) } }),
    });
  }

  /**
   * The run row's facts every outcome shares. Input and cache tokens are the totals over every API call, abandoned
   * attempts included (on success: the result's totals). Output tokens are `billedOutput`, the result's total, which
   * includes the CLI's estimate for abandoned attempts; a failed turn has no result, so its output is the completed
   * calls' sum.
   */
  private runFacts(
    sent: SentTurn,
    events: CoachTurnEvent[],
    billedOutput: number | null,
  ): Pick<
    AgentRunRecord,
    | 'runId'
    | 'userId'
    | 'mode'
    | 'agentSessionId'
    | 'tokensIn'
    | 'tokensOut'
    | 'tokensCached'
    | 'tokensCacheWrite'
    | 'latencyMs'
    | 'toolCalls'
    | 'createdAt'
  > {
    const calls = events.filter(isCallEvent);
    const total = (pick: (e: CoachCallEvent) => number): number | null =>
      calls.length === 0 ? null : calls.reduce((sum, e) => sum + pick(e), 0);
    return {
      runId: sent.runId,
      userId: sent.userId,
      mode: sent.mode,
      agentSessionId: sent.session?.id ?? null,
      tokensIn: total(e => e.usage.inputTokens),
      tokensOut: billedOutput ?? total(completedOutput),
      tokensCached: total(e => e.usage.cacheReadInputTokens),
      tokensCacheWrite: total(e => e.usage.cacheCreationInputTokens),
      latencyMs: this.latencyOf(sent),
      toolCalls: events.flatMap(e =>
        e.kind === 'tool_result' ? [{ name: shortToolName(e.toolName), isError: e.isError }] : [],
      ),
      createdAt: sent.startedAt,
    };
  }

  /**
   * A failed turn (FI-API-03/04, FI-AUD-02): what it streamed before the failure is persisted, the failed call is
   * audited, the run row carries the outcome and the error. A failure of this bookkeeping is logged; the turn's own
   * error is what the caller gets.
   */
  private async recordFailure(sent: SentTurn, err: unknown): Promise<void> {
    const events = eventsOfFailure(err);
    const { errorClass, errorMessage } = classifyError(err);
    this.deps.logger.error(
      { err, runId: sent.runId, userId: sent.userId, mode: sent.mode, errorClass },
      'Coach turn failed',
    );
    try {
      await this.persistEvents(sent, events);
      await this.audit(sent, events, { errorClass, errorMessage });
      await this.deps.runs.recordAgentRun({
        ...this.runFacts(sent, events, null),
        model: modelOf(events),
        costUsd: null,
        numTurns: null,
        rateLimit: err instanceof AgentLimitError ? err.rateLimit : null,
        outcome: outcomeOf(err),
        errorClass,
        errorMessage,
      });
    } catch (recordErr) {
      this.deps.logger.error({ err: recordErr, runId: sent.runId }, 'Failed to record the failed coach turn');
    }
  }

  private latencyOf(sent: SentTurn): number {
    return this.deps.now().getTime() - sent.startedAt.getTime();
  }
}

/** The model of the turn's API calls; null when none completed. */
function modelOf(events: CoachTurnEvent[]): string | null {
  return events.find(isCallEvent)?.model ?? null;
}

/** A call's output tokens: an abandoned attempt's output is unknown and counts as none. */
function completedOutput(e: CoachCallEvent): number {
  switch (e.kind) {
    case 'assistant':
      return e.usage.outputTokens;
    case 'abandoned_call':
      return 0;
  }
}

function outcomeOf(err: unknown): AgentRunRecord['outcome'] {
  if (err instanceof AgentLimitError) {
    return 'limit_reached';
  }
  return err instanceof AgentUnavailableError ? 'llm_unavailable' : 'core_error';
}

function toConversationError(err: unknown): LimitReachedError | LlmUnavailableError | CoreError {
  if (err instanceof AgentLimitError) {
    return new LimitReachedError(undefined, err);
  }
  return err instanceof AgentUnavailableError ? new LlmUnavailableError(undefined, err) : new CoreError(undefined, err);
}
