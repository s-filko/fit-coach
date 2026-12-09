Domain: Conversation

> Rewritten 2026-12-06 for the Claude Agent SDK runtime (ADR-0014). Retired 2026-12-06, superseded by ADR-0014 and
> not reused: INV-CONV-001..004 (context identity by userId + phase, sliding window, LangChain-free context port —
> replaced by INV-CONV-005..009) and BR-CONV-001..018 (context service, sliding window, phase transitions and their
> guards — replaced by BR-CONV-019..026). Architecture: `docs/CONVERSATION_CONTEXT_ARCHITECTURE.md`.

Terms
- CoachMode: `onboarding` | `coach` | `workout` — derived from the user's state on every turn (`deriveMode`); picks the system prompt, `<context>` and toolset.
- AgentSession: one SDK session (`agent_sessions`, id = SDK session id); the model's memory between turns, resumed by id.
- EpisodeNote: the four lists a closed session leaves (topics, decisions, trainingFeedback, openItems), dated and ordered by the session's last turn (`last_turn_at`), never by its close: a session closes on rollover, at the next message (2026-12-06, LC-05). What the user is like (injuries, preferences, constraints) is not a note list: it lives in user facts and their lifecycle (userState removed 2026-12-06, LC-05).
- Transcript: append-only `conversation_turns`, one row per message, labelled with the turn's mode and run clock.
- Run: one coach turn — one `conversation_runs` row with mode, agent session, tokens, cost, outcome.

Invariants
- INV-CONV-005: At most one agent session is open per user (unique partial index `uq_agent_sessions_open_user`).
- INV-CONV-006: Every transcript row and run row carries a coach mode; rows of a run share its run id and a strictly increasing `seq` [INV-LLM-010].
- INV-CONV-007: The domain knows nothing about the SDK; the runtime's MCP server is opaque to it (`CoachRuntime<TMcpServer>`).
- INV-CONV-008: The toolset of a turn is fixed by its mode in one place (`infra/agent/coach-mcp-server.ts`), and no tool schema carries a user id. onboarding: `save_profile`, `complete_registration`, fact tools; coach: `save_profile`, fact tools, `search_exercises`, `save_plan`, `get_plan`, `start_workout`, set tools; workout: set tools, `get_today`, `search_exercises`, `finish_workout`, fact tools, `set_place`, `save_profile`. Set-writing tools act only on the active workout closed over in workout mode, or, in coach mode, on a `workoutId` resolved among the authenticated user's own `in_progress` or `completed` workouts — any other id is "not found" and changes nothing.
- INV-CONV-009: A coach turn's dialogue history is its agent session alone; no coach turn prompt is built from `conversation_turns`. The close jobs read the closed session's transcript rows as their input [BR-CONV-022].
- INV-CONV-010: A coach turn, its tools and the session close jobs read time only from the one app clock defined in the composition root (shared with INV-TRAINING-007): transcript and run rows, agent-session activity, stale and rollover decisions, job latency (defined 2026-12-06).

Business Rules
- BR-CONV-019: An unfinished registration → `onboarding`; otherwise a workout in progress → `workout`; otherwise `coach` [INV-CONV-006].
- BR-CONV-020: The open session closes on a mode change, another workout, or an idle gap over 3 h in coach or onboarding mode; a workout session never closes on a gap [INV-CONV-005].
- BR-CONV-021: `/compact` closes the open session with its close jobs (`nothing_to_compact` when none is open); `/clear_context` closes it without close jobs and leaves a system note.
- BR-CONV-022: A closed session (except `cleared`) runs the episode note job and the facts job, awaited in the request that closed it; a failed job is stored in `agent_sessions.jobs_error`, logged at `error`, and never fails the user's turn.
- BR-CONV-023: The facts job applies only operations whose quote of the user's words is a verbatim span of one user message of that session; every other operation is dropped and logged.
- BR-CONV-024: The client's message is stored before the runtime runs; a failed turn keeps what it streamed and records its outcome and error [INV-LLM-009].
- BR-CONV-025: A session whose SDK file is gone closes as `missing` and a new one opens (logged at `warn`); no other recovery.
- BR-CONV-026: Fact expiry runs when a coach or workout turn builds its context: a `forget` short fact past its TTL, or an `ask_once` fact expired more than 7 days ago, is archived; an `ask_once` fact expired within 7 days and a long-term fact past its review date not asked since are listed in the `Due for review` line of `<context>` and marked asked when that turn completes (the `ask_once` fact is archived as expired, the long-term fact records `review_asked_at`), so each is raised once; onboarding turns skip expiry. A fact due for review is shown in the opening context as stated on its date and not confirmed since (2026-12-06). A long-term fact raised for review and not confirmed within 7 days after it was raised is archived as expired by the next turn's expiry pass and never asked again; permanent facts never expire (2026-12-06). A long-term fact stores its review interval in days (`user_facts.review_interval_days`, 14–182), set whenever its review date is set from an interval: on creation, by an explicit `reviewInDays`, and on a change to long-term (14 when none is stated). Any confirmation of a long-term fact — the facts job's `confirm`, a restatement (`rememberFact` outcome `updated`), a facts-job `update` rewrite — without an explicit `reviewInDays` sets the review date to now + the stored interval and never lengthens it; an explicit `reviewInDays` sets both. A long-term fact without a stored interval is an error, never a guessed interval (2026-12-09).

Ports
- ConversationRunPort (CONVERSATION_RUN_PORT_TOKEN): run({userId, text}) → {text, runId, mode}; clearContext(userId) [BR-CONV-021]; compact(userId) → 'compacted' | 'nothing_to_compact' [BR-CONV-021]
- IConversationRunService (CONVERSATION_RUN_SERVICE_TOKEN): recordAgentRun(record) [INV-CONV-006][BR-CONV-024]
- TranscriptPort (TRANSCRIPT_PORT_TOKEN): appendRunMessages({userId, runId, messages, mode, at}); appendSystemNote({userId, text, mode, at}); lastHumanTurnAt(userId) → Date | null (the episode gap, BR-CONV-020) [INV-CONV-006]
- CoachRuntime: hasSession(id); run(turn) → events, usage, cost, turns, rate limit [INV-CONV-007]; CoachJobRunner: runJob(job) → output, events [INV-LLM-008]
- IAgentSessionRepository (extends IEpisodeNoteSource): findOpenByUserId, create, touch, close, setNote, recordJobsFinished, recordJobsError [INV-CONV-005][BR-CONV-022]
- SessionCloseJobs: run(session) [BR-CONV-022][BR-CONV-023]

Rules:
- One file per domain (<=50 lines).
- Must match apps/server/src/domain/conversation/ports/ (conversation-run, transcript, coach-runtime, agent-session).
