# Conversation Context — Architecture

How the coach remembers a conversation and what the model sees on each turn, on the Claude Agent SDK runtime
(ADR-0014). The runtime itself is in `ARCHITECTURE.md` § Conversation runtime; the rules are in
`docs/domain/conversation.spec.md`.

---

## 1. Three stores, three jobs

| Store | What it holds | Who reads it |
|---|---|---|
| The SDK session (`agent_sessions` row + the SDK's session file under `COACH_AGENT_CONFIG_DIR`) | The model's own dialogue: messages, tool calls, tool results | The model, on every turn of that session (`resume` by id) |
| `conversation_turns` | Append-only transcript of every message, labelled with the turn's coach mode | People and tools (`print-transcript`, `evals:export`); never a coach turn's prompt (INV-CONV-009); the close jobs read a closed session's rows |
| Episode notes (`agent_sessions.note`) and `user_facts` | What survives a closed session: four lists per session, durable facts | The `<context>` of the next sessions |

The server does not rebuild the history for the model: within a session the SDK keeps it. The server decides **when a
session ends** and **what a new session starts with**.

## 2. Sessions

- At most one agent session is open per user (`uq_agent_sessions_open_user`).
- `decideSession` (`domain/conversation/agent-session-rules.ts`) closes the open session when the turn's mode differs,
  when the turn is about another workout, or after an idle gap over 3 h in coach or onboarding mode (a workout session
  never closes on a gap; the stale-workout auto-close covers it). `/compact` and `/clear_context` close it on request.
- A session whose SDK file is gone closes as `missing` and a new one opens — the one designed recovery, logged at
  `warn`.
- A closed session (except `cleared`) runs the close jobs: the episode note (four lists: topics, decisions,
  training feedback, open items; what the user is like lives in user facts only) and the facts job (BR-CONV-023: every fact operation quotes the user's words; one
  whose quote is not a verbatim span of one user message of that session is dropped). A failed job is stored in `jobs_error` and never
  fails the user's turn.

## 3. The `<context>` part of the user message

Every turn's user message carries a `<context>` block ahead of the user's text (`infra/ai/prompts/agent/context.ts`).
The system prompt is per mode and stable (`infra/ai/prompts/agent/`), so the cacheable prefix does not change between
turns.

- **The opening message of a session** carries the full context of its mode:
  - onboarding — the profile language, what registration has collected and what is missing;
  - coach — the profile, the user facts, the active plan, recent workouts, the recovery timeline, the three
    latest episode notes, each dated by its session's last turn (not its close);
  - workout — the training profile, the `# Today` snapshot of the workout, the exercise history.

  A fact due for review is shown in the opening context as stated on its date and not confirmed since (2026-12-06,
  BR-CONV-026).
- **Every later message** carries only what changes with time: the `Due for review` line (facts to raise once, BR-CONV-026),
  the time-gap note when the user was away at least 3 h, and the NOW line.
- Changes inside a session reach the model through tool replies: every workout write answers with the stored state as
  the `# Today` snapshot; tool replies state facts only.

## 4. Transcript

`conversation_turns` is written by `DrizzleTranscriptService`: the human row before the runtime runs (a failed turn
still keeps what the user wrote), then one row per streamed message in stream order (`ai`, `tool_call`,
`tool_result`). Rows of a run share its `run_id` and are numbered by `seq`; `/clear_context` leaves a `system_note`
with no `run_id`. Every row carries the turn's `mode` and the run clock.

## 5. What was removed

The LangGraph checkpointed `messages` channel, episode compaction and its summaries (`conversation_summaries`), token
budgets and history trimming, the course check, and the `phase` labels were deleted in claude-runtime-r1 T13
(migration `0028_runtime_cleanup` backfilled `mode` from `phase` before dropping it).
