Domain: Conversation

> Rewritten 2026-12-06 for the Claude Agent SDK runtime (claude-runtime-r1 T13d). The pre-agent model (context service,
> sliding window, phases, transition matrix) is retired with its IDs INV-CONV-001..004 and BR-CONV-001..018; they are
> not reused. Architecture: `docs/CONVERSATION_CONTEXT_ARCHITECTURE.md`.

Terms
- CoachMode: `onboarding` | `coach` | `workout` — derived from the user's state on every turn (`deriveMode`); picks the system prompt, `<context>` and toolset.
- AgentSession: one SDK session (`agent_sessions`, id = SDK session id); the model's memory between turns, resumed by id.
- EpisodeNote: the five lists a closed session leaves (topics, decisions, userState, trainingFeedback, openItems).
- Transcript: append-only `conversation_turns`, one row per message, labelled with the turn's mode and run clock.
- Run: one coach turn — one `conversation_runs` row with mode, agent session, tokens, cost, outcome.

Invariants
- INV-CONV-005: At most one agent session is open per user.
- INV-CONV-006: Every transcript row and run row carries a coach mode; rows of a run share its run id and a strictly increasing `seq`.
- INV-CONV-007: The domain knows nothing about the SDK; the runtime's MCP server is opaque to it (`CoachRuntime<TMcpServer>`).

Business Rules
- BR-CONV-019: An unfinished registration → `onboarding`; otherwise a workout in progress → `workout`; otherwise `coach` [INV-CONV-006].
- BR-CONV-020: The open session closes on a mode change, another workout, or an idle gap over 3 h in coach or onboarding mode; a workout session never closes on a gap [INV-CONV-005].
- BR-CONV-021: `/compact` closes the open session with its close jobs; `/clear_context` closes it without a note and leaves a system note.
- BR-CONV-022: A closed session (except `cleared`) runs the episode note job and the facts job; a failed job is recorded on the session and never fails the user's turn.
- BR-CONV-023: The facts job rejects every operation whose quote of the user's words is not a substring of a user message of that session (D13).
- BR-CONV-024: The client's message is stored before the runtime runs; a failed turn keeps what it streamed and records its outcome and error.
- BR-CONV-025: A session whose SDK file is gone closes as `missing` and a new one opens (logged at `warn`); no other recovery.

Ports
- ConversationRunPort (CONVERSATION_RUN_PORT_TOKEN): run({userId, text}) → {text, runId, mode}; clearContext(userId) [BR-CONV-021]; compact(userId) → 'compacted' | 'nothing_to_compact' [BR-CONV-021]
- IConversationRunService (CONVERSATION_RUN_SERVICE_TOKEN): recordAgentRun(record) [INV-CONV-006][BR-CONV-024]
- TranscriptPort (TRANSCRIPT_PORT_TOKEN): appendRunMessages({userId, runId, messages, mode, at}); appendSystemNote({userId, text, mode, at}) [INV-CONV-006]
- CoachRuntime: hasSession(id); run(turn) → events, cost, turns, rate limit [INV-CONV-007]; CoachJobRunner for the close jobs
- IAgentSessionRepository (extends IEpisodeNoteSource): findOpenByUserId, create, touch, close, setNote, recordJobsFinished, recordJobsError [INV-CONV-005][BR-CONV-022]
- SessionCloseJobs: run(session) [BR-CONV-022][BR-CONV-023]

Rules:
- One file per domain (<=50 lines).
- Must match apps/server/src/domain/conversation/ports/ (conversation-run, transcript, coach-runtime, agent-session).
