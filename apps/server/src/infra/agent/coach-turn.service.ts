/**
 * The coach turn service (claude-runtime-r1 T8a, AC-CR1-8a): one client message → one Agent SDK turn. It derives the
 * mode from the user's state, picks the agent session (resume or rollover with the close jobs), renders the mode's
 * `<context>`, builds the mode's MCP server, runs the turn and persists it: the transcript rows in stream order, one
 * `llm_calls` row per API call, one `conversation_runs` row. A failed turn keeps what it streamed and fails typed.
 *
 * Clock (D29): every timestamp the turn writes that stale or rollover logic reads comes from `deps.now`.
 */
import { randomUUID } from 'node:crypto';

import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';

import { COACH_SESSION_GAP_MS } from '@domain/conversation/agent-session-rules';
import type { IEpisodeNoteSource } from '@domain/conversation/episode-note';
import { type CoachMode, deriveMode } from '@domain/conversation/mode';
import {
  AgentLimitError,
  type AgentRunRecord,
  AgentUnavailableError,
  type CoachAssistantEvent,
  type CoachRuntime,
  type CoachTurn,
  type CoachTurnEvent,
  type CoachTurnResult,
  type CompactOutcome,
  type ConversationRunPort,
  CoreError,
  eventsOfFailure,
  LimitReachedError,
  LlmUnavailableError,
  type RunInput,
  type TranscriptMessage,
  UserNotFoundError,
} from '@domain/conversation/ports';
import type { WorkoutSessionWithDetails } from '@domain/training/types';
import type { User } from '@domain/user/services/user.service';

import { shortToolName } from '@infra/agent/agent-sdk.runtime';
import type { AgentSessionService, ResolvedSession } from '@infra/agent/agent-session.service';
import { importAgentCalls } from '@infra/agent/audit-importer';
import { buildCoachMcpServer, type CoachMcpDeps } from '@infra/agent/coach-mcp-server';
import { loadCoachContext, loadDueForReview, loadWorkoutContext } from '@infra/agent/context/load-context';
import type { WorkoutScope } from '@infra/agent/tools/set-tools';
import { langOf, t } from '@infra/ai/messages';
import { AGENT_SYSTEM_PROMPTS } from '@infra/ai/prompts/agent';
import { renderOpeningContext, renderTurnContext, type TurnContextInput } from '@infra/ai/prompts/agent/context';
import { DrizzleConversationRunService } from '@infra/conversation/drizzle-conversation-run.service';
import { DrizzleTranscriptService } from '@infra/conversation/drizzle-transcript.service';

import { classifyError } from '@shared/classify-error';

type LogFn = (obj: Record<string, unknown>, msg: string) => void;

export interface CoachTurnSettings {
  model: string;
  effort: CoachTurn['effort'];
  maxTurns: number;
}

export interface CoachTurnServiceDeps extends Omit<CoachMcpDeps, 'timezone'> {
  runtime: CoachRuntime<McpSdkServerConfigWithInstance>;
  sessions: AgentSessionService;
  episodeNotes: IEpisodeNoteSource;
  settings: CoachTurnSettings;
  logger: { info: LogFn; warn: LogFn; error: LogFn };
}

export interface CoachRunResult {
  text: string;
  runId: string;
  mode: CoachMode;
}

