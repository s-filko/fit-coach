# ADR-0013: LLM Core Target Architecture (graph, state, memory, prompts, errors)

> **Superseded by ADR-0014 (2026-12-06)**, except the parts ADR-0014 lists under "Kept in force" (§6 tool outcome kinds, typed conversation errors and the run mutex; §8 run records; §11 the conversation ports and the message catalog; §7 amendment 2026-09-27). The INV-LLM/BR-LLM rules still cited are restated in ADR-0014 with the same IDs; the others are retired there. Kept as history only.

**Status**: SUPERSEDED by ADR-0014 (2026-12-06); originally PROPOSED as the target architecture (superseding the memory/state parts of ADR-0005, ADR-0007 §1/§5/§6, refining ADR-0009, ADR-0010, ADR-0011)
**Date**: 2026-09-10
**Deciders**: Owner (solo developer) + AI agents
**Audience**: AI coding agents picking this up cold. Read `docs/LLM_CORE_REFACTOR_PLAN.md` for the execution order and `docs/PROMPT_EVAL_FRAMEWORK.md` for how quality is measured.

Scope: bot + server + LLM core (`apps/bot`, `apps/server/src/{app,domain,infra/ai,infra/conversation}`). The mini-app (`apps/webapp`, `/api/app/*`) is frozen and out of scope except for §9 (product intent + constraints the redesign must respect) and §7 (the legacy LLM path it consumes, retired). Ops/hygiene items from the parallel review live in `docs/PLAN-architecture-refactor-backlog.md` (HB-01..HB-07, E-05); HB-01 is a hard precondition of refactor phase P0.

Evidence labels used throughout: **VERIFIED** = read in code at the cited location; **HYPOTHESIS** = plausible, needs a log/DB/experiment to confirm.

---

## 1. Context — what the code does today

The runtime works and has absorbed many field lessons (ADR-0011 hardening, dedup, retry nudges). The structural problems are not bugs; they are places where the design will not carry the product vision (long-term memory, progress awareness, plan iteration, measurable prompt quality).

### 1.1 Two memory systems, neither authoritative (VERIFIED)

- Durable graph state has seven last-write channels and **no `messages` channel**: `userId, phase, userMessage, responseMessage, user, activeSessionId, requestedTransition` (`apps/server/src/domain/conversation/graph/conversation.state.ts:11-41`).
- Each phase subgraph declares its own `messages` channel via `MessagesAnnotation` and is compiled **without** a checkpointer (`infra/ai/graph/subgraphs/chat.subgraph.ts:26-33,118`; same shape in the other four). Its comment states the consequence: in-flight `AIMessage(tool_calls)+ToolMessage` exist only "from the current turn" (`registration.subgraph.ts:59-62`).
- History for the prompt is rebuilt every turn from `conversation_turns`, filtered by `(userId, phase)`, last 20 pairs, roles `user|assistant` only (`infra/conversation/drizzle-conversation-context.service.ts:6,49-75`). `persist.node.ts:17` writes only the user text and the final assistant text.
- Net effect: **tool calls and tool results are never part of history after the turn ends.** Yet the prompts instruct the model as if they were: "IDs from search results are valid for the entire conversation — reuse them, never re-fetch" (`infra/ai/graph/nodes/plan-creation.node.ts:57`; `session-planning.node.ts:114`). The dedup node (`dedup-tool-node.ts`) exists because the model re-searches; it re-searches because it cannot see earlier results.
- History is assembled differently per phase: chat/plan/session-planning interleave `HumanMessage/AIMessage` (`chat.subgraph.ts:70-76`); registration omits the summary block (`registration.subgraph.ts:64-69`); training flattens history into one `SystemMessage` text block labelled "memory only" (`training.subgraph.ts`, `=== CONVERSATION HISTORY` block in `agentNode`). There is no token budget anywhere; the only bound is "20 pairs".

### 1.2 Summaries are rolling and asynchronous (VERIFIED)

- `generatePhaseSummary` summarises the last 15 turns of the outgoing phase and is told to "incorporate" the previous summary (`infra/ai/graph/nodes/phase-summary.node.ts:15-16,28-38`), i.e. a rolling summary — the pattern ADR-0010 explicitly rejected for contextual drift.
- It is fire-and-forget from `transitionGuardNode` and from the router; the race is acknowledged in a comment (`infra/ai/graph/conversation.graph.ts:116-121`; `router.node.ts:52-54`).
- `getLatestSummary` is per user, not per phase or episode (`drizzle-conversation-context.service.ts:85-93`), so a summary of the registration chat is what a training turn sees.

### 1.3 Tool → state propagation via mutable per-user maps (VERIFIED)

- Every subgraph owns `PendingRefMap`s keyed by `userId`; tools write, `extractNode` reads and deletes (`chat.subgraph.ts:45,99-100`; `session-planning.subgraph.ts:66-67,129-133`; `training.subgraph.ts` `currentSessionIds`). Training tools resolve the session id from such a map (`tools/training.tools.ts:84-85`).
- This exists because ADR-0007 §6 rejected `Command` after an attempt with `Command({resume})`. LangGraph 1.1.5 in `node_modules` supports tools returning `Command({update})` through `ToolNode` (`@langchain/langgraph/dist/prebuilt/tool_node.js` handles `Command`), and `contextSchema` for run-scoped, non-checkpointed data (`dist/graph/state.d.ts`). The workaround is no longer needed.
- Nothing serialises concurrent runs for the same user: `chat.routes.ts:80-82` invokes the singleton graph per request; the bot dispatches every `message` event concurrently (`apps/bot/handlers.ts:56`). Two overlapping runs on one `thread_id` share the maps and race on the checkpoint. **HYPOTHESIS**: rare in practice (Telegram users type one message at a time), but it is the failure mode behind "phantom" transitions when a user double-sends; confirm by grepping logs for two `POST /api/bot/chat` with the same `userId` within one run's latency window.

### 1.4 `user` is checkpointed but never trusted (VERIFIED)

`user` is a durable channel (`conversation.state.ts:28-31`), yet the router reloads it (`router.node.ts:30`), every `agentNode` reloads it (`registration.subgraph.ts:56`, `plan-creation.subgraph.ts:64`), and every `extractNode` reloads it again (`chat.subgraph.ts:96`). It is a stale cache stored in the wrong tier.

### 1.5 Prompts are inline template strings; no versions, no composition contract (VERIFIED)

- Each phase prompt is a 60–300 line template literal inside a node file (`nodes/chat.node.ts:55-78`, `nodes/session-planning.node.ts:9-133`, `nodes/training.node.ts:11-115`). Cross-cutting directives are functions concatenated in fixed order by `composeDirectives` (`prompt-directives.ts:109-128`) — a good seed for a composition system, but unversioned and without a section model.
- Russian user-facing literals live in code paths (`prompt-directives.ts:55-58,99`; `training.subgraph.ts` error `AIMessage`s "Произошла техническая ошибка…"; `session-planning.node.ts` off-topic examples). Language policy is otherwise "respond in user's language" (`languageDirective`).
- Nothing records which prompt produced which answer. `LLMLogHandler` logs a replay payload only at `debug` (`model.factory.ts:63-79`); `conversation_turns` has no `run_id`, `prompt_version`, model, tokens, or tool-call columns (`infra/db/schema.ts:75-95`). **The owner cannot tell whether a prompt change made the bot better or worse** — there is no dataset, no judge, no baseline; CI runs unit tests with the model mocked to a constant `AIMessage` (`.github/workflows/ci.yml` → `npm run test:unit`; `graph/__tests__/conversation.graph.unit.test.ts:15-21`).

### 1.6 Error model is ad hoc (VERIFIED)

- Training uses string prefixes `LLM_ERROR:`/`SYSTEM_ERROR:` plus a retry budget of 1 (`tools/training.tools.ts:59-65`; `training.subgraph.ts` `LLM_ERROR_RETRY_BUDGET`); the dedup node returns `Error: …` (`dedup-tool-node.ts:47-50`); chat/registration use plain `ToolNode` with no policy. `invokeWithRetry` patches empty responses with a system nudge (`invoke-with-retry.ts:27-45`) in three subgraphs but not in chat/registration.
- The route converts any failure into HTTP 500 with `details: error.message` (`chat.routes.ts:92-95`); the bot then shows a generic English apology (`handlers.ts:161`). Provider outages, tool bugs, and LLM misbehaviour are indistinguishable to the client and to logs.

### 1.7 Legacy LLM path still alive beside the graph (VERIFIED)

