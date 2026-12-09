# ADR 0014: Claude Agent SDK Runtime

**Status**: ACCEPTED (owner, 2026-12-06)
**Date**: 2026-12-06
**Plan**: `docs/superpowers/plans/claude-runtime-r1-workout.md` (decisions D1–D41)
**Proposal**: `docs/superpowers/specs/2026-11-29-claude-runtime-rewrite-proposal.md`
**Supersedes**: ADR-0007 (LangGraph migration), ADR-0010 (conversation thread summarization), ADR-0013 (LLM core
target architecture, except the parts listed under "Kept in force" below), `docs/LLM_CORE_REFACTOR_PLAN.md`, and the
summariser / fact-verifier extraction path of ADR-0009 (amendments 2026-09-27/28 and 2026-10-04: replaced by the
facts job with a verbatim-quote check in code, BR-CONV-023)
**Partly supersedes**: ADR-0001 (the LangChain `LLMService` integration layer; the app → domain → infra layering and
the domain port stay), ADR-0005 (the conversation context abstraction, the `(userId, phase)` identity and the sliding
window; the append-only `conversation_turns` table stays as the transcript of record, not as prompt memory), ADR-0011
(tool-call ordering, duplicate-call validation, the correction tools and `complete_current_exercise`; the domain-side
guards — `ensureCurrentExercise`, the per-set audit log line — stay)

---

## Context

The coach ran on a LangGraph state graph over an OpenAI-compatible model layer: five stored phases with a transition
matrix, a checkpointed `messages` channel as memory, episode compaction with a summariser and a fact verifier, token
budgets, a course check, prompt-cache attribution, and per-provider adaptation (structured-output modes, reasoning
knobs, cache breakpoints). The proposal measured the cost: the LLM layer was more than half of the server code, up to
four sequential model calls ran before a reply, and most recorded bugs were in that layer (proposal § 3, § 4).

The owner's goal (2026-12-06): simpler and more reliable, on the Claude Agent SDK, with every existing function kept
(`docs/superpowers/specs/2026-12-06-functionality-inventory.md`) and no backward compatibility required for internal
shapes.

## Decision

1. **One SDK `query()` per coach turn**, inside `POST /api/bot/chat` (D2). The agent binary is the one bundled with the
   pinned `@anthropic-ai/claude-agent-sdk` (D6). No warm pool, no subagents on the reply path.
2. **Auth is the owner's personal subscription token** (`CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`) with a
   dedicated, never logged-in config directory (`COACH_AGENT_CONFIG_DIR`), the same locally and on the server (D1).
   A missing token fails the boot.
3. **The mode is derived, not stored** (BR-CONV-019): `onboarding`, `coach` or `workout` from the user's state on every
   turn. The mode picks a stable system prompt, the `<context>` of the session's opening message and a fixed toolset
   (INV-CONV-008).
4. **The model's memory is the SDK session** (`agent_sessions`, resumed by id; INV-CONV-005, INV-CONV-009), scoped to
   one episode: it closes on a mode change, another workout, a 3 h gap in coach or onboarding mode, `/compact` or
   `/clear_context` (BR-CONV-020, BR-CONV-021). The database stays the source of truth; a lost session file is the one
   designed recovery (BR-CONV-025).
5. **Jobs on a closed session**: an episode note (four lists: topics, decisions, training feedback, open items; the
   last three notes ride in the coach `<context>`) and a facts job whose operations must quote the user's words verbatim, checked in code (BR-CONV-022, BR-CONV-023). They are
   awaited inside the request that closes the session (the turn that rolls it over, `/compact`) before that request
   proceeds; a failed job is recorded on the session and never fails the user's turn.
6. **Tools are in-process MCP tools** bound to the authenticated user and, in workout mode, the active workout (no
   schema carries a user id), replying with stored facts only (INV-AI-003); workout writes answer with the `# Today`
   snapshot; sets are addressed by exercise id + set number (BR-TRAINING-051).
7. **No fallbacks**: a missing token, an MCP server that is not `connected`, or an SDK error result fails the turn with
   a typed, logged error; a rejected rate limit answers `429 LIMIT_REACHED`.
