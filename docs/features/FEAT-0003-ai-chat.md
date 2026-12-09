# FEAT-0003: AI Chat

> Rewritten 2026-12-06 to the Claude Agent SDK runtime (ADR-0014). The LangGraph version of this spec (router node,
> phase subgraphs, checkpointer, sliding window) describes deleted code and is in git history only. Retired
> 2026-12-06 and not reused: S-0010 (any AI error → 500 — superseded by S-0125), S-0011 (unknown internal userId →
> 404 message — superseded by S-0126), S-0040 and S-0041 (routing by `profileStatus` to Registration/Chat services —
> superseded by S-0127), S-0042 and AC-0112 (`registrationComplete: true` in the response), S-0043 and AC-0113 (last
> 20 turns in the prompt — superseded by S-0128), AC-0006 and AC-0007 (error bodies with a `message` — superseded by
> AC-1425, AC-1426), AC-0114 (phase transitions create system notes). S-0040..S-0044 and AC-0110..AC-0113 are also
> defined, with other meanings, in FEAT-0007 (planned, in force) and FEAT-0009 (retired there). The transcript
> scenario written here as S-0044 on 2026-12-06 is renumbered S-0145 (2026-12-06), because FEAT-0007 owns S-0044;
> S-0044 is not used in this file.

## User Story

As a user, I want to send messages to my coach in Telegram and get a reply that knows my profile, my plan, my workouts
and what we talked about, so that registration, planning, training and coaching are one conversation.

## Behaviour

- Every coach turn — onboarding, coach chat (plans, past-workout edits, facts) and the workout — is one
  `POST /api/bot/chat` and one Claude Agent SDK `query()` (ADR-0014).
- The mode (`onboarding`, `coach`, `workout`) is derived from the user's state on every turn [BR-CONV-019]; it picks the
  system prompt, the `<context>` and the toolset [INV-CONV-008].
- Memory between turns is the agent session, resumed by id; it rolls over on a mode change, another workout, a 3 h gap
  (coach/onboarding), `/compact` or `/clear_context` [BR-CONV-020][BR-CONV-021]; a closed session leaves an episode
  note and runs the facts job [BR-CONV-022][BR-CONV-023].
- Writes happen only through tools that run domain code [INV-AI-002]; tool replies state stored facts [INV-AI-003].
- The reply is in the profile language [BR-AI-003].

## Scenarios

- **S-0008**: Given a registered Telegram id and a message, When POST /api/bot/chat, Then 200 `{ data: { content, timestamp } }` — `content` is the turn's assistant texts joined [BR-CONV-024]
- **S-0009**: Given a missing / invalid API key, When POST /api/bot/chat, Then 401 / 403
- **S-0125**: Given the model API fails or times out / the subscription limit stops the turn / any other failure, When POST /api/bot/chat, Then 503 `LLM_UNAVAILABLE` / 429 `LIMIT_REACHED` / 500 `CORE_ERROR`, the body carrying the code only, and the run row records the outcome and error [INV-LLM-006][INV-LLM-009]
- **S-0126**: Given a Telegram id with no registered user, When POST /api/bot/chat, Then 404 `{ error: { code: "USER_NOT_FOUND" } }` and the runtime is not entered [BR-USER-029]
- **S-0127**: Given a user whose registration is not complete / with a workout in progress / otherwise, When a message arrives, Then the turn runs in `onboarding` / `workout` / `coach` mode, with no mode stored anywhere [BR-CONV-019]
- **S-0128**: Given an open agent session within its rules, When the next message arrives, Then the turn resumes that session (the model has the earlier messages and tool results); after a rollover the new session's opening `<context>` carries the mode's data and the last three episode notes (coach) [BR-CONV-020][INV-CONV-009]
- **S-0129**: Given a turn of the same user is running, When a second message arrives, Then it waits up to `LLM_RUN_MUTEX_WAIT_MS` and otherwise gets 409 `THREAD_BUSY` with no run row
- **S-0145**: Given any turn, When it is processed, Then the user's message (before the runtime runs) and every assistant text, tool call and tool result (after) are stored in `conversation_turns` in order [INV-CONV-006][INV-LLM-010]

## Acceptance Criteria

- **AC-0005**: Success response: `200 { data: { content: string, timestamp: string } }`
- **AC-0110**: Session memory, context and tools are internal; the API contract is the one above
- **AC-0111**: The mode is transparent to the client: the same request and response shapes in every mode (amended 2026-12-06: was "phase-based routing")
- **AC-1425**: Unknown Telegram id → `404 { error: { code: "USER_NOT_FOUND" } }`
- **AC-1426**: Every error body is `{ error: { code } }` with a code from `HTTP_STATUS_BY_CODE` — never an exception message or a stack [INV-LLM-006]

## API Mapping

- POST /api/bot/chat → `resolveTelegramUser` → `ConversationRunPort.run` (`CoachTurnService`, behind the run mutex) — API_SPEC § 3.1
- POST /api/bot/chat/clear-context, POST /api/bot/chat/compact — API_SPEC § 3.2, § 3.3 [BR-CONV-021]

## Domain Rules Reference

- `docs/domain/conversation.spec.md`: INV-CONV-005..009, BR-CONV-019..026
- `docs/domain/ai.spec.md`: INV-AI-002, INV-AI-003, BR-AI-003, BR-AI-005
- `docs/domain/user.spec.md`: BR-USER-029
- ADR-0014: INV-LLM-006, INV-LLM-008, INV-LLM-009, INV-LLM-010
