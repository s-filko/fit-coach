FEAT-0009 Conversation Context

> Rewritten 2026-12-06 to the Claude Agent SDK runtime (ADR-0014). Retired 2026-12-06 and not reused, as defined in
> this file: S-0057 … S-0064 and AC-0107 … AC-0113 (the `(userId, phase)` context, the 20-turn sliding window,
> `appendTurn` / `getMessagesForPrompt`, the checkpointer's phase) together with the rules they cited (BR-CONV-001..007,
> BR-AI-001, BR-AI-004, all retired). S-0057 … S-0062 and AC-0110 … AC-0113 were also defined in FEAT-0008 and
> FEAT-0003; those are handled in their files. Superseded by S-0137 … S-0141 and AC-1433 … AC-1435.

User Story

As a user, I want the coach to remember what I said earlier — in this conversation and in earlier ones — so that I do
not repeat myself and the coach keeps a coherent line.

Scenarios
• S-0137: Given an open agent session, When the user sends the next message within its rules, Then the turn resumes the SDK session: the model has every earlier message, tool call and tool result of that session; the server rebuilds no history [INV-CONV-009][BR-CONV-020]
• S-0138: Given the user was away more than 3 h in coach or onboarding mode, When the next message arrives, Then the old session closes (reason `gap`), its episode note and facts job run, and a new session opens whose `<context>` carries the last three episode notes and the time-gap note [BR-CONV-020][BR-CONV-022]
• S-0139: Given the user sends `/compact` / `/clear_context`, When it is handled, Then the open session closes with the close jobs (`compacted`, or `nothing_to_compact` when none was open) / without them, leaving a system note [BR-CONV-021]
• S-0140: Given a session whose SDK file is gone, When the next message arrives, Then that session closes as `missing`, a new one opens from the database (logged at `warn`), and the user gets a normal reply [BR-CONV-025]
• S-0141: Given a short `ask_once` fact that expired within 7 days or a long-term fact past its review date, When a coach or workout turn runs, Then it is listed once in `Due for review` and marked asked when the turn completes; in an opening context its fact line says it was stated on its date and not confirmed since (2026-12-06) [BR-CONV-026]
• S-0146: Given a long-term fact whose review was raised and that the user did not confirm, When the first coach or workout turn more than 7 days after it was raised builds its context, Then the fact is archived as expired and is never asked again; a fact the user confirmed in that window has a new review date and stays active; a permanent fact never expires (2026-12-06) [BR-CONV-026]
• S-0147: Given a long-term fact stored with a 28-day review interval, When the user confirms it on day 3 (the facts job's `confirm`, a restatement, or a facts-job rewrite) without naming a new interval, Then its review date becomes day 3 + 28 and the interval stays 28; confirmed again on day 33 it becomes day 61, never longer; a confirmation that names a new interval sets both (2026-12-09) [BR-CONV-026]

Acceptance Criteria
• AC-1433: The API contract of POST /api/bot/chat does not change with memory: `{ data: { content, timestamp } }`
• AC-1434: The last three episode notes ride only in the opening `<context>` of a coach session; later turns of a session carry only the `Due for review` line, the time-gap note and the NOW line
• AC-1435: Facts inferred at session close are applied only with a verbatim quote of one user message of that session [BR-CONV-023][INV-LLM-003]

API Mapping
• POST /api/bot/chat → ConversationRunPort.run → `AgentSessionService.resolveForTurn` (resume or rollover) → `<context>` → `CoachRuntime.run`
• POST /api/bot/chat/compact, POST /api/bot/chat/clear-context → ConversationRunPort.compact / clearContext
• Architecture: docs/CONVERSATION_CONTEXT_ARCHITECTURE.md

Domain Rules Reference
• INV-CONV-005, INV-CONV-009, BR-CONV-020 … BR-CONV-026 from docs/domain/conversation.spec.md
• INV-LLM-003 from ADR-0014