8. **Audit**: one `conversation_runs` row per turn (with the SDK's cost and turn count), one `llm_calls` row per model
   API call of a turn or a job, the system prompt once in `prompt_blobs` (INV-LLM-008 as amended below).
9. **Deleted**: the graph, its checkpointer and tables, compaction and summaries, budgets, the course check, the
   LangChain / OpenAI model layer, their configuration knobs, and the routes no client called; migration
   `0028_runtime_cleanup` removes the database remains.

## Rules carried over from superseded ADRs

Rules of ADR-0013 that live code or durable docs still cite keep their IDs and are restated here; this section is
their definition from 2026-12-06 on.

- **INV-LLM-003**: Long-term facts about the user are never inferred from the conversation at prompt time; the coach's
  `<context>` reads them from `user_facts`. (Facts are inferred only by the facts job after a session closes,
  BR-CONV-023, or stored by `manage_fact` on the user's request.)
- **INV-LLM-006**: No HTTP response body contains an exception message. A failed bot route answers with the typed code
  only (`{ error: { code } }`); the cause goes to the log.
- **INV-LLM-008** (amended 2026-12-06): Every model API call — of a coach turn or of a session-close job — is persisted
  to `llm_calls`, independently of `LOG_LEVEL`; a turn's rows are written before its reply is returned. The SDK does
  not expose the raw HTTP request (`SDKAssistantMessage` carries the response message and `request_id` only), so a row
  stores the response, the request id, usage, latency, error and the **input delta** — what this server added to the
  session for that call: the user message (`<context>` + the client's text, or the job input) for the first call, the
  tool results since the previous call for every later one — plus the agent session id and whether it was resumed. The
  full request lives only in the SDK session file. The system prompt is stored once in `prompt_blobs` and referenced
  by `llm_calls.prompt_hashes`. A job's rows carry `llm_calls.job` (`note` | `facts`) and a fresh run id per job
  execution, which has no `conversation_runs` row; a turn's rows have `job` null. Logs are a hint; the table is the
  record. An API attempt the CLI abandons mid-stream and retries under a new message id is an API call too: it gets a
  row of its own with its input and cache tokens, `output_tokens` null, its message id, the tool uses it delivered and
  no text, and it never fails the turn; the run row's input and cache tokens include it, its output tokens are the
  result's total (2026-12-06). A tool use it delivered whose tool result arrived was executed: it gets its `tool_call`
  transcript row before its `tool_result` row, so the arguments of an executed write are always recorded (2026-12-06).
  The same holds for a call still open when the turn fails: it is recorded the same way, so an executed write of a
  failed turn keeps its `tool_call` and `tool_result` rows (2026-12-09).
- **INV-LLM-009**: What the user sent survives the run that failed. The client's message is written to
  `conversation_turns` with its `run_id` before the runtime runs (BR-CONV-024), and a run that ends non-`ok` is written
  to `conversation_runs` with `error_class` and a truncated `error_message` (never a stack, never in an API body,
  INV-LLM-006). Scope: `/compact` and `/clear_context` carry no user message and write no `conversation_runs` row; the
  model calls of the jobs they trigger are recorded under INV-LLM-008.
- **INV-LLM-010**: The order a run's rows were produced in is recoverable: every `conversation_turns` row carrying a
  `run_id` carries a `seq`, monotonic within that `run_id`, assigned by the one policy in `infra/conversation/seq.ts`.
  The `/clear_context` system note is the only row written with `run_id` NULL. Rows older than the column carry
  neither and are printed with a warning.
- **BR-LLM-007**: Prompt and `<context>` renderers are pure and deterministic: the clock, the gap and the loaded data
  arrive as arguments; unit tests pin the rendered text.
- **BR-LLM-009**: No natural-language literal addressed to the user lives outside the prompt modules
  (`infra/ai/prompts`) or the message catalog (`infra/ai/messages/<lang>.ts`). Examples inside prompts are allowed in
  any language and are marked as examples.
- **BR-LLM-011**: `llm_calls` and `prompt_blobs` payload columns age out after `LLM_CALLS_RETENTION_DAYS` (default 30)
  via an owner-installed cron (`db:prune-llm-calls`); the rows are never deleted, a `prompt_blobs` row keeps its `hash`
  after its `content` is dropped, and the metadata (which call, when, model, latency, failure) is kept without limit.

**Kept in force from ADR-0013** (code cites these sections): § 6 the tool outcome kinds (`user_error`, `llm_error`,
`system_error`; a tool error is an `isError` reply to the model, there is no error budget), the typed conversation
errors and their single `code → HTTP status` map, and the per-user run mutex (a second message during a run waits,
then `409 THREAD_BUSY`); § 8 one `conversation_runs` row per turn and the `conversation_turns` projection; § 11 the
ports `ConversationRunPort` and `TranscriptPort` and the user-facing message catalog in `infra/ai/messages/`; § 7
amendment 2026-09-27 — speech-to-text is a media capability behind its own port (`SpeechTranscriberPort`), not an LLM
access path.

**Retired 2026-12-06** (superseded by this ADR; not reused): INV-LLM-001 (prompt history from the checkpointed
`messages` channel — superseded by INV-CONV-009), INV-LLM-002 (tool calls kept in `messages` until compacted),
INV-LLM-004 (context assembler and token budget), INV-LLM-005 (`PhaseSpec`), INV-LLM-007 (offline reproduction from
`prompt_versions`), BR-LLM-001..003 (compaction triggers), BR-LLM-004 (summariser failure degrades to trimming),
BR-LLM-005 (checkpoint pruning), BR-LLM-006 (phase transitions), BR-LLM-008 (prompt version files and
`conversation_runs.prompt_versions`; a system prompt is identified by its `prompt_blobs` hash per call), BR-LLM-010
(formatting directive by `ctx.client`).

## Consequences

- One model call before a reply instead of up to four (plus the close jobs on the turn that rolls a session over); one
  prompt per mode; no provider adaptation code.
- Claude-only: the Gemini / OpenRouter route is gone with the model layer. Prod keeps the old runtime on `main` until
  the owner decides the prod route (D19).
- Subscription terms allow this only for the owner's own use; a second user needs an API key (proposal § 2.1). The
  usage limits are shared with the owner's development work.
- Each running turn is one agent subprocess (proposal § 11: about 270 MB RSS, about 0.3 s start).
- Behaviour is judged by live runs with the real model and the owner's behaviour test on dev; automated suites run
  without a model.
- ADR-0007, ADR-0010 and ADR-0013 carry a superseded header; ADR-0001, ADR-0005, ADR-0009 and ADR-0011 carry a
  partly-superseded header naming the parts above. Their bodies are history and are not rewritten.