- `LLMService` (JSON mode, `infra/ai/llm.service.ts`) is consumed only by `TrainingService.createPlanFromPrompt/getNextSessionRecommendation/recommendForSession/generateFreeformRecommendation` (`domain/training/services/training.service.ts:134,181,211,668`), which are reachable only from the frozen mini-app routes `app/routes/app/plan.routes.ts:50` and `app/routes/app/session.routes.ts:305`. It builds its own `ChatOpenAI` (`llm.service.ts:21-30`) bypassing `getModel()`, contrary to ADR-0007 guardrail 3.
- Dead with zero consumers: `PromptService` (registered `main/register-infra-services.ts:65`, never resolved), `domain/user/services/prompts/{plan-creation,session-planning,training}.prompt.ts` (978 lines), `domain/training/training-intent.types.ts` (imported only by the dead training prompt), `domain/training/plan-creation.types.ts`, `domain/user/ports/prompt.ports.ts` (`IPromptService`), and `session-planning.types.ts` JSON parsers (`parseSessionPlanningResponse`, only `SessionRecommendationSchema` is used by tools).

### 1.8 Doctrine drift (VERIFIED)

- `docs/domain/conversation.spec.md` still specifies `[PHASE_ENDED]` markers, `jsonMode`, `getContext/reset/startNewPhase` (BR-CONV-005, -012, -013) — none exist. `docs/domain/ai.spec.md` documents `generateResponse/getDebugInfo/clearHistory` — none exist. `ARCHITECTURE.md:253-262` says the context port has 2 methods; it has 6 (`domain/conversation/ports/conversation-context.ports.ts:11-18`).
- INV-CONV-004 ("domain has no dependency on LangChain") is violated by `domain/conversation/graph/conversation.state.ts:1` importing `@langchain/langgraph`.
- `docs/CONVERSATION_CONTEXT_ARCHITECTURE.md` describes the pre-LangGraph orchestrator; it is now misleading and should be archived.

### 1.9 What is good and must be kept

Tool calling instead of JSON parsing; phase subgraphs with phase-scoped toolsets; PostgresSaver as phase-state source of truth; server-side guards in the training tool executor (ordering, batch dedup, correction tools, audit logs — ADR-0011); exercise vector search as a tool (ADR-0012); the `composeDirectives` seed; structured Pino logging with module loggers; the BUGS.md forensics discipline.

---

## 2. Decision summary