/** The user's state a turn runs in: the mode and, in workout mode, the workout in progress. */
interface TurnState {
  mode: CoachMode;
  workout: WorkoutSessionWithDetails | null;
}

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
  private readonly transcript = new DrizzleTranscriptService();
  private readonly runs = new DrizzleConversationRunService();

  constructor(private readonly deps: CoachTurnServiceDeps) {}

  async run(input: RunInput): Promise<CoachRunResult> {
    const { userId, text } = input;
    const startedAt = this.deps.now();
    const user = await this.requireUser(userId);
    // FI-FIN-04: the user's stale workout is auto-closed before the mode is derived.
    const state = await this.turnState(user);
    const gapMs = await this.gapBefore(userId, startedAt);

    // INV-LLM-009: the client's message is stored before anything can fail.
    const sent: SentTurn = { runId: randomUUID(), userId, mode: state.mode, startedAt, session: null, request: null };
    await this.transcript.appendRunMessages({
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
    await this.transcript.appendSystemNote({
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
    const context = session.opening ? await this.openingContext(base, state) : renderTurnContext(base);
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
    await this.runs.recordAgentRun({
      ...this.runFacts(sent, result.events),
      model: modelOf(result.events),
      costUsd: result.costUsd,
      numTurns: result.numTurns,
      rateLimit: result.rateLimit,
      outcome: 'ok',
      errorClass: null,
      errorMessage: null,
    });
    await this.deps.sessions.touch(session.id, this.deps.now());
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
    const previous = await this.transcript.lastHumanTurnAt(userId);
    if (previous === null) {
      return null;
    }
    const gapMs = now.getTime() - previous.getTime();
    return gapMs >= COACH_SESSION_GAP_MS ? gapMs : null;
  }

  private async openingContext(base: TurnContextInput, state: TurnState): Promise<string> {
    const { user, now } = base;
    const userId = user.id;
    const { mode, workout } = state;
    switch (mode) {
      case 'onboarding':
        return renderOpeningContext({ ...base, mode });
      case 'coach':
        return renderOpeningContext({
          ...base,
          mode,
          data: await loadCoachContext(
            {
              userFacts: this.deps.userFactsService,
              workoutPlanRepo: this.deps.workoutPlanRepository,
              workoutSessionRepo: this.deps.workoutSessionRepo,
              episodeNotes: this.deps.episodeNotes,
            },
            { userId, now },
          ),
        });
      case 'workout':
        if (workout === null) {
          throw new Error(`Workout mode without a workout in progress (user ${userId})`);
        }
        return renderOpeningContext({
          ...base,
          mode,
          data: await loadWorkoutContext(
            {
              exerciseRepository: this.deps.exerciseRepository,
              workoutSessionRepo: this.deps.workoutSessionRepo,
              userFacts: this.deps.userFactsService,
            },
            // The opening message is the first the session's model sees: nothing in it was replied to yet.
            { userId, session: workout, now, coachReplied: false },
          ),
        });
    }
  }

  /** The turn's rows after the human one, in stream order: text, tool calls (short names), tool results. */
  private async persistEvents(sent: SentTurn, events: CoachTurnEvent[]): Promise<void> {
    const messages = events.flatMap((e): TranscriptMessage[] =>
      e.kind === 'assistant'
        ? [
            ...(e.text !== '' ? [{ kind: 'ai' as const, text: e.text }] : []),
            ...e.toolUses.map(u => ({
              kind: 'tool_call' as const,
              id: u.id,
              name: shortToolName(u.name),
              args: u.input,
            })),
          ]
        : [{ kind: 'tool_result', toolCallId: e.toolUseId, text: e.result, status: e.isError ? 'error' : 'ok' }],
    );
    await this.transcript.appendRunMessages({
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

  /** The run row's facts every outcome shares: tokens are the totals of the calls that completed. */
  private runFacts(
    sent: SentTurn,
    events: CoachTurnEvent[],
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
    const calls = events.filter((e): e is CoachAssistantEvent => e.kind === 'assistant');
    const total = (pick: (e: CoachAssistantEvent) => number): number | null =>
      calls.length === 0 ? null : calls.reduce((sum, e) => sum + pick(e), 0);
    return {
      runId: sent.runId,
      userId: sent.userId,
      mode: sent.mode,
      agentSessionId: sent.session?.id ?? null,
      tokensIn: total(e => e.usage.inputTokens),
      tokensOut: total(e => e.usage.outputTokens),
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
      await this.runs.recordAgentRun({
        ...this.runFacts(sent, events),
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
  return events.find((e): e is CoachAssistantEvent => e.kind === 'assistant')?.model ?? null;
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