| ID   | Decision                                                                                                                                                                                                                                                | Replaces                                        |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| D-01 | One authoritative short-term memory: a `messages` channel in the **parent** graph state, checkpointed, containing tool calls and results. `conversation_turns` becomes an append-only transcript/run log (projection), never a prompt source.           | ADR-0005 window from DB; ADR-0007 §5            |
| D-02 | Thread lifecycle: `thread_id = userId` stays; **episodes** are managed inside state by a synchronous `compact` step (inactivity gap, committed phase transition, or budget overflow) producing independent per-episode summaries (max 3 kept).          | fire-and-forget rolling `phase-summary`         |
| D-03 | Deterministic context assembly with a per-phase token budget, one assembler for all phases, block order fixed and versioned.                                                                                                                            | per-subgraph ad hoc assembly                    |
| D-04 | Split durable state (checkpointed) from run context (`contextSchema`, not checkpointed). `user`, `userMessage`, `responseMessage` leave durable state.                                                                                                  | `conversation.state.ts`                         |
| D-05 | Tools update state by returning `Command({update})`; delete `PendingRefMap`. Session id and user id reach tools via run context.                                                                                                                        | ADR-0007 §6 closure refs                        |
| D-06 | Topology: `prepare → route → <phase subgraph> → commit`. One `buildPhaseSubgraph(PhaseSpec)` factory; one shared tool executor with per-phase policy.                                                                                                   | five hand-written subgraphs                     |
| D-07 | Transition matrix and guards are data in `domain/conversation` (pure), side effects only in `commit`.                                                                                                                                                   | inline matrix in `conversation.graph.ts:98-104` |
| D-08 | Structured `ToolOutcome` envelope + graph-level error policy + typed failures to the route (503 with fallback text, never 500 with internals). User-facing strings live in a message catalog keyed by language.                                         | prefixes, hardcoded Russian                     |
| D-09 | Prompts are versioned modules (`infra/ai/prompts/<phase>/vN.ts`) composed from versioned directive modules into a `PromptSpec` (ordered, id'd sections). Every run records `promptVersions`.                                                            | inline templates                                |
| D-10 | One `LlmGateway` port (`chat`, `structured`) over `getModel(profile)`; per-phase model profiles from config. Delete `LLMService`, `PromptService`, dead prompts/parsers now; **retire** both legacy mini-app LLM endpoints (410) — no migration (OQ-1). | legacy path                                     |
| D-11 | Every run writes a `conversation_runs` row (ids, phase, prompt versions, model, tokens, latency, tool calls, outcome). This is the source for datasets and regression baselines.                                                                        | nothing                                         |
| D-12 | Per-thread serialisation of runs (in-process keyed mutex; single instance) and a bot watchdog that exits on fatal polling errors.                                                                                                                       | none                                            |
| D-13 | Domain boundary restored: LangGraph types live in `infra/ai`; domain owns phases, transitions, ports, prompt-context types. Stale docs reconciled or archived.                                                                                          | INV-CONV-004 violation                          |
| D-14 | Capability enablers, scoped by the vision: user facts (ADR-0009), muscle-centric progress blocks (BUG-005 plan), structured plan draft in state. **Cut**: vector retrieval over conversation history, proactive push, topic-based thread detection.     | —                                               |

Each decision is expanded below with invariants (`INV-LLM-###`), business rules (`BR-LLM-###`) and rejected alternatives.

---

## 3. State, memory and thread lifecycle (D-01, D-02, D-03, D-04)

### 3.1 Memory tiers (the one story)

| Tier                 | Holds                                                                                                                    | Lives in                                                  | Written by                | Bounded by          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- | ------------------------- | ------------------- |
| Working              | messages of the current run (agent ↔ tools loop)                                                                         | subgraph `messages` (inherits parent channel)             | agent/tools nodes         | recursion limit     |
| Episode (short-term) | messages of the current episode incl. tool calls/results, `episodeSummaries[]` (≤3), `phase`, `activeSessionId`, `draft` | parent state, PostgresSaver, `thread_id = userId`         | `commit`, `compact`       | token budget (D-03) |
| Long-term            | profile, plans, sessions, sets (progress); `user_facts`; episode summaries mirrored to DB                                | Postgres domain tables                                    | domain services via tools | schema              |
| Transcript / runs    | every message and every run's metadata                                                                                   | `conversation_turns` (+ new columns), `conversation_runs` | three writers: `commit`; the run adapter (inbound `human` row, failed run, `system_note`s); `DrizzleSummaryService` (mirrored `summary` row) | retention policy |
| API exchange         | the exact request sent to the model and the answer received, per invocation                                              | `llm_calls`, `prompt_blobs`                               | the LLM callback handler (`LLMLogHandler`) | retention policy (BR-LLM-011) |

INV-LLM-001: The prompt's dialogue history is derived only from the checkpointed `messages` channel; no node reads `conversation_turns` to build a prompt.
INV-LLM-002: Every tool call and tool result of a completed run is present in `messages` until compacted; compaction is the only way messages leave the channel.
INV-LLM-003: Long-term facts about the user are never inferred from `messages` at prompt time; they are read from domain tables or `user_facts`.

### 3.2 Durable state vs run context

Durable state (checkpointed; parent graph):

```
phase: ConversationPhase                 // last-write
activeSessionId: string | null           // last-write
messages: BaseMessage[]                  // messagesStateReducer (supports RemoveMessage)
episodeSummaries: EpisodeSummary[]       // last-write, max 3, oldest first
episodeStartedAt: ISO string             // last-write
lastUserMessageAt: ISO string | null     // last-write
pendingTransition: TransitionRequest|null// last-write; reset by prepare
draft: PlanDraft | null                  // last-write (D-14, plan iteration)
```

Run context (`contextSchema`; provided per invoke; never checkpointed):

```
runId, userId, user (loaded once in prepare), now, client: 'telegram'|'webapp',
trigger: 'user_message'|'system', promptVersions (filled by assembler), modelProfile
```

Run output: every non-empty `AIMessage` text of the run, in order, joined with a blank line (text written alongside tool calls included; amended 2026-09-20, BUG-018 / AC-CC-3), plus `phase`. No `responseMessage` channel. Rationale for dropping `user` from state: it is reloaded 3× per turn today (§1.4); a checkpointed copy only adds staleness.

Rejected: keeping `user` in state "for the LLM to see it" — the assembler renders profile from run context; a per-run load is one indexed SELECT.

> **Amendment 2026-09-18** (P3 implementation, owner-approved at close-out): `user` is
> loaded by the **conversation-run adapter** before `invoke` — LangGraph's `context` is
> caller-provided and immutable inside the graph, so no node can fill it (`prepare` only
> validates/uses it). Run context additionally carries `metrics` (the per-run
> `RunMetricsCollector`); the identity fields (runId, userId, user, now, client, trigger)
> are immutable inside the graph and the collector is the one mutable accumulator, written
> only via its methods. `promptVersions` is rendered by `commit` via
> `promptVersionsForPhase` and `modelProfile` is deferred to P4 — neither rides in run
> context. Pinned by `run-context-propagation.unit.test.ts` (context reaches parent,
> subgraph and tool).

> **Amendment 2026-09-26 (transition hand-off, plan `transition-handoff` / roadmap U5, owner-approved
> 2026-09-26):** when `TRANSITION_HANDOFF_TARGETS` lists the target phase, a transition is **answered by
> the phase it leads to, in the same run** (at most one hop). Run output then carries only the texts
> produced **after the hop boundary** (`ctx.hopBoundaryIndex`); the outgoing phase's text written alongside
> the hand-off tool call (the carrier) is emptied, so the user receives one reply, from the last phase.
> Without a hop the AC-CC-3 rule above is unchanged. Run context gains per-run hop facts —
> `phasePath`, `hopping`, `hopBoundaryIndex`, `hopTransition` — mutated only by `commit`; like
> `metrics`, they never enter the checkpoint.

**Amendment 2026-09-21 (manual compaction, `/compact`):** compaction gained a fourth trigger, `manual`, reachable only through the bot's `/compact` command → `POST /api/bot/chat/compact` → `ConversationRunPort`, under the same per-user run mutex, as a compact-only pass through the graph (no agent, no commit, no course check, no transcript writes, `lastUserMessageAt` untouched). It differs from the three automatic triggers in exactly two ways, both deliberate. **It keeps no tail:** the keep-recent rule of the 2026-09-20 amendment protects the user from a *surprise* truncation (BUG-018), and an explicit request is not a surprise — so the whole channel is foldable. That also means the manual pass must not use `splitEpisode`'s history/current split: a manual run appends no `HumanMessage`, so cutting at the last human message would leave the user's freshest turn unfolded and, in a short conversation, nothing to fold at all. The automatic paths keep that split and its one-human-per-run invariant untouched. **It fails loudly:** when the summariser fails, the manual pass throws and removes nothing, where an automatic trigger still trims without a summary (BR-LLM-004) — an automatic trigger fires inside a reply the user is waiting for, while a manual one has no reply to protect and must never answer "folded into memory" over a silently dropped conversation. The min-turns / min-tokens guard applies to both, so a too-short conversation is a clean no-op with no model call.

**Amendment 2026-09-21 (course check, wave B; decided without the owner — see the plan's decision table, reversible):** `prepare` gained one more optional step, the **course check**. It is a single structured call on its own cheap profile, fired **by event, never per turn**: the inputs' fingerprint changed (the active fact set, the stated goal, the phase, the active plan, plus any expired `ask_once` fact now due its one question) or the first run after a long gap. It returns a typed **directive** — the current vector in one line, the constraints in force, the questions to ask now, the facts it suspects are stale — which persists in graph state and renders as one prompt block until the fingerprint moves. An ordinary turn therefore costs exactly what it cost before: the stored directive rides, and no call is made. A failed or malformed call never touches the run: the previous directive keeps rendering and the failure is recorded as `{fingerprint, at}`, so the same fingerprint is not retried until `COURSE_CHECK_RETRY_COOLDOWN_MINUTES` has passed — a provider outage makes the system quieter, not chattier. The layer has an on/off switch, and with it off the graph behaves exactly as before.

**Expiry is now performed, not merely observed (same amendment):** the course-check step is the one place that acts on a lapsed TTL. An expired `ask_once` fact becomes one question in the directive and is then archived `expired`, so it is asked exactly once; an expired `forget` fact is archived `expired` silently; and a fact whose expiry is older than `COURSE_CHECK_EXPIRY_ASK_WINDOW_DAYS` (default 7) is archived silently whatever its flag, because asking about a months-old tweak is noise. The archive keeps the row in every case — that history is what any future recurrence counting will read. `getForPrompt` / `getConstraints` are unchanged and still exclude expired and archived rows.

### 3.3 Episode lifecycle (thread lifecycle)

`thread_id` remains `userId` (stable, trivially discoverable, `clear-context` remains `checkpointer.deleteThread(userId)` instead of raw SQL on three tables — `chat.routes.ts:41-43`).

An **episode** is a contiguous span of `messages`. `prepare` runs `compact` before the first LLM call of a run when any of:

- BR-LLM-001 (inactivity): `now - lastUserMessageAt ≥ EPISODE_GAP` (default 3 h, from ADR-0010) and `messages` non-empty.
- BR-LLM-002 (phase boundary): the previous run committed a phase transition (flag set by `commit`).
- BR-LLM-003 (budget): estimated tokens of `messages` exceed the phase history budget (D-03).

`compact` is synchronous and deterministic: it summarises the messages being removed into **one new `EpisodeSummary`** (independent, not merged with older ones — per ADR-0010 rationale), keeps the last 3 summaries, and emits `RemoveMessage`s for the compacted range. For BR-LLM-003 it removes the oldest whole turns (a turn = human message through the following final AI message, never splitting a tool-call/tool-result pair) until under budget. On summariser failure it falls back to trimming without a summary and logs `warn` (graceful degradation, BR-LLM-004).

**Amendment 2026-09-20 (BUG-018, owner-approved):** Compaction at any trigger (inactivity gap, phase transition, budget) summarises only messages older than the last `EPISODE_KEEP_TURNS` turns (default 6), which stay verbatim; a part too short to summarise is kept, never dropped (supersedes D-B's trim-without-summary). After a gap longer than `EPISODE_GAP_HOURS` a time-gap note precedes the new user message. The user receives every assistant text of the run. The standard summarise-older / keep-recent pattern.

**Amendment 2026-09-30 (`prompt-caching`, BUG-051, owner-approved at close-out):** with explicit prompt caching on
(`LLM_PROMPT_CACHE=anthropic`) BR-LLM-003 is **deferred while the cache is warm** — the user's previous message is
younger than the cache TTL (`LLM_PROMPT_CACHE_TTL`) — and the estimated conversation (history + current turn;
the stable prefix it rides on is excluded) is under
`LLM_CONTEXT_HARD_CAP_TOKENS` (default 60 000 estimated). A compaction rewrites the cached prefix (one full write at
1.25× plus a summariser call), while the history it would remove is read from cache at 0.1×; mid-workout it rarely
pays back, and it drops conversational detail early. Over the cap, after the TTL, and for BR-LLM-001/002 the rule is
unchanged. One warm predicate and one cap measure serve the compact step and the assembler
(`infra/ai/context/cache-warmth.ts`). With `LLM_PROMPT_CACHE=off` nothing changes.

**Amendment 2026-09-21 (fact lifecycle wave A; decided without the owner — see the plan's decision table, reversible):** the summariser's structured output gained a sixth field and compaction gained a fact-writing contract. The schema is now `{ topics[], decisions[], userState[], trainingFeedback[], openItems[], factOperations[] }` (summariser v4; v3, with its blind `facts[]` list, stays beside it). The summariser is shown the user's known **active** facts with their ids and returns operations on them — `add | confirm | update | retract` — instead of restating them into a blind upsert: `confirm` moves the counter only and never rewrites stored text (D-C), `update` supersedes the old row and links the new one, `retract` archives with a reason. Compaction applies each operation independently, one try/catch per operation, so a refused or malformed operation leaves the rest of the batch, the episode summary and the compaction result unchanged (D-E). **Two clocks:** every date written to a fact uses the run clock (`ctx.now`), while the *evidence* clock — what a user closure is compared against — is the compacted episode's newest user message (`state.lastUserMessageAt`, which at compaction still holds the previous run's stamp). Without that split, summarising an old episode would resurrect a fact the user closed after it. Facts extracted at compaction cite the mirrored summary turn as their `source_turn_id`, which is also their time anchor.

**Amendment 2026-09-27/28 (BUG-040; plan `fact-provenance`, replaced by plan `fact-verification` on the owner's decision 2026-09-28):** when the summariser returns a mutating fact operation, compaction makes one more structured call — the fact verifier (`fact-verifier` v1, profile `summarizer`, schema `fact_verdicts_v1`) — and applies only the `add`/`update`/`retract` operations it marks as stated or confirmed by the user; a verifier failure skips them all (fail closed). `confirm` is exempt; a skipped operation is handled like any other refused one (D-E). Rule and rationale: ADR-0009, amendment 2026-09-27/28.

The summariser uses the `LlmGateway.structured` call with schema `{ topics[], decisions[], userState[], trainingFeedback[], openItems[] }` and the ADR-0010 "facts only, no style" instruction; summary text is rendered from that structure (deterministic, evaluable). Summaries are mirrored to `conversation_summaries` (user_id, episode_id, phase_at_end, structured json, created_at) for analytics and eval datasets; the prompt reads them from state, not from the table.

Rejected alternatives:

- New `thread_id` per episode: requires a `current_thread` lookup table, breaks `clear-context` simplicity, and LangGraph offers nothing extra for it. The in-state episode gives the same isolation.
- Asynchronous summary (current): verified race; the first message after a long gap is exactly when the summary matters.
- Rolling summary (current prompt): contextual drift; ADR-0010 already rejected it.
- Topic-based boundaries: extra LLM call per message, not justified.

Checkpoint growth (**HYPOTHESIS**: `checkpoints` rows grow by ~1 parent + ~1 per subgraph step per turn and are never pruned; `cleanup-orphan-checkpoints.ts` addresses only deleted users). Confirm with `SELECT thread_id, count(*) FROM checkpoints GROUP BY 1 ORDER BY 2 DESC LIMIT 5;`. Policy (BR-LLM-005): nightly job deletes checkpoints older than 14 days except the latest per `(thread_id, checkpoint_ns)`; checkpoint blobs are not the transcript of record (that is `conversation_turns`).

### 3.4 Deterministic context assembly and token budget

One function, `assembleContext(phaseSpec, state, ctx): { messages: BaseMessage[]; promptVersions; budgetReport }`, in `infra/ai/context/`. Output order is fixed:

1. `SystemMessage` — rendered `PromptSpec` for the phase (identity, phase task, rules, tools, directives). Versioned (D-09).
2. `SystemMessage` — **long-term blocks**: `## User Facts` (D-14), `## Previous episodes` (≤3 summaries, oldest first).
3. `SystemMessage` — **domain blocks** for the phase (profile, plan, session state, muscle recovery, previous performance). Each block is a pure `render(data) → {id, text, tokens}` with a declared max token share; data loaders are declared in the `PhaseSpec` and run in parallel.
4. `messages` — the episode history after `trimMessages` to the history budget (strategy `last`, `startOn: human`, `includeSystem: false`, keep tool pairs intact).
5. In-flight messages are already inside `messages` (they are the same channel) — no separate splice.

> **Amendment 2026-09-27 (`now-line-last`, owner-approved at close-out).** Two messages ride with the
> current turn, between the history (4) and the current `HumanMessage`, in this order: the time-gap
> note (AC-CC-2, after an `EPISODE_GAP_HOURS` pause — and, with `LOAD_PLAN_BREAKS` on, `block.time_gap` v2 also
> for a training break of more than 7 days with no message gap, carrying the tier line and the one-time reason
> question; plan `load-plan` D9, recorded 2026-10-01 for the owner's review) and the **`NOW` line** (`CURRENT_TIME_V1`,
> BUG-032, every call) — `… history → [gap note] → NOW → current`. `NOW` is no longer part of block 1:
> it changes every minute, and as block 1's last section it kept everything after it (long-term and
> domain blocks, history) out of the provider's prompt cache. Both survive the D-D floor and are not
> budgeted. Their versions are stamped in `prompt_versions` (D-09): `block.current_time` on every run,
> `block.time_gap` on runs that sent the note. Runs recorded before 2026-09-27 carry the NOW version
> as `directive.current-time` instead.

> **Amendment 2026-09-30 (`prompt-caching`, BUG-051, owner-approved at close-out) — supersedes the message
> layout above and the `now-line-last` placement.** Probed on the OpenRouter → Anthropic route: every
> `SystemMessage`, wherever it sits, is hoisted into the provider's single system prompt, so any per-turn system
> text changes the whole cached prefix. The assembler now sends:
>
> 1. **one stable `SystemMessage`** — block 1, `## User Facts`, `## Course Directive`, `## Previous episodes`,
>    joined in that order (they change only on a fact change, a directive change or a compaction);
> 2. the episode history;
> 3. the current `HumanMessage`, which in the **request only** carries a leading `<context>…</context>` text part:
>    the domain blocks (block 3), the time-gap note and the `NOW` line. The checkpointed message keeps the raw user
>    text, so history never accumulates old context or old timestamps;
> 4. in-flight messages; the post-tool nudge is a text part appended to the last `ToolMessage`, never a
>    `SystemMessage`.
>
> No `SystemMessage` follows the first one (AC-PC-2). Phase prompts state where the context arrives
> (`prompts/phases/context-location.ts`). With `LLM_PROMPT_CACHE=anthropic` two `cache_control` breakpoints are
> set (`context/cache-breakpoints.ts`): the last part of the stable system message and the last content part of
> the last history message; the history breakpoint moves forward every turn, so only the new turn is written
> (1.25×) and everything before it is read (0.1×). History trimming is done by `trimHistory` (LangChain
> `trimMessages`), subject to the warm-cache exception below.

Budget (per phase, in `PhaseSpec.budget`, tokens estimated with a fixed estimator so results are reproducible offline):

| Phase            | system | long-term | domain | history | output reserve |
| ---------------- | -----: | --------: | -----: | ------: | -------------: |
| registration     |   2.5k |        1k |     1k |      6k |           1.5k |
| chat             |     3k |      1.5k |     2k |      8k |             2k |
| plan_creation    |     4k |      1.5k |     2k |     12k |             4k |
| session_planning |     5k |      1.5k |     6k |      8k |             3k |
| training         |     5k |      1.5k |     6k |      8k |             2k |

Numbers are initial defaults to be tuned with the eval harness; the invariant is the mechanism, not the values. INV-LLM-004: the assembler never drops or truncates block 1; over-budget is resolved by (a) trimming history, (b) reducing domain block depth (e.g. 5 → 3 sessions), (c) dropping oldest episode summary — in that order, and the `budgetReport` is logged per run. **HYPOTHESIS**: today's session-planning system prompt alone is 6–10k tokens (full plan JSON + 5 sessions + recovery + ~130 lines of instructions); measure with the estimator in P2 before choosing values.

> **Amendment 2026-09-30 (`prompt-caching`, owner-approved):** INV-LLM-004's resolution order (and every cut in
> `resolveBudget`) is skipped while the prompt cache is warm and the estimated conversation (history + current turn) is under
> `LLM_CONTEXT_HARD_CAP_TOKENS` — any cut would rewrite the cached prefix. Block 1 is still never cut. Same warm
> predicate and cap measure as the BR-LLM-003 amendment in §3.3.

> **Amendment 2026-10-04 (coach-simplification I1, owner-approved D14) — the training phase.** Training has its own
> layout; every other phase keeps the 2026-09-30 one. `PhaseSpec.memory: 'workout'` (training only; default
> `'episodes'`) selects it:
>
> 1. **system** = the phase prompt (`TRAINING_COACH`, `phase.training` v15, ≤ 3 050 chars — raised from 2 500 for the weight-progression principle, owner-approved 2026-10-08, plan coach-quality-proof T4) + `# Profile`: the user
>    line and the user facts rendered compact — one per category and muscle group, physical constraints first,
>    `break` hidden, no dates or confirmation counts. Facts created during this workout are left out, so the system
>    message stays cache-stable. The profile is part of block 1 and is never cut.
> 2. **per-turn context** (`<context>` part of the current message) = `# Today` (plan, logged sets, planner warnings
>    and notes, state lines: the check-in on the first training turn, `Reported today`) + `# History` (the last three
>    performances per exercise, trend, loads used, habit line) + the time-gap note when due + `NOW`.
> 3. **messages** = this workout only, from the message that started the session.
>
> The long-term block (`## User Facts`), the course directive and the episode summaries are not sent to training;
> compaction and the course check still run. The `longTerm` budget does not apply to training, so INV-LLM-004's
> facts and summaries steps have nothing to cut there; training's `history` budget is 16k. The `block.time_gap`
> v2 path of the 2026-09-27 amendment was removed with `LOAD_PLAN_BREAKS` (I1); the gap note is v1 for every phase.

Training's "history as a system text block" is replaced by the same message channel for all phases; the anti-"act on past messages" protection moves to (i) the `=== TOOL EXECUTION RESULTS ===` block, which stays, and (ii) an eval rubric criterion (TR-4 in the eval spec) instead of a structural hack.

Rejected: per-phase bespoke assembly (current); token counting via provider API (adds latency and provider coupling); no budget (current).

---

## 4. Graph topology, tools and transitions (D-05, D-06, D-07)

### 4.1 Parent graph

```
START → prepare → route ──Command(goto=phase)──▶ <phase subgraph> → commit → END
                    └──Command(goto=commit) for short-circuit replies (session ended, recovery)
```

- `prepare`: load `user` into run context; reset `pendingTransition`; run `compact` (BR-LLM-001..003); run phase safety sync (today's router logic at `router.node.ts:39-93` — keep the behaviour, move the strings to the catalog).
- `route`: pure function of `(state.phase)`; uses `Command` with `ends` declared (as now).
- `<phase subgraph>`: built by `buildPhaseSubgraph(spec)` — `agent → (tools | finalize)`; `tools → agent`; `finalize → END`. `finalize` no longer re-reads the user or consumes maps; it validates that the final `AIMessage` has non-empty text (else applies the post-tool nudge once — today's `invokeWithRetry`) and returns nothing else.
- `commit` (replaces `persist + transition_guard + cleanup`): (1) append run's new messages to `conversation_turns` and write `conversation_runs`; (2) evaluate `pendingTransition` against the matrix and guards (§4.3); (3) execute side effects (session activation/completion as in `cleanupNode`, `conversation.graph.ts:127-151`); (4) set `phase`, set the compaction flag for the next run. Failures in (1) must not fail the reply (BR-CONV-007 kept) but are logged at `error`, not `warn`.

Subgraphs share the parent's `messages` channel (same key in both schemas), so the working tier is the episode tier — one channel, one reducer. Subgraphs are compiled without their own checkpointer (unchanged); only the parent checkpoints.

> **Amendment 2026-09-26 (transition hand-off, U5, owner-approved 2026-09-26):** with the flag on, the
> parent graph may loop once: `… → commit ──(accepted hand-off, no hop yet)──▶ route → <next phase
> subgraph> → commit → END`. The phase subgraph gains a third exit, `tools → handoff → END`, taken when a
> tool registered an accepted hand-off; it skips `finalize` (the outgoing phase owes no reply). The looping
> `commit` projects the run's messages incrementally and writes **no** run row — the final `commit` writes
> the single row; a `commit` without its own transition keeps the incoming `compactReason` and
> `activeSessionId`. The accept/refuse decision is one predicate, `isAcceptedHandoff(…, alreadyHopped)`
> (`graph/handoff.ts`), shared by the executor, `afterTools` and `commit`. With the flag off the topology
> above is exactly as written.

> **Amendment 2026-09-18** (P3 implementation, owner-approved at close-out): step (3) of
> `commit` is realised as the typed `PhaseTransitionCommitted` event
> (`domain/conversation/events.ts`) delivered to an ordered list of **awaited**
> `TransitionHandler`s (`onTransition: TransitionHandler[]`); one failing handler is
> logged at `error` and skipped, the reply never fails (BR-CONV-007 spirit). P3 handlers:
> `session-lifecycle` (activation/completion) and `legacy-phase-summary` (deleted in P4).
> The compaction flag joins the handler list in P4. `prepare` does not load `user`
> (see the §3.2 amendment — the adapter does); the post-tool nudge/empty-reply retry lives
> in the shared agent node, and `finalize` returns `{}` in P3 (the reply is the last
> `AIMessage` in state).

### 4.2 `PhaseSpec` — the one place a phase is defined

```
PhaseSpec {
  name: ConversationPhase
  prompt: PromptModule                       // D-09, versioned
  tools: ToolFactory[]                       // built with deps at composition root
  toolPolicy: { ordering?: PriorityMap; dedup?: DedupRule[]; llmErrorBudget: number; availability?: (state, ctx) => toolName[] }
  contextBlocks: ContextBlockLoader[]        // D-03 domain blocks
  budget: TokenBudget
  modelProfile: 'default' | 'planning' | 'training' | ...
}
```

The five phases become five `PhaseSpec` objects plus one factory. The current training-specific behaviours map onto policy fields: priority ordering (`TOOL_PRIORITY`), batch dedup of `log_set`, `search_exercises` dedup, dynamic tool availability (`training.subgraph.ts` "Dynamic tool filtering"), error budget. The shared tool executor implements all of them once (it replaces `ToolNode`, `dedupToolNode`, `sequentialToolNode`).

> **Amendment 2026-09-30 (`prompt-caching`, owner-approved):** `toolPolicy.availability` is removed — a phase
> always binds all its tools in a stable order, because a tool list that changes mid-exercise misses the whole
> prompt cache (tools lead the cached prefix). BUG-008 Plan A's rule (no `delete_last_sets` / `update_last_set`
> before the current exercise has a set) is now a refusal returned by those tools (`tools/set-preconditions.ts`,
> a `user_error` the model relays; it does not spend `llmErrorBudget`).

INV-LLM-005: Adding a phase means adding a `PhaseSpec`, its prompt module, its tools, and a row in the transition matrix — no edits to the graph builder.

> **Amendment 2026-09-18** (P3 implementation, owner-approved at close-out): the P3
> `PhaseSpec` carries `prompt`, `tools`, `toolPolicy` and a `loadContext` loader that
> yields the phase's render data (training reads the session through it). `contextBlocks`
> (D-03 domain blocks) and `budget`/`modelProfile` are deferred to P4's context-budget
> plan — the P3 context assembly remains the P2 assembler fed by the loader.

### 4.3 Transitions

`domain/conversation/transitions.ts` exports the matrix (today's `allowed` map, `conversation.graph.ts:98-104`) and guard predicates as pure functions over `(state, ctx)` with typed reasons (`{ ok: true } | { ok: false, reason: 'not_allowed' | 'no_active_session' | ... }`). Tools request transitions by returning a `ToolStateUpdate` with `pendingTransition` (see the §4.4 amendment). `commit` decides. Guards remain server-side (BR-CONV-015/016/017/018 keep their IDs).

BR-LLM-006: A transition committed in run N takes effect in run N+1's `route`; the reply of run N is produced by the outgoing phase (unchanged from today) — the eval rubric requires that reply to announce the hand-off.

> **Amended 2026-09-26 (U5, owner-approved):** BR-LLM-006 holds for every transition whose target is **not** in `TRANSITION_HANDOFF_TARGETS`. For a listed target the transition takes effect in the **same** run (one hop at most) and the reply is produced by the **incoming** phase; the outgoing phase's tool result tells it not to write to the user.

### 4.4 Tools

- Tools are pure adapters over domain services (unchanged principle). They receive `userId`, `activeSessionId`, `runId` from `config.configurable`/run context (LangGraph passes `config` to tools; today only `userId` is passed — `chat.subgraph.ts:78-80`).
- State updates: tools return a `ToolReturn` — the `ToolOutcome` plus an optional
  `ToolStateUpdate` partial (`domain/conversation/tool-outcome.ts`); the **shared executor**
  is the single place that applies the update to state and serialises the outcome to the
  `ToolMessage`. Implemented without LangGraph `Command` in P3: `ToolStateUpdate` is a plain
  domain type, so tools stay LangGraph-free and the executor maps them (ADR-0007 guardrail 2
  therefore stands as written; `Command({update})` was verified possible but not used —
  the plain-type path keeps the tool contract testable without a graph).
  > _Amendment 2026-09-18, owner-approved at close-out._
- Every tool returns a `ToolOutcome` (§6) which the executor serialises to a `ToolMessage` in a fixed textual shape the prompts and evals can rely on.

Rejected: a single flat agent with all tools and a "phase" instruction — phase-scoped toolsets are the main defence against the ADR-0011 incident class (a chat model that cannot see `log_set` cannot log phantom sets).

---

## 5. Prompt architecture (D-09)

### 5.1 Layout

```
apps/server/src/infra/ai/prompts/
  directives/            identity.v1.ts, formatting.telegram.v1.ts, formatting.plain.v1.ts,
                         language.v1.ts, timezone.v1.ts, name-usage.v1.ts, tool-reply.v1.ts,
                         time-reference.v1.ts, greeting.v1.ts, memory-usage.v1.ts,
                         language.v2.ts (BUG-036)
  blocks/                injected fragments that are neither phase prompt nor directive — incl.
                         current-time.v1.ts (BUG-032, U5; moved from directives/ by now-line-last,
                         2026-09-27) and time-gap.v1.ts (AC-CC-2), the two messages riding with current
  phases/
    registration/ v1.ts ... vN.ts, index.ts (exports current)
    chat/ ...
    plan_creation/ ...
    session_planning/ ...
    training/ ...
  summarizer/ v1.ts
  judge/                 (eval judge prompts — see PROMPT_EVAL_FRAMEWORK.md)
  compose.ts             PromptSpec → SystemMessage text, section ids preserved as headers
```

### 5.2 Contract

```
PromptModule {
  id: string             // 'phase.session_planning'
  version: string        // 'v3' — bump on ANY wording change
  directives: DirectiveModule[]        // each has id + version
  render(ctx: PromptContext): Section[]  // pure; no I/O; no Date.now() (now comes from ctx)
}
Section { id: string; text: string; required: boolean }
promptVersions = { 'phase.session_planning': 'v3', 'directive.formatting.telegram': 'v1', ... }
```

BR-LLM-007: `render` is pure and deterministic given `PromptContext`; unit tests snapshot the rendered text per version.
BR-LLM-008: Any wording change creates a new version file; old versions stay until no baseline references them (eval spec §6). The composite `promptVersions` map is recorded on every run (`conversation_runs`) and in the LLM `info` log line.
BR-LLM-009: No natural-language literal addressed to the user may live outside prompt modules or the message catalog (`infra/ai/messages/<lang>.ts`). Examples inside prompts are allowed in any language but must be marked as examples.
BR-LLM-010: The formatting directive is selected by `ctx.client` (Telegram HTML vs plain/markdown) — the first mini-app constraint (§9).

`composeDirectives` becomes `compose(spec)`; its current fixed order is preserved as the v1 order.

Rejected: external prompt registry/SaaS (adds a vendor to a BYOK solo project; the repo + versions + run log give the same traceability); a templating language (renders are TypeScript functions already; snapshots make them testable).

---

## 6. Error model (D-08)

```
ToolOutcome =
  | { ok: true;  summary: string; data?: unknown; stateUpdate?: Partial<State> }
  | { ok: false; kind: 'user_error' | 'llm_error' | 'system_error'; message: string; hint?: string }
```

- `user_error`: valid call, business rule says no (e.g. delete more sets than exist). Model relays to the user; does not count against the error budget.
- `llm_error`: malformed or impossible arguments (invalid exercise id, duplicate batch). Counts against `toolPolicy.llmErrorBudget`; when exhausted, the executor emits a terminal `AIMessage` from the catalog (`tool_error_budget_exhausted`) and the run ends.
- `system_error`: infrastructure. Executor stops the loop immediately and raises `ToolSystemError` → graph-level handler.

> **Amendment 2026-09-18** (P3 implementation, owner-approved at close-out): P3 keeps the
> textual `SYSTEM_ERROR:` prefix in the tool surface (byte-identical to the old training
> loop; after a system error the remaining batch calls are skipped) and stops the loop via
> the error budget. The typed `ToolSystemError` raise and the run-level error mapping
> (503/409/500) move to P5 with the adapter's error model.

Graph-level (in the route/`ConversationService` wrapper around `graph.invoke`):

| Failure                                                | Mapped to                              | Client gets                                       |
| ------------------------------------------------------ | -------------------------------------- | ------------------------------------------------- |
| Provider error / timeout (OpenRouter 4xx/5xx, network) | `LlmUnavailableError`                  | HTTP 503 `{ error: { code: 'LLM_UNAVAILABLE' } }` |
| `ToolSystemError`                                      | `CoreError`                            | HTTP 500 `{ code: 'CORE_ERROR' }`, no internals   |
| Guard-blocked transition                               | not an error; logged `info`            | normal 200                                        |
| Concurrent run for the same thread (D-12)              | wait up to N s, else `ThreadBusyError` | HTTP 409 `{ code: 'THREAD_BUSY' }`                |

The bot maps codes to localized catalog messages (it already knows `language_code`). INV-LLM-006: no HTTP response body contains an exception message.

The empty-response nudge (`invokeWithRetry`) becomes part of the shared agent node for all phases (one retry, then the catalog fallback), removing the chat/registration inconsistency.

---

## 7. LLM access and the legacy path (D-10)

- The LLM access port is `LlmGateway { chat(messages, opts): { content }; structured<T>(schema, messages, opts): T }` in `domain/ai/ports/llm.gateway.ports.ts`. **Amendment (2026-09-16, shipped in P1):** the port speaks the domain's own `ChatMsg` and returns plain data — not the LangChain `AIMessage` this section originally worded it with — because the domain-purity invariant (§11, D-13 / INV-CONV-004) forbids `@langchain/*` in `domain/**`; the infra implementation (`infra/ai/llm.gateway.ts` over `getModel(profile)`) does the `ChatMsg`→LangChain conversion and flattens the response to text. No `jsonMode`. `structured` uses `withStructuredOutput` (available in `@langchain/openai` 1.x) with one retry on schema failure. **Amendment (2026-09-19, BUG-017, owner-approved at close-out of `structured-output-fenced-json`):** `structured` sends the same `json_schema` request `withStructuredOutput` would, but the gateway parses the answer itself — the whole content as JSON, else the body of a Markdown code fence, else the JSON value embedded in prose — validates it with the same schema, and retries once only when that fails. **Amendment (2026-09-19, owner-approved, `structured-output-json-object-mode`):** the request mode is chosen per LLM route by `LLM_STRUCTURED_OUTPUT_MODE` — `json_schema` (default; OpenRouter/Gemini enforce it) or `json_object` plus the JSON Schema in one trailing system message, for providers that ignore `json_schema` (the Z.AI endpoint accepts only `text`/`json_object`; its documented recipe); parsing and validation are the same in both modes, and the port is unchanged. Reason for the BUG-017 amendment: the SDK-side parse behind `withStructuredOutput` threw on a fenced answer (GLM via Z.AI) before any message existed, so nothing could be recovered, and LangChain retried that throw 6 more times per attempt; summaries and user facts were never produced on that route.
- `getModel(profile)`: profiles from config `LLM_MODEL`, `LLM_TEMPERATURE` (defaults) with optional `LLM_PROFILE_<NAME>_MODEL/_TEMPERATURE/_MAX_TOKENS` overrides. Rationale: the summariser and the judge want low temperature and possibly a cheaper model; training may want a different one than plan creation; **Amendment (2026-09-20, BUG-019):** the output cap and the reasoning depth are configuration, not constants — `LLM_MAX_TOKENS` (default 16384) and `LLM_REASONING_EFFORT` (`low|high|max|off`, default `low`, `off` omits the field for providers that reject it), both overridable per profile (`LLM_PROFILE_<NAME>_MAX_TOKENS` / `_REASONING_EFFORT`). Reason: GLM-5.3 always reasons and reasoning spends the same output budget, so the old hard-coded 4096 cap truncated answers into empty content. One instance per profile, built at the single `model.factory.ts` site.
- Delete now (zero consumers): `PromptService`, `IPromptService`/`PROMPT_SERVICE_TOKEN`, `domain/user/services/prompts/*`, `training-intent.types.ts`, `plan-creation.types.ts`, `parseSessionPlanningResponse` and `SessionPlanningLLMResponseSchema`, `InMemoryConversationContextService` (after tests are moved to the new port).
- `LLMService` and the four `TrainingService` LLM methods (`createPlanFromPrompt`, `getNextSessionRecommendation`, `recommendForSession`, `generateFreeformRecommendation`): **delete, do not migrate** (OQ-1, answered). `POST /api/app/plan` and `POST /api/app/session/:id/recommend` return `410 { error: { code: 'RETIRED' } }`. Rationale: the mini-app is a state visualization and control surface, not a conversational client (§9) — plan generation is a bot conversation, and "what do I do today" in the UI is deterministic (next session from the saved plan). Precondition before shipping the 410s: check prod access logs for `POST /api/app/*` over the last weeks (usage is [ASSUMPTION]-none, not log-verified); real traffic is surfaced to the owner, not retired silently.
- If a "smart pick" is ever wanted in the UI, it is a thin `LlmGateway.structured` adapter over the same context blocks and prompt modules (§9), never a separate LLM path.
- **Amendment (2026-09-27, `voice-transcription`, owner-delegated decision at close-out review):** speech-to-text is a **media capability behind its own port**, not an LLM access path — the same standing as the local `EmbeddingService`. `SpeechTranscriberPort` (`domain/speech`, `docs/domain/speech.spec.md`) is implemented by `infra/ai/gemini-transcriber.ts`, which calls Google AI Studio `generateContent` directly with its own `STT_*` configuration and does **not** go through `getModel(profile)` / `LlmGateway`; ADR-0007 Guardrail 3 and D-10 keep governing every conversational, summariser, course-check and judge call. Reasons: `getModel` builds one OpenAI-compatible chat client bound to the single `LLM_API_URL`/`LLM_API_KEY` route (Z.AI on dev, no audio input), profiles override only model/temperature/limits, and the OpenAI-compatible `input_audio` accepts only wav/mp3 — routing audio through it would mean a multi-provider factory plus transcoding, for a call that has no run, no history, no tools and no structured output. The carve-out is narrow: it covers audio→text only; any model call that produces conversational or structured content stays on `LlmGateway`.

Rejected: keeping `LLMService` "until the mini-app redesign" — it is the only remaining JSON-mode path, has its own model instance, its own logging and no versioning; every month it survives it diverges further from the evaluated core. Also rejected: migrating `recommendForSession` to the gateway "just in case" — it would preserve an endpoint the product intent says should not exist.

---

## 8. Observability and run records (D-11)

`conversation_runs` (new): `run_id, thread_id (user_id), phase_in, phase_out, trigger, client, model, prompt_versions jsonb, tokens_in, tokens_out, latency_ms, tool_calls jsonb [{name, argsHash, outcomeKind}], transition jsonb, outcome ('ok'|'llm_unavailable'|'core_error'|'budget_exhausted'), budget_report jsonb, error_class, error_message, created_at`.

> **Amendment 2026-09-26 (U5):** a run that hops still writes **one** row: `phase_in` = the first phase of `phasePath`, `phase_out` = the last, `transition` = `{ toPhase, reason, path }` (the phase path rides in the existing jsonb — no migration), `prompt_versions` merged across both phases.

`conversation_turns` gains: `run_id, seq, thread_episode_id, kind ('human'|'ai'|'tool_call'|'tool_result'|'system_note'|'summary'), payload jsonb` (tool call args / structured summary), while `content` stays for text. Existing rows are kept; `phase` stays for analytics.

The LLM `info` log line carries `runId, phase, promptVersions, model, tokens, latencyMs`; the full replay payload stays at `debug` (BUG-003 behaviour preserved). LangSmith/OTel tracing is optional and not required by this ADR.

P0 implementation note (2026-09-12): the `info` line ("Conversation run recorded") is emitted next to the row write — by the persist node then, by `nodes/commit.node.ts:130` since P3 absorbed that node. (The rest of this note originally also confined the LLM callback to `debug`; the amendment below retired that clause — see point 2.) Constraint discovered during execution: LangChain strips `configurable` from the options callback handlers receive (`runnables/base.js` deletes it from callOptions), so run identity must travel via config `metadata`, which is inherited by nested runs — P3's run context must not assume `configurable` reaches callbacks.

INV-LLM-007: A run is reproducible offline from `(conversation_runs.prompt_versions, the run's input messages from conversation_turns, the domain snapshot referenced by the eval fixture)`. This is what makes the eval framework possible.

**Amendment 2026-09-22 (`llm-io-audit-trail`, owner-approved at close-out).** Three statements above
were written before the audit trail existed. Each is corrected where it stands; the retired wording
is quoted below only where its correction is unreadable without it.

1. **The API exchange is a durable tier of its own.** `llm_calls` (`run_id, call_index, model,
   request jsonb, response jsonb, latency_ms, error_class, error_message, prompt_hashes text[],
   created_at`) stores one row per model invocation, and `prompt_blobs` (`hash, content`) stores each
   distinct system message once, referenced by hash from the request. §8 previously enumerated
   `conversation_runs` and `conversation_turns` as the whole durable model of a run; it is now those
   two plus these.

2. **The LLM callback is a durable writer, and its write is part of the call.** The P0 note said the
   module boundary "keeps the LLM callback `debug`-only while feeding the run-metrics accumulator".
   What that boundary actually protected was (a) no shared mutable state in a process-wide singleton
   — the P0 module maps that AC-1331 removed — and (b) one owner of the run's `info` line. Both still
   hold: the recorder keys its per-call state on LangChain's own per-call run id, never on a shared
   "most recent run", and the `info` line stays beside the row write, in the node that performs it
   (`nodes/commit.node.ts:130`). What the
   boundary did not anticipate is that there would be anything durable to write from there. There is
   now, and keeping it at `debug` cost the record twice over: with `LOG_LEVEL=info` on dev nothing was
   captured at all, and `@langchain/core` does not await callback handlers by default
   (`callbacks/base.js`: `awaitHandlers = getEnvironmentVariable("LANGCHAIN_CALLBACKS_BACKGROUND") === "false"`),
   so a queued write died with the container on every deploy. `LLMLogHandler` therefore records into
   `llm_calls` regardless of `LOG_LEVEL` and sets `awaitHandlers = true`, putting the insert on the
   synchronous path of the call it observes. **This must not be reverted for latency:** the cost is one
   indexed insert on a call that takes tens of seconds, the recorder swallows its own errors so it
   cannot fail a reply (the P0 rule that a failed record never breaks a user response still governs),
   and what it buys is that the record of an API call is never lost to a restart.

3. **INV-LLM-007 is strengthened, not replaced.** Offline reproduction no longer rests on
   reconstructing the request from `prompt_versions` plus the run's input messages: the exact request
   sent is stored. INV-LLM-007 stands for runs recorded before this change; from it onward,
   reproduction reads `llm_calls.request`.

**Amendment 2026-09-26 (`cache-accounting`, owner-approved at close-out).** Usage and prompt-cache
visibility (spec `2026-09-26-training-history-context-design.md` § 4, items 1 and 4):

1. **Columns.** `llm_calls` gains `user_id` (from callback metadata, no FK — same reason as `run_id`),
   `input_tokens, output_tokens, cache_read_tokens, reasoning_tokens` (null = not reported by the
   provider, never 0) and the cache attribution `cache_expected, cache_diverged_at,
   cache_shared_prefix_tokens, cache_gap_ms`, indexed on `(user_id, created_at)`.
   `conversation_runs` gains `tokens_cached, tokens_reasoning` — sums over the run's calls. Semantics
   and the cache-efficiency query: `docs/DB_SETUP.md`.
2. **The cost basis in amendment 2026-09-22 point 2 changes.** Besides the insert, the recorder now
   reads the same user's previous call (an indexed lookup plus its `request` and `prompt_blobs`
   content) and compares the two requests before the reply is released. The rule that point states
   still holds — the write stays synchronous, and an attribution failure leaves the cache columns
   null without failing the call — but "one indexed insert" is no longer the whole cost. Moving the
   lookup out of the writer is a backlog item, not a relaxation of this rule.

**Amendment 2026-09-30 (`prompt-caching`, BUG-051, owner-approved at close-out).** Cache writes and cache-break
classification:

1. **Columns** (migrations 0021/0022): `llm_calls.cache_write_tokens` (tokens written to the provider cache, read
   from the raw provider usage — LangChain drops it), `llm_calls.cache_break`, `llm_calls.cache_break_lost_tokens`;
   `conversation_runs.tokens_cache_write` (sum over the run's calls). Semantics: `docs/DB_SETUP.md`.
2. **Attribution compares only the cacheable part** — up to the previous request's history breakpoint; a change in
   the current turn is normal. A divergence inside the stable system message is named by block
   (`system:prompt|facts|directive|summaries`), otherwise `tools` or `history[i]`.
3. **Classification** (`cache_break`), only for calls that sent `cache_control`: `none` · `planned:<reason>` — the
   run declared the break at the code site that causes it (`infra/ai/cache-break-reasons.ts`: `phase_switch`,
   `compaction`, `hard_cap`, `facts_changed`; `ttl_expired` is derived from the gap) · `unplanned:<where>` — the
   prefix changed and no declared reason covers it · `unexplained_miss` — expected warm but the provider read less
   than 0.75 × the shared prefix.
4. **Alerts.** `unplanned:*` and `unexplained_miss` log `warn` "Prompt cache break" with the lost tokens and cost;
   `planned:hard_cap` / `planned:facts_changed` log `info` (planned but not standard — optimisation candidates).
   The guard never fails a call.
5. **Report.** `npm run cache-report` (`scripts/cache-report.ts`, zero-LLM): hit rate, read/write/uncached
   tokens, cost per model (`infra/ai/model-prices.ts`, `LLM_MODEL_PRICES` override) and breaks sorted by money
   lost.

INV-LLM-008: Every model invocation **made on behalf of a conversation run** — i.e. one whose callback
metadata carries a `runId` — is persisted to `llm_calls` with the request actually sent and the
response received, independently of `LOG_LEVEL`, and the write completes before the run's reply is
returned. A run-less call (a background job, `LlmCallOptions.jobId`) is logged but not recorded: it
has no run to belong to, and `llm_calls.run_id` is `NOT NULL`. Logs are a hint; the table is the record. The stored request carries no credential or
transport field — the recorded parameter set is an explicit allow-list, and a build-enforced guard
fails when a model sends a parameter that is neither recorded nor named as never-recorded.

INV-LLM-009 (owner-approved 2026-09-22): **What the user sent survives the run that failed.** The
inbound `human` message is written to `conversation_turns` with its `run_id` before the graph runs, and
a run that ends non-`ok` is written to `conversation_runs` carrying `error_class` and `error_message`
(the caught value's class and its message truncated to a fixed maximum — never a stack, never the
exception text in an API body, per INV-LLM-006). Neither write depends on the run reaching `commit`:
a run that throws, times out or is killed still leaves what the user wrote and why it ended.

Scope of INV-LLM-009 (owner decision 2026-09-23): **manual compaction is outside the run log.** The
adapter's `compact()` (`POST /api/bot/compact`, the bot's `/compact`) carries no user message, writes
no transcript rows and writes no `conversation_runs` row — on success or on failure; a failure is
logged and mapped to its HTTP code per INV-LLM-006. Recording only the failures would add a run kind
that never succeeds and skew `outcome` statistics. The summariser's model call is still recorded in
`llm_calls` under the pass's generated `run_id` (INV-LLM-008), which has no `conversation_runs` row to
join — expected for this path, since `llm_calls.run_id` has no foreign key.

INV-LLM-010 (owner-approved 2026-09-22): **The order a run's rows were produced in is recoverable.**
Every `conversation_turns` row carrying a `run_id` also carries a `seq`, monotonic within that
`run_id` and assigned by the one policy in `infra/conversation/seq.ts` (`MAX(seq) WHERE run_id` + 1),
whichever writer inserts it. A writer that cannot number its row writes `run_id` NULL instead — the
`clearContext` system note is the only such case. Rows written before the column existed carry
neither and are printed with an explicit warning rather than silently reordered. (Closes BUG-029.)

BR-LLM-011: `llm_calls` and `prompt_blobs` payload columns age out after `LLM_CALLS_RETENTION_DAYS`
(default 30) via an owner-installed cron; the rows themselves are never deleted, and a `prompt_blobs`
row keeps its `hash` after its `content` is dropped. Metadata — which call happened, when, on which
model, how long it took, whether it failed — is kept without limit. **Growth ceiling, measured on dev
2026-09-22:** ~150 KB stored per run across 2–3 model calls (avg 15 k input tokens, p95 33.5 k), so a
30-day window projects ~0.4 GB at 10 active users, ~3.6 GB at 100 and ~36 GB at 1000, against 8.9 GB
free on the VPS at the time of writing. Past roughly a hundred users the window, the disk or both need
a decision; the per-run and per-call lookups are indexed (`idx_llm_calls_run_id_call_index`,
`idx_llm_calls_prompt_hashes_gin`, `idx_conversation_turns_run_id`) so query cost is not what bounds
this — storage is.

---

## 9. Mini-app: product intent and integration constraints (not a design)

### 9.0 Product intent [OWNER-CONFIRMED, 2026-09-10]

The mini-app is **not a conversational client**. It has no chat history and will not need one. It is a **state visualization and control surface**: logging sets, starting/completing sessions, and phase-driven UI happen through UI interactions, not a chat box. Consequences:

- Plan generation stays conversational (bot); the mini-app renders the saved plan as a read model.
- "What do I do today" in the UI is deterministic: the next session derived from the plan. A future "smart pick", if ever wanted, is a thin `LlmGateway.structured` adapter over the same context blocks and prompt modules — never a separate LLM path.
- UI writes go to domain services and append `system_note` messages to the thread, so the coach's memory stays coherent with out-of-band actions.
- Therefore no LLM endpoints exist under `/api/app/*` (both legacy ones are retired in P1, §7).

### 9.1 Constraints the redesign must respect

1. **One core path.** Any coach reasoning reachable from the app goes through the graph or through `LlmGateway.structured` adapters over the same context blocks and prompt modules. No second LLM path, no JSON-mode endpoints. (The app itself is not expected to call the coach at all.)
2. **Rendering profile, not a different prompt.** Should the app ever render coach text, `client: 'webapp'` in run context only switches the formatting directive (BR-LLM-010) and the message catalog; phase logic and tools are identical.
3. **Writes go through domain services**, the same ones the tools use (log a set, start/complete a session). Every such write appends a `system_note` message to the user's thread (e.g. "User logged set 3 of Bench Press via app") — INV-LLM-002 extended to out-of-band writes. Phase-relevant writes (session started/completed) also update the durable state the graph would have set itself (`activeSessionId`, `phase`) via the same commit rules, so the next bot turn does not contradict the UI.
4. **Reads are read models** from Postgres (plans, sessions, sets, runs, facts), never from checkpoints and never from `messages`.
5. **Streaming is allowed later** — the graph is stream-capable; the parent state design does not depend on the reply channel.
6. **Auth remains per client** (`initData` for the app, API key for the bot); the run context carries the authenticated `userId` only.

## 10. Capability enablers, scoped by the product vision (D-14)

| Capability (vision reference)                                    | Exists                                                        | Missing                              | Minimal enabler                                                                                                                                                                            | Justified?                                                |
| ---------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| Long-term user memory (Ongoing Data Collection)                  | profile fields; rolling summary                               | durable facts across phases          | ADR-0009 `user_facts` + `remember_fact` tool in all phases; injected as long-term block, ≤50 facts, hard-constraint category respected by plan/session tools (validation, not just prompt) | Yes                                                       |
| Progress awareness between sessions (Training Sessions §)        | 5 recent sessions; per-exercise history anchor (unbounded in time, `findLastPerformancesByExercise`) + 7-day fatigue-context window with muscle-overlap labels (`training.exercise_history` / `training.recent_workouts`, training-exercise-history plan, BUG-030 fix) | per-muscle session_planning overview (R1.3b) | muscle-centric context blocks (PLAN-muscle-centric-history) as D-03 domain loaders: `muscleRecovery` (session_planning) — `currentExerciseHistory` (training) delivered                    | Yes                                                       |
| Multi-turn plan iteration (Workout Plan Generation §, steps 3–4) | free-text iteration; `save_workout_plan` at the end           | a structured draft the model edits   | `draft` channel + `propose_plan_draft`/`update_plan_draft` tools; `save_workout_plan` saves the draft (no re-emission of the whole plan); same for session drafts                          | Yes — also makes plan quality evaluable deterministically |
| Retrieval over conversation history                              | none                                                          | —                                    | **Cut.** Training facts live in tables; episode summaries + facts cover narrative context. Re-open only if evals show "user referenced something older than 3 episodes" failures.          | No                                                        |
| Proactive session planning / nudges                              | none                                                          | scheduler, outbound send             | **Cut for now** (vision: "Motivation … Planned Expansion"). Keep the cheap seam: `trigger: 'system'` in run context and a bot endpoint contract (`POST /notify`), no implementation.       | Not yet                                                   |
| "What should I do today?" (Training Sessions §)                  | session_planning phase                                        | recovery data quality (see progress) | covered by muscle-centric blocks                                                                                                                                                           | Yes                                                       |
| Adaptation mid-session (Adaptation §)                            | correction tools, off-plan logging                            | —                                    | none beyond error model                                                                                                                                                                    | Already                                                   |

---

## 11. Module boundaries after the refactor

```
domain/conversation/    phases.ts (ConversationPhase), transitions.ts (matrix + guards), ports/
                        (ConversationRunPort: run(input) → RunResult; TranscriptPort; SummaryPort)
domain/ai/              ports/ (llm.gateway.ports.ts: LlmGateway), prompt-context.types.ts
domain/user|training/   unchanged services; + user-facts service/port (ADR-0009)
infra/ai/graph/         conversation.graph.ts (topology), phase-subgraph.factory.ts, tool-executor.ts,
                        nodes/{prepare,route,commit,compact}.ts, state.ts (annotations + contextSchema)
infra/ai/context/       assemble-context.ts, blocks/*.ts, token-estimator.ts
infra/ai/prompts/       §5 layout
infra/ai/messages/      catalog per language
infra/ai/tools/         one file per tool (not per phase); PhaseSpecs import them
infra/ai/llm.gateway.ts, model.factory.ts
infra/conversation/     transcript.repository.ts, runs.repository.ts, summaries.repository.ts
app/                    chat.routes.ts → ConversationService (mutex, error mapping)
evals/                  see PROMPT_EVAL_FRAMEWORK.md
```

ESLint boundaries stay; `domain/**` must not import `@langchain/*` (add to the boundary rule set).

---

## 12. Open questions — ANSWERED 2026-09-10

Status tags: [OWNER-CONFIRMED] stated by the owner; [DEFAULT] working default, change if the owner objects; [ASSUMPTION] believed true, verify before depending on it; [RECOMMENDATION] owner leaning yes, not formally confirmed. Items tagged [ASSUMPTION]/[RECOMMENDATION] are not settled decisions.

- **OQ-1 — Retire both `POST /api/app/plan` and `POST /api/app/session/:id/recommend` (410) in P1; do not migrate `recommend`.** [OWNER-CONFIRMED direction]. "Nobody uses them in prod" is [ASSUMPTION]: check prod access logs for `POST /api/app/*` before merging; surface real usage to the owner.
- **OQ-2 — Episode gap = 3 h, single constant** (replaces the 4 h greeting heuristic). [DEFAULT]
- **OQ-3 — Judge = Gemini 3 Flash via the Google AI Studio PAYG key, as config profile `judge`.** [RECOMMENDATION]. Rationale: Z.AI subscription quota is shared with dev tooling; ~$0.30 per full nightly L1+L2; out-of-family judge avoids self-preference bias. Per-dataset escalation to a Pro-tier judge allowed if calibration fails. Batching via Google Batch API is a later optimisation (not P0). Fallback if overturned: subscription GLM with mandatory calibration. The eval framework must not depend on which judge is configured.
- **OQ-4 — Turns/runs retained indefinitely; checkpoints pruned at 14 days (BR-LLM-005).** [DEFAULT]
- **OQ-5 — Message catalog driven by `language_code`, English fallback.** [DEFAULT]
- **OQ-6 — Store `source_turn_id` on `user_facts` now** (cheap; keeps mini-app options open, see backlog E-05). [DEFAULT]

## 13. Consequences

Positive: one memory model that matches LangGraph's native pattern (messages + checkpointer + trimming), tool transcripts preserved, deterministic and budgeted context, prompts versioned and evaluable, errors typed, dead code removed, domain boundary restored, and a run log that turns production traffic into eval data.

Negative / risks: P4 (memory migration) changes prompt inputs for every phase and must be gated by the eval baseline; checkpoint blobs grow with `messages` (mitigated by compaction and pruning); `Command` from tools requires the shared executor to handle both `ToolMessage` and `Command` returns (covered by unit tests); the estimator-based token budget is approximate (acceptable — it is a guard, not billing).

References: ADR-0005, ADR-0007, ADR-0009, ADR-0010, ADR-0011, ADR-0012; `docs/BUGS.md` BUG-005, BUG-009, BUG-011, BUG-012; `docs/PLAN-muscle-centric-history.md`; LangGraph JS docs: persistence/threads, `messagesStateReducer` + `RemoveMessage`, "update state from tools" (`Command`), `contextSchema`, `trimMessages`.
