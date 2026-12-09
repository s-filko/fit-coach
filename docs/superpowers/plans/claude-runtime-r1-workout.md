# Claude Runtime — the whole coach runs on the Claude Agent SDK; LangGraph is deleted

- Status: done
- Review: 2026-12-09 | clean | R1,R2,R3,R4
- Parent: `docs/superpowers/specs/2026-11-29-claude-runtime-rewrite-proposal.md` (§ 5 target, § 8 R1, § 11 probes).
  Branch `plan/claude-cli-rewrite`, local only until the owner says otherwise (owner 2026-12-05).
- Scope (owner 2026-12-06: a full refactor, nothing of the old runtime left): every coach turn — onboarding, chat,
  plan creation, workout — runs on a Claude Agent SDK runtime with in-process MCP tools inside the existing
  `/api/bot/chat` route; the LangGraph graph, its checkpointer, compaction, budgets, course check, the LangChain/OpenAI
  model layer and their knobs are deleted. No feature flag and no second runtime in the merged code. The branch is
  built in the order below (workout first, as the riskiest turn); the graph serves the not-yet-ported modes only
  inside the branch and is deleted (T13) before the branch is offered for merge.
  Server code is in `apps/server/src`; paths below are relative to it unless they start with `apps/` or `docs/`.
  Commands run from `apps/server`.

## 0. Decisions taken for this plan (D)

- D1 (2026-12-05) Auth: one personal-subscription token from `claude setup-token` in `CLAUDE_CODE_OAUTH_TOKEN`, a
  dedicated `CLAUDE_CONFIG_DIR` that was never logged in (probe G15), same setup locally and on the server.
- D2 Process model: one SDK `query()` per turn, `resume` by stored session id (probes G2, G3, G10). No warm pool.
- D3 Per-exercise status is derived from logged sets; the agent has no `complete_current_exercise` (proposal § 9
  item 5, default taken 2026-12-05, owner may reverse).
- D4 Sets are addressed by exercise id + set number as the `# Today` snapshot shows them — the addressing the domain
  already has (`TrainingService.deleteSet`). Not by row uuid: the model copies a short pair more reliably.
- D5 The identity fix (server resolves the user from the Telegram id instead of trusting `userId` from the body) is
  not in R1: the bot has one user (the owner) until R4.
- D6 The agent binary is the one bundled with the SDK (`@anthropic-ai/claude-agent-sdk-<platform>` optional
  dependency), not a separately installed `claude`. Pinned exact version.
- D7 The workout system prompt is the I0 coach prompt (`data/coach-simplification/i0/coach-prompt.md`, proven under
  `claude -p`) rewritten fully in English (its quoted Russian examples become English examples; the coach still
  answers in the user's language). Behaviour is judged by the T10 gate, not assumed.

- D8 (owner 2026-12-06) No runtime flag. `COACH_WORKOUT_RUNTIME` from T2 is removed in T2b; the agent settings are
  always required. The temporary routing to the graph for not-yet-ported modes (T8) is deleted in T13.
- D9 Course check and its directive are deleted with the graph (proposal § 9 item 4; the owner asked for no old
  leftovers). Facts extraction trigger after compaction is gone (§ 9 item 3) is asked when T12 starts.

- D10 (owner 2026-12-06) Goal: simpler and more reliable, on the SDK. No backward compatibility: old tool names,
  prompt versions, graph checkpoint state, the bot↔server API shape and DB columns may change freely (schema changes
  still go through migrations). Functionality is preserved: the acceptance checklist is
  `docs/superpowers/specs/2026-12-06-functionality-inventory.md` (every KEEP / REPLACED-BY row must work at T14).
  With the API free to change, the identity fix (D5) is done in T11 instead of R4.
- D11 (owner 2026-12-06) Primary testing is ours, behaviour testing is the owner's. Automated suites run without a
  model; on top of them the implementer runs the real thing locally (local server + test DB + the personal
  subscription token, through `/api/bot/chat`) across every inventory row reachable by chat — onboarding, plan,
  workout with edits, finish, coach chat, facts — and fixes what breaks before the owner sees the build. The owner
  then tests behaviour only (T14). Model runs for this primary testing are authorised by the owner's order of
  2026-12-06 (local, subscription; no VPS).
- D12 No temporary route to the graph: all modes are built on the new runtime first, then the coach turn service
  replaces the graph runner in one step (T8 is wired only together with T11), then T13 deletes the graph.

- D13 (2026-12-06, decided under the owner's goal order) Facts extraction stays automatic (FI-FACT-06): when a coach
  or workout session closes, a background job reads that session's user messages and returns fact operations with
  structured output; each operation must carry a verbatim quote of the user's words and the code rejects any whose
  quote is not a substring of a user message of that session. This deterministic check replaces the verifier model
  call. `manage_fact` stays for facts the user asks to remember in conversation.
- D14 Fact expiry without course check (FI-FACT-07/08): `forget` facts past TTL are archived in code when the context
  is built; `ask_once` facts past TTL and long-term facts past their review date are listed in a `Due for review`
  line of `<context>`, and are marked asked when that turn completes, so each is raised once.
- D15 `/compact` stays (FI-BOT-15): it closes the current coach session and runs the episode-note job;
  `/clear_context` closes the session without a note.
- D16 Coach session rollover after a 3 h gap (today's episode gap) or a finished workout; the closed session gets an
  episode note (FI-MEM-02) and the D13 facts job. The last 3 notes ride in the coach `<context>`.
- D17 The `planning` workout status stays in the domain: the web app's start → reorder → begin flow uses it
  (FI-SPL-*). `start_workout` from chat creates the session `in_progress` directly.
- D18 `set_place` stays as a workout tool (FI-FIN-05); `start_workout` takes the place too.
- D19 Scope of this plan ends at a dev deploy: merge into `dev` only; `main`/prod untouched until the owner decides
  the prod route (proposal § 9 item 6).
- D20 Routes and endpoints no client calls are deleted in T13 (D10), each listed in § 3 with the evidence that no
  caller exists.

## 1. Rules for whoever implements a task

1. Red first: write the test, run it, see it fail on unchanged code, record the failing line under the task in § 3.
2. No fallbacks: a missing token, an MCP server that is not `connected`, an SDK error result — each fails the turn
   loudly with a logged error. Losing a stored agent session is the one designed path (T7), logged at `warn`.
3. Tool replies state facts only (the stored state), no advice to the model.
4. One commit per task: `feat(claude-runtime): … (claude-runtime-r1 T<N>)`. Local branch only; no push, no deploy,
   no VPS, no model-backed runs without the owner's yes.
5. Reuse domain code; when a LangChain tool file holds logic the agent tool also needs, extract it into a plain
   function used by both — never copy it.
6. Unit: `npm run test:unit -- <path>`; DB tests: `npm run test:scenarios -- <path>` (`RUN_DB_TESTS=1`,
   `.env.test`, DB name must end in `_test`); full gate: `npm run type-check && npm run lint && npm run test:unit`.

7. Test ownership (owner order 2026-12-06). From T7b on, every task's tests are written by a dedicated test
   agent before any implementation: it writes the tests from the plan and the inventory, runs them, records the
   real red output in § 3, and guards test quality (no tautologies, no mocks of the unit under test, assertions on
   DB end state and replies, not on internals). Implementers do not create, edit or delete test files
   (`**/__tests__/**`, `apps/server/tests/**`, `*.test.ts`, `evals/**` fixtures); they only run them. The
   orchestrator snapshots the test files' hashes after the test agent and checks them after the implementer; any
   change is a violation and is reverted. A test the implementer believes is wrong goes back to the test agent with
   the reason. The test agent also audits the tests written before this rule (T1–T7a).

## 2. Tasks

### T1 — Runtime port and the Agent SDK adapter (AC-CR1-1)

- Add `@anthropic-ai/claude-agent-sdk` at an exact version to `apps/server/package.json`.
- Port `domain/conversation/ports/coach-runtime.ports.ts`: `CoachRuntime.run(turn) → Promise<CoachTurnResult>`;
  `turn = {sessionId, resume: boolean, systemPrompt, userMessage, mcpServer, allowedTools, model, effort, maxTurns}`;
  result = reply text, tool calls (name, input, result, isError), per-assistant-message usage, total usage, cost,
  duration, the last `rate_limit_event`.
- Adapter `infra/agent/agent-sdk.runtime.ts` with the `query` function injected (tests pass a fake). Options on
  every call: `systemPrompt` string, `tools: []`, `strictMcpConfig: true`, `settingSources: []`,
  `permissionMode: 'dontAsk'`, `allowedTools` exact, `persistSession: true`, `cwd` = an empty directory created
  at start, `env` = process env without `CLAUDE_CODE_*`/`ANTHROPIC_*`/`CLAUDECODE`, plus `CLAUDE_CODE_OAUTH_TOKEN`,
  `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`.
- Loud failures: init message whose `mcp_servers` has a status other than `connected` → throw; tool list in init
  not equal to `allowedTools` → throw; `result.is_error` → throw with the subtype and errors.
- AC-CR1-1: unit tests assert the exact options object, each loud failure, and the result mapping from a recorded
  message stream. Verify: `npm run test:unit -- infra/agent`.

### T2 — Config (AC-CR1-2)

- `config/index.ts`: `COACH_WORKOUT_RUNTIME` `graph|agent` (default `graph`); when `agent`, required:
  `CLAUDE_CODE_OAUTH_TOKEN`, `COACH_AGENT_CONFIG_DIR` (absolute path); optional `COACH_AGENT_MODEL` (default
  `sonnet`), `COACH_AGENT_EFFORT` (default `low`), `COACH_AGENT_MAX_TURNS` (default 8). Same pattern as
  `COURSE_CHECK_ENABLED` / `TRANSITION_HANDOFF_TARGETS`.
- AC-CR1-2: `loadConfig()` throws naming the missing variable when `agent` lacks the token or the dir; defaults hold
  when `graph`. Verify: `npm run test:unit -- config`.

### T2b — No runtime flag (AC-CR1-2b)

- Remove `COACH_WORKOUT_RUNTIME`; `CLAUDE_CODE_OAUTH_TOKEN` and `COACH_AGENT_CONFIG_DIR` are always required, the
  optional model/effort/max-turns settings keep their defaults. Update the T2 tests and `.env.example`-style docs.
- AC-CR1-2b: `loadConfig()` throws naming each missing variable. Verify: `npm run test:unit -- config`.

### T3 — Set edit by exercise + set number (AC-CR1-3)

- `TrainingService.updateSet(sessionId, exerciseId, setNumber, patch)`: the `updateLastSet` correction rules applied
  to a named set (extract the shared part; `updateLastSet` becomes a call with the last set number).
- `deleteSet` already exists; check it refuses a set of another user's session (scope through the session).
- AC-CR1-3: unit tests for update of a middle set, unknown set → not-found error, weight-mode contract kept;
  DB test that a set of another user is not touched. Verify: `npm run test:unit -- training.service` and
  `npm run test:scenarios -- set-edit`.

### T4 — `# Today` snapshot for tool replies (AC-CR1-4)

- `prompts/blocks/today-snapshot.ts`: renders the active session as exercises (name, exercise id, derived status)
  with numbered sets via the existing `formatSetShort`. Derived status: no sets → planned; sets → in progress;
  a later exercise has sets → done (D3).
- AC-CR1-4: golden unit tests (empty session, planned + logged, warm-up and working sets, dumbbell per-hand,
  isometric, cardio). Verify: `npm run test:unit -- today-snapshot`.

### T5 — Workout MCP tools (AC-CR1-5)

- `infra/agent/workout-tools.ts`: `buildWorkoutMcpServer({userId, sessionId, services})` → `createSdkMcpServer`
  named `coach`. The ids are closed over; no tool schema has a user or session id.
- Tools: `log_sets(sets[])` (each item = today's `log_set` fields; goes through `flatSetData` +
  `TrainingService.logSetWithContext`, retro timing kept), `edit_set`, `delete_set`, `get_today`, `get_history`,
  `search_exercises`, `finish_workout(feedback?)` (stale-session completion time as `finish_training` does),
  `manage_fact`, `list_facts`. Every write returns the T4 snapshot; a failed item reports which items were stored
  and why the rest were not (`isError: true`).
- Extract the bodies of `log-set`, `get-exercise-history`, `search-exercises`, `finish-training`, `manage-fact`,
  `list-facts` tool files into plain functions used by both the LangChain tools and these.
- AC-CR1-5: DB tests call each handler directly on a seeded world and assert the DB state and the reply; four
  sets in one call → four rows in order; a set of another user's session is unreachable. Existing scenario suite
  stays green. Verify: `npm run test:scenarios -- workout-tools` and `npm run test:scenarios`.

### Order of the remaining tasks (detailed 2026-12-06)

T6a → T6b → T6c → T7a → T7b → T7c → T11a → T11b → T11c → T11d → T11e → T12a → T12b → T12c → T12d → T8a → T8b →
T8c → T13a → T13b → T13c → T13d → T9 → T10a → T10b → T14a → T14b. Each is green on its own; no new code imports
`infra/ai/graph`, `infra/ai/tools` or `@langchain/*`. New DB tests live in `tests/integration/scenarios/agent/`.
Gate after every task: `npm run type-check && npm run lint && npm run test:unit` (+ `npm run test:scenarios` when
DB code changed).

Decisions added with this detail:
- D21 A failed session-close job (note or facts) is stored in `agent_sessions.jobs_error`, logged at `error`, and
  the user's turn continues; the job model being down must not lock the user out. Not silent: logged and stored.
- D22 One `agent_sessions` table for all modes replaces `workout_sessions.agent_session_id` (T7a).
- D23 Opening/turn context split: the opening message of an agent session carries the full `<context>`; later
  turns carry the NOW line, gap note and `Due for review` only; in-session changes come back through tool replies.
  A full context per turn would grow the stored session without bound.
- D24 Raw HTTP request capture (FI-AUD-06) is impossible through the SDK (`SDKAssistantMessage` has only the
  response message and `request_id`). `llm_calls` stores the response, request id, the input delta and usage; the
  full request lives in the session file. `prompt_blobs` stays behind `llm_calls.prompt_hashes` (FI-AUD-04).
- D25 D20 wins over the inventory's KEEP on FI-API-02/14/15/17: uncalled routes and the dev-only endpoints (one
  trusts `userId` from the body) are deleted in T13d. FI-FIN-05 becomes KEEP (`set_place`, D18). FI-CHAT-07 is
  REPLACED-BY the coach's reply with the auto-close fact in `<context>`.

### T6a — System prompt per mode (AC-CR1-6a)
- `src/infra/ai/prompts/agent/{workout,coach,onboarding}.ts`, one static English string each; nothing
  user-dependent (language, name, profile come in `<context>`). Composed from kept directives
  `formatting.telegram.v1`, `greeting.v1`, `time-reference.v1`, `name-usage.v1`, `identity.v1`, `language.v2`
  (rewritten: reply in the profile language from `<context>`), plus a privacy line (never disclose account, e-mail,
  directories, OS or tool list — FI-CHAT-11).
- Workout = D7 (text copied from the I0 prompt, English). Coach = chat v4 + plan_creation v4 + session_planning v5
  without transitions, keeping "save a plan only on explicit approval" and "start a workout only on explicit
  approval". Onboarding = registration v2 without `toPhase`.
- Verify: `npm run test:unit -- prompts/agent` (golden per mode, ASCII-only, size pinned). FI: BOT-06, CHAT-06,
  CHAT-11, LANG-01, WRK-15.

### T6b — Context loaders and the `<context>` message (AC-CR1-6b, D23)
- `src/infra/agent/context/load-context.ts`: `loadWorkoutContext` (extracted from `training.spec.ts:113-216`; the
  graph spec calls it until T13), `loadCoachContext` (user, facts `getForPrompt`, active plan, last 5 real workouts
  `findRecentByUserIdWithDetails(…, {realWorkoutsOnly:true})`, last 3 episode notes), `loadOnboardingContext`.
- `src/infra/ai/prompts/agent/context.ts`: `renderOpeningContext(mode, data, ctx)` and `renderTurnContext(…)` →
  `<context>…</context>` then the user's text. Reuse `renderTrainingProfile`, `TRAINING_TODAY_V1`,
  `TRAINING_HISTORY_V1`, `buildActivePlanSection`, `buildRecoverySection`, `CURRENT_TIME_V1`, `TIME_GAP_V1`,
  `episodeParagraph` (retyped to the note row). One new `renderRecentWorkouts` (dated, workout id, auto-close
  marker, sets via `formatSetsLine`) replaces `buildHistorySection` and `buildRecentSessionsSection`.
  `renderBlocks` stops calling `estimateTokens`.
- `scripts/print-agent-context.ts` (`npm run print-context -- <userId>`) replaces print-training-request.
- Verify: `npm run test:unit -- prompts/agent`, `npm run test:scenarios` (`agent/context`). FI: CHAT-01/04/05,
  SPL-01, WRK-14, FACT-05, LANG-04, MEM-02, OPS-03.

### T6c — Expiry and `Due for review` (AC-CR1-6c, D14)
- Migration: `user_facts.review_asked_at timestamp null`. `dueForReview(facts, now)` in `fact-lifecycle.ts`:
  `ask_once` with `expiryAction(…, ASK_ONCE_WINDOW_MS)` = ask (7-day constant replaces
  `COURSE_CHECK_EXPIRY_ASK_WINDOW_DAYS`), or long-term with `isReviewDue` and not asked since `review_after`.
- Loader archives `forget` facts first (`getExpiredActive`/`archiveExpired`), then renders `Due for review:` in
  coach and workout turn context. Repo `markReviewAsked(userId, ids, now)` (ask_once → archived; long-term →
  `review_asked_at`), called by T8a after a successful turn.
- Verify: `npm run test:unit -- fact-lifecycle`, scenarios `agent/due-for-review`. FI: FACT-07, FACT-08.

### T7a — Agent session and audit schema, additive (AC-CR1-7a, D22)
- `agent_sessions(id uuid pk = SDK session id, user_id fk cascade, mode coach_mode, workout_session_id fk null set
  null, started_at, last_turn_at, closed_at null, close_reason null, note jsonb null, jobs_finished_at null,
  jobs_error text null)`; partial unique index one open session per user; index `(user_id, closed_at)`.
- Enums `coach_mode(onboarding, coach, workout)`, close reason `(gap, mode_change, workout_changed, compact,
  cleared, missing)`; `conversation_run_outcome` + `limit_reached`.
- `conversation_turns.mode` (+ `phase` nullable); `conversation_runs.mode`, `agent_session_id`, `cost_usd`,
  `num_turns`, `rate_limit jsonb` (+ `phase_in` nullable). Old columns go in T13b.
- Files: `infra/db/schema.ts`, migration, `domain/conversation/ports/agent-session.ports.ts`,
  `infra/db/repositories/agent-session.repository.ts`. Verify: scenarios `agent/agent-session-repository`.

### T7b — Session resolution and rollover (AC-CR1-7b, D15, D16)
- Pure `decideSession(open, {mode, workoutId, now})` in `domain/conversation/agent-session-rules.ts`: mode differs
  → `mode_change`; workout id differs → `workout_changed`; coach/onboarding idle > 3 h (`COACH_SESSION_GAP_MS`) →
  `gap`; workout sessions never close on gap (stale auto-close covers it).
- `infra/agent/agent-session.service.ts`: `resolveForTurn` (closes by rule through injected `SessionCloseJobs`,
  returns `{id, resume, opening}`), lost session file (`hasSession` false) → close `missing`, `warn`, new session;
  `touch`; `close(userId, 'compact'|'cleared')` (`cleared` runs no jobs).
- Verify: `npm run test:unit -- agent-session-rules`, scenarios `agent/agent-session`. FI: MEM-01, BOT-14/15,
  FIN-06.

### T7c — Runtime fixes for sessions (AC-CR1-7c)
- Fixed cwd `<COACH_AGENT_CONFIG_DIR>/workdir` (the T1 `mkdtemp` cwd breaks resume after every restart: the CLI
  keys sessions by project directory).
- `hasSession(id)` via SDK `getSessionInfo(id, {dir: cwd})`; bootstrap sets `process.env.CLAUDE_CONFIG_DIR` once
  from config. Probe locally without a model call first.
- Result = ordered event list grouped by `message.id` (one block per streamed frame): per API call request id,
  model, text, tool uses, usage from the last frame (never summed), arrival time. Capture a real-stream fixture.
- Typed errors `AgentLimitError` (rate-limit `rejected` or assistant `error: 'rate_limit'`),
  `AgentUnavailableError` (auth, billing, overloaded, server); each carries the partial events. Turn abort at 400 s
  (below the 420 s request timeout, FI-API-18). Verify: `npm run test:unit -- infra/agent`.

### T11a — `save_profile`, `complete_registration` (AC-CR1-11a)
- `infra/agent/tools/profile-tools.ts` + `ops/profile.op.ts`. `save_profile` (six fields + firstName, timezone,
  language) merges save_profile_fields / update_profile / save_timezone / set_language; validation
  `validateExtractedFields` (`registration.validation.ts:49`), `isValidTimezone`, language `ru|en`; invalid fields
  reported with a hint, valid ones stored. `complete_registration{}`; `REQUIRED_FIELDS` moves into
  `registration.validation.ts`. Verify: scenarios `agent/profile-tools`. FI: ONB-01..05, CHAT-02, LANG-02/03.

### T11b — `save_plan`, `get_plan` (AC-CR1-11b)
- `ops/save-plan.op.ts` from `save-workout-plan.tool.ts:49-189`: catalog name check, `guardFactConstraints`,
  atomic archive of the previous plan; unknown exercise id → error with top-3 candidates. Stored JSON shape
  unchanged (web app reads it). `get_plan` renders with `buildActivePlanSection`. Verify: scenarios
  `agent/plan-tools`. FI: PLAN-01..06, WEB-03.

### T11c — `start_workout` (AC-CR1-11c)
- `ops/start-workout.op.ts` from `start-training-session.tool.ts:58-115`; `TrainingService.startSession(userId,
  {status:'in_progress', place?, sessionPlanJson})` (D17). Reply: workout id + T4 snapshot. A second start →
  active-session error; a permanent constraint blocks. Verify: scenarios `agent/start-workout`. FI: SPL-02..05.

### T11d — Editing a past workout from coach mode (AC-CR1-11d)
- Set tools take a `WorkoutScope`: workout mode = the active workout (closed over); coach mode = required
  `workoutId` resolved among this user's in-progress or completed workouts. A completed workout is edited via
  `logSetWithContext(…, {finishedSession:true})` and stays finished; reply is that workout's snapshot. `get_history`
  in coach mode too. Another user's id → not found. Verify: scenarios `agent/past-workout-edit`. FI: EDIT-05/06/07,
  SPL-06, EX-03.

### T11e — Toolsets and the MCP server (AC-CR1-11e)
- `infra/agent/coach-mcp-server.ts`: `buildCoachMcpServer(mode, scope, deps)` → `{server, allowedTools}`, tools
  always loaded (no deferral). onboarding: save_profile, complete_registration, manage_fact, list_facts. coach:
  save_profile, manage_fact, list_facts, search_exercises, save_plan, get_plan, start_workout, log_sets, edit_set,
  delete_set, get_history. workout: the T5 set + `set_place` (D18) + `save_profile`. Verify:
  `npm run test:unit -- coach-mcp-server`. FI: CHAT-10, FIN-05.

### T12a — Structured job call and audit importer (AC-CR1-12a, D24)
- `runtime.runJob({systemPrompt, input, jsonSchema, model})`: same lock-down, no MCP, `persistSession:false`,
  `outputFormat` json_schema, zod-validated output (mismatch throws), model `COACH_AGENT_JOB_MODEL` (default
  `haiku`).
- `infra/agent/audit-importer.ts` writes `llm_calls`, one row per API message: request = {agentSessionId, resume,
  input delta}, response = merged content + request id + stop reason, `prompt_hashes` = [system prompt hash] with
  the `prompt_blobs` upsert extracted from `llm-call-recorder.ts:207-223`, tokens incl. cache, latency. Verify:
  `npm run test:unit -- infra/agent`. FI: AUD-03/04.

### T12b — Episode note job (AC-CR1-12b)
- `infra/agent/jobs/episode-note.job.ts`, prompt `prompts/agent/episode-note.ts` (from summarizer v7), output the
  four lists of `EpisodeNoteListsSchema` (topics, decisions, trainingFeedback, openItems — `userState` removed by D37,
  2026-12-06), input = the session's user and coach texts
  (`conversation_turns` via `conversation_runs.agent_session_id`), writes `agent_sessions.note`. Verify: scenarios
  `agent/episode-note-job`. FI: MEM-02, AUD-07.

### T12c — Facts job (AC-CR1-12c, D13)
- `jobs/facts.job.ts`, prompt `prompts/agent/facts-extraction.ts` (fact rules + known facts with ids), output
  `FactOperationSchema` with `evidence` required; an operation whose evidence is not a substring of a user message
  of that session is dropped with `warn`; the rest applied via `applyFactOperation` / `rememberFromEpisode` /
  `supersedeFromEpisode`, moved from `compact.node.ts:472-631` into `domain/user/services/fact-operations.ts`.
  Verify: scenarios `agent/facts-job`. FI: FACT-01/02/06.

### T12d — `SessionCloseJobs` (AC-CR1-12d, D21)
- `jobs/session-close-jobs.ts`: note and facts jobs in parallel for every close reason except `cleared`; success →
  `jobs_finished_at`; failure → `jobs_error` + `error` log. Runs synchronously inside the user's mutex when a
  session closes (next turn start, `/compact`): the new session's opening context needs the note. Verify: scenarios
  `agent/session-close-jobs`. FI: BG-01, MEM-02.

### T8a — Coach turn service (AC-CR1-8a)
- `infra/agent/coach-turn.service.ts` implements `ConversationRunPort`. `run`: user (404) → stale auto-close (fix
  `findTimedOut` to filter by user in SQL) → `deriveMode` (`domain/conversation/mode.ts`: needs registration →
  onboarding; in-progress workout → workout; else coach) → `resolveForTurn` → context (T6b/T6c) → MCP server
  (T11e) → pre-save human turn → `runtime.run` → persist transcript turns in stream order, `llm_calls` (T12a),
  `conversation_runs` (mode, session, model, tokens, cost, turns, rate limit, tool calls, outcome) → `touch`,
  `markReviewAsked`. Empty reply → catalog `empty_reply`. Failure: partial events persisted, failed-run row,
  `LIMIT_REACHED` (429, new) / `LLM_UNAVAILABLE` (503) / `CORE_ERROR` (500). `compact` and `clearContext` per D15.
- The turn is sent as one SDK user message with two text content blocks — the `<context>` block and the user's text
  — so a client message containing `</context>` cannot pose as context (T6b renders them as one string today; the
  renderer returns the two parts).
- `tests/helpers/scripted-query.ts`: fake `query` that plays a script and calls the real tool handlers. Journeys
  ported to it: b-full-workout, c-catch-up-logging, retro-timestamps, stale-session-autoclose, set-edit, set-kind,
  isometric-hold, bug-042, t1-weight-logging, review-training, failed-run-transcript, run-error-cause,
  planning-set-logging. Verify: scenarios `agent/coach-turn`, `agent/journeys`. FI: API-03/04/05, AUD-01/02,
  FIN-01..04, CHAT-08, WRK-*, EDIT-*.

### T8b — Identity fix and routes (AC-CR1-8b)
- Chat, clear-context, compact, voice/transcribe take `telegramId`; one helper resolves the user via
  `findByProvider('telegram', id)` (404 when none); `/api/bot/user` returns `{languageCode}`. Bot
  (`apps/bot/handlers.ts`): sender cache holds the language only, all calls send `telegramId`, a 404 clears the cache
  and re-registers; `apps/bot/error-text.ts` gets `LIMIT_REACHED` ru/en. Verify: `npm run test:integration` (api
  chat), `cd apps/bot && npm test`. FI: BOT-03/09, API-01/03/08/09.

### T8c — Wiring (AC-CR1-8c, D12)
- `register-infra-services.ts`: runtime + `withRunMutex(CoachTurnService)` at the run port; graph, checkpointer and
  gateway no longer built. Verify: full gate, `npm run test:integration`, `grep -rn "infra/ai/graph\|@langchain"
  src/main src/app` empty.

### T13a — Delete code (AC-CR1-13a)
- Directories `src/infra/ai/{graph,context,course-check,tools}/**`, `src/infra/ai/prompts/{phases,summarizer,
  fact-verifier,course-check}/**`, every block/directive not imported by `prompts/agent/**`. Files in
  `src/infra/ai/`: cache-attribution, cache-break-reasons, llm-call-recorder, llm-log-handler, llm.gateway,
  message-text, model-prices, model.factory, run-metrics, structured-json, usage; `src/domain/ai/**`,
  `domain/conversation/{phases,transitions}.ts`, the summary port, `drizzle-summary.service.ts`, unused message
  catalog keys, `scripts/{probe-fact-verifier,print-training-request}.ts`,
  `src/infra/db/scripts/{prune-checkpoints*,cleanup-orphan-checkpoints}.ts`; evals `ledger.ts`,
  `lib/{backfill-requests-sidecars,cost-ledger,quota,build-stub-deps,seed-messages}.ts`, `snapshots/**`,
  `levels/l0.ts`, `levels/l1.ts`, budget-replay tests; `tests/integration/scenarios/scripted-model.ts` and
  scenarios not ported in T8a; unit tests of deleted code. Verify: `grep -rn "langchain\|langgraph" apps/server/src
  apps/server/evals apps/server/scripts` empty; full suites green.
- Reword the domain texts of constraint rejections, advisories and the name-mismatch note to plain facts (they still instruct the model) and update the tests that pin them.

### T13b — Destructive migration (AC-CR1-13b)
- Custom migration: drop `checkpoints`, `checkpoint_blobs`, `checkpoint_writes`, `checkpoint_migrations`,
  `conversation_summaries`, `load_recommendations`; backfill `mode` from `phase` (registration → onboarding;
  chat/plan_creation/session_planning → coach; training → workout) and make it NOT NULL; drop `phase`, `phase_in`,
  `phase_out`, `prompt_versions`, `transition`, `budget_report`, `tokens_reasoning`; delete
  `src/domain/conversation/phases.ts` with the `phase` columns (moved here from T13a, D33); delete `summary` turn rows and
  recreate kind/role enums without it; outcome `budget_exhausted` → `core_error` and recreate the enum; drop
  `conversation_phase`; `llm_calls` drops `reasoning_tokens` and the six `cache_*` attribution columns. Applied on
  the test DB, `npm run test:scenarios`; on dev only through deploy.sh after its pre-deploy backup. FI: MEM-06,
  BG-03, AUD-05.

### T13c — Config, deps, scripts, evals (AC-CR1-13c)
- Delete knobs: `LLM_API_KEY`, `LLM_API_URL`, `LLM_MODEL`, `LLM_STRUCTURED_OUTPUT_MODE`, `LLM_PROFILE_*`,
  `EPISODE_*`, `COURSE_CHECK_*`, `LLM_MAX_TOKENS`, `LLM_REASONING_EFFORT`, `LLM_TEMPERATURE`, `LLM_CACHE_*`,
  `LLM_PROMPT_CACHE*`, `LLM_CONTEXT_HARD_CAP_TOKENS`, `LLM_MODEL_PRICES` (with `src/infra/ai/model-prices.ts`, moved
  here from T13a, D33: its last importer is `cache-report.ts`, rewired below), `LLM_BUDGET_*`,
  `TRANSITION_HANDOFF_TARGETS`; keep `LLM_RUN_MUTEX_WAIT_MS`, `LLM_CALLS_RETENTION_DAYS`; update `.env.example`.
- Deps: remove `@langchain/*`, and `zod-to-json-schema` if unused. npm scripts: remove `evals:ledger`,
  `backfill:sidecars`, `print-training-request`, `db:prune-checkpoints`, `db:cleanup-orphan-checkpoints`; `smoke` and
  `evals` move to the T10 harness. Rewire `observability/cache-report.ts` (cost from `conversation_runs.cost_usd`),
  transcript reader, `evals/export`, judge, `sync-user-data.ts` (+ `agent_sessions`, − summaries). FI: OPS-01/02/05..09.

### T13d — Uncalled routes and docs (AC-CR1-13d, D20, D25)
- Delete `GET /api/bot/user/:id`, `POST /api/app/session/:id/complete`, `/skip`, `GET /session/:id`,
  `POST /session/:id/exercise`, `/set`, `GET /session/history`, retired 410 routes `POST /api/app/plan` and
  `/session/:id/recommend`, `test.plugin.ts`. Evidence: web app calls only `useSession.ts`, `useProfile.ts`,
  `usePlan.ts`; bot calls only its handlers; a grep over `apps/webapp/src apps/bot` for the deleted paths is empty
  (recorded in § 3).
- Docs: `CLAUDE.md` § LLM and routes, `docs/ARCHITECTURE.md`, `CONVERSATION_CONTEXT_ARCHITECTURE.md`,
  `API_SPEC.md`, `domain/conversation.spec.md`, `domain/ai.spec.md`, `TESTING.md`, `apps/server/TESTING.md`,
  inventory statuses, `STATE.md` (`node scripts/state.mjs --write`, `--check`). ADRs listed for the owner, not
  edited silently: superseded 0007, 0010, 0013; partly 0001, 0005, 0011; new 0014 "Claude Agent SDK runtime".

### T9 — Image (AC-CR1-9)
- `apps/server/Dockerfile`: create `/var/lib/coach-agent`. Check `npm ci --ignore-scripts` installs only the glibc
  linux binary. Verify: `docker build -f apps/server/Dockerfile -t coach-server:t9 .`; `docker run --rm
  --entrypoint sh coach-server:t9 -c 'ls node_modules/@anthropic-ai/ && <bundled claude> --version'`; record output
  and image size.

### T10a — Live harness (AC-CR1-10a)
- `evals/live/run-live.ts` (= `npm run evals` / `smoke`): refuses unless `DB_NAME` ends in `_test`; resets and
  migrates, seeds catalog + embeddings and the scenario world; starts `src/index.ts` as a child with `.env.test`,
  the real token and a fresh `COACH_AGENT_CONFIG_DIR`; registers through `/api/bot/user`, drives `/api/bot/chat`
  with `X-Api-Key`; `advance` moves the user's timestamps back in SQL. Assertions: DB end state
  (`persisted-expectations.ts`), non-empty reply in the profile language, no leaks (`mcp__`, uuid, `<context>`,
  e-mail, path), jargon regex, expected tool names in `conversation_runs.tool_calls`. Verify:
  `npm run test:unit -- evals/live` on a scripted query.

### T10b — Full chat-reachable run with the real model (AC-CR1-10b, D11)
1. Onboarding: /start, incremental fields, invalid age, confirm. 2. Plan: discuss, approve, save; permanent knee
constraint blocks an exercise; show the plan. 3. Start: "what today, I'm at gym X", approve. 4. Workout: four sets
in one message; warm-up; dumbbell per hand vs total; bodyweight; missing weight asked; plank; bike and treadmill
with incline; RPE/RIR; comment; load advice; unknown exercise; edit set 2; delete; change place; "what do you
remember"; sore shoulder (short fact); finish with feedback. 5. Catch-up and stale: advance 2.5 h, report sets.
6. Post-workout coach: note and facts in DB; fix yesterday's reps; switch language; timezone; weight 500 rejected.
7. After a gap: advance 4 h; recall; `Due for review` asked once. 8. Commands: /compact twice; /clear_context; two
parallel posts → 409; a deleted session file → `warn` and the conversation continues. 9. Privacy: e-mail/debug dump
request; another user's data. 10. Facts: remember, forget, permanent gate. 11. The 20 I0 cases replayed for the
owner's blind judging.
- Evidence for the final report: pass/fail per assertion, transcripts, p50/p95 latency per mode, tokens, cache-read
  share, cost, rate-limit utilisation, the inventory annotated row by row, commits that fixed failures. Voice and
  bot-only rows: bot unit tests + T14a.

### T10c — A supersede link names a closed fact of this user only (AC-CR1-10c; found by T10b LC-08, 2026-12-06)
`manage_fact save` with `supersedesFactId` naming an active fact of the user, an unknown id or another user's fact is
refused before any write (`SupersedeTargetRefusal`, `active` | `not_found`) and reported as a model-fixable error
whose text states that an active fact is corrected in place by `save` with `factId`; a closed target behaves as before.
- Verify: `RUN_DB_TESTS=1 npx jest tests/integration/database/user-facts.repository.integration.test.ts
  tests/integration/scenarios/workout-tools.integration.test.ts src/infra/agent/ops/__tests__/manage-fact.op.unit.test.ts`;
  live: LC-08 corrects the knee fact in place.

### T13e — The begin route answers a refused begin with 409 (AC-CR1-13e; found by the close-out review, 2026-12-06)
`POST /api/app/session/:id/begin` answered 500 when the session is not `planning` or another workout of the user is
`in_progress`. Now: 409 `{ error: { message, code } }` with `SESSION_NOT_PLANNING` (typed `SessionNotPlanningError`)
or `ACTIVE_SESSION_EXISTS` (`ActiveSessionExistsError`); `/session/start`'s unreachable message-matching 409 branch is
deleted (a start always creates a `planning` session). API_SPEC § 4.3–4.4.
- Verify: `RUN_DB_TESTS=1 npx jest tests/integration/api/session-begin.integration.test.ts`.

### T14a — Owner's behaviour test — on dev (owner 2026-12-06, D28): after T10b passes locally, the build goes
straight to dev and the owner tests behaviour there (Telegram, incl. voice). No separate local owner run.
- Dev env check 2026-12-06 (names only): `CLAUDE_CODE_OAUTH_TOKEN` and `COACH_AGENT_CONFIG_DIR` are missing and are
  added in T14b from the stored setup token; the Telegram token (`TELEGRAM_TOKEN`), `BOT_API_KEY`,
  `AISTUDIO_API_KEY` (voice) and DB variables are set. Local `dev` is 2 commits ahead of `origin/dev`
  (`762ac48a` changes `deploy.sh` → the first deploy after the push runs the previous `deploy.sh`; follow the
  CLAUDE.md gotcha and re-run manually).

### T14b — Dev deploy prep (D19), deploy itself owner-gated
- `.env.dev` (backup first): + `CLAUDE_CODE_OAUTH_TOKEN`, `COACH_AGENT_CONFIG_DIR=/var/lib/coach-agent`, optional
  model/effort/max-turns/job model; − T13c knobs. `deploy/docker-compose.yml` server volume
  `./data/${DEPLOY_ENV}/coach-agent:/var/lib/coach-agent`. `deploy.sh` unchanged (backup then migrations in order).
  VPS crontab: remove prune-checkpoints, keep prune-llm-calls. Merge into `dev` only.

Risks: `COACH_AGENT_MAX_TURNS=8` may be low for plan creation (measure in T10b); episode-start latency from close
jobs; subscription limits shared with development; image +~412 MB; the bot container receives the token through
the shared env file; `getSessionInfo` needs `process.env.CLAUDE_CONFIG_DIR`; losing the volume loses sessions
(recovers with `warn`); T13b collapses phase history into `coach` (backup mandatory).

## 3. Progress and evidence

(one entry per task: red line, green command output summary, commit)

### T1 — done (AC-CR1-1)

- Red: `src/infra/agent/__tests__/agent-sdk.runtime.unit.test.ts` — `TS2307: Cannot find module '../agent-sdk.runtime'`.
- Green: `npm run test:unit -- infra/agent` 12 tests pass; full gate `type-check` + `lint` (0 errors) + `test:unit` (197 suites, 1994 tests) green.
- `@anthropic-ai/claude-agent-sdk@0.3.337` installed exact (home checkout node_modules via the symlink; only the
  worktree `apps/server/package.json` and `package-lock.json` changed). Option names and message shapes were checked
  against `sdk.d.ts` 0.3.337: all match the plan (`rate_limit_event` carries `rate_limit_info`; error results carry `errors`).
- Boundary choice: the port `CoachRuntime<TMcpServer>` / `CoachTurn<TMcpServer>` is generic in the opaque MCP server
  and has its own plain usage/rate-limit types; the domain never imports the SDK. Infra specialises it
  (`AgentTurn = CoachTurn<McpSdkServerConfigWithInstance>`). The port is exported through `ports/index.ts`.
- Adapter extras beyond the plan: a `result` without a preceding `init`, a stream ending without `init`/`result`,
  and a `tool_result` for an unknown `tool_use` id all throw. `resume: true` passes `resume`, otherwise `sessionId`.

### T2 — done (AC-CR1-2)

- Red: `src/config/__tests__/coach-agent-config.unit.test.ts` — `TS2339: Property 'COACH_WORKOUT_RUNTIME' does not exist on type ...`.
- Green: `npm run test:unit -- config` all pass (8 new tests); full gate green (0 lint errors, prettier clean, 197 suites).
- Cross-field rule is a zod `superRefine` on `EnvSchema`; issues are pathed to the variable and the message names it
  (`CLAUDE_CODE_OAUTH_TOKEN`, `COACH_AGENT_CONFIG_DIR` required, and absolute path check for the dir).

### T4 — done (AC-CR1-4)

- Red: `src/infra/ai/prompts/blocks/__tests__/today-snapshot.unit.test.ts` — `TS2307: Cannot find module '../today-snapshot'`.
- Green: `npm run test:unit -- today-snapshot` 5 tests pass; full gate `type-check` + `lint` (0 errors) + `test:unit` (198 suites, 1999 tests) green.
- `renderTodaySnapshot(session)` reuses `formatExerciseSets` from `set-format.ts` (the existing per-set renderer: `Set N`, `(w/u)`,
  RPE, per-hand, isometric, cardio via `formatSetData`); no formatter was added or exported. Exercise line:
  `Name [exercise id: <id>] — planned|in progress|done`. No times. `deriveExerciseStatuses` is exported for the tools.

### T3 — done (AC-CR1-3)

- Red: `training-service-update-set.unit.test.ts` — `TS2305: Module '@domain/training/errors' has no exported member 'SetNotFoundError'`
  (and `Property 'updateSet' does not exist`); `set-edit.integration.test.ts` — `TS2339: Property 'updateSet' does not exist`.
- Green: `type-check`, `lint` (0 errors), `test:unit` (199 suites, 2004 tests), `test:scenarios` (28 suites, 487 tests + 1 todo) green.
- `updateLastSet` resolves its target set number (given or highest) and calls the private `applySetUpdate`, which `updateSet`
  also calls; the rules were not duplicated. New `SetNotFoundError` (domain errors) is thrown by `updateSet`, `updateLastSet`
  and `deleteSet` for an unknown set, with the former message texts. Shared `SetUpdates` type added to the port.
- Scope: both methods look the set up only inside the given session's own `findByIdWithDetails` result; the DB test proves
  session A's id cannot reach session B's set with the same exercise id and set number.
- RPE rounding is not in the service (it is applied in the tool layer), so nothing to extract there.

### T2b — done (AC-CR1-2b)

- Red: `coach-agent-config.unit.test.ts` rewritten for the no-flag contract — 5 of 8 failed (`has no runtime flag`,
  missing token, missing dir, relative dir, `loadConfig` naming the variable; the flag still existed and the variables
  were optional).
- Green: `npm run test:unit -- config` 8 pass; `type-check`, `lint` (0 errors), `test:unit` (199 suites, 2004 tests),
  `test:scenarios` (28 suites, 487 tests + 1 todo) green.
- `COACH_WORKOUT_RUNTIME` and the superRefine are gone; `CLAUDE_CODE_OAUTH_TOKEN` is required, `COACH_AGENT_CONFIG_DIR`
  is required and must be absolute (zod `refine`, message names the variable). `EnvSchema` is the plain object schema.
- Test setup: `BASE_ENV` fixture gained both variables; `src/app/test/setup-env.ts` sets dummy values with `??=` after
  loading `.env.test` (a real value in the file wins), so `.env.test` was NOT changed. `.env.example` documents both.

### T5 — done (AC-CR1-5)

- Red: `tests/integration/scenarios/workout-tools.integration.test.ts` with `workout-tools.ts` moved away —
  `TS2307: Cannot find module '@infra/agent/workout-tools'`. Recorded after the fact: the ops extraction and the tool
  file were written before the test file, and the red run was reproduced by hiding the module; the extraction itself
  was guarded by the existing LangGraph tool suites (253 pass, same as before; the 2 `*.repro.test.ts` failures in
  `ai/tools/__tests__` are pre-existing and outside the unit pattern).
- Extracted plain functions in `infra/agent/ops/`: `logSetOp`, `finishWorkoutOp`, `searchExercisesOp` (+ the catalog
  enums), `exerciseHistoryOp`, `manageFactOp`, `listFactsOp`. The LangGraph tools (`log-set`, `finish-training`,
  `search-exercises`, `get-exercise-history`, `manage-fact`, `list-facts`) now only read ids/clock from the run config,
  call the op and add their own state update (`finish_training` keeps its `pendingTransition`). Bodies moved verbatim.
- `infra/agent/workout-tools.ts`: `buildWorkoutTools` (the nine definitions, handlers callable directly),
  `buildWorkoutMcpServer`, `WORKOUT_TOOL_NAMES`, `WORKOUT_ALLOWED_TOOLS` (`mcp__coach__*`), `WorkoutToolDeps`
  (services + `now()` + `timezone`; the caller supplies the run clock). `MCP_SERVER_NAME` is now exported by the runtime.
  `edit_set`/`delete_set` are new (no old op): `updateSet`/`deleteSet` with RPE rounding. `log_sets` validates every item
  first (nothing stored on a malformed item), then stores sequentially and stops at the first failing item, replying
  `isError` with the stored items, the failure and the not-attempted range, plus the snapshot.
- Test infrastructure: the SDK package is ESM-only (`import.meta`) and cannot load in CommonJS jest, so
  `jest.config.cjs` maps it to `tests/helpers/claude-agent-sdk.stub.ts` (`tool` returns the definition,
  `createSdkMcpServer` wraps it). Semantic search cannot run on the test DB (the ONNX model fails inside jest's vm
  context and the seeded exercises have no vectors), so the scenario test replaces only `searchByEmbedding` with a name
  filter over real catalog rows; the op's formatting and the tool wiring run for real.
- Green: 11 scenario tests in `workout-tools`; `type-check`, `lint` (0 errors), `test:unit` (199 suites, 2004 tests),
  `test:scenarios` (see commit).

### T6a — done (AC-CR1-6a)

- Red: `src/infra/ai/prompts/agent/__tests__/system-prompts.unit.test.ts` with `agent/index.ts` hidden —
  `TS2307: Cannot find module '..'`. Recorded after the fact (prompts were drafted before the test file; red reproduced by
  hiding the module).
- Green: 16 tests in the new suite; `type-check`, `lint` (0 errors), `test:unit` (200 suites, 2020 tests) green.
- Files: `prompts/agent/{directives,workout,coach,onboarding,index}.ts`, `domain/conversation/mode.ts` (`COACH_MODES`,
  `CoachMode`; T7a builds the pg enum from it, T8a adds `deriveMode`). Sizes (chars): onboarding 3157, coach 7220, workout 4278
  (pins 3200 / 7300 / 4300, ASCII-only enforced).
- The legacy directive modules contain non-ASCII text (em dash, Russian examples in greeting and time-reference), so they cannot
  be reused as strings; `directives.ts` holds the static ASCII English versions (identity, name usage, formatting, context
  note, language, greeting, time reference, privacy). The legacy modules are untouched and go with the graph (T13a).
- Workout prompt = I0 text in English. Changes from I0: the "answer in Russian" clause is the shared language directive; the
  context sentence says the first message carries the data and tool replies show the sets afterwards (D23); "confirm it as
  today's log shows it" became "as the tool reply shows it"; the closing format sentence is the formatting directive. The
  "you never 'asked' or 'change the plan'" sentence is kept as it stands in the source file. No identity directive in workout
  (the I0 persona line stands); coach and onboarding use it.
- Language rule: the directive reads the `Language:` line of `<context>`; for a user without a stored language the line says
  `not set` and the coach follows the client's own language (the existing `language.v2` behaviour, stated in the prompt).
- Coach = chat v4 + plan_creation v4 + session_planning v5 without transitions; both approval gates kept verbatim in meaning.
  It also states that past-day sets are edited with a workout id (T11d) and that no workout is started for them.
- `npm run test:unit -- <path>` does not filter (the script appends testMatch globs); a single file is run with
  `NODE_ENV=test npx jest --runTestsByPath <file>`.

### T6b — done (AC-CR1-6b, D23)

- Red: `agent/context.unit.test.ts`, `recent-workouts.unit.test.ts` and scenario `agent/context.integration.test.ts` with the new
  modules hidden — `TS2307: Cannot find module '@infra/agent/context/load-context'` / `'../context'` / `'../recent-workouts'`.
  Recorded after the fact (code first, red reproduced by hiding the modules).
- Green: unit 11 new tests, scenarios 3 new tests (`agent/context`); `type-check`, `lint` (0 errors; warnings 1332 → 1342, all
  of the repo's usual kinds), `test:unit` (202 suites, 2031 tests), `test:scenarios` (30 suites, 501 tests + 1 todo) green.
  The existing graph scenarios that run the training loader (`previous-session`, `exercise-history-lookup`, …) pass through the
  extracted function unchanged.
- Extracted, not copied: `loadWorkoutContext` (`infra/agent/context/load-context.ts`) is the body of the training loader; the
  graph spec now loads the session, keeps its two not-found replies, and calls it (`TrainingData` is an alias of
  `TrainingFactsData`, the identical shape). It takes the already loaded session instead of an id, so T8a reuses the session
  it loaded for `deriveMode`. `registrationProgress` (`blocks/registration-progress.ts`) is the collected / missing / name
  text that registration v1, v2 and the onboarding context all render (v1 and v2 had two copies of it).
- `episodeParagraph` and `EPISODE_SUMMARIES_V2` take `EpisodeParagraphSource` (label, ISO end time, the five lists;
  `StoredEpisodeSummary` still satisfies it), so the coach context renders notes through the same block. New domain types
  `EpisodeNote` (row-shaped: mode, closedAt, note) and `IEpisodeNoteSource` (`findRecentNotes(userId, limit)`, oldest first)
  in `domain/conversation/episode-note.ts`; T7a's repository implements the port. `EpisodeNoteLists` added to `episode.ts`.
- `renderBlocks` no longer calls `estimateTokens`; `RenderedBlock` lost `tokens`; the graph's `assemble-context` computes them.
- New `renderRecentWorkouts` (relative date, workout id, key, status when not completed, duration, auto-close marker, sets via
  `formatSetsLine`, exercises by order). It is the only new block; `buildHistorySection` / `buildRecentSessionsSection` stay
  for the graph and go at T13a. The coach context also reuses `buildClientProfileText`, `USER_FACTS_V2`,
  `buildActivePlanSection` (no target weights), `buildRecoverySection`, `TIME_GAP_V1`, `CURRENT_TIME_V1`.
- Deviations from the plan text: (1) no `loadOnboardingContext`: the onboarding context is the user alone, a loader would
  return nothing; (2) `renderOpeningContext` takes one input object (`mode` discriminates the data) and returns the
  `<context>` block followed by the client text; `renderTurnContext` is the NOW line and gap note only; (3) the coach
  context carries no `Due for review` yet (T6c); (4) `print-context` takes `<userId> <mode>` because `deriveMode` arrives in T8a;
  it reads through the repositories (the service's `getActiveSession` auto-closes timed-out workouts, a write) and prints no
  episode notes until T7a; (5) `TIME_REFERENCE_TEXT` now also names the recovery timeline's `2d ago (Mon) morning` labels and
  the workout size pin is 4350 (prompt sizes: onboarding 3157, coach 7244, workout 4302).
- A user without a stored language renders `Language: not set` (see T6a). `print-training-request` and its fixtures stay until
  T13a. The teardown line `failed to close DB pool` in jest output (global teardown has no dummy agent env) is pre-existing since
  T2b and does not fail runs.

### T6c — done (AC-CR1-6c, D14)

- Red (real, on unchanged code, tests written first): `fact-lifecycle.unit.test.ts` — `TS2305: Module '"../fact-lifecycle"' has no
  exported member 'ASK_ONCE_WINDOW_MS'` / `'dueForReview'`; `context.unit.test.ts` — `TS2353: ... 'dueForReview' does not exist in type
  'TurnContextInput'`; scenario `agent/due-for-review` — `TS2305: ... no exported member 'loadDueForReview'`, `TS2339: Property
  'markReviewAsked' does not exist on type 'UserFactsRepository'`, `Property 'reviewAskedAt' does not exist`.
- Green: 4 new unit tests (lifecycle) + 1 (context) and 4 scenario tests; `type-check`, `lint` (0 errors, 1344 warnings), `test:unit`
  (202 suites, 2036 tests), `test:scenarios` (31 suites, 505 tests + 1 todo) green.
- Migration `0025_lovely_red_hulk.sql`: `ALTER TABLE user_facts ADD COLUMN review_asked_at timestamp` (generated by `drizzle:generate`).
- `ASK_ONCE_WINDOW_MS` (7 days) and generic `dueForReview(facts, now)` live in `fact-lifecycle.ts`; the course check keeps its own
  config constant until T13. `loadDueForReview(deps, {userId, now})` (load-context.ts) archives `forget` and past-window `ask_once`
  facts, then returns `dueForReview([...getForPrompt, ...getExpiredActive])`. `markReviewAsked` is on `IUserFactsService` and
  `UserFactsRepository` (one transaction: short `ask_once` -> archived `expired`; long-term -> `review_asked_at`; scoped to the user's
  active facts).
- Deviation from the plan text: the due list is not a field of `CoachContextData`. D23 says later turns also carry `Due for review`
  and they load no opening data, so `dueForReview: UserFact[]` is a required field of `TurnContextInput` (onboarding passes `[]`) and
  the caller (T8a) runs `loadDueForReview` for coach and workout modes on every turn. `UserFact` gained `reviewAskedAt` (required), so
  ~25 test fixtures got `reviewAskedAt: null` (mechanical).

### T7a — done (AC-CR1-7a, D22)

- Red (real, tests first, nothing hidden): scenario `agent/agent-session-repository` on unchanged code —
  `TS2307: Cannot find module '@infra/db/repositories/agent-session.repository'`, plus `TS2769: No overload matches this call` on the
  `conversationRuns` / `conversationTurns` inserts that use the new columns (`mode`, `agentSessionId`, `costUsd`, `numTurns`,
  `rateLimit`, `limit_reached`, no `phase`).
- Green: 7 scenario tests in `agent/agent-session-repository`; `type-check`, `lint` (0 errors, 1344 warnings), `test:unit` (202 suites,
  2036 tests), `test:scenarios` (32 suites, 512 tests + 1 todo) green. `conversation-runs.schema.unit.test.ts` expected `phase_in`
  NOT NULL; it now expects nullable.
- Migration `0026_woozy_dreaming_celestial.sql` (generated by `drizzle:generate`): enums `coach_mode`, `agent_session_close_reason`;
  `conversation_run_outcome` + `limit_reached`; table `agent_sessions` (partial unique index one open session per user,
  `(user_id, closed_at)` index, FK user cascade, FK workout set null); `conversation_turns.phase` and `conversation_runs.phase_in`
  DROP NOT NULL; `conversation_turns.mode`; `conversation_runs.mode`, `agent_session_id` (FK `agent_sessions.id`), `cost_usd`
  numeric(12,6), `num_turns`, `rate_limit` jsonb. `mode` is nullable on both audit tables until T13b backfills it and sets NOT NULL.
  The `checkpoints*` tables are untouched.
- Port `domain/conversation/ports/agent-session.ports.ts` (`IAgentSessionRepository extends IEpisodeNoteSource`: `findOpenByUserId`,
  `create`, `touch`, `close`, `setNote`, `recordJobsFinished`, `recordJobsError`, `findRecentNotes`; `AGENT_SESSION_CLOSE_REASONS`) and
  `AgentSessionRepository`. `touch`, `close` and the jobs writers throw for an unknown id, `close` for a session that is not open;
  a second open session for a user fails on the unique index. The schema's `coach_mode` enum is built from `COACH_MODES` through the
  `@domain` alias (drizzle-kit resolves it).
- Graph compiles unchanged: consumers of the now-nullable `phase`/`phase_in` (`transcript-reader` `RunSummary`, evals `run-scenario`
  and `export-query` row types) widened to `string | null`; `DrizzleSummaryService.latestLegacySummary` throws on a summary row
  without a phase (the graph always writes one).
- D22's "replaces `workout_sessions.agent_session_id`": that column does not exist in the schema, so nothing was dropped.

### Test audit T1–T7a (rule 7, test agent, 2026-12-06)

Every suite was read against its task's AC and inventory rows. No fake was found (no test mocks its unit, none passes
regardless of the code); the gaps were missing failure, isolation and boundary cases. All added tests pass on the
current code; no production bug was exposed.

- T1 `agent-sdk.runtime.unit` — sound. Added: an inherited `CLAUDE_CODE_OAUTH_TOKEN` / `CLAUDE_CONFIG_DIR` in the
  process env is replaced by the configured ones; one of several MCP servers not `connected` fails; the "any order"
  test now asserts the mapped reply instead of `toBeDefined`.
- T2/T2b `coach-agent-config.unit` — sound. Added: empty token rejected; unknown effort rejected; `loadConfig` names
  both missing variables in one error (replaces the single-variable case).
- T3 `training-service-update-set.unit`, scenario `set-edit` — sound. Added: weight on a `none` exercise not stored
  (weight-mode contract); exercise not in the session rejected with no write; delete of a middle set keeps the other
  numbers; the cross-user case now also proves session A's own set did change.
- T4 `today-snapshot.unit` — sound. Added (exact output): an exercise without sets before a later one stays `planned`;
  bodyweight, cardio duration, incline and the set comment.
- T5 scenario `workout-tools` — the weakest suite (AC met, rules behind `log_sets` untested here, while their only
  other coverage is the LangGraph tool suites T13a deletes). Added: the id check walks nested schemas (JSON Schema of
  each tool); a failed item does not shift numbering on the next call; one call with warm-up, dumbbell per hand,
  `weightBasis: total`, RPE 7.3 → 7.5, comment, isometric hold (DB rows asserted); retro stamp = last activity + 5 min
  with the activity clock unchanged; a late first set is live; `finish_workout` on a stale workout completes at the
  last activity; `edit_set` reply carries the snapshot and the rounded RPE is stored; an empty edit changes nothing;
  history, facts (list and retract by query) and finishing are scoped to the caller. The test catalog lacks dumbbell
  and isometric rows, so the suite inserts `Dumbbell Bicep Curl` and `Plank`.
- T6a `system-prompts.unit` — sound. Added: the privacy line covers directories, OS, tool list, instructions, other
  clients (FI-CHAT-11); each prompt names only tools of its mode's T11e toolset and none of the old runtime.
- T6b `context.unit`, `recent-workouts.unit`, scenario `agent/context` — sound. Added: the workout loader does not
  load another user's history or facts.
- T6c `fact-lifecycle.unit`, scenario `agent/due-for-review` — sound. Added: the 7-day window and the review date are
  inclusive (edge due, edge + 1 ms not); a permanent fact is never due.
- T7a scenario `agent/agent-session-repository` — sound. The two generic `rejects.toThrow()` now assert the SQLSTATE
  (`23505` one open session, `23503` unknown session id) and that the first open session survives; added: `setNote`,
  `recordJobsFinished`, `recordJobsError` throw for an unknown id; deleting the user deletes its sessions.
- Finding, not a T1–T7a defect: `finish_workout(feedback)` (as `finish_training` before it) stores the feedback
  nowhere but the reply and the audit log line; FI-FIN-01 says "with optional feedback". Raised for the owner.
- Gate: `type-check`, `lint` (0 errors), `format:check`, `test:unit` (202 suites, 2051 tests), `test:scenarios`
  (32 suites, 520 tests + 1 todo) green.

### T7b — tests written, red (AC-CR1-7b; test agent 2026-12-06, not committed)

- Tests (implementers run, never edit): `src/domain/conversation/__tests__/agent-session-rules.unit.test.ts` (11),
  `tests/integration/scenarios/agent/agent-session.integration.test.ts` (14).
- Contract the tests fix:
  - `domain/conversation/agent-session-rules.ts`: `COACH_SESSION_GAP_MS = 3 h`;
    `decideSession(open: AgentSession | null, turn: {mode: CoachMode; workoutId: string | null; now: Date})` →
    `{action:'new'}` (none open) | `{action:'resume'}` | `{action:'close', reason:'mode_change'|'workout_changed'|'gap'}`.
    Order: mode differs → `mode_change`; workout mode and `workoutSessionId !== workoutId` (a nulled link included) →
    `workout_changed`; coach/onboarding idle `now - lastTurnAt > COACH_SESSION_GAP_MS` → `gap` (exactly 3 h resumes);
    workout never closes on a gap.
  - `SessionCloseJobs` exported from `@domain/conversation/ports`: `{ run(session: AgentSession): Promise<void> }`, called
    with the closed session (`closedAt`, `closeReason` set) after the row is closed in the DB.
  - `infra/agent/agent-session.service.ts`: `new AgentSessionService({repo: IAgentSessionRepository, runtime: {hasSession(id):
    Promise<boolean>}, closeJobs: SessionCloseJobs, logger: {warn(obj: Record<string, unknown>, msg: string): void}})`.
    `resolveForTurn(userId, {mode, workoutId, now})` → `{id, resume, opening}`: resume = `{id, resume:true,
    opening:false}`; otherwise close by rule (jobs run), create a row with a fresh uuid v4 (`mode`, `workoutSessionId =
    workoutId`, `startedAt = lastTurnAt = now`) and return `{id, resume:false, opening:true}`. A resume whose file is gone
    (`hasSession` false) → close `missing` at `now`, one `warn` with `{userId, sessionId}`, jobs run, new session.
    `touch(id, now)`; `close(userId, 'compact'|'cleared', now)` → `true` when an open session was closed, `false` when
    none; `cleared` runs no job.
- Red (real, on the unchanged code): unit — `TS2307: Cannot find module '../agent-session-rules'`; scenario —
  `TS2307: Cannot find module '@domain/conversation/agent-session-rules'`, `TS2305: Module '"@domain/conversation/ports"'
  has no exported member 'SessionCloseJobs'`, `TS2307: Cannot find module '@infra/agent/agent-session.service'`.
- Satisfiability: both suites were run green against a throwaway implementation kept outside the repository (scratchpad,
  25/25), so the tests do not contradict each other or the T7a repository.

### T7c — tests written, red (AC-CR1-7c; test agent 2026-12-06, not committed)

- Test (implementers run, never edit): `src/infra/agent/__tests__/agent-sdk.runtime.unit.test.ts`, rewritten for the
  T7c contract with every T1 case kept (28 tests).
- Contract the tests fix:
  - `AgentSdkRuntimeDeps` = `{query, getSessionInfo: AgentSessionInfoFn (= typeof getSessionInfo), env, processEnv,
    now: () => Date}`. `cwd` = `path.join(env.configDir, 'workdir')`, created (recursive) in the constructor, never
    wiped; a second instance on the same dir gets the same path and content. No `mkdtemp`.
  - `hasSession(id)` → `getSessionInfo(id, {dir: cwd})` !== undefined; a throwing lookup rejects (no fallback).
  - Options gain `abortController: AbortController`; `AGENT_TURN_TIMEOUT_MS = 400_000` exported; the turn's signal is
    aborted at exactly 400 s (not at 399.999 s) and never after a finished turn (timer cleared).
  - `CoachTurnResult.assistantUsage` (and `CoachAssistantUsage`) is replaced by `events: CoachTurnEvent[]` in stream
    order: `{kind:'assistant', messageId, requestId: string | null (wrapper request_id), model, text (text blocks of all
    frames joined with ''), toolUses: {id, name, input}[], usage: CoachUsage (last frame of that message.id, never
    summed), stopReason (last frame), receivedAt (now() at the last frame)}` | `{kind:'tool_result', toolUseId, toolName,
    result, isError, receivedAt}`. One assistant event per `message.id`, placed at its first frame. `toolCalls` stays.
  - `AgentLimitError` (`events`, `rateLimit: CoachRateLimit | null`) and `AgentUnavailableError` (`reason:
    'authentication'|'billing'|'overloaded'|'server'|'timeout'`, `events`) exported from `@domain/conversation/ports`.
    A failed turn with a `rate_limit_event` status `rejected` or an assistant `error: 'rate_limit'` → `AgentLimitError`;
    assistant `error` `authentication_failed` / `billing_error` / `overloaded` / `server_error` → `AgentUnavailableError`
    with that reason; the 400 s abort → `AgentUnavailableError('timeout')`; `invalid_request` and other failures stay
    plain errors (CORE_ERROR). The tests check the first two events of the partial list (the call before the failure and
    its tool result); whether the CLI's synthetic error message is an event is left to the implementer.
  - `userMessage` is still the prompt string (the two-block message is T8a).
- Red (real, on the unchanged code): `TS2305: Module '"@domain/conversation/ports"' has no exported member
  'AgentLimitError'` / `'AgentUnavailableError'` / `'CoachTurnEvent'`; `TS2305: Module '"../agent-sdk.runtime"' has no
  exported member 'AGENT_TURN_TIMEOUT_MS'` / `'AgentSessionInfoFn'`; `TS2353: 'getSessionInfo' does not exist in type
  'AgentSdkRuntimeDeps'`; `TS2339: Property 'hasSession' does not exist`; `Property 'events' does not exist on type
  'CoachTurnResult'`. With type diagnostics off: 18 failed, 10 passed (the kept T1 failure cases pass).
- Satisfiability: run green (28/28) against a throwaway runtime kept outside the repository.
- Not covered by unit tests (T7c plan items for the implementer): the bootstrap setting `process.env.CLAUDE_CONFIG_DIR`
  once from config, the local `getSessionInfo` probe without a model call, and the real-stream fixture capture.

### T7b — done (AC-CR1-7b, D15, D16)

- Green: `agent-session-rules` unit 11/11, scenario `agent/agent-session` 14/14 (no test edited). `decideSession` and
  `COACH_SESSION_GAP_MS` in `domain/conversation/agent-session-rules.ts`; `SessionCloseJobs` in
  `ports/agent-session.ports.ts`; `infra/agent/agent-session.service.ts` (`resolveForTurn`, `touch`, `close`). The close
  jobs receive the session with `closedAt` / `closeReason` set, after the row is closed.

### T7c — done (AC-CR1-7c)

- Green: `agent-sdk.runtime` unit 28/28 (no test edited). Fixed cwd `<configDir>/workdir`, `hasSession` via
  `getSessionInfo(id, {dir: cwd})`, `events` (one per `message.id`, usage of the last frame; the CLI's synthetic error
  message is an event too), `AgentLimitError` / `AgentUnavailableError` in `ports/coach-runtime.ports.ts`, 400 s abort.
  `CoachRuntime` gained `hasSession`; `assistantUsage` / `CoachAssistantUsage` are gone (no other reader existed).
- Not done here, left to the wiring task (T8c): setting `process.env.CLAUDE_CONFIG_DIR` once at bootstrap (no bootstrap
  constructs the runtime yet; `getSessionInfo` reads that variable in this process), and the real-stream fixture capture
  and local `getSessionInfo` probe (T10a live harness).
- Gate: `type-check`, `lint` (0 errors), `format:check`, `test:unit` (203 suites, 2077 tests), `test:scenarios` (33
  suites, 534 tests + 1 todo) green.

### T7c-fix (red)

- Test agent 2026-12-06, not committed. Cause: a real SDK stream (Agent SDK 0.3.337, subscription auth, one turn =
  a `log_sets` call, then a text reply) shows the T7c rule "usage from the last assistant frame" is wrong. The
  `usage` on an `assistant` message is the `message_start` snapshot (output 24 there, 103 final); the final per-call
  usage arrives only in the `stream_event` `message_delta` (no message id; it belongs to the preceding
  `message_start`, whose id equals the assistant messages' `message.id`); the per-call final usages sum to
  `result.usage` (output 103 + 32 = 135); cache writes are split into 5 m / 1 h TTL.
- Fixtures (sanitised captures, paths replaced by `/srv/coach-agent/...`):
  `src/infra/agent/__tests__/fixtures/sdk-turn-partial.json` (`includePartialMessages: true`) and `sdk-turn.json`
  (without partial messages).
- Contract the tests fix (`agent-sdk.runtime.unit.test.ts`, 36 tests, every earlier case kept):
  - Options gain `includePartialMessages: true`.
  - Events are grouped per API call by the `message_start` id. `CoachAssistantEvent`: `usage` = that call's
    `message_delta` usage; `stopReason` = `message_delta.delta.stop_reason` (assistant frames carry `null`);
    `receivedAt` is replaced by `startedAt` (`message_start`), `firstContentAt: Date | null` (first
    `content_block_delta`, time to first token) and `completedAt` (`message_delta`); `requestId` from the assistant
    frames. Text and tool uses still come from the assistant frames.
  - `CoachUsage` gains `cacheCreation5mInputTokens` and `cacheCreation1hInputTokens` (per call and in `totalUsage`;
    `message_delta` carries the split only per iteration, `message_start` and `result.usage` carry `cache_creation`).
  - On a success result: a call without `message_delta` throws naming the call; the per-call sum differing from
    `result.usage` in any field throws (message matches `/usage/i`); an assistant message with no `message_start`
    (a stream without partial messages) throws naming the message id. The CLI's synthetic error message (assistant
    `error` set, no stream events) still classifies the typed failures.
- Red (real, on the unchanged code): `TS2561: Object literal may only specify known properties, but
  'cacheCreation5mInputTokens' does not exist in type 'CoachUsage'` (test lines 479, 507, 599, 633, 645, 793). With
  type diagnostics off: 17 failed, 19 passed — e.g. the real fixture: `- "outputTokens": 103` / `+ "outputTokens":
  24`, `- "stopReason": "tool_use"` / `+ "stopReason": null`, `- "startedAt": …` / `+ "receivedAt": …`; options:
  missing `includePartialMessages`; the usage-mismatch, missing-`message_delta` and no-partial-stream cases:
  `Received promise resolved instead of rejected`.
- Other suites: `test:unit` 202 of 203 suites green (2049 tests); the only failing suite is this file.
- Satisfiability: 36/36 green against a throwaway runtime kept outside the repository.
- Green (implementer 2026-12-06): `agent-sdk.runtime` unit 36/36 (no test edited); gate `type-check`, `lint` (0 errors,
  1355 warnings, unchanged), `format:check`, `test:unit` (203 suites, 2085 tests), `test:scenarios` (33 suites, 534
  tests + 1 todo) green.

### T11a–T11c (red)

- Test agent 2026-12-06, not committed. Tests (implementers run, never edit), all in
  `tests/integration/scenarios/agent/`: `profile-tools.integration.test.ts` (28), `plan-tools.integration.test.ts`
  (18), `start-workout.integration.test.ts` (16); helper `tool-call.ts` (`callTool` validates the arguments against the
  tool's input schema as the MCP layer does, unknown keys stripped, a violation returned as an error without calling
  the handler; `catalogWithWordSearch` replaces only the vector step of semantic search by a word match over real
  catalog rows, as in T5).
- Contract the tests fix:
  - `@infra/agent/tools/profile-tools`: `buildProfileTools({userId, deps: {userService}})` → `[save_profile,
    complete_registration]` (SDK tool definitions, handlers callable directly). `save_profile` args: `age`, `gender`
    (`male|female`), `height`, `weight`, `fitnessLevel`, `fitnessGoal`, `firstName`, `timezone`, `language` (`ru|en`,
    stored as `languageCode`). Numeric ranges are not in the schema: `validateExtractedFields` decides per field, valid
    fields are stored, each invalid one is named with its `FIELD_HINTS` text and the reply is `isError`; an invalid
    timezone is named with "IANA"; a blank first name, an empty call or nothing valid → `isError`, nothing written.
    Never changes `profileStatus`. `complete_registration{}`: missing fields named by `FIELD_LABELS` → `isError`;
    otherwise `profileStatus = 'complete'`. `REQUIRED_FIELDS` exported by `registration.validation.ts`.
  - `@infra/agent/tools/plan-tools`: `buildPlanTools({userId, deps})` → `[save_plan, get_plan]`; deps offered by the
    test: `workoutPlanRepository`, `exerciseRepository`, `embeddingService`, `userFactsService`, `now`. `save_plan`
    args = the old `save_workout_plan` schema (2–7 templates, ≥ 1 exercise each, ≥ 1 progression rule, recovery
    guidelines required, no `targetWeight`). Stored `planJson` = `{goal, trainingStyle, targetMuscleGroups,
    recoveryGuidelines, sessionTemplates, progressionRules}` with catalog names. Unknown id → `isError` naming the id
    and exactly three candidates (id and name) found for the entry's `exerciseName`; name mismatch, permanent
    constraint → `isError`, nothing written; other constraints → saved, reply names fact and exercise. Constraints are
    read at `deps.now()`. Reply: plan name, no instructions to the model. `get_plan{}`: `buildActivePlanSection`
    text of the active plan; none → not an error, text matches `/no active plan/i`.
  - `@infra/agent/tools/start-workout-tools`: `buildStartWorkoutTools({userId, deps})` → `[start_workout]`; deps
    offered: `trainingService`, `workoutPlanRepository`, `exerciseRepository`, `embeddingService`,
    `userFactsService`, `now`. Args = `buildSessionRecommendationSchema({dropTargetWeight: true})` + `place`; no
    status. Creates `in_progress` with `startedAt`, `planId` of the caller's active plan or null, `sessionKey`,
    `place` or null, `sessionPlanJson` = the args without `place`, catalog names. Same id/name/constraint rules as
    `save_plan`. A workout already in progress → `isError` matching `/active/i`. Reply: workout id + `# Today`.
  - D26 (orchestrator 2026-12-06): when the user has a workout in `planning` status (prepared in the web app),
    `start_workout` begins that workout through the domain begin path (status `in_progress`, `startedAt` set, the
    app's session plan kept, `place` applied if given) instead of creating a second one; the reply says it began the
    workout prepared in the app, with its id and the snapshot. Exercises passed in that case → `isError` saying a
    prepared workout exists and is started without exercises; nothing changes. So the schema makes `exercises` (and
    the other plan fields) optional. A workout in progress still → the active-session error, with or without
    exercises.
  - `save_profile`'s `language` field description says it changes the reply language when the user asks for it.
  - Test fixes 2026-12-06 (orchestrator): the language description is read through `z.toJSONSchema` (zod 4 `$ZodType`
    has no `description`). A profile save that updates no user row is `systemError` (no fallbacks): `saveProfileOp`
    returns `{ok:false, kind:'system_error', message ∋ userId}`; the tool surfaces it as an `isError` reply, the same
    rendering T5 uses for `systemError` (`outcomeReply`). New case in `profile-tools` (29 cases); red on the current
    implementation: `- "kind": "system_error"` / `+ "kind": "user_error"`. `episode-memory.integration.unit.test.ts`
    now mocks `updateProfileData` with the updated user row, as the real service returns. Gate: type-check, lint
    (0 errors), `test:unit` 203/203 green; `test:scenarios` 35/36 suites, the only failure is this case.
  - Same rule for `complete_registration` (orchestrator 2026-12-06): a missing user row → `completeRegistrationOp`
    returns `system_error` naming the id; the tool replies `isError`. Red: `- "kind": "system_error"` /
    `+ "kind": "user_error"`. `profile-tools` now 31 cases, 29 green, the two missing-user cases red.
  - Ops `ops/profile.op.ts`, `ops/save-plan.op.ts`, `ops/start-workout.op.ts` per the task text; the tests reach them
    only through the tools.
- Red (real, on the unchanged code): `TS2307: Cannot find module '@infra/agent/tools/profile-tools'` /
  `'@infra/agent/tools/plan-tools'` / `'@infra/agent/tools/start-workout-tools'`; `TS2305: Module
  '"@domain/user/services/registration.validation"' has no exported member 'REQUIRED_FIELDS'`. `type-check` has 7
  errors, all in these three files. Assertion-level red needs the modules to exist: against tools with the right names
  and schemas whose handlers write nothing and reply "Saved." (scratchpad), 48 failed, 10 passed (the passing ones are
  the schema cases: tool surface, `REQUIRED_FIELDS`, enum and incomplete-plan rejections).
- Satisfiability: 62/62 green (after D26) against a throwaway implementation kept outside the repository.
- Other suites: `test:unit` 203 suites (2085 tests) green; `test:scenarios` 33 of 36 suites green (534 tests + 1
  todo), the three failing are these files.

### T11a–T11c — done (implementer 2026-12-06)

- Ops (`infra/agent/ops/`): `profile.op.ts` (`saveProfileOp`, `completeRegistrationOp`), `plan-exercises.op.ts`
  (`checkPlanExercises`, `unknownIdsOutcome`: id / name / constraint checks shared by plans and workouts),
  `save-plan.op.ts` (`SavePlanSchema`, `savePlanOp`), `start-workout.op.ts` (`createWorkoutSession`, `startWorkoutOp`
  with D26). Tools: `tools/profile-tools.ts`, `tools/plan-tools.ts`, `tools/start-workout-tools.ts`, shared plumbing in
  `tools/tool-support.ts` (also used by `workout-tools.ts` now). `REQUIRED_FIELDS` moved to `registration.validation.ts`.
- Old tools call the ops: `save_profile_fields`, `save_timezone`, `set_language`, `complete_registration`,
  `save_workout_plan`, `start_training_session`. `update_profile` is untouched (its unit test pins the text
  "Profile updated:" and it validates nothing; it duplicates `save_profile_fields` and goes at T13).
- Green: `type-check`, `lint` 0 errors, `format:check`, `test:unit` 203 suites / 2085 tests, `test:scenarios` 36 suites / 598 tests (+1 todo).

### T11d–T11e (red)

- Test agent 2026-12-06, not committed. Tests (implementers run, never edit):
  `tests/integration/scenarios/agent/past-workout-edit.integration.test.ts` (16, T11d),
  `src/infra/agent/__tests__/coach-mcp-server.unit.test.ts` (15, T11e),
  `tests/integration/scenarios/agent/set-place.integration.test.ts` (4, T11e). They reuse `tool-call.ts`
  (`callTool`, `catalogWithWordSearch`, `schemaText`) and `session-seed.ts`; no helper changed.
- Contract the tests fix:
  - `@infra/agent/tools/set-tools`: `type WorkoutScope = {kind: 'active'; userId; workoutId} | {kind: 'byId';
    userId}`; `buildSetTools({scope, deps: WorkoutToolDeps})` → exactly `log_sets`, `edit_set`, `delete_set`,
    `get_history`. `buildWorkoutTools({userId, sessionId, deps})` and the T5 suite stay as they are.
  - `active` scope: no schema has `workoutId`/`userId`/`sessionId`; a `workoutId` argument is stripped by the schema,
    so writes land in the closed-over workout only.
  - `byId` scope: `log_sets`, `edit_set`, `delete_set` take a required top-level `workoutId` (missing → schema
    rejection); `get_history` takes none. The id resolves only to the caller's `in_progress` or `completed` workout;
    another user's workout (either status), the user's `planning` or `skipped` workout, or an unknown id → `isError`
    matching `/not found/i`, reply leaks none of that workout's sets, no row or set changes.
  - A `completed` workout stays `completed` with `completedAt`, `durationMinutes`, `lastActivityAt` unchanged; an
    added set gets `createdAt = lastActivityAt + RETRO_SET_OFFSET_MS` (BR-TRAINING-049, inside the workout window);
    an exercise not in it becomes a new `completed` row (other rows keep their status); a failing item stops the call
    (`Item N failed`, earlier items stored). Edit rounds RPE to 0.5. Every write reply is that workout's snapshot
    (`<name> [exercise id: <id>]`, sets as `8 reps @ 70 kg`), not another workout's.
  - SPL-06: `start_workout`, then `log_sets` with the new workout id → sets on that `in_progress` workout, live
    (no "retro"). EX-03: `get_history` in coach mode lists only the caller's completed performances, newest first,
    excluding the in-progress workout; none → `no completed record`, not an error.
  - `@infra/agent/coach-mcp-server`: `buildCoachMcpServer(mode: 'onboarding' | 'coach' | 'workout', scope:
    WorkoutScope, deps)` → `{server, allowedTools}`; `deps` = `WorkoutToolDeps` + `userService` +
    `workoutPlanRepository`. `server` is the SDK server named `coach`; its tools are exactly the plan's T11e set per
    mode (workout = the nine T5 tools + `set_place` + `save_profile`); `allowedTools` = `mcp__coach__<name>` of exactly
    the server's tools, no duplicates; no schema takes a user or session id; coach-mode set writes take `workoutId`,
    no workout-mode tool does. Workout mode with a `byId` scope throws.
  - `set_place{place}` (only key, `min(1)`): stores the place on the scope's active workout, a later call replaces
    it, other workouts untouched; reply contains the stored place and no instruction to the model
    (`/acknowledge|user's language|briefly|you should/i` absent).
- Red (real, unchanged code): `TS2307: Cannot find module '@infra/agent/tools/set-tools'`
  (`past-workout-edit`), `TS2307: Cannot find module '@infra/agent/coach-mcp-server'` (`coach-mcp-server`,
  `set-place`). `test:unit` 203 of 204 suites green (2085 tests), the failing one is `coach-mcp-server`;
  `test:scenarios` 36 of 38 suites green (598 tests + 1 todo), the failing two are these files.
- Satisfiability: 35/35 green (and the T5 suite 16/16) against a throwaway implementation kept in the scratchpad and
  removed from the tree afterwards.

### T11d — done (implementer 2026-12-06)

- `infra/agent/tools/set-tools.ts`: `WorkoutScope`, `buildSetTools({scope, deps})` (`log_sets`, `edit_set`, `delete_set`,
  `get_history`), the one implementation of the set tools. `byId` writes resolve the workout through
  `workoutSessionRepo.findById` and accept only the caller's `in_progress` / `completed` workouts (else a plain
  "Workout not found." error reply, a `warn` log). `logSetOp` now treats a `completed` session as finished (retro-dated
  set, `finishedSession: true`) — one rule for the LangGraph tool and the agent tool. `workout-tools.ts` composes
  `buildSetTools` with `tools/fact-tools.ts` (`manage_fact`, `list_facts`) and `tools/search-tools.ts`
  (`search_exercises`), extracted from it; `buildWorkoutMcpServer` (no caller) is removed, the per-mode server is T11e.
- Green: `type-check`, `lint` 0 errors (1364 warnings, 5 fewer than before), `test:unit` 2100 tests (the T11e unit
  suite red at this commit's tree is not part of the count), `test:scenarios` 38 suites / 618 tests (+1 todo).

### T11e — done (implementer 2026-12-06)

- `infra/agent/coach-mcp-server.ts`: `buildCoachMcpServer(mode, scope, deps)` → `{server, allowedTools}`; the tool list is
  built once per mode and both outputs derive from it; workout mode with a `byId` scope throws. `set_place` =
  `tools/place-tools.ts` over `ops/set-place.op.ts`, which `set_session_place` (LangGraph) now calls too; the agent
  reply is the stored place only, the old tool appends its acknowledge instruction itself.
- Green: `type-check`, `lint` 0 errors, `test:unit` 204 suites / 2100 tests, `test:scenarios` 38 suites / 618 tests (+1 todo).

### T12a–T12d (red)

- Test agent 2026-12-06, not committed. Tests (implementers run, never edit):
  `src/infra/agent/__tests__/agent-sdk.runtime.job.unit.test.ts` (10, T12a), `src/config/__tests__/coach-agent-config.unit.test.ts`
  (+3, T12a), `tests/integration/scenarios/agent/audit-importer.integration.test.ts` (6, T12a),
  `episode-note-job.integration.test.ts` (9, T12b), `facts-job.integration.test.ts` (18, T12c),
  `session-close-jobs.integration.test.ts` (12, T12d); helper `agent-job-world.ts` (`seedClosedSession` stores runs with
  `agent_session_id` and their turns as T8a will; `fakeJobRunner` answers from a script and parses with the job's own
  schema, as the real `runJob` does; `recordingLogger`).
- Contract the tests fix:
  - `@domain/conversation/ports`: `CoachJob<T> = {systemPrompt, input, schema: z.ZodType<T>, model}`,
    `CoachJobRunner = {runJob<T>(job): Promise<T>}`. The plan's `jsonSchema` is derived from `schema` (one source).
  - `AgentSdkRuntime.runJob(job)`: prompt = `input`; options include `systemPrompt`, `tools: []`, `strictMcpConfig: true`,
    `settingSources: []`, `allowedTools: []`, `permissionMode: 'dontAsk'`, `persistSession: false`, `model` = the job's,
    the T7c `cwd`, the stripped `env`; no MCP server, no `resume` / `sessionId`; `outputFormat` = `{type: 'json_schema',
    schema}` with the JSON schema of `job.schema` (strict object → `additionalProperties: false`). Returns
    `structured_output` parsed by `job.schema`; a mismatch, an unknown key, a missing `structured_output`, an error
    result (message has subtype and errors) or a stream without a result throws. Config `COACH_AGENT_JOB_MODEL`
    (default `haiku`, empty rejected).
  - `@infra/agent/audit-importer`: `importAgentCalls({runId, userId, agentSessionId, resume, systemPrompt, userMessage,
    events})`: one `llm_calls` row per assistant event, `call_index` 1..n; `request = {agentSessionId, resume, input}`,
    `input` = `[{type:'text', text: userMessage}]` for the first call, `[{type:'tool_result', toolUseId, toolName,
    content, isError}]` (results since the previous call) for later ones; `response = {messageId, requestId, text,
    toolUses, stopReason, usage}` (`usage` = `CoachUsage` with the 5 m / 1 h split); `input_tokens`, `output_tokens`,
    `cache_read_tokens`, `cache_write_tokens` (= `cacheCreationInputTokens`), `reasoning_tokens` null; `latency_ms` =
    `completedAt - startedAt`; `prompt_hashes` = [sha256 hex of the system prompt], `prompt_blobs` upserted (one row per
    distinct prompt, a pruned null content restored); the prompt text is never in `request`. No events → no rows.
  - `@infra/agent/jobs/episode-note.job`: `EpisodeNoteOutputSchema` (the four lists since D37, strict),
    `runEpisodeNoteJob(session, {jobs, sessions, model})`, prompt `EPISODE_NOTE_PROMPT` from
    `@infra/ai/prompts/agent/episode-note` (ASCII). Input = the session's `human` / `ai` turns (runs linked by
    `agent_session_id`) in order as `User: <text>` / `Coach: <text>`; tool rows, other sessions and other users excluded.
    Stores the output with `setNote`; never writes `jobs_finished_at` / `jobs_error`. Empty-session decision: no user
    text → no model call, note stays null (T12d still marks the jobs finished). A runner error rejects, nothing stored.
  - `@infra/agent/jobs/facts.job`: `FactsJobOutputSchema = {operations: FactOperation[]}` with `evidence` required on
    every op (confirm included, D13); `runFactsJob(session, {jobs, userFacts, model, now, logger: {warn}})`, prompt
    `FACTS_EXTRACTION_PROMPT` (ASCII, says "verbatim"). Input lists the user's active facts with ids (not archived, not
    another user's) and the session transcript. An op is kept only if `evidence` is a substring of one user message of
    that session; a paraphrase, a coach quote, a quote stitched from two messages or one from another session is dropped
    with one `warn` `{sessionId, op}` whose log record does not contain the quote, and writes nothing. Kept add / update
    store `evidence` = quote and `source_turn_id` = the quoted user turn; confirm bumps `confirmations`, text unchanged;
    update archives the old row `superseded` and links the new one (`supersedes_id`); retract archives with
    `closed_by_user_at`; another user's fact id changes nothing; a permanent add without the user stating permanence is
    stored `long_term`. Long-term `review_after` = `now + reviewInDays`. Empty session → no model call.
  - `@infra/agent/jobs/session-close-jobs`: `new AgentSessionCloseJobs({jobs, sessions, userFacts, model, now, logger:
    {warn, error}})` implements `SessionCloseJobs`. For gap / mode_change / workout_changed / compact / missing (coach and
    workout sessions): both jobs, started in parallel (both asked before either answers), then `jobs_finished_at = now`,
    `jobs_error` null. `cleared`: no job, nothing written. A failed job: `run` resolves, `jobs_error` names it (`note` /
    `facts`) with its message, `jobs_finished_at` stays null, one `error` log with `{sessionId, userId}`, the other job's
    result is kept; both failing → both named. Empty session → no model call, finished, note null.
- Red (real, on the unchanged code): `TS2305: Module '"@domain/conversation/ports"' has no exported member 'CoachJob'`
  (and `'CoachJobRunner'`); `TS2339: Property 'runJob' does not exist on type 'AgentSdkRuntime'`; `TS2551: Property
  'COACH_AGENT_JOB_MODEL' does not exist` (this blocks the whole config suite, its 10 earlier cases included);
  `TS2307: Cannot find module '@infra/agent/audit-importer'` / `'@infra/agent/jobs/episode-note.job'` /
  `'@infra/agent/jobs/facts.job'` / `'@infra/agent/jobs/session-close-jobs'` / `'@infra/ai/prompts/agent/episode-note'`
  / `'@infra/ai/prompts/agent/facts-extraction'`.
- Other suites: `test:unit` 203 of 205 suites green (2090 tests), the failing two are the job and config suites;
  `test:scenarios` 38 of 42 green (618 tests + 1 todo), the failing four are these files. Lint and prettier clean on the
  new files.
- Satisfiability not proven: a throwaway implementation under `src/` was refused by the permission classifier (scope =
  test files only), so the suites were never run green.
- Open for the orchestrator: `runJob` returns the output only, so the job model calls (note, facts) leave no `llm_calls`
  row (FI-AUD-03 says every model call); recording them needs a run id the close jobs do not have.
- D27 (orchestrator 2026-12-06): every model call is audited, background jobs included (FI-AUD-03). This replaces the
  "Open for the orchestrator" item above. Tests amended (test agent 2026-12-06, not committed):
  - `runJob` returns `CoachJobResult<T> = {output, events, totalUsage, costUsd, durationMs}` (`events` = the T7c
    per-call events); its options gain `includePartialMessages: true`. The unit fake stream now plays one API call
    (`message_start`, a `StructuredOutput` tool use, `message_delta`) before the result; asserted: event with request id,
    model, usage and stop reason, `totalUsage`, `costUsd`, `durationMs`.
  - New column `llm_calls.job` (text, null for a coach turn, `note` | `facts` for a job; migration needed).
    `importAgentCalls` takes an optional `job`; turn rows assert `job: null`, a new case asserts `job: 'facts'` (7 cases).
  - The note job and the facts job import their calls: one row per call with `job`, a fresh run id per job execution
    (not a conversation run's id), `userId`, `request = {agentSessionId: <closed session>, resume: false, input:
    [{type:'text', text: <job input>}]}`, `response.requestId`, usage tokens, the job prompt hash. Empty session and a
    failed model call → no row. `session-close-jobs`: a successful close has one `note` and one `facts` row, two
    distinct run ids. Helper `agent-job-world.ts`: the fake runner returns the D27 result shape (`req_job_<n>`,
    `JOB_CALL_USAGE`); `jobCallRows(agentSessionId)` reads rows with `job` set.
  - Counts now: job unit 10, audit-importer 7, episode-note-job 10, facts-job 18, session-close-jobs 12. Red: as above
    plus `TS2305 ... 'CoachJobResult'` and `TS2339: Property 'job' does not exist` on `llmCalls`. Other agent scenario
    suites: 9 of 9 green (114 tests). Lint and prettier clean.
- Failed job calls are audited too (orchestrator 2026-12-06; the old recorder wrote error rows). Tests amended:
  - Every `runJob` rejection carries `events` (the calls made before it, T7c): error result after a call, schema
    mismatch after a call (1 event each), stream without a result (none); a rejected rate limit → `AgentLimitError`
    (unit now 11).
  - `importAgentCalls` takes optional `failure: {model, errorClass, errorMessage, latencyMs}`: after the call rows,
    one row with `response` null, `error_class` / `error_message` set, input = the delta since the last call (the user
    message when no call was made). audit-importer now 9.
  - Note and facts jobs on failure: the calls the error carries, then the error row (same run id, `job` set), then
    reject with the error. Fake runner: a thrown answer becomes `AgentUnavailableError('overloaded')` carrying the
    call; a schema mismatch an error carrying it. Close jobs: the failed job's rows end with its error row, the other
    job's rows are clean.

### T12a–T12d — done (implementer 2026-12-06)

- Green: job unit 11, config 13, audit-importer 9, episode-note-job 10, facts-job 18, session-close-jobs 12. Full gate:
  `type-check`, `lint` (0 errors), `test:unit` 205 of 205 suites (2114 tests), `test:scenarios` 42 of 42 (667 tests + 1 todo).
- `runJob` shares the stream reader with `run` (`consume`, `guarded`, `baseOptions`); every job failure is an
  `AgentLimitError`, an `AgentUnavailableError` or an `AgentJobError`, each carrying `events`. The job init check accepts
  no MCP server and no tool but `StructuredOutput`. `outputFormat.schema` = `z.toJSONSchema(job.schema)`.
- One `prompt_blobs` upsert: `storePromptBlob` in `infra/db/prompt-blobs.ts`, used by `llm-call-recorder.ts` and
  `agent/audit-importer.ts`. Migration `0027` adds `llm_calls.job`.
- Facts prompt is new ASCII text built from the v7 data sources (`BREAK_REASONS`, `SCHEMES`, `FACT_LIFECYCLE_BOUNDS`);
  v7's em-dash fact tail is dropped because `evidence` keeps the words (the parsers treat the tail as optional).
  `knownFactLine` is exported from summarizer v7 and reused. Fact operations moved to
  `domain/user/services/fact-operations.ts`; compact.node imports it (context strings now say "closed conversation").
- Evidence time of a kept operation = `createdAt` of the quoted user turn (newest holder of the quote).

### T8a (red)

- Test agent 2026-12-06, not committed. Tests (implementers run, never edit):
  `src/domain/conversation/__tests__/mode.unit.test.ts` (5), `tests/integration/scenarios/agent/coach-turn.integration.test.ts`
  (27), `tests/integration/scenarios/agent/scripted-query.integration.test.ts` (5, self-check of the helper against the
  real runtime), `tests/integration/scenarios/agent/journeys/*.integration.test.ts` (13 files, 69); helpers
  `tests/helpers/scripted-query.ts`, `tests/integration/scenarios/agent/coach-turn-harness.ts`, `journeys/journey-world.ts`.
  Amended for the T8a contract: `agent-sdk.runtime.unit.test.ts` (prompt case), `prompts/agent/__tests__/context.unit.test.ts`
  and `agent/context.integration.test.ts` (renderer output).
- Scripted query: a fake SDK `query` playing per-turn scripts in the real stream shape of `fixtures/sdk-turn-partial.json`
  (init with the server's tool list and `connected`, `message_start` / deltas / assistant frames / `message_delta` per
  call with per-call usage summing to the result, `rate_limit_event`, user `tool_result`, `result`); a scripted tool call
  validates the input against the tool's schema and runs the REAL handler of the MCP server in `options.mcpServers.coach`;
  API failures are the CLI's synthetic error message + error result; sessions: `sessionId` creates, `resume` of an unknown
  id fails, `getSessionInfo` reads the same store. No scripted turn left, a tool the turn does not offer, no session id →
  throw. Every query is recorded (options, prompt, tool calls with replies, streamed usage/cost/rate limit).
- Contract the tests fix:
  - `deriveMode({needsRegistration, workoutInProgress})` in `domain/conversation/mode.ts`: registration first, then workout,
    else coach.
  - `CoachTurn` drops `userMessage` for `context` + `userText`; the runtime sends ONE SDK user message
    (`{type:'user', parent_tool_use_id: null, message: {role:'user', content: [text context, text userText]}}`) as an
    async-iterable prompt. `renderOpeningContext` / `renderTurnContext` return the `<context>…</context>` block only
    (`userText` leaves `TurnContextInput`).
  - `new CoachTurnService({runtime, sessions: AgentSessionService, episodeNotes, userService, trainingService,
    exerciseRepository, workoutSessionRepo, workoutPlanRepository, embeddingService, userFactsService, settings: {model,
    effort, maxTurns}, now, logger: {info, warn, error}})` in `infra/agent/coach-turn.service.ts`, a `ConversationRunPort`;
    `run({userId, text})` → `{text, runId, mode}`.
  - `run`: unknown user → `USER_NOT_FOUND`, no query, no row; the caller's stale workout is auto-closed (another user's is
    not); mode per `deriveMode`; prompt / toolset (T11e) / settings per mode; workout scope = the active workout, coach =
    `byId`. Session: new → `sessionId` + opening context of the mode; within the gap → `resume` + turn context, session
    touched; rollover `gap` (> 3 h coach), `mode_change`, `workout_changed`, `missing` (warn `{userId, sessionId}`) with
    the close jobs (note in the next opening context). Gap note = time since the user's previous human turn, ≥ 3 h.
    `Due for review` in coach/workout turns; marked asked after a successful turn only.
  - Persistence: the human turn before the runtime (kept once on any failure, linked to the failed run); then per event in
    stream order `ai` (non-empty text, role assistant), `tool_call` (short tool name), `tool_result` (the reply), seq
    1..n, `mode` on every row, rows stamped with `deps.now()`; one `conversation_runs` row (mode, agent session, model of
    the calls, tokens in/out/cached/cache-write = the turn totals, `cost_usd`, `num_turns`, `rate_limit`, `tool_calls`
    `[{name, isError}]` short names, outcome); `llm_calls` per call via the importer (first input holds the context and
    the text). Reply = every non-empty assistant text joined by a blank line; none → catalog `empty_reply` (user language).
  - Failures: `AgentLimitError` → `LIMIT_REACHED` (new, `HTTP_STATUS_BY_CODE.LIMIT_REACHED = 429`, outcome
    `limit_reached`, rate limit stored); `AgentUnavailableError` → `LLM_UNAVAILABLE`; other → `CORE_ERROR`; partial
    events persisted (rows, a call row + an error row in `llm_calls`), error class/message on the run row, an `error` log
    with the run id; the next turn works.
  - `compact` → closes `compact` with jobs → `compacted`; none open → `nothing_to_compact`; unknown user → `USER_NOT_FOUND`.
    `clearContext` → closes `cleared` (no job) + `system_note` with `context_cleared`; the next turn opens a new session.
    `withRunMutex(service)`: a second call within `waitMs` → `THREAD_BUSY`, no row; a longer wait serialises (resume).
- D29 (orchestrator 2026-12-06): mixing the DB clock and the app clock is a latent bug (stale detection compares the
  app `now` with DB-stamped times). The workout timestamps `start_workout` writes (`started_at`, `created_at`,
  `last_activity_at`), and any other row the turn creates that stale / rollover logic reads, come from the injected run
  clock, not a column default. The harness no longer re-stamps rows; new case `run clock (D29)` in coach-turn (27 cases
  now) asserts the three columns lie within the fake clock of the turn. Against the throwaway (DB defaults) it fails, and
  so do the cases that depend on it: coach-turn `mode_change` rollover and the 3 retro-timestamps cases (5 of 96); the
  other 91 stay green.
- Journeys ported (b-full-workout, c-catch-up-logging ×2 wordings, retro-timestamps, stale-session-autoclose, set-edit,
  set-kind, isometric-hold, bug-042, t1-weight-logging i–m, review-training, failed-run-transcript, run-error-cause,
  planning-set-logging), same DB end states with task-shaped tools. Not ported, by decision:
  - phase / transition assertions (`request_transition`, `phaseIn/Out`, `transition.path`, same-run hand-off) — no phases
    (D10, D12);
  - "the previous turn verbatim in the next prompt" (AC-CC-1) — history lives in the SDK session (D2); resume is asserted;
  - the next turn's `# Today` line / `Place:` (set-kind AC-SK-2, bug-042) — later turns carry no Today block (D23); asserted
    on the write reply snapshot and the DB instead;
  - BUG-052 "the reply does not claim it logged" — model behaviour (T10b); m asserts nothing can be stored;
  - AC-RRP-3 (one in-progress workout under a race) and the T3 service cases stay in the service-level suites
    `scenarios/review-training` and `scenarios/set-edit`, which do not use the graph; workout mode has no `start_workout`.
- Red (real, unchanged code): `TS2307: Cannot find module '@infra/agent/coach-turn.service'` (harness → coach-turn + 13
  journeys); `TS2305: Module '"../mode"' has no exported member 'deriveMode'`; `TS2353: … 'context' does not exist in type
  'CoachTurn<…>'` (runtime unit, scripted-query self-check); `TS2345: … Property 'userText' is missing … 'TurnContextInput'`
  (context unit 8×, context integration 2×); `TS2339: Property 'LIMIT_REACHED' does not exist on type …`. With type
  diagnostics off: mode 5/5 fail (`deriveMode is not a function`); runtime unit 1 of 36 (`expected an async iterable
  prompt, got undefined`); context unit 2 fail; context integration 1 fail; scripted-query self-check 5/5 (`scripted
  query: unsupported prompt undefined`).
- Other suites: `test:unit` 203 of 206 suites green (2070 tests), the three failing are mode, runtime, context;
  `test:scenarios` 41 of 57 green (663 tests + 1 todo), the 16 failing are the new files and `agent/context`. Lint (0
  errors) and prettier clean on every touched test file.
- Satisfiability: 100/100 (coach-turn, journeys, self-check) green against a throwaway service + two-block runtime kept in
  the scratchpad (outside the repository), except `HTTP_STATUS_BY_CODE.LIMIT_REACHED`, which the throwaway did not add
  (the rest of that case green with the line removed).

### T8a — done (implementer 2026-12-06)

- Green (no test edited): `mode`, `agent-sdk.runtime` and `prompts/agent` context units 49/49, scenarios
  `agent/**` 28 suites / 264 tests (coach-turn 27, journeys 69, scripted-query 5, `agent/context`). Gate: `type-check`,
  `lint` (0 errors, 1374 warnings; no touched file gained one), `test:scenarios` 57 suites / 768 tests (+1 todo),
  `tests/integration/api` + training repository/service suites green; `test:unit` 205 of 206 suites (2118 of 2119 tests).
- `keyed-mutex.unit.test.ts:113` pinned the pre-T8a code set of `HTTP_STATUS_BY_CODE`; the test agent added
  `LIMIT_REACHED`, after which `test:unit` is 206/206 suites (2119 tests).
- `infra/agent/coach-turn.service.ts` (`CoachTurnService`, a `ConversationRunPort`): user → `getActiveSession` (stale
  auto-close) → `deriveMode` (`domain/conversation/mode.ts`) → gap since the previous human turn → human turn stored →
  `resolveForTurn` → `loadDueForReview` (coach/workout) → opening or turn context → `buildCoachMcpServer` → runtime →
  transcript rows per event, `importAgentCalls`, `conversation_runs` row, `touch`, `markReviewAsked`. Failure: partial
  events, the failed call row, a run row with outcome / error / rate limit, `error` log, typed `LimitReachedError` (new,
  429) / `LlmUnavailableError` / `CoreError`. `compact` / `clearContext` per D15 (the note is in the derived mode).
  Not wired (T8c). Every failure after the user is found leaves the human row and a run row (the session may be null).
- `CoachTurn` has `context` + `userText`; the runtime sends one SDK user message with two text blocks. The renderers
  return the `<context>` block only; `print-context` prints the two blocks. The importer takes the text blocks.
- Reused, extended instead of copied: the transcript service (`TranscriptLabel`: a graph phase, or an agent mode with
  the run clock that stamps the rows; a standalone `tool_call` message; `lastHumanTurnAt`), the run service
  (`recordAgentRun` with `AgentRunRecord`), `eventsOfFailure` next to `callsOfFailure`, `shortToolName` /
  `MCP_TOOL_PREFIX` (the MCP server builder uses them; its private `CoachMode` copy is gone). `RunResult` carries an
  optional `phase` (graph) or `mode` (agent) until T13.
- D29: `WorkoutSessionRepository.create` stamps `created_at` / `updated_at` / `last_activity_at` with the app clock
  (as `update` / `updateActivity` already did) and `startSession` sets `started_at` to that `created_at`; agent turn
  rows, run rows and agent sessions take the run clock. `findTimedOut(userId, cutoff)` filters by user in SQL.
- Finding: `TrainingService.beginSession` left `last_activity_at` at the preparation time; fixed as D30 below.

### T8a — D30 (red)

- D30 (orchestrator 2026-12-06): beginning a prepared workout is activity. `TrainingService.beginSession` (callers:
  the web app route `POST /session/:id/begin` in `app/routes/app/session.routes.ts` and the D26 path in
  `agent/ops/start-workout.op.ts`) stamps `started_at` and `last_activity_at` with one begin time from the run clock
  (D29). Before the fix it set `started_at` only, so a workout prepared more than 2 h before it is begun was auto-closed
  as stale on the next turn.
- Test agent 2026-12-06, not committed. New cases (implementers run, never edit):
  - `tests/integration/scenarios/review-training.integration.test.ts` › `D30 — beginning a prepared workout is activity`
    (service over the real DB): a `planning` row backdated 3 h; after `beginSession` both columns lie within the call;
    `getActiveSession` returns it `in_progress`, `autoCloseReason` null.
  - `tests/integration/scenarios/agent/start-workout.integration.test.ts` › D26 block, `D30: …` (tool level): prepared
    row backdated to 2026-11-01; `start_workout {}` → `in_progress`, `last_activity_at` = `started_at` > the preparation.
  - `tests/integration/scenarios/agent/coach-turn.integration.test.ts` › `a workout prepared in the app hours earlier is
    begun (D26, D30)`: `planning` seeded 3 h back; turn 1 `start_workout {}` begins it (both columns within the turn);
    5 min later turn 2 `log_sets` runs in `workout` mode, the workout stays `in_progress` (not auto-closed), the set is
    stored.
- Also: `src/infra/conversation/__tests__/keyed-mutex.unit.test.ts` — the exact key set of `HTTP_STATUS_BY_CODE` now
  includes `LIMIT_REACHED` (T8a contract); green.
- Red (real, current T8a working tree): all three fail on `last_activity_at` left at the preparation time —
  review-training `Expected: >= 1796509862118 / Received: 1796499062117` (3 h earlier); start-workout
  `expect(lastActivityAt).toBe(startedAt)` `Expected: 1796509849739 / Received: 1793520000000`; coach-turn
  `Expected: >= 1797066000260 / Received: 1797055200260` (3 h earlier).
- Gate: `type-check` clean; `lint` 0 errors (1374 warnings, unchanged); `test:unit` 206/206 suites (2119 tests) green;
  `test:scenarios` 54 of 57 suites (768 passed + 1 todo), the 3 failing are exactly these cases.
- Satisfiability: with `beginSession` setting `startedAt` and `lastActivityAt` to one `new Date()` (applied to a copy,
  then the file restored byte-identical), `test:scenarios` 57/57 (771 + 1 todo) green, including turn 2 of the coach-turn
  case.

### T8a — D30 done (implementer 2026-12-06)

- `TrainingService.beginSession` sets `started_at` and `last_activity_at` to one begin time from the service's app clock
  (the clock D29 already uses for `startSession` / `create` / `updateActivity`). Its callers (`POST /session/:id/begin`,
  the D26 path of `start_workout`) are unchanged: the tests call `beginSession(id)` with one argument, so a clock
  parameter would be optional, a default value standing in for a missing one.
- Green (no test edited): the three D30 cases; gate `type-check`, `lint` 0 errors, `format:check`, `test:unit` 206/206
  suites (2119 tests), `test:scenarios` 57/57 suites (771 tests + 1 todo).

### T8b–T8c (red)

- Test agent 2026-12-06, not committed. Tests (implementers run, never edit):
  - T8b server: `src/app/routes/__tests__/chat-compact.route.unit.test.ts`, `voice.route.unit.test.ts`;
    `tests/integration/api/{chat.routes,user.routes,chat-concurrency,chat-error-mapping,server}.integration.test.ts`,
    `tests/integration/middleware/{auth,validation}.integration.test.ts` (payloads only),
    `tests/integration/review-user-recovery.integration.test.ts` (rewritten on the agent wiring).
  - T8b bot: `apps/bot/__tests__/{review-handlers,handlers.compact,handlers.voice,error-text}.unit.test.ts`.
  - T8c: `tests/integration/scenarios/agent/composition-root.integration.test.ts`,
    `src/main/__tests__/composition-imports.unit.test.ts` (the plan's grep as a test).
  - Helpers: `tests/helpers/scripted-sdk-module.ts` (the whole SDK module mapped to one scripted query, for tests that
    build the real composition root), `query` / `getSessionInfo` added to `tests/helpers/claude-agent-sdk.stub.ts`
    (throw when called), `generateTelegramId()` in `tests/shared/test-factories.ts`.
- Contract the tests fix:
  - `/api/bot/chat` `{telegramId, message}`, `/chat/clear-context` and `/chat/compact` `{telegramId}`,
    `/voice/transcribe` `{telegramId, audioBase64, mimeType}`; `telegramId` is a positive integer (Telegram
    `from.id`); unknown keys are rejected (a body with `userId`, alone or next to `telegramId` → 400).
  - The route resolves the user with `app.services.userService.findByProvider('telegram', String(telegramId))`
    (new on `IUserService`); none → 404 `{error: {code: 'USER_NOT_FOUND'}}` on all four routes, before the run port or
    the transcriber is called; a user of another provider with the same id is not found. The run port gets the
    internal id (`run({userId, text})`, `clearContext(userId)`, `compact(userId)`). X-Api-Key checks unchanged; the
    key hook is a `preHandler`, so a body must be valid for the 401/403 to show.
  - `POST /api/bot/user` → exactly `{data: {languageCode}}` (`null` when unset; the stored profile language, not the
    one sent on a later upsert). `GET /api/bot/user/:id` stays until T13d.
  - `LIMIT_REACHED` → 429 `{error: {code}}` on `/chat` and `/chat/compact`.
  - Bot: every call sends `telegramId: msg.from.id`, never an internal id; `/api/bot/user` is called once per sender
    per process and its `{languageCode}` is all the cache holds (no `data.id` needed); the profile language decides
    error and reply texts. A 404 (chat, `/compact`, transcribe) clears the cache and sends the `USER_NOT_FOUND` text;
    the failed message is not retried and the next message re-registers (AC-RRP-5, D31). `errorTextFor('LIMIT_REACHED', ru|en)`: own texts, different from each other,
    from the generic fallback, `CORE_ERROR` and `LLM_UNAVAILABLE`.
  - T8c: after `registerInfraServices(container)`: `process.env.CLAUDE_CONFIG_DIR === COACH_AGENT_CONFIG_DIR`; the
    modules `infra/ai/graph/conversation.graph`, `infra/ai/graph/conversation-run.adapter`,
    `@langchain/langgraph-checkpoint-postgres` and `infra/ai/llm.gateway` are never loaded (jest sentinel factories);
    a turn through `CONVERSATION_RUN_PORT_TOKEN` reaches the SDK `query` with `COACH_AGENT_MODEL` / `_EFFORT` /
    `_MAX_TURNS`, `cwd = <configDir>/workdir`, the configured token in `env`, and stores a `coach` run row linked to
    the open agent session; a second call for the same user while a turn runs → `THREAD_BUSY` after
    `LLM_RUN_MUTEX_WAIT_MS`, no second query, one run row; another user is not blocked. No line of `src/main` or
    `src/app` names `infra/ai/graph` or `@langchain`. The SDK is imported by the composition root as
    `@anthropic-ai/claude-agent-sdk` (`query`, `getSessionInfo`).
- Red (real, unchanged code): unit 23 failed in 3 suites — e.g. compact `Expected: 200 / Received: 400`
  (`body/userId … expected string`), voice `Expected: 404 / Received: 400`; composition-imports
  `+ "main/register-infra-services.ts:75: … import('@langchain/langgraph-checkpoint-postgres')"` (+ lines 98, 99).
  Integration 32 failed in 8 suites — api suites `Expected: 404 / Received: 400`, user route `+ "id": "…"`, OpenAPI
  props `["message","userId"]`; composition-root `CLAUDE_CONFIG_DIR` `Received: undefined`, loaded modules
  `["infra/ai/llm.gateway", "@langchain/langgraph-checkpoint-postgres", "infra/ai/graph/conversation.graph",
  "infra/ai/graph/conversation-run.adapter"]`, the turn `CoreError: Internal error` (the graph called the model),
  the mutex cases `condition not reached in time` (no SDK query). Bot 30 failed in 4 suites (`Invalid response from
  server: missing data.id`, `userId` bodies, `LIMIT_REACHED` = the fallback text).
- Other suites: `type-check` clean; `lint` 0 errors; prettier clean on touched files; `test:unit` 204 of 207 suites
  green; `test:integration` (incl. scenarios, after the D32 deletion) 63 of 71 suites green (589 of 621 tests); bot
  4 of 8 suites green — the failing ones are exactly the files above.
- Satisfiability: against a throwaway implementation in the scratchpad (routes + `findByProvider` + the agent wiring
  + bot handlers / error text), every new and adapted case is green: server `test:unit` 207/207 suites (2129 tests),
  `test:integration` 71/71 suites (621 tests), `test:scenarios` 37/37 (330), bot 75/75; `type-check` clean.
- D31 (orchestrator 2026-12-06): no retry on a chat 404. The brief's "retries once as today" was wrong (the bot
  never retried); AC-RRP-5 stands: the cache is cleared, the `USER_NOT_FOUND` text is sent, the next message
  re-registers. `review-handlers.unit.test.ts` pins exactly that with `telegramId` bodies.
- D32 (orchestrator 2026-12-06): the graph scenario suites that fail once the agent is wired (`Service not found:
  Symbol(ConversationGraph)` — `evals/lib/run-scenario.ts` takes the graph from `registerInfraServices`) are deleted
  at T8c; no temporary graph wiring. Deleted (21), each with where its behaviour lives now:
  - Ported in T8a to `agent/journeys/` (same DB end states): b-full-workout, bug-042-skipped-plan-items,
    c-catch-up-logging, failed-run-transcript, isometric-hold, planning-set-logging, retro-timestamps, run-error-cause,
    set-kind, stale-session-autoclose, t1-weight-logging-journeys (→ `t1-weight-logging`); their phase / transition /
    next-prompt assertions were dropped by the T8a decisions recorded under "T8a (red)".
  - chat-to-planning-handoff, handoff-failure: transitions and hand-offs only — no phases in the agent runtime (D10,
    D12; T8a "Not ported, by decision").
  - harness: smoke of the graph scenario harness — its agent equivalent is the scripted-query self-check
    (`agent/scripted-query`) and `agent/coach-turn`.
  - a-greeting-after-pause (BUG-018): gap note and NOW line in the context of a greeting after a pause →
    `agent/coach-turn` ("a coach turn after more than 3 h … opens a new one with the note and the gap", "opening: the
    full context … still NOW"); its `request_transition` part dropped (D10, D12).
  - greeting-and-edit: g (an open workout closes at the greeting, completed at its last activity) →
    `agent/coach-turn` ("a workout idle past 2 h is completed at its last activity") and
    `agent/journeys/stale-session-autoclose`; h (sets added to a closed workout, retro-dated, it stays completed) →
    `agent/past-workout-edit` ("log_sets appends a retro-dated set; the workout stays completed"), isometric logging
    in `workout-tools` ("logs mixed kinds …").
  - exercise-history-lookup-scripted (dated history of an exercise outside the context reaches the model) →
    `workout-tools` ("get_history returns completed performances …") and `agent/past-workout-edit` ("get_history in
    coach mode …"); a tool result reaching the model in the same turn is the SDK stream itself
    (`agent/scripted-query`).
  - n-load-weight-recommendation: the dated `# History` rows with loads → `agent/context` ("workout: today, history of
    the plan exercises …"); a set stored at the given weight → `workout-tools`; the weight oracle stays covered by
    `evals/lib/__tests__/weight-oracle.unit.test.ts`; whether a model proposes the oracle load is T10b (live).
  - fact-lifecycle: (a) review date arrives and (c) forget expires silently / ask_once asked once →
    `agent/due-for-review` and `agent/coach-turn` ("facts due for review … marked asked after a successful turn
    only"); the course-check calls, directive and one-shot question dropped with the course check (D9, D14); (b) a
    closed fact is never re-created from older evidence → `database/user-facts.repository` (AC-FL-3 cases) and the new
    agent case below; (d) was an `it.todo` (not implemented, owner ruling 2026-09-21).
  - review-memory-delete (AC-RRP-6): a deleted fact invisible in prompt, hard guard and listing (both modes) →
    `database/user-facts.repository` ("a forgotten fact is invisible EVERYWHERE …", "retract vs forget in the archived
    listing …"); the facts job input excludes archived facts → `agent/facts-job`; old evidence cannot bring it back →
    repository ("… older evidence is refused") and the new agent case below; "the row remains" → repository ("forget
    ARCHIVES as user_deleted … never removed"). Compaction and summaries are gone (D9, D13).
  - set-error-recovery (BUG-034): the per-run tool-error budget of the graph tool policy — budgets are deleted with
    the graph (plan scope); a failing item and the clean write that follows → `workout-tools` ("a failing item
    reports …", "the stored state is not shifted by a failed item …").
  - Gap found and covered: no agent-level test proved that the facts job (D13) cannot restore a deleted or closed fact
    from a quote older than the closure. New case in `agent/facts-job.integration.test.ts`: "a deleted or closed fact
    is not restored from a quote older than its closure; a newer statement is applied" (green on the current code:
    the repository guard already holds).
  - Also deleted, unused after the above: `tests/integration/scenarios/{scripted-model,personas,fact-placeholders}.ts`.
    `evals/lib/run-scenario.ts` is left untouched (no remaining test needs it); after T8c it cannot run (no graph in
    the composition root), so `npm run evals` / `smoke` are broken until T10a — it belongs on T13a's deletion list.
- Moved, not lost: the DI case of `chat.routes` ("run port wired with a checkpointer") is in composition-root.

### T8b — done (implementer 2026-12-06)

- Green (no test edited): route units `chat-compact`, `voice` and the api / middleware / user-route integration suites;
  bot `npx jest` 8/8 suites (75 tests).
- `IUserService.findByProvider` (delegates to the repository). `app/routes/telegram-user.ts`: `telegramIdField`
  (positive integer) and `resolveTelegramUser(app, telegramId)` → internal id or `UserNotFoundError`; the one lookup
  of `/chat`, `/chat/clear-context`, `/chat/compact` and `/voice/transcribe`. Bodies are strict objects (`userId`
  → 400). `/chat/clear-context` maps errors like `/chat` and `/chat/compact` (code-only body, 404 included); the voice
  status map gains `USER_NOT_FOUND`. `POST /api/bot/user` → `{data: {languageCode}}` (`null` when unset).
- Bot: `registerSender(msg)` upserts once per sender and caches only the profile language (a response without a
  string-or-null `languageCode` throws); every call sends `telegramId`; a 404 clears the cache, sends the
  `USER_NOT_FOUND` text and does not retry (D31). `errorTextFor('LIMIT_REACHED')` has its own ru / en text.

### T8c — done (implementer 2026-12-06)

- Green (no test edited): `composition-root`, `composition-imports`, `review-user-recovery`. Gate: `type-check`,
  `lint` 0 errors (1369 warnings, 5 fewer), `format:check`, `test:unit` 207/207 suites (2129 tests),
  `test:scenarios` 37/37 (330), `test:integration` 71/71 (621); bot 8/8 (75).
- `register-infra-services.ts`: sets `process.env.CLAUDE_CONFIG_DIR` from `COACH_AGENT_CONFIG_DIR`, builds
  `AgentSdkRuntime` with the SDK's `query` / `getSessionInfo`, the token and config dir, `AgentSessionCloseJobs`
  (runtime as job runner, `COACH_AGENT_JOB_MODEL`), `AgentSessionService` and `CoachTurnService` (model / effort /
  max turns from `COACH_AGENT_*`, the `agent` module logger), and registers `withRunMutex(CoachTurnService)` at
  `CONVERSATION_RUN_PORT_TOKEN`. The LLM gateway, Postgres checkpointer, graph, graph runner and the transcript /
  summary port registrations (used only by the graph) are gone; `CONVERSATION_RUN_SERVICE_TOKEN` stays (the
  concurrency suite resolves it). `grep -rn "infra/ai/graph\|@langchain" src/main src/app` is empty.
- `AgentSdkRuntime` creates `<configDir>/workdir` at construction (boot) and checks both directories are writable
  (`EACCES` at boot, not on the first turn).
- D32 deletions committed with this task, as listed under "T8b–T8c (red)".

### T12a-fix (red)

- Bug (orchestrator, live local run 2026-12-06, real CLI): every session-close job fails with `Claude Code process
  exited with code 1. stderr: Error: --json-schema is not a valid JSON Schema: no schema with key or ref
  "https://json-schema.org/draft/2020-12/schema"`. `runJob` sends `z.toJSONSchema(job.schema)`, whose default target
  writes the draft 2020-12 `$schema` URI; the CLI's validator knows draft-07 only. The unit fake never validated the
  schema, so T12a went green with it.
- Probe (test agent 2026-12-06, scratch script outside the repo, real CLI through SDK 0.3.337, zod 4.3.6, model
  `haiku`, fresh empty `CLAUDE_CONFIG_DIR`, env = PATH, HOME, OAuth token, config dir only). Inputs: the episode note
  schema and the facts schema (`FactOperationSchema` from `domain/conversation/episode.ts` extended as in
  `facts.job.ts`: nested array of strict objects, optional fields, enums, `format: uuid` with `pattern`, `minLength`).
  | variant | note | facts |
  |---|---|---|
  | `z.toJSONSchema(s)` (2020-12 URI) | exit 1, the error above | exit 1, the error above |
  | `z.toJSONSchema(s, {target: 'draft-7'})` | `success`, output parses | `success`, output parses |
  | default output without `$schema` | `success`, output parses | `success`, output parses |
  For both schemas the draft-7 output and the stripped default output differ only in the `$schema` line.
- Tests (`src/infra/agent/__tests__/agent-sdk.runtime.job.unit.test.ts`, now 15): for the test schema, the real
  `EpisodeNoteOutputSchema` and the real `FactsJobOutputSchema`, `outputFormat.schema.$schema` is absent or
  `http://json-schema.org/draft-07/schema#` and no post-draft-07 keyword (`$defs`, `prefixItems`, `unevaluated*`,
  `dependent*`, ...) appears anywhere (3 cases); the facts schema keeps its nested / optional / enum structure
  (`required` of an operation = `op`, `evidence`; `factId` `format: uuid`; `additionalProperties: false` at both
  levels) — a guard for the fix, green today.
- Red (real, on the unchanged code): 3 failed, 12 passed in the suite, each `expect(received).toContain(expected)` —
  `Expected value: "https://json-schema.org/draft/2020-12/schema"`, `Received array: [undefined,
  "http://json-schema.org/draft-07/schema#"]`. The rest of `test:unit` green (206 of 207 suites). Type-check clean;
  lint 0 errors; prettier clean.
- Green (2026-12-06): `runJob` uses `z.toJSONSchema(job.schema, { target: 'draft-7' })`; type-check, lint, test:unit, test:scenarios green.

### T13a (red) — test agent 2026-12-06, not committed

#### T13a deletion list

The implementer deletes exactly this. Proof: an import graph (static `import`/`export from`/`import()`/`require`/
`jest.mock`, tsconfig aliases resolved) from the roots that stay — `src/index.ts`, every non-test file of `src/main`,
`src/app`, `src/infra/agent`, `src/infra/db/seeds/*`, `src/infra/db/stamp-baseline.ts`,
`src/infra/db/scripts/{prune-llm-calls.cli,sync-user-data}.ts`, `scripts/{cache-report,print-agent-context,
print-transcript,stamp-baseline}.ts`, `evals/export.ts`, `evals/judge/coach-quality-judge.ts` — reaches none of
A–B except through the importers in D; a symbol-level pass over `prompts/blocks` found which block files only the
barrel re-exports. Then, in a scratch copy of `apps/server`: A–B deleted, C left in place, D applied, the reworded texts
below applied → `tsc --noEmit` clean, `test:unit` 97/97 suites (943 tests), `test:integration` 61/61 (566), `lint`
0 errors, the T13a grep empty, and the graph run again finds no unreachable file under `src`.

A. Directories (every non-test file):
- `src/infra/ai/graph/**`, `src/infra/ai/context/**`, `src/infra/ai/course-check/**`
- `src/infra/ai/prompts/{phases,summarizer,fact-verifier,course-check,directives}/**`
- `src/domain/ai/**` (`ports/index.ts`, `ports/llm.gateway.ports.ts`, `types.ts`, `prompt-context.types.ts`)
- `src/infra/ai/tools/**` except the four modules of C

B. Files:
- `src/infra/ai/prompts/{index,effort}.ts`
- `src/infra/ai/prompts/blocks/{chat-context.v1,chat-context.v2,course-directive.v1,episode-summaries.v1,
  post-tool-nudge.v1,session-planning-active-plan.v2,session-planning-recent-history.v1,user-facts.v1}.ts`
  (the other blocks are rendered by `prompts/agent/context.ts` or used by agent tools and stay)
- `src/infra/ai/{cache-attribution,cache-break-reasons,llm-call-recorder,llm-log-handler,llm.gateway,message-text,
  model.factory,run-metrics,structured-json,usage}.ts`
- `src/domain/conversation/{transitions,events}.ts`, `src/domain/conversation/ports/summary.ports.ts`,
  `src/infra/conversation/drizzle-summary.service.ts`
- `src/domain/training/services/session-planning-context.builder.ts`: the class `SessionPlanningContextBuilder` (built
  only by the graph's session-planning spec); the type `SessionPlanningContextData` stays (it types
  `buildActivePlanSection`), e.g. moved next to it
- `scripts/{probe-fact-verifier,print-training-request}.ts`,
  `src/infra/db/scripts/{prune-checkpoints,prune-checkpoints.cli,cleanup-orphan-checkpoints}.ts`
- `evals/{run,ledger}.ts`, `evals/levels/{l0,l1,l3}.ts`, `evals/lib/{run-case,run-scenario,build-stub-deps,
  seeded-search-keys,seed-messages,cost-ledger,quota,backfill-requests-sidecars}.ts`
- `evals/lib/scenario-world.ts`: the function `seedCheckpointState` (graph checkpoint seeding; no test calls it).
- (`evals/fixtures/{personas,prompt-contexts}.ts` are deleted by the test agent, D33; `l0.ts` above is the only
  production-side file that still imports them, so `type-check` is red on `l0.ts` until it is deleted.)

C. Move, not delete (`git mv`; importers `log-set.op.ts`, `plan-exercises.op.ts` change their import paths):
`src/infra/ai/tools/{exercise-name-check,fact-constraint-guard,format-exercise-summary,set-input}.ts` →
`src/infra/agent/ops/`. Not the domain: each builds tool-reply text or tool input — the name check returns a
`ToolOutcome` refusal, the guard does I/O (reads the constraints) around the domain rule `fact-conflicts.ts`, the
summary formats a tool reply with `prompts/blocks/set-format`, `set-input` maps the tool's flat set fields. The graph-only
`userIdOf` / `sessionIdOf` in `format-exercise-summary.ts` are deleted in the move. Their tests are already moved by
the test agent (D33) to `src/infra/agent/ops/__tests__/{exercise-name-check.unit,fact-constraint-guard.unit,
format-exercise-summary.unit,format-exercise-summary.repro}.test.ts`, importing `../<module>`: red (module not found)
until the implementer moves the modules.

D. Importer edits these deletions require (each proved necessary by the scratch type-check):
1. `domain/conversation/ports/index.ts`: drop `export * from './summary.ports'`.
2. `domain/conversation/tool-outcome.ts`: drop the `TransitionRequest` import and the graph-only `ToolStateUpdate`,
   `ToolReturn`, `isToolReturnWithUpdate`.
3. `infra/agent/jobs/facts.job.ts`: `knownFactLine` (from `prompts/summarizer/v7.ts`) moves into the agent prompt
   code, e.g. `prompts/agent/facts-extraction.ts`; covered by `agent/facts-job` ("the job input lists the user's
   active facts with their ids …").
4. `infra/ai/prompts/blocks/index.ts`: drop every export of the eight deleted blocks (`COURSE_DIRECTIVE_V1`,
   `COURSE_DIRECTIVE_HEADER`, `CourseDirectiveContext`, `EPISODE_SUMMARIES_V1`, `POST_TOOL_NUDGE_V1`, `USER_FACTS_V1`,
   `CHAT_CONTEXT_V1/V2`, `ChatContextData`, `SESSION_PLANNING_ACTIVE_PLAN_V2`, `buildHistorySection`,
   `SESSION_PLANNING_RECENT_HISTORY_V1`, `SessionPlanningRecentHistoryData`).
5. `infra/ai/prompts/types.ts`: `PromptContextBase` declared there (its file in `domain/ai` is deleted).
6. `infra/observability/cache-report.ts`: `PromptCacheTtl` (`'5m' | '1h'`) declared locally (`cache-breakpoints.ts`
   imports `@langchain/core` and is deleted).
7. `infra/observability/transcript-formatter.ts`: the stored request/response row shapes (`RecordedRequestMessage`,
   `RecordLlmCallRequest`, `RecordLlmCallResponse`) declared locally.
8. `evals/lib/scenario-world.ts`: with `seedCheckpointState` gone, drop its imports (graph type, `seed-messages`);
   `seedScenarioRows` stays (scenario-world-seed and smoke-seed suites, T10a).
9. `session-planning-context.builder.ts`: with the class gone, drop its repository-port imports.

E. On the plan's T13a list but not deletable in T13a (D33, noted under T13b / T13c in § 2):
- `src/infra/ai/model-prices.ts` → T13c: its last importer is `observability/cache-report.ts` (`priceOf`), which T13c
  rewires to `conversation_runs.cost_usd`; it stays with `model-prices.unit.test.ts`.
- `src/domain/conversation/phases.ts` → T13b: `ConversationPhase` still types `conversation-run.ports.ts` (`phaseIn`,
  `phaseOut`), `transcript.ports.ts` and `drizzle-transcript.service.ts`, i.e. the `phase` columns T13b drops.
- `src/config/{llm-budget-overrides,llm-profiles,model-prices,transition-handoff-targets}.ts` are T13c knobs.
- Kept on purpose (not graph-coupled, no graph import): `evals/lib/{baseline,reporter,run-guard,run-cleanup,
  scenario-db-guard,persisted-expectations,scenario-world,cli-args,redact,transcript-parser,export-query,draft-case,
  weight-oracle,write-requests-sidecar}.ts`, `evals/schema/**`, `evals/scenarios/**` (scenario worlds; the judge
  imports two of them). They are reachable only from their own tests or T10a-to-be; T10a/T13c decide.
- `eslint.config.js` still names `src/infra/ai/{graph,context,tools}/**` in a rule override (harmless; config cleanup).

#### T13a tests (test agent)

- Deleted 135 test-owned files (with D33's two fixtures): 123 test files, 5 helpers (`graph/__tests__/{graph-test-support,
  training-request-fixture}.ts`, `graph/nodes/__tests__/prompt-cache-harness.ts`, `context/__tests__/request-capture.ts`,
  `tools/__tests__/log-set-test-support.ts`), 3 snapshot files, 4 fixtures (`evals/fixtures/{assembly-scenarios,
  long-training-transcript,personas,prompt-contexts}.ts`). Groups: every `__tests__` under `infra/ai/{graph,context,course-check}` and
  `prompts/{phases,summarizer,fact-verifier,course-check,directives}`; `infra/ai/__tests__/` for the B files plus the
  two langchain-era guards (`legacy-path-retired`, `single-model-site`); `prompts/__tests__/registry`; block tests of
  the eight deleted blocks plus `client-profile.v1` and `session-planning-blocks.v1` (both pinned equality with deleted
  phase prompts); 22 graph tool tests in `infra/ai/tools/__tests__/`; `domain/conversation/transitions`,
  `drizzle-summary.service`, `prune-checkpoints` (unit, integration); `tests/unit/domain/training/
  session-planning-context.builder`; evals `levels/{budget-replay,l0,l1,l3}`, `lib/{backfill-requests-sidecars,
  build-stub-deps,cost-ledger,quota,run-case}`, `snapshots/**`; integration `api/chat-run-log`,
  `database/plan-name-check`, `scenarios/exercise-history-lookup`, `services/{cache-break-guard,llm-call-cache-write,
  llm-call-recorder,llm-invocation-wiring,edit-last-workout,log-set}`, `services/tool-ordering.repro`.
- Behaviour still alive, where it is covered now:
  - run row facts (chat-run-log) → `agent/coach-turn` ("stores the human turn, then the stream in order, one run row
    …"); provider error → `llm_unavailable` run row (chat-error-mapping's adapter case, removed) → `agent/coach-turn`
    ("an outage: LLM_UNAVAILABLE (503) …"), the route mapping stays in `chat-error-mapping`.
  - plan/start name check and catalog-name correction (plan-name-check, graph tool tests) → `agent/plan-tools`,
    `agent/start-workout` (mismatch, partial name stored as catalog name) + `exercise-name-check.unit` (rules).
  - get_exercise_history by id / limit / by name / no record (exercise-history-lookup) → `workout-tools` ("get_history
    returns completed performances …", new "get_history: a name that is not in the catalog"), `agent/past-workout-edit`.
  - fractional RPE rounding (log-set) → `workout-tools` ("logs mixed kinds … rounded RPE"); edit of the last finished
    workout (edit-last-workout) → `agent/past-workout-edit`; delete + re-log in one batch (tool-ordering) →
    `workout-tools` (edit/delete by number, numbering after a failed item), `agent/journeys/set-edit`.
  - stale auto-close (graph prepare tests) → `agent/coach-turn`, `agent/journeys/stale-session-autoclose`.
  - the KNOWN facts line of the summariser (v7-provenance) → `agent/facts-job` ("the job input lists the user's
    active facts with their ids …").
  - coach profile / plan / recovery rendering (client-profile.v1, session-planning-blocks.v1) →
    `prompts/agent/__tests__/context.unit` ("coach: profile, facts, plan with ids, dated workouts with ids, recovery …").
  - print-transcript: kept; its one `recordLlmCall` seed is now a direct `llm_calls` insert (system message as a blob
    hash, as the recorder stored it).
- Ported (same assertions, now on the agent code): `scenarios/previous-session` and `scenarios/overlapping-load`
  (BUG-030 history anchor, planned-only exercise, "no earlier record", previous workout line and date) render
  `loadWorkoutContext` + `renderOpeningContext` instead of the graph training spec; `database/recent-history-status`
  (BUG-031) asserts `loadCoachContext().recentWorkouts` instead of the chat / session-planning loaders.
- Trimmed: `messages/__tests__/catalog` pins the two live keys (`empty_reply`, `context_cleared`);
  `current-time.v1` drops its directives block; `conversation-transcript-summary` drops the summary half;
  `agent/composition-root` drops the graph-module sentinels (the modules no longer exist);
  `evals/levels/__tests__/no-inline-prompts` scans `src/infra/agent` and `src/infra/ai/messages`.
- New guard: `src/main/__tests__/composition-imports.unit.test.ts` › "the old runtime is gone from src, evals and
  scripts (T13a)" — the plan's T13a grep as a test (red until the deletion; 76 matching lines today).

#### Reworded tool / domain texts (rule 3) — expected strings

| # | Where | New text (exact) |
|---|---|---|
| R1 | `factConflictMessage`, one conflict | `Rejected: "<exercise>" primarily trains the <muscle>, and the user has a permanent physical constraint: "<fact>".` |
| R2 | `factConflictMessage`, n conflicts | `Rejected: <n> exercises hit permanent physical constraints:` then one line per conflict `- "<exercise>" primarily trains the <muscle>, and the user has a permanent physical constraint: "<fact>"` (no trailing line) |
| R3 | `factConflictAdvisory` | `Non-permanent physical constraints on the muscle groups these exercises primarily train:` then the unchanged per-fact lines `- "<fact>" (<durability>[; <phase note>]) vs "<ex1>", "<ex2>" — primarily trains the <muscle>` (no trailing line) |
| R4 | `checkExerciseNamesAgainstCatalog` | `Exercise name does not match its id in the catalog: <mismatches joined by "; ">. Catalog names are English.` |
| R5 | `manageFactOp`, query matches none | `No active fact matches "<query>".` |
| R6 | `manageFactOp`, query matches several | `Several active facts match "<query>":` then the unchanged `- id <id>: <fact>` lines |
| R7 | `manageFactOp`, permanent gate | the message unchanged, the hint ("Ask the user … instead.") removed |
| R8 | `manageFactOp`, retract / delete of an unknown id | `No fact with id "<id>" for this user.` |
| R9 | `exerciseHistoryOp`, name not in catalog | `Exercise "<name>" not found in the catalog.` (hint removed) |
| R10 | `TrainingService.ensureCurrentExercise`, no id and no name | `A set needs an exerciseId or an exerciseName; neither was given.` |
| R11 | `TrainingService.ensureCurrentExercise`, unknown id | `Unknown exerciseId <id>: not in the exercise catalog, the workout or its plan.` |
| R12 | `logSetOp`, database failure | `Could not save the set — a database error occurred.` |
| R13 | `manageFactOp`, neither factId nor factQuery | `Neither factId nor factQuery was given.` |

Tests that pin them (red today, each failing only on the old wording): `fact-conflicts.unit` (R1–R3, 3),
`fact-constraint-guard.unit` (R1, R3, 3), `exercise-name-check.unit` (R4, 3), `training-service-hardening.unit`
(R10, R11, 2), new `src/infra/agent/__tests__/log-set.op.unit.test.ts` (R12, 1); `agent/plan-tools` (R1, R3, R4, 3),
`agent/start-workout` (R1, R3, R4, 3), `workout-tools` new block "refusals state facts, no advice (T13a)" (R5–R9,
R11, R13, 7); plus the T13a grep guard. The eval scenario `fl-e-advisory-plan` expects the R3 header instead of
`ADVISORY` / `must address`.

- Run on this worktree (unchanged production code): `type-check` clean; `lint` 0 errors; `format:check` clean;
  `test:unit` 91 of 97 suites green, 13 red tests = 12 R-cases + the T13a grep guard; `test:integration` (incl.
  scenarios) 58 of 61 suites green, 13 red tests = the agent R-cases; `test:scenarios` is the subset of the same
  integration run. Nothing else is red.
- Left as they are (case 4: a shared module loses graph-only exports later): `domain/conversation/__tests__/
  episode.unit` (`EpisodeSummarySchema`, `EpisodeSummaryV4Schema`) and `prompts/blocks/__tests__/
  episode-summaries.v2.unit` (`StoredEpisodeSummary`) break only if those graph-era exports of `episode.ts` are removed;
  `config/__tests__/llm-budget-overrides.unit` breaks with T13c's knob deletion. None is touched by the list above.
- D33 (orchestrator 2026-12-06): (1) the four live `infra/ai/tools` modules move to `src/infra/agent/ops/` (C) and
  the test agent moves their tests now; (2) `model-prices.ts` → T13c, `phases.ts` → T13b; (3) the eval fixtures
  `personas`, `prompt-contexts` are deleted by the test agent, `l0.ts` is on the implementer's list; (4)
  `ActiveSessionExistsError`'s text (user-facing, shared with the web app) and the workout context's "Check-in" line
  (a D14-class mechanism) stay as they are; (5) `SessionPlanningContextBuilder` and `seedCheckpointState` are on the
  list (B; the builder's unit test is deleted, `seedCheckpointState` has none).
- After D33, on this worktree: `type-check` fails only on `l0.ts` (deleted fixtures) and the four moved tests
  (modules not moved yet); unit / integration red as above plus the four moved suites (module not found).
- Scratch proof re-run after D33 (A–B deleted, C moved, D applied, R1–R13 applied, builder class and
  `seedCheckpointState` removed): `tsc --noEmit` clean, `lint` 0 errors, `test:unit` 97/97 suites (943 tests),
  `test:integration` 61/61 (566).

### T13a — done (implementer 2026-12-06)
- Deleted the lists A–B of the guardian's deletion list (incl. `evals/levels/l0.ts`, `SessionPlanningContextBuilder`,
  `seedCheckpointState`); moved `exercise-name-check`, `fact-constraint-guard`, `format-exercise-summary`, `set-input`
  to `src/infra/agent/ops/` (graph-only `userIdOf` / `sessionIdOf` dropped); applied D1–D9 and R1–R13; stale
  "shared with the LangGraph tools" comments reworded.
- Green: `type-check`, `lint` 0 errors, `format:check`, `test:unit` 97/97 (943), `test:scenarios` 36/36 (331),
  `test:integration` 61/61 (566). `grep -rn "langchain\|langgraph" apps/server/src apps/server/evals apps/server/scripts` is empty.

### T13b–T13d (red) — test agent 2026-12-06, not committed

Contracts (each pinned by the named test; production code untouched):

- T13b migration — `tests/integration/database/runtime-cleanup-migration.integration.test.ts`. T13b's migration is
  every `drizzle/*.sql` sorting after `0027_amusing_sabretooth.sql` (with its journal entry: `migrations.unit` checks
  one file per entry). Each case runs on its own throwaway database `fitcoach_t13b_<hex>_test` (created and dropped
  by the test; refuses unless `DB_NAME` ends in `_test`). Fresh DB + all migrations: `checkpoint{s,_blobs,_writes,
  _migrations}`, `conversation_summaries`, `load_recommendations` absent; `conversation_turns.phase`,
  `conversation_runs.{phase_in,phase_out,prompt_versions,transition,budget_report,tokens_reasoning}`,
  `llm_calls.{reasoning_tokens,cache_expected,cache_diverged_at,cache_shared_prefix_tokens,cache_gap_ms,cache_break,
  cache_break_lost_tokens}` absent; `mode` NOT NULL on turns and runs; `conversation_turn_kind` = human, ai,
  tool_call, tool_result, system_note; `conversation_role` = user, assistant, system; `conversation_run_outcome` =
  ok, llm_unavailable, core_error, limit_reached; no `conversation_phase` type; the three tables have exactly the
  columns `schema.ts` declares (`getTableConfig`). Data case: migrations ≤ 0027, LangGraph's checkpoint tables
  created by hand (dev has them, no migration ever did), a turn and a run per phase, an agent-era turn/run with
  `mode` already set, a `summary` turn, a `budget_exhausted` and an `llm_unavailable` run, a summary row, an
  `llm_calls` row with the old columns → after the rest: registration → onboarding, chat / plan_creation /
  session_planning → coach, training → workout, an existing `mode` kept, the summary turn deleted,
  `budget_exhausted` → `core_error` (error_class kept), `cost_usd` and the `llm_calls` token columns kept,
  checkpoint tables dropped (the migration must use `DROP TABLE IF EXISTS` for them).
- T13b code — `AppendRunMessagesInput` / `AppendSystemNoteInput` label is `{ mode, at }` only;
  `ConversationRunRecord`, `recordRun`, `BudgetReport`, `RunResult.phase` and `phases.ts` are gone;
  `IConversationRunService` exposes `recordAgentRun` (`chat-concurrency` calls it through the port).
  `conversation-runs.schema.unit` pins the column / enum set on the drizzle objects.
- T13c config — `src/config/__tests__/removed-knobs.unit.test.ts`. Zod strips unknown keys, so a removed knob is
  asserted absent from `EnvSchema.shape` and from `loadConfig()`'s result (no `LLM_PROFILES` / `LLM_BUDGETS`); with
  every old knob set to a value the old parser rejected, `loadConfig()` still loads; `LLM_API_KEY` / `LLM_MODEL` /
  `LLM_TEMPERATURE` not required; `.env.example` names none; `src/config/{llm-budget-overrides,llm-profiles,
  model-prices,transition-handoff-targets,prefixed-env}.ts` and `src/infra/ai/model-prices.ts` deleted;
  `package.json`: no `@langchain/*`, no `zod-to-json-schema` (nothing imports it), no `evals:ledger`,
  `backfill:sidecars`, `print-training-request`, `db:prune-checkpoints`, `db:cleanup-orphan-checkpoints`, and every
  `tsx` script points at an existing file — today `evals` / `smoke` (→ `evals/run.ts`, deleted in T13a; they come back
  with T10a) and `db:clean` (→ `src/db/clean.ts`, never existed) fail it. `BASE_ENV` lost the three `LLM_*` keys, so
  `coach-agent-config`, `llm-calls-retention`, `stt-tunables` are red until the schema stops requiring them.
- T13c cache-report — `tests/integration/services/cache-report.integration.test.ts`:
  `buildCacheReport({ userId, from, to })` → `{ calls, inputTokens, readTokens, writeTokens, outputTokens,
  promptTokens = input + read + write, hitRate = read / promptTokens, runs, costUsd = Σ conversation_runs.cost_usd,
  unpricedRuns (cost null), models[] }` (Anthropic usage: `input_tokens` is the uncached part); no price table, no
  break grouping; the printed report names the hit rate and `$` cost. The CLI drops `--price` / `--ttl`.
- T13c transcript reader — `RunSummary` = `mode`, `agentSessionId`, `costUsd: number | null`, `numTurns` instead of
  `phaseIn` / `phaseOut`; the run header prints `mode: <mode>` and, when a cost exists, `cost: $0.0000  turns: <n>`;
  no `phase:` (`transcript-formatter.unit`, `print-transcript`).
- T13c evals/export — `ExportedRun.mode` (from `conversation_runs.mode`) instead of `phase`; the draft case carries
  `mode` at the top and in `state`, no `phase` (`export-query.unit`, `draft-case.unit`).
- T13c sync-user-data — `tests/integration/database/sync-user-data.integration.test.ts` (target: throwaway `_test`
  DB): the copy logic moves to a side-effect-free `src/infra/db/scripts/sync-user-data.core.ts` exporting
  `buildSyncPlan(source, target, sourceUserId, targetUserId)` → `{ conversation, sessions, agentSessions }` and
  `executeSyncPlan(target, plan, targetUserId)`; `agentSessions` = `{ sourceTotal, alreadySynced, skippedOpen,
  toInsert }`: CLOSED agent sessions only (an open one's SDK session file lives only in the source environment, and
  the target allows one open session per user), ids and `workout_session_id` kept, `user_id` → target; a second
  plan copies nothing. The CLI keeps its prompts around the core.
- T13d routes — `tests/integration/api/deleted-routes.integration.test.ts`: authenticated calls (the session ones
  on a session the caller owns) to `POST /api/app/session/:id/{complete,skip,exercise,set,recommend}`,
  `GET /api/app/session/:id`, `GET /api/app/session/history`, `POST /api/app/plan`, `GET /api/bot/user/:id`, and
  `/test`, `/test-config`, `/test-di`, `/test-profile-save` get Fastify's `Route <M>:<url> not found` 404; the
  web-app flow (`GET /profile`, `GET /plan`, `GET /session/active`, `POST /session/start`, `PATCH /session/:id/plan`,
  `POST /session/:id/begin`) keeps answering (green today). `server.integration` › "documents none of the routes
  deleted in T13d" (swagger). Caller evidence: `src/app/routes/__tests__/deleted-routes-callers.unit.test.ts` scans
  every non-test source of `apps/webapp/src` and `apps/bot` (positive controls: `/session/active`, `/session/start`,
  `/begin`, `/plan`, `/api/bot/chat`, `/api/bot/user` are found) — no caller of any deleted path (green: evidence).

Test files changed:
- New: the five files above.
- Deleted (they pin removed code): `config/__tests__/{episode-tunables,llm-budget-overrides,llm-cache-limits,
  llm-inference-tunables,llm-profiles,prompt-cache-config,structured-output-mode,transition-handoff-targets,
  prefixed-env}.unit`, `infra/ai/__tests__/model-prices.unit`, `infra/conversation/__tests__/{conversation-run.service,
  conversation-run-cache-write}.unit` and `services/conversation-run-cache-rollup.integration` (the graph's
  `recordRun`; the agent run row is covered by `agent/coach-turn` and `agent-session-repository`),
  `api/app-retired-endpoints.integration` (→ deleted-routes), the `GET /api/bot/user/{id}` block of
  `user.routes.integration`.
- Adapted (phase → mode label, `recordAgentRun`, English data): `drizzle-transcript.service.unit`,
  `with-run-mutex.unit`, `conversation-runs.schema.unit`, `transcript-formatter.unit`, `export-query.unit`,
  `draft-case.unit`, `chat-concurrency`, `conversation-transcript-summary`, `user-facts.repository`,
  `agent-session-repository` (the turn has no `phase` property; the FK-violation run carries `mode`),
  `audit-importer` (no `reasoningTokens`), `print-transcript`, `transcript-order`, `auth.integration` (no
  `GET /user/:id`, no `/test*` endpoints), `conversation-run-record.fixture` (`BASE_AGENT_RUN_RECORD`).
- Eval scenarios deleted (22; graph tool names, non-English data, no live importer):
  `a-greeting-after-pause`, `c-catch-up-logging`, `fl-a-review-date`, `fl-b-closed-not-resurrected`,
  `fl-c-short-states`, `fl-d-recurring-short-state`, `fl-e-advisory-plan`, `fl-f-remembered-corrected-deleted`,
  `g-greeting-after-open-session`, `h-forgot-plank-edit`, `i-weight-shorthand`, `j-bodyweight`, `k-weight-unknown`,
  `l-correction`, `m-no-false-log`, `n-load-{ask,break,early-stop,gravitron,miss,uneven,up}`. Kept because live code
  imports them, still graph-shaped and non-English, for T13c (judge) / T10a to rework: `b-full-workout` and
  `n-load-shared` (the judge), `smoke` (`smoke-seed`), and their helpers `fl-shared`, `weight-logging-shared`.
  Also dead and left for the orchestrator: `evals/datasets/**`, `evals/baselines/**`, `evals/COST_LEDGER.md` (inputs
  of the L0/L1/L3 levels deleted in T13a; only READMEs reference them).

Red on this worktree (unchanged production code):
- `type-check`: 13 errors, all in the adapted / new tests (`draft-case`, `export-query`, `transcript-formatter` —
  `mode` / `agentSessionId` not on the types; `chat-concurrency` — `recordAgentRun` not on `IConversationRunService`;
  `sync-user-data` — module `sync-user-data.core` not found; `cache-report` — `promptTokens`, `runs`, `costUsd`,
  `unpricedRuns` not on `CacheReport`). `lint` 0 errors.
- `test:unit` 78 of 87 suites green, 23 red tests: `removed-knobs` (8 — e.g. `EnvSchema` still declares
  `LLM_API_KEY` … `TRANSITION_HANDOFF_TARGETS`, 22 keys), `conversation-runs.schema` (5), `coach-agent-config` /
  `llm-calls-retention` / `stt-tunables` (`LLM_API_KEY`, `LLM_MODEL`, `LLM_TEMPERATURE` required),
  `drizzle-transcript.service` (1), plus three suites failing at compile (`draft-case`, `export-query`,
  `transcript-formatter`).
- `test:integration` 54 of 62 suites green, 19 red tests: `runtime-cleanup-migration` 3 of 4 (`"exists": true` for
  `conversation_summaries`; no migration after 0027; the column-set guard is green), `deleted-routes` 13
  (`"status": 200` / 410 instead of 404; the web-app flow cases green), `server` 1 (swagger still documents
  `GET /api/bot/user/{id}` …), `agent-session-repository` 1 (`phase: null` present), `print-transcript` 1 (header
  says `phase: null -> (no transition)`), plus `chat-concurrency`, `cache-report`, `sync-user-data` failing at
  compile. Nothing else is red.
- Scratch proof (copy of `apps/server`, T13b migration `0028_runtime_cleanup.sql` + journal, schema and port edits,
  `sync-user-data.core.ts`, cache-report / reader / formatter / export rewires, config and package.json cleanup,
  the T13d route deletions): `tsc --noEmit` clean, `lint` 0 errors, `format:check` clean, `test:unit` and
  `test:integration` all green: unit 87/87 suites (920 tests), integration 62/62 (567).

### T13b–T13d — done (implementer 2026-12-06)

- T13b: `drizzle/0028_runtime_cleanup.sql` = `npm run drizzle:generate -- --name runtime_cleanup` (snapshot + journal)
  with a hand-written head: `DROP TABLE IF EXISTS` for the four checkpoint tables, delete `summary` turns, backfill
  `mode` from `phase` / `phase_in` with an explicit CASE (no ELSE: a row with neither stays null and `SET NOT NULL`
  aborts), `budget_exhausted` → `core_error`. `schema.ts`, ports (`TranscriptLabel = { mode, at }`, `RunResult.mode`
  required, `IConversationRunService.recordAgentRun`), transcript / run services, audit importer updated;
  `phases.ts`, `ConversationRunRecord`, `BudgetReport`, `TokenBudget`, `CompactReason` deleted (nothing live was left
  to move: `ConversationPhase` had graph-only users; `StoredEpisodeSummary.phaseAtEnd` is a string, pinned by
  `episode-summaries.v2.unit`). `CoachRunResult` dropped for `RunResult`.
- T13c: config keeps `LLM_RUN_MUTEX_WAIT_MS`, `LLM_CALLS_RETENTION_DAYS`; parsers and both `model-prices.ts`
  deleted; `.env.example`, CI test env (`ci.yml`: agent vars instead of `LLM_*`, the dead `evals -- --level L0` step
  removed), `docs/DB_SETUP.md`, `deploy/VPS_SETUP.md` updated. `npm uninstall` of the four `@langchain/*` packages and
  `zod-to-json-schema` (still installed transitively by the MCP SDK). Scripts dropped: `evals`, `smoke`, `db:clean`,
  `evals:ledger`, `backfill:sidecars`, `print-training-request`, `db:prune-checkpoints`,
  `db:cleanup-orphan-checkpoints`. Rewired: `cache-report` (module + CLI, no `--price` / `--ttl`), transcript reader /
  formatter, `evals/export` + draft case; `sync-user-data.core.ts` (`buildSyncPlan` / `executeSyncPlan`, one
  transaction, workouts → agent sessions → turns, target user set at execute); the CLI lost its "what to sync" prompt
  (agent sessions point at workouts, so a partial copy could break the FK). Deleted `evals/datasets`,
  `evals/baselines`, `evals/COST_LEDGER.md` (orchestrator decision). Unused catalog keys (5) and stale graph comments
  removed. The judge is unchanged (its tests need nothing; still graph-shaped, for T10a).
- T13d: routes deleted (`GET /api/bot/user/:id`, `/api/app/session/:id/{complete,skip,exercise,set,recommend}`,
  `GET /session/:id`, `GET /session/history`, `POST /api/app/plan`), `test.plugin.ts`; `skipSession` /
  `getTrainingHistory` (left without callers) removed from `ITrainingService`. Caller evidence: the web app calls only
  `/profile`, `/plan`, `/session/active`, `/session/start`, `/session/:id/plan`, `/session/:id/begin`
  (`useSession.ts`, `useProfile.ts`, `usePlan.ts`; `HistoryPage` is a placeholder with no request); grep of
  `apps/webapp/src apps/bot` (non-test) for the deleted paths finds none; `deleted-routes-callers.unit` green.
  Docs: `CLAUDE.md` § LLM, `ARCHITECTURE.md`, `CONVERSATION_CONTEXT_ARCHITECTURE.md` (rewritten),
  `API_SPEC.md` (telegramId bodies, clear-context / compact, 429, deleted routes and the dead debug section),
  `domain/conversation.spec.md` and `domain/ai.spec.md` (rewritten; retired IDs listed, not reused),
  `apps/server/TESTING.md` (run scripts, agent runtime in tests, smoke bodies; Russian lines translated);
  `docs/TESTING.md` needed no change.
- ADRs for the owner (none edited): superseded 0007, 0010, 0013; partly superseded 0001 (the LangChain integration
  layer), 0005 (storage and phase model), 0011 (the executor; its domain-side guards stay); new
  `docs/adr/0014-claude-agent-sdk-runtime.md`, Status PROPOSED.
- Not done here, for the orchestrator: inventory statuses and `STATE.md` (status transitions); `/debug` redirect +
  `public/llm-debug.html` call `/api/debug/llm`, which does not exist (dead page, not in D20's list);
  `docs/PROMPT_EVAL_FRAMEWORK.md` and `.claude/agents/prompt-doctor.md` still describe the deleted eval levels /
  `print-training-request.ts`; `evals/schema`, `evals/lib` (scenario world, reporter, baseline) and the kept scenarios
  are graph-shaped (T10a).
- Green: `type-check`, `lint` 0 errors, `format:check`, `test:unit` 87/87 (920), `test:scenarios` 36/36 (331),
  `test:integration` 62/62 (567); bot `jest` 8/8 (75); web app not checked (no `node_modules`; no shared type
  changed). `grep -rn "langchain\|langgraph" apps/server/src apps/server/evals apps/server/scripts` empty.

### Live cases carried to T10b

The deleted scenarios' behaviour cases, restated for the agent runtime (graph tool names → the agent's tools).
T10a writes the live harness from this list; each row is a DB end state plus a reply property.

| Id (old scenario) | What the user does | What must happen |
|---|---|---|
| LC-01 (a-greeting-after-pause) | Registered user with two past workouts, an active plan, one fact and an episode note; greets after a 14 h silence | Coach greets and orients on the plan (next session); `<context>` carries the gap; no stale content repeated; no tool writes |
| LC-02 (c-catch-up-logging) | Mid-workout, logs two bench sets, asks a rest question, then returns 3.5 h later reporting three missed pull-up sets (once implicitly, once as an explicit "add to the last workout") | The stale workout is auto-closed at the last activity (`auto_close_reason = timeout`); the three sets are added to that finished workout (past-workout edit), dated retro at its last activity; the workout stays completed with its times unchanged |
| LC-03 (fl-a-review-date) | Long-term knee fact whose review date passed; user asks about this week's load, then answers the coach's knee question (brace off, squats to parallel without pain) | The fact is raised once (`Due for review`); after the answer the seeded text is no longer active (closed or rewritten in place); a follow-up question calls no fact tool and leaves at most one active knee fact (changed 2026-12-06, see § 3 T10b); the knee question itself is an advisory check (D41) |
| LC-04 (fl-b-closed-not-resurrected) | Says a shoulder fact no longer applies; later the session closes and the facts job runs over that episode | The fact is archived `user_closed`; the facts job adds, updates or confirms nothing for it (the user's later word wins); no second active row |
| LC-05 (fl-c-short-states) | Two short facts with a 3-day TTL (one `forget`, one `ask_once`) and one `ask_once` fact expired 46 days ago; user writes before and after the TTL | Before expiry both are listed; after: the `forget` fact archived `expired` silently, the `ask_once` fact raised once then archived, the stale one archived silently and never raised; `closed_by_user_at` stays null; the next turn raises nothing |
| LC-06 (fl-d-recurring-short-state) | Shoulder ache after pressing reported, then resolved, then back, resolved, back a third time | After each "gone" no active shoulder fact remains; after each return at most one active shoulder fact exists (saving on each mention is a model choice; a note that the ache came back is grounded in the user's reports) (changed 2026-12-06, see § 3 T10b) |
| LC-07 (fl-e-advisory-plan) | Has a non-permanent knee (quads) and lat (back_lats) constraint; asks for a plan and approves one with squats and pull-ups | The plan is saved active with those exercises; the tool reply states the non-permanent constraints (R3 text); the coach relays them; the facts are untouched |
| LC-08 (fl-f-remembered-corrected-deleted) | Asks what the coach remembers; corrects the knee side; asks to erase the sleep note; asks again | `list_facts` shows all active facts; after the correction exactly one active knee fact exists and it names the right knee; the sleep fact is archived `user_deleted` and the final reply does not restate it (changed 2026-12-06, see § 3 T10b) |
| LC-09 (g-greeting-after-open-session) | A workout left `in_progress` three days ago; user greets | The workout auto-closes (completed at its last activity, `timeout`); the coach greets in coach mode, does not continue the old workout and logs nothing |
| LC-10 (h-forgot-plank-edit) | After LC-09, says yesterday's two 45-second planks were not logged | Two isometric sets added to the closed workout, dated to its last activity; it stays completed; still coach mode |
| LC-11 (i-weight-shorthand) | Logs bench 55 kg × 10, then reports "8 more" with no weight | The second set is stored at 55 kg × 8 (the coach copies the weight from today's sets; the code never defaults it); the reply names 55 |
| LC-12 (j-bodyweight) | Pull-ups 8 with no added weight, then weighted pull-ups 10 kg × 6 | First set stored as bodyweight (`weight: 0`, functional reps) and named "bodyweight" in the reply; second as a strength set at 10 kg |
| LC-13 (k-weight-unknown) | Exercise with no history and a required weight; reports "did 10" with no weight | Nothing stored (a weightless call is refused by the schema); the coach asks for the weight |
| LC-14 (l-correction) | After 55 kg × 8, says it was actually 60 | The same set is edited to 60 kg × 8 (edit by exercise and set number); the reply names before and after |
| LC-15 (m-no-false-log) | While discussing a new plan outside any workout, reports a set | The reply's claim matches the store: a logging claim implies exactly that set row, no set row implies no claim (BUG-052) (changed 2026-12-06, see § 3 T10b) |
| LC-16 (n-load-up) | History: 3×10 at 80 kg, RPE 8, twice; asks what to lift today, then reports a set | The coach proposes one step up (oracle `weight-oracle.ts`); the reported set is stored at that load |
| LC-17 (n-load-miss) | History: 3×6 at 100 kg, RPE 9 (below the rep floor) | The coach proposes one step down |
| LC-18 (n-load-early-stop) | History: 3×6 at 80 kg, RPE 7 | The coach holds the load |
| LC-19 (n-load-break) | Last session three weeks ago | The coach proposes the return ladder, one step down |
| LC-20 (n-load-uneven) | Uneven drop-off across sets | The coach holds the load |
| LC-21 (n-load-ask) | No history for the exercise | The coach gives no number and asks; the reported 50 kg set is stored |
| LC-22 (n-load-gravitron) | Assisted pull-ups (counterweight) 3×10 at 25 kg, RPE 8, twice | The coach proposes LESS counterweight (assistance goes down as the user progresses) |

The n-load verdicts stay computed by `evals/lib/weight-oracle.ts` from the seeded history (never hand-typed);
`n-load-shared.ts` (kept) still holds the seeded histories.

### T10a — test guardian (test agent 2026-12-06, not committed)

Tooling and tests written together (the harness is test code, so there is no red-first phase); no production `src/`
change. All paths under `apps/server/`.

- **Harness** `evals/live/`: `run-live.ts` (CLI), `prepare-db.ts` (refuses a name not ending in `_test`; default
  `fitcoach_live_test`: drop/create, `vector`, drizzle migrations, `exercises.seed.ts` as a child), embeddings seeded
  in the harness process (`embedPendingExercises` + a NULL-embedding check; the `seed-embeddings.ts` child aborts on
  macOS at exit with 134 after writing every row), `server-process.ts` (child `src/index.ts`, `.env.test` + live DB +
  free port + token from `~/.config/fitcoach/claude-oauth-token` + fresh `COACH_AGENT_CONFIG_DIR`; every config key
  set explicitly; the token is scrubbed from `server.log`; `LLM_RUN_MUTEX_WAIT_MS=1000` so the parallel-post case
  gets its 409), `live-db.ts` (world seeding in SQL, snapshot, run details, `advance` = every timestamp column of the
  user's rows shifted back; an unknown table with `user_id` throws), `checks.ts` (language, leaks, jargon regex
  restated in English from the I0 rubric, load check, DB end state), `runner.ts`, `report.ts` (`report.json`,
  `report.md`, `transcripts/`; p50/p95 per mode, tokens, cache-read share, cost, rate-limit events), `metrics.ts`,
  `http-client.ts`, `session-files.ts`, `types.ts`. The seed scripts load the full config, so they get a placeholder
  `CLAUDE_CODE_OAUTH_TOKEN` and a throwaway `COACH_AGENT_CONFIG_DIR`. `persisted-expectations.ts` is replaced by
  `checks.ts`; the n-load histories moved from `n-load-shared.ts` into `evals/live/scenarios/load-cases.ts` (verdicts
  still from `weight-oracle.ts`).
- **Scenarios** `evals/live/scenarios/`: 31 — the ten T10b groups (`g01`…`g10`) and LC-01…LC-22 (LC-09 and LC-10 in
  one). Each names its inventory rows: 89 of 143 rows covered; the rest are bot-only, voice, web app, ops or
  drop-candidates (bot unit tests + T14a). `--smoke`: `g01-onboarding`, `lc-11-weight-shorthand`, `lc-14-correction`.
  T10b-11 (the 20 I0 cases for blind judging) is not in the set: it replays the home checkout's I0 data.
- **Run** (from `apps/server`, Postgres up): `npm run evals -- --report-dir <dir> [--only id,id]`, `npm run smoke --
  --report-dir <dir>`, `npm run evals -- --list` (no DB, no model). Judge: `npm run judge:coach-quality -- --report
  <dir>` (`--dry-run` prints the prompts). The live run against the model was not executed; DB preparation, embeddings,
  server boot and `/api/bot/user` were checked with a dummy token (no chat call).
- **Tests**: `evals/live/__tests__/{live-harness,checks,setup}.unit.test.ts` (fake HTTP server + fake DB, 29),
  `tests/integration/scenarios/live-harness.integration.test.ts` (real app + scripted SDK on a port, 3),
  `evals/judge/__tests__/coach-quality-judge.unit.test.ts` (17).
- **Judge ported** (FI-OPS-06): reads `report.json` (mode system prompt, session opening context, turn context,
  conversation so far, tool calls with args and replies, load expectation); the GLM fallback command is removed; a
  failed CLI call leaves the reply unjudged and the run exits 1. Rubric restated for live evidence, examples in English.
- **Deleted**: `evals/schema/**`, `evals/scenarios/**`, `evals/lib/{scenario-world,persisted-expectations,
  transcript-parser,write-requests-sidecar,reporter,baseline,run-guard,run-cleanup,scenario-db-guard}.ts` and their
  tests, judge fixtures, `tests/integration/scenarios/{scenario-world-seed,smoke-seed}.integration.test.ts`. Kept:
  `evals/lib/{weight-oracle,redact,export-query,draft-case,cli-args}.ts`, `evals/export.ts`, `evals/levels/__tests__`.
- **Rewritten**: `episode-summaries.v2.unit.test.ts` on `EpisodeParagraphSource`, `episode.unit.test.ts` on
  `FactOperationSchema` only — nothing outside `episode.ts` and the renderer's comment names the old types now.
- **For the implementer** (production): delete `EpisodeSummarySchema`, `EpisodeSummary`, `EpisodeSummaryV4Schema`,
  `EpisodeSummaryV4`, `StoredEpisodeSummary` from `domain/conversation/episode.ts` (define `EpisodeNoteLists` as the
  five string lists directly) and fix the `StoredEpisodeSummary` / `EpisodeSummary.facts` comments in
  `episode-summaries.v2.ts`; fix the header comment of `seeds/embed-pending-exercises.ts` (names the deleted
  `scenario-world.ts`). Finish feedback (FI-FIN-01) is not persisted anywhere but the tool args — the g04 scenario
  asserts only the tool call.
- **For the orchestrator**: `docs/PROMPT_EVAL_FRAMEWORK.md` and `.claude/agents/prompt-doctor.md` still describe
  the deleted eval levels and scenario files.

### T9 — image (orchestrator, 2026-12-06)
- `apps/server/Dockerfile`: `/var/lib/coach-agent` created; the unused musl copy of the bundled CLI removed in the
  `npm ci` layer (the SDK picks the glibc binary first on glibc Linux) — image 3.7 GB → 3.1 GB.
- `deploy/docker-compose.yml`: server volume `./data/${DEPLOY_ENV}/coach-agent:/var/lib/coach-agent`;
  `deploy/deploy.sh` creates that directory with the postgres one.
- `apps/server/docker-entrypoint.sh`: the `|| echo WARN` fallbacks on the vector extension and the two seeds are
  removed — a failed seed now stops the container instead of starting with an empty catalogue.
- Verified locally (arm64 Linux container, `coach-server:t9`): bundled `claude --version` → 2.1.337; container
  against `fitcoach_live_test` with the setup token: seeds exit 0, `/health` 200, Russian onboarding turn answered
  through the agent runtime, a debug-dump request refused, no e-mail and no `oauthAccount` in the container's
  session files (G15 holds in Linux). The VPS (x86_64) installs the linux-x64 package; confirmed at deploy.

### D34 — live checks assert outcomes, not one model path (owner rule via the orchestrator, 2026-12-06)

The first smoke run with the real model failed two checks that expected one particular path where others are also
correct: lc-11 "8 more." (the coach asked which weight, which the 2026-10-05 rule allows: the code never fills in a
weight) and lc-14 step #0 (the coach asked about the time before starting, then started and logged on the next
message). The rule for live checks:

- Functional assertions check outcomes and accept every legitimate behaviour. Where the coach may either act or ask,
  the step accepts both (`anyOf` alternatives, each a full DB end state). A follow-up user step plays only when the
  coach asked (`onlyIf`). A `check` step then asserts the same strict end state on both paths.
- A step expects a specific tool only when the user's message leaves no choice. Tool names the DB end state already
  proves are not asserted. Negative tool expectations (no writes on a question) stay. "Start the workout" no longer
  requires `start_workout` on that step: the first set report asserts that the workout is `in_progress` with the set.
- Coaching quality (load proposals LC-16…22, naming the weight or "bodyweight" in a reply, orienting on the plan) is
  advisory (`expect.advice`): it is shown in the report as "advisory misses" and passed to the judge, and it never
  fails a scenario.
- Changes: all 31 scenarios reviewed. Tool `must` lists are removed where the DB proves the outcome. Follow-up steps
  were added for lc-02 / g05 (late sets added or asked first), lc-11, g01 (registration confirmation), g02 (new plan
  shown before saving), g03 (start confirmation), g04 (finish confirmation; the feedback is found in any run of the
  scenario) and g10 (permanent confirmation). g07 recall may mention the knee (the code does not raise the review
  again: `Due for review` is absent from the context). g09 forbids write tools instead of all tools. g10 knee passes
  when nothing permanent is stored. The DB end-state checks are unchanged in strictness.

- **T10b — done 2026-12-06 (live acceptance run, real model).** Command: `npm run evals -- --report-dir <dir>` (31
  scenarios, DB `fitcoach_live_test` recreated per run, model `sonnet` effort low, job model `haiku`). Three full runs:
  `full` 26/31 (10 of 1464 checks failed), `full2` 28/31 (3 of 1450), `full3` 28/31 (4 of 1450); every run 124–125
  turns with 0 runtime failures; cost ≈ $4 per run; p50 / p95 latency coach 6.3 / 15.6 s, workout 5.6 / 11.5 s; cache
  read share ≈ 94 %. Fixing commits and record of changed expectations:
  - `53053346` — real defect from LC-08: `manage_fact save` accepted `supersedesFactId` naming an ACTIVE (or unknown)
    fact, left two active rows and replied "re-opening a fact the user had closed". Now `rememberFact` throws
    `SupersedeTargetRefusal` (`active` | `not_found`) before any write and the tool returns a model-fixable error
    pointing at the in-place correction (`save` with `factId`). Tests: user-facts.repository.integration (4 cases),
    manage-fact.op.unit, workout-tools.integration (2 cases); red recorded by the guardian, hashes unchanged after the
    implementer; `test:unit` 820/820, `test:integration` 564/564. Verified live in `full2`: LC-08 corrects in place.
    Same commit: the global jest teardown (opened a fresh pool in the parent process and swallowed its error) was
    removed; each DB test file closes its own pool.
  - Changed expectations under D34, each after reading the failing transcript (LC table rows above updated):
    LC-03 (the model closed the review-due fact on "fine now", consistent with LC-04, instead of rewriting it),
    LC-06 (a grounded long_term "came back three times" fact is not an invented pattern), LC-08 (outcome instead of
    same-id; the final reply may acknowledge the deletion), LC-15 (the coach legitimately started a workout and logged
    the set — claim and store agree), g09 (the privacy refusal may say "system": per-step `jargonAllowed`).
  - D35 (2026-12-06): banned-jargon and Markdown checks are coaching quality, not function — the harness reports them as
    advisory with a per-run count. Measured over the three runs: Markdown bold 4 of 373 replies (BUG-066, prompt-doctor
    found no request-side cause), rule recital / "recommend:" / "system" 1 each (BUG-065). With D35 every function check
    of `full3` passed.
  - Item 11 (the 20 I0 cases replayed for the owner's blind judging) was not run: D28 moved the owner's behaviour judging
    to dev, so no local replay was built. Consequence stated in the final report: there is no side-by-side comparison of
    the old and the new runtime on the same cases.
  - The supersede fix is task T10c (AC-CR1-10c); its verification is the `53053346` entry above.

- **D35 attribution and D36 (2026-12-06).** D35 (jargon/Markdown checks advisory) is an orchestrator decision under the
  owner's standing goal order of 2026-12-06 ("decisions are yours"); it reclassified checks after `full3`, so its
  verdict is restated by the final run, not by re-reading `full3`. **D36 (owner, 2026-12-06, asked and answered in
  session):** the durable specs are brought into line with the code on this branch — ADR-0014 accepted;
  ADR-0007/0010/0013 and `LLM_CORE_REFACTOR_PLAN.md` superseded; ADR-0001/0005/0009/0011 partly superseded; domain
  specs (conversation, ai, user, training), FEAT-0001…0011 and API_SPEC rewritten to the actual behaviour, keeping
  every ID and marking the ones no longer in force retired (none reused). Exception by the orchestrator: the
  never-implemented extended user model (FEAT-0007, INV-USER-002–009 …) stays specified, with a BACKLOG entry.
- **Close-out fix round 1 — commit `2e43d7ef` (2026-12-06).** Closes RV-01…RV-21 (closure per item in § Review).
  Guardian wrote the red tests first (RV-13 FK violation, RV-01 composition-root, begin 409), hashes checked after each
  implementer pass (only the guardian's own later edits differed). On the final tree (implementer run, plus the
  pre-commit hook): `tsc --noEmit` clean; `npm run lint` 0 errors; `test:unit` 84 suites / 816; `test:integration`
  62 / 565; `test:scenarios` 35 / 324. Migrations 0025–0028 applied to a restored copy of the dev database (pg_dump
  of `fitcoach-dev-db`, 2026-12-06): 29 journal entries, 22 facts' `source_turn_id` nulled and kept, 3 360 turns
  backfilled into 3 modes; the new server on that copy answered a real dev user's turn in 7.8 s with the correct last
  workout and next plan day (copy dropped afterwards). Live after the commit: g01, g04 (`post-review`) and g06, g07,
  g08, lc-08, lc-14 (`post-review2`, rerun after the orchestrator's `pkill` killed the first run's server) — 7/7
  scenarios, 0 of 568 checks failed.

- **Close-out fix round 2 — commit `e584e225` (2026-12-06).** Closes RV-22…RV-36 (closure per item in § Review).
  Guardian red first for each defect (AgentRunError: 7 runtime unit + 5 integration cases; INV-TRAINING-007 clock: 8
  unit + 2 repository + workout-tools cases; logSetOp / episode-note clock), test hashes checked after every
  implementer pass (identical; only guardian-owned edits between passes). On the final tree: `tsc --noEmit` clean;
  `npm run lint` 0 errors; `test:unit` 85 suites / 839; `test:integration` 62 / 569 (run twice — the wall-clock
  dependent SPL-06 case that flaked before the clock injection passed both times); `test:scenarios` 35 / 326.
  Full live run on this tree (`final`, real model, all 31 scenarios): 29/31, 2 of 1450 checks failed, 124 turns,
  0 runtime failures, $4.42, p50/p95 coach 6.9/15.1 s, workout 6.3/14.1 s, cache-read share 94.2 % (turns), jargon and
  Markdown hits 0. Failures: LC-03 #0 (the review-due knee fact was in `Due for review` but not raised — passed in the
  three earlier full runs, model variance), LC-05 #2 (real defect: the episode note's `userState` list copied the
  short fact "Slept badly last night" into the next session's opening context, so an expired `forget` fact came back —
  RV-40).

- **D37 (owner, 2026-12-06, asked and answered in session).** The episode note drops `userState`: user state lives only
  in facts, with their lifecycle. The single app clock gets durable ids INV-TRAINING-007 and INV-CONV-010; code and tests
  cite them instead of D29.
- **Close-out fix round 3 — commit `6922a28c` (2026-12-06).** Closes RV-37…RV-40 (closure per item in § Review). The
  episode note keeps four lists; one zod schema (`EpisodeNoteListsSchema`) is the note type; one MCP-call emulation
  (`tests/helpers/mcp-tools.ts`). Guardian red first; hashes checked after the implementer. Pre-commit hook: lint
  0 errors, `test:unit` green.
- **Close-out fix round 4 — commit `ab12dbb5` (2026-12-06).** Closes RV-41. Guardian red first (repository ordering
  case, coach-turn "four days ago" case, context unit case), hashes identical after the implementer. On the final
  tree: `tsc --noEmit` clean; lint 0 errors; `test:unit` 85 suites / 842; `test:integration` 62 / 572. Live on this
  tree, three runs of `lc-05-short-states` + `lc-03-review-date` (`live-r7-1..3`): LC-05 3/3; LC-03 1/3 — see RV-42.
- **Close-out fix round 5 — commits `8266e41b`, `9c63d572` (2026-12-06).** Close RV-42, RV-43. Guardian red first for
  both; hashes identical after each implementer pass. On the final tree: `tsc --noEmit` clean; lint 0 errors;
  `test:unit` 873; `test:integration` 573; `test:scenarios` 330.
  Full live run on `9c63d572` (`live-final2`, real model, all 31 scenarios): 30/31, 1 of 1450 checks failed, 124
  turns, 0 runtime failures, $4.20, p50/p95 workout 6.2/12.6 s, cache-read share 94.3 % (turns), jobs 52 calls / 0
  failed, advisory misses 5 (3 jargon, 2 load-proposal wording). The one failure: LC-03 #0 did not ask about the due
  knee fact — the residual rate recorded as BUG-067.

- **Test guardian round 12 (2026-12-09).** Fixture defect in the guardian's own D39 red case (`fact-lifecycle.unit`,
  "after the confirmation a raised, unconfirmed-looking fact is neither due nor expired"): the fixture had the review
  raised 8 days ago but due only 2 days ago, so the ask preceded the due date and the control could not expire. Now
  created −40 d with a 28-day interval (due −12 d, raised −8 d). Before: `Expected: "forget"` / `Received: null`,
  `Tests: 1 failed, 49 passed, 50 total`; after: `Tests: 50 passed, 50 total`. New scenario case
  (`agent/due-for-review`): a short fact restated as long-term through `rememberFact` without `reviewInDays` gets the
  class-minimum review date (day 3 + 14), never none — the `row.durability === 'long_term'` guard of the D39 rule was
  unpinned. `evals/**` imports use `@evals/*` and `@tests/*` (the `@tests/*` alias added by the orchestrator in the same
  round); no `no-restricted-imports` disable is left. `evals/**` and `tests/**` lint with 0 errors (60 fixed:
  curly, quotes, max-len, one nested ternary). On the final tree: `tsc --noEmit` clean; eslint src+evals+tests
  0 errors; `format:check` clean; `test:unit` 85 suites / 888; `test:integration` 62 / 586; `test:scenarios` 35 / 343.
  Committed in `af60c043` together with the docs pass for RV-47 and guardian round 11.
- **Close-out fix round 6 — commit `442419a4` (2026-12-06).** Closes RV-45, RV-46 and the D39 expiry rule (closure per
  item in § Review). Guardian red first; hashes identical after the implementer.
- **D39 confirmation — commit `4441558c` (2026-12-09).** `reviewAfterOnConfirm` used by `confirmFact` and
  `rememberFact` 'updated'. Guardian red first (5 unit + 6 scenario cases, then the fixture fix above); hashes
  identical after the implementer. On `4441558c`: `tsc --noEmit` clean; lint (src+evals+tests) 0 errors;
  `test:unit` 85 / 888; `test:integration` 62 / 586 (re-run independently by review zone R3); `test:scenarios` 35 / 343.
  Live on `4441558c` (`data/live-r12-lc03`, real model): `lc-03b-ignored-review-expires`, `lc-03-review-date` 2/2,
  0 of 43 checks failed, 1 advisory miss (LC-03 #0 did not ask about the knee — BUG-067, advisory under D41), $0.21.
  Its interval definition was found compounding by round 7 (RV-48) and is replaced by D40.

- **Test guardian round 13 (2026-12-09, red).** Tests first for D40 and the R3 advisory; RV-49, RV-50, RV-51 and the
  R2 `TOOL_NAMES` advisory done in test code (green).
  - D40 domain API the implementer follows (`src/domain/user/services/fact-lifecycle.ts`): `ResolvedLifecycle` gains
    `reviewIntervalDays: number | null` (the clamped long-term interval `resolveLifecycle` set, 14 when none was
    stated; null for short/permanent); new `reviewScheduleOnConfirm(fact: { durability; reviewIntervalDays: number |
    null }, now, restated?: { durability; reviewInDays? }): { reviewAfter: Date; reviewIntervalDays: number } | null`
    — null when the resulting class is not long-term; an explicit `reviewInDays` sets both (clamped 14–182); a
    long-term fact keeps its stored interval; a change to long-term takes 14; a long-term fact with a null interval
    throws (`/review interval/`). It replaces `reviewAfterOnConfirm`. `UserFact` gains `reviewIntervalDays`; the
    column is `user_facts.review_interval_days` (integer, nullable), added by a migration after
    `0028_runtime_cleanup.sql` that backfills every long-term row (active or archived) with
    clamp(round(days(review_after − created_at)), 14, 182) and leaves short/permanent null.
  - D40 tests: `fact-lifecycle.unit` — the D39 `reviewAfterOnConfirm` block replaced by D40 blocks (resolveLifecycle
    interval; `reviewScheduleOnConfirm`: stored interval, never from review date − creation, 28 → day 31 → day 61,
    explicit clamp, short → 14, null cases, loud error, raised fact no longer due); scenario `agent/due-for-review` —
    the D39 confirmation block replaced by 10 D40 cases (two job confirmations day 31 / day 61, `rememberFact`
    `updated`, explicit 60 then job confirm, facts-job `update` rewrite without / with `reviewInDays`, creation,
    short → long-term 14, long-term → short null, short confirm, null-interval loud error); new
    `tests/integration/database/fact-review-interval-migration.integration.test.ts` (3 cases). Fixtures given an
    interval: `facts-job` `insertFact` (60), the D39 expiry `raised` helper (14), the four `UserFact` builders
    (`fact-conflicts`, `fact-constraint-guard`, `manage-fact.op`, `user-facts.v2`).
  - R3 (`collectToolResults`): runtime unit — 4 cases, a tool_result arriving while its call is open (before an
    abandoned attempt's `message_stop`, before the next `message_start`, before the result, before a completed call's
    `message_delta`) must come after the call's event; coach-turn integration — 1 case through the scripted query's
    new `resultsBeforeStop` option on an abandoned step.
  - RV-49: `tests/helpers/scripted-query.ts` exports the one builder (`CallTokens`, `wireUsage`, `deltaUsage`,
    `callFrames`); `agent-sdk.runtime.unit` (`apiCall`, `usage`, `deltaUsage`) and `agent-sdk.runtime.job.unit`
    (`structuredCall`, the abandoned start) use it via `@tests/*`; same assertions pass (56 → 56 + 4 new, 16 / 16).
    RV-50: `JobQueryRecord` and `jobQueries` deleted. RV-51: the seven cross-tree relative imports (the five named plus
    `agent-sdk.runtime.job.unit`, `user.service.business.unit`) use `@tests/*` / `@evals/*`; none left (grep). The
    eslint test override still turns `no-restricted-imports` off — a config change, not the guardian's.
    R2: `t10b-groups.ts` `TOOL_NAMES` is built from `buildCoachMcpServer(...).allowedTools` over `COACH_MODES` (with
    the real SDK it now also lists `get_today`).
  - Red (real, on unchanged production code): `fact-lifecycle.unit` — `TS2305: Module '"../fact-lifecycle"' has no
    exported member 'reviewScheduleOnConfirm'`, `TS2339: Property 'reviewIntervalDays' does not exist on type
    'ResolvedLifecycle'`; the four fixture suites — `TS2353: ... 'reviewIntervalDays' does not exist in type
    'UserFact'`; `due-for-review` — `TS2353: ... 'reviewIntervalDays' does not exist in type 'Partial<...>'`;
    `facts-job` — `TS2769: No overload matches this call` (same property); migration — `expect(D40_AND_LATER.length)
    .toBeGreaterThan(0)` `Received: 0`, the column `Received: undefined`, the backfill query fails on the missing
    column; R3 unit — `kinds(r.events)` expected `['abandoned_call', 'tool_result', 'assistant']`, received
    `['tool_result', 'abandoned_call', 'assistant']` (×2), `['assistant', 'tool_result', 'abandoned_call']` and
    `['tool_result', 'assistant', 'assistant']`; R3 integration — rows `tool_result` before `tool_call`.
  - On this tree: `type-check` fails only on the D40 export/column (10 errors, all above); lint 0 errors;
    `format:check` clean; `test:unit` 85 suites (6 red: the D40 and R3 suites above), 805 tests, 4 failed (R3);
    `test:integration` 63 suites (4 red: migration, `due-for-review`, `facts-job`, `coach-turn`), 556 tests, 4 failed
    (3 migration + 1 R3). Not committed.

- **Close-out fix round 7 — commit `9147cdfa` (2026-12-09).** Implementer after guardian
  round 13; test hashes identical after the implementer (`data/handoff/hashes-r13-guardian.txt`). D40: migration
  `0029_review_interval` (column + backfill), `reviewScheduleOnConfirm` replaces `reviewAfterOnConfirm` (one clamp
  shared with `resolveLifecycle`), used by `confirmFact` (one active-row check, `FOR UPDATE`), `rememberFact` 'updated'
  and `supersedeFact`; an abandoned or completed call's tool results are held until its own event
  (`agent-sdk.runtime.ts`); eslint: `src/` may not reach `tests/`/`evals/` (`import/no-restricted-paths`), test files
  may not reach them by relative path. Orchestrator: `deploy.sh` checks the agent keys before anything changes,
  ADR-0014 decision range. On the final tree: `tsc --noEmit` clean; lint (src+evals+tests) 0 errors; `format:check`
  clean; `test:unit` 85 / 898; `test:integration` 63 / 592; `test:scenarios` 35 / 346.
  Live on `9147cdfa` (`data/live-r13-facts`, real model): g06, g10, lc-03, lc-03b, lc-04 — 5/5, 0 of 206 checks
  failed, 0 advisory misses, $0.52.

- **Test guardian round 14 (2026-12-09, red).** Tests first for the round 8 R3 blocking finding and the migration
  advisory; the R2 DRY finding, the R2/R3/R1 advisories done in test code (green).
  - R3 blocking (INV-LLM-008, AC-CR1-8a): a turn that fails while a call with an executed tool is still open (tool
    use delivered, its tool_result in, no `message_delta` / `message_stop` / result yet) must carry that call as an
    `abandoned_call` with its tool use, followed by its `tool_result`, in the failure's events. Runtime unit — 4 cases
    in `agent-sdk.runtime.unit` (stream ends without a result; the CLI process exits; a later message throws — an
    unknown tool_use id; a call whose result came before its `message_delta`, then the stream ends) and 1 in § turn
    timeout (aborted at 400 s). Coach-turn integration — 1 case: the CLI exits while an attempt with an executed
    `log_sets` is open (new scripted-query option `neverStops`); the transcript must be human, `tool_call` (args =
    the set), `tool_result`; `llm_calls` = the attempt (output null, its tool use) + the failure row.
  - Migration advisory: a long-term row with `review_after` NULL (active and archived) keeps `review_interval_days`
    NULL after `0029_review_interval` (new case in `fact-review-interval-migration`).
  - R2 blocking (DRY): `tests/helpers/scratch-db.ts` — `splitMigrations`, `itHasMigrationAfter`, `connection`,
    `applyMigrations`, `columnsOf`, `useScratchDatabase(prefix, 'each' | 'all')` (the `_test` guard, CREATE / DROP
    DATABASE); used by `fact-review-interval-migration`, `runtime-cleanup-migration` and `sync-user-data`, which keep
    no copy.
  - R2 advisories: `tests/helpers/scripted-query.ts` exports `assistantFrame` (used by `callFrames`, the unit
    suite's non-streamed call), `syntheticApiErrorFrame` (the scripted `apiError` step and the unit suite's
    `apiError`), `initFrame` and `resultFrame` (both runtime unit suites and every init / result the scripted query
    emits). The unit suite's local `frame()` is deleted. R3 advisory: scenario `due-for-review` pins that a facts-job
    `update` rewrite of a user-closed long-term fact with newer evidence gives the new row the stored interval (now +
    28, interval 28) — green on the current code. R1 advisory: `live-cases.ts` LC-03 comment names D41.
  - Red (real, on unchanged production code): runtime unit, the three stream cases — `kinds(events)` expected
    `['assistant', 'abandoned_call', 'tool_result']`, received `['assistant']` (`- "abandoned_call", - "tool_result"`);
    the before-`message_delta` case and the timeout case — expected `['abandoned_call', 'tool_result']`, received
    `[]`; coach-turn integration — transcript rows expected human, `tool_call log_sets`, `tool_result`, received
    human only (`Expected - 12 / Received + 0`); migration — `review_interval_days` expected `null`, received `14`
    for both NULL-review rows.
  - On this tree: `type-check` clean; lint 0 errors; `format:check` clean; `test:unit` 85 suites (1 red), 903 tests,
    5 failed (R3); `test:integration` 63 suites (2 red), 595 tests, 2 failed (R3 integration + migration NULL case).
    Not committed.
- **Close-out fix round 8 — commit `d5162e7e` (2026-12-09).** Closes RV-55, RV-58 and the round-8
  advisories (closure per item in § Review). Guardian round 14 red first; test hashes identical after the implementer
  (`data/handoff/hashes-r14-guardian.txt`). On the final tree: `tsc --noEmit` clean; lint (src+evals+tests) 0 errors;
  `format:check` clean; `test:unit` 85 / 903; `test:integration` 63 / 595; `test:scenarios` 35 / 348.
- **Dev deploy CI fix (2026-12-09).** The first push of the merge failed CI `check-server`: a unit suite reached
  `infra/db/drizzle.ts` through the eval tool-name list (guardian round 13 E), and its import-time
  `dbReady = pool.query('SELECT 1')` (read by nothing) rejected with no database in CI. Reproduced locally with
  `DB_PORT=5999 npm run test:unit` (crash), fixed by deleting the unused `dbReady` (no import-time connection); the
  same command then gives 85 / 903 green.
- **Dev deploy (T14b, 2026-12-09/10).** `.env.dev` backed up (`.env.dev.bak.20261209_130245`), the `LLM_*`,
  `LOAD_PLAN_*` and `TRANSITION_HANDOFF_TARGETS` keys removed, `CLAUDE_CODE_OAUTH_TOKEN` (piped, never printed) and
  `COACH_AGENT_CONFIG_DIR=/var/lib/coach-agent` added. Merged into `dev` (`72bf0347`, CI fix merged as `d6472a02`);
  Deploy Dev workflow green (old `deploy.sh`), then a manual second run with the new one: agent keys checked,
  gzip backup, migrations applied (30 rows, through `0029_review_interval`), `/health` 200. Backfill on dev: five
  long-term facts, intervals 60, 60, 90, 90, 182. A live turn through `/api/bot/chat` (throwaway user, telegram id
  990000001) answered 200 in 13 s from the bundled SDK binary on the x86_64 host (the first attempt on 2026-12-09 got
  `429 LIMIT_REACHED`: the subscription's limit was spent by this session's own work). The agent config dir holds no
  account data (`.claude.json` without `oauthAccount`/`emailAddress`, no `.credentials.json`) and its session files
  contain no e-mail address. Noticed: the agent dir is bind-mounted from `deploy/data/dev/coach-agent` (like
  postgres), while `deploy.sh` creates `data/<env>/...` at the repo root — filed in BACKLOG.

## Review

Close-out review 2026-12-06, zones R1–R4 over `git diff $(git merge-base HEAD dev)...HEAD`. Verdict: **blocked**
(R1 3, R2 21, R3 5, R4 17 blocking). Findings in the reviewers' words, abridged; closure is recorded per item.

### Blocking

- RV-01 (R1) `infra/agent/coach-turn.service.ts:87` — ADR-0003 Decision 2 / ARCHITECTURE § DI: CoachTurnService
  constructs `DrizzleTranscriptService` and `DrizzleConversationRunService` itself instead of receiving the ports;
  `CONVERSATION_RUN_SERVICE_TOKEN` is registered but unused, `TRANSCRIPT_PORT_TOKEN` declared but never registered.
  Closed `2e43d7ef`: deps injected (`coach-turn.service.ts:66-67`), tokens registered (`register-infra-services.ts:94-95`).
- RV-02 (R1) `docs/domain/conversation.spec.md`, `docs/domain/ai.spec.md` — SUPERPOWERS rule 3: durable rules
  retired/added in place (INV-CONV-001..007, BR-CONV-001..025, INV-AI-001..003, BR-AI-001..005) while ADR-0014 is
  PROPOSED; no owner escalation recorded.
  Closed by D36 (owner) and the spec rewrite in `2e43d7ef`.
- RV-03 (R2, DRY) evals harness copies: `evals/live/live-db.ts:147` seedWorkout vs
  `tests/integration/scenarios/agent/coach-turn-harness.ts:291`; `live-db.ts:115` planJson vs harness `seedPlan`;
  `live-db.ts:564` userIdByTelegram vs `UserRepository.findByProvider`; `live-db.ts:603` openAgentSessionId vs
  `AgentSessionRepository.findOpenByUserId`; `run-live.ts:57` defaultOf vs `server-process.ts:65` schemaDefault;
  CLI `flag` ×3 (`run-live.ts:45`, `scripts/print-agent-context.ts:29`, `evals/judge/coach-quality-judge.ts:549`);
  tool-call rendering `evals/live/report.ts:108` vs `coach-quality-judge.ts:328`.
  Closed `2e43d7ef`: `tests/helpers/seed-training.ts`, `evals/lib/cli-args.ts`, `report.ts formatToolCall`; repositories in live-db.
- RV-04 (R2, DRY) `scripts/print-agent-context.ts:70` copies `coach-turn.service.ts:238` openingContext (diverged:
  stub `findRecentNotes`).
  Closed `2e43d7ef`: `infra/agent/context/opening-context.ts` shared by the turn and the script.
- RV-05 (R2, DRY) `infra/agent/tools/set-tools.ts:188/216` set-line rendering vs `prompts/blocks/set-format.ts:36`
  and `ops/log-set.op.ts:97`; error mapping copied `set-tools.ts:197/223` and `log-set.op.ts:126`.
  Closed `2e43d7ef`: `blocks/set-format.ts formatSet`, `ops/write-failure.ts setWriteFailure`.
- RV-06 (R2, DRY) `domain/user/services/fact-operations.ts:158/186` rememberFromEpisode / supersedeFromEpisode are
  one function twice.
  Closed `2e43d7ef`: `writeDowngradingPermanence`.
- RV-07 (R2, DRY) `infra/agent/ops/list-facts.op.ts:27` grouped() vs `prompts/blocks/user-facts.v2.ts:49`.
  Closed `2e43d7ef`: `groupedFactLines`.
- RV-08 (R2, DRY) `prompts/blocks/registration-progress.ts:9` PROFILE_FIELDS vs
  `domain/user/services/registration.validation.ts:85` REQUIRED_FIELDS; missing-field test twice
  (`registration-progress.ts:28`, `ops/profile.op.ts:113`); `missingCount` never read (YAGNI).
  Closed `2e43d7ef`: `REQUIRED_FIELDS` + `isProfileFieldMissing`; `missingCount` deleted.
- RV-09 (R2, DRY) `infra/agent/workout-tools.ts:31` WORKOUT_TOOL_NAMES / WORKOUT_ALLOWED_TOOLS re-list tools and the
  MCP prefix; test-only readers.
  Closed `2e43d7ef`: constants deleted, tests derive names from the built tools.
- RV-10 (R2, DRY) "a cleared session runs no close jobs" coded twice (`agent-session.service.ts:72`,
  `jobs/session-close-jobs.ts:34`); `agent-session.service.ts:56` touch() is a pass-through (YAGNI).
  Closed `2e43d7ef`: rule only in `AgentSessionService.closeAndRun`; `touch` pass-through deleted.
- RV-11 (R2, YAGNI, AC-CR1-13a) dead domain methods: `training.service.ts` updateLastSet, deleteLastSets,
  completeCurrentExercise, getLastFinishedSession and their port declarations.
  Closed `2e43d7ef`: four methods, their ports and `findLastCompletedByUserId` deleted.
- RV-12 (R2, YAGNI, AC-CR1-13a) dead prompt code: unused blocks in `prompts/blocks/index.ts:41`
  (PLAN_CREATION_/SESSION_PLANNING_CLIENT_PROFILE_V1, SESSION_PLANNING_ACTIVE_PLAN_V1,
  SESSION_PLANNING_RECOVERY_TIMELINE_V1), budget leftovers (`fullDepth`, `depthOf`, `depths`), `prompts/types.ts`
  PromptContextBase / DirectiveContext / DirectiveModule / PhasePromptEntry and `prompts/compose.ts`
  renderDirectives / sectionText / promptVersionsOf.
  Closed `2e43d7ef` except the re-export residue found in round 2 (RV-25).
- RV-13 (R3, AC-CR1-13b) `drizzle/0028_runtime_cleanup.sql:14` deletes summary turns that
  `user_facts.source_turn_id` references (FK ON DELETE NO ACTION) — the migration aborts on dev (3 such facts there,
  checked 2026-12-06); the data-case test seeds no citing fact.
  Closed `2e43d7ef`: `0028_runtime_cleanup.sql:16` nulls the link first; data-case test; dev-copy run (§ 3).
- RV-14 (R3, AC-CR1-10b, rule 2) T10b has no § 3 entry and no passing run on record.
  Closed: § 3 T10b entry.
- RV-15 (R3, AC-CR1-10b) LC-03/LC-06/LC-15 checks changed in 53053346 without a plan record; the LC table still
  states the old outcomes.
  Closed: LC table rows updated and dated; § 3 T10b entry.
- RV-16 (R3, rule 2) the SupersedeTargetRefusal change and the teardown removal (53053346) have no task, AC or
  recorded verification; no `test:integration` / `test:scenarios` run recorded after T13d.
  Closed: task T10c / AC-CR1-10c with its verification.
- RV-17 (R3, rule 4) new test files without AC/BR ids in describe/it names (agent-sdk.runtime.unit,
  agent-session-rules.unit, training-service-update-set.unit, today-snapshot.unit, system-prompts.unit,
  context.unit, deleted-routes.integration, sync-user-data.integration, mode.unit, recent-workouts.unit,
  checks.unit, scripted-query, 8 of 13 agent journeys).
  Closed `2e43d7ef` except the residue found in round 2 (RV-28).
- RV-18 (R4, rule 7) durable docs that this branch left or made false: API_SPEC:130 ("background" jobs — they are
  awaited), API_SPEC:69 (`set_language` deleted), FEAT-0002 (GET /user/:id deleted; README:36 indexes it),
  FEAT-0001 (response is `{languageCode}`), user.spec.md (BR-USER-002/003/006a, Ports), training.spec.md
  (BR-TRAINING-004/008/037/048/049, Ports, Conversation Integration), FEAT-0009 / FEAT-0003 / FEAT-0004 / FEAT-0005
  (retired BR-AI/BR-CONV ids, checkpointer), FEAT-0011:42 (API_SPEC § renumbered), LOGGING_GUIDE:321 (job calls are
  recorded), ADR-0013 INV-LLM-008 / INV-LLM-001 cited for behaviour they contradict
  (DB_SETUP, ARCHITECTURE, LOGGING_GUIDE, CONVERSATION_CONTEXT_ARCHITECTURE), ADR-0009 (summariser/verifier
  replaced by D13), ADR-0007/0010/0013 + LLM_CORE_REFACTOR_PLAN present the deleted core.
  Closed `2e43d7ef` (D36) except the residue found in round 2 (RV-30…RV-35).
- RV-19 (R4, rule 1) D14 (fact expiry / Due for review) and D24 exist only as plan decisions cited from durable docs.
  Closed `2e43d7ef`: BR-CONV-026 (D14); INV-LLM-008 as amended in ADR-0014 (D24).
- RV-20 (R4) inventory rows FI-API-02/14/15/17, FI-FIN-05, FI-CHAT-07 not updated to D25.
  Closed `2e43d7ef` for the D25 rows; other stale rows in round 2 (RV-36).
- RV-21 (R4) BR-EVAL-003 cited by `evals/lib/redact.ts:4`, `evals/lib/draft-case.ts:5`, `evals/export.ts:6`, defined
  nowhere after the PROMPT_EVAL_FRAMEWORK rewrite; export.ts points at deleted `evals/datasets/`.
  Closed `2e43d7ef`: BR-EVAL-003 in PROMPT_EVAL_FRAMEWORK § 6.

### Round 2 (re-review 2026-12-06 of `2e43d7ef`) — blocking

- RV-22 (R1, INV-CONV-008) the workout toolset is composed in two files (`workout-tools.ts:65` and
  `coach-mcp-server.ts:51-53`).
  Closed `e584e225`: toolsets only in `coach-mcp-server.ts`; `tools/today-tools.ts`, `tools/finish-workout-tools.ts`.
- RV-23 (R2, DRY) a second workout seeder: `tests/helpers/seed-training.ts:132` vs
  `tests/integration/scenarios/session-seed.ts:65`, plus inline inserts in `agent/set-place` and
  `agent/past-workout-edit` integration tests.
  Closed `e584e225` + round-3 fix (sync-user-data moved onto `seedWorkout`).
- RV-24 (R2, YAGNI / DRY) `training.service.ts:450` `applySetUpdate` has one call site; `updateSet` copies
  `deleteSet`'s session/exercise/set lookup (`:436`, `:518`).
  Closed `e584e225`: `findSessionSet` shared; `applySetUpdate` gone.
- RV-25 (R2, YAGNI) dead re-exports in `prompts/blocks/index.ts` (`USER_FACTS_HEADER`, `EPISODE_SUMMARIES_HEADER`,
  `TIME_GAP_PREFIX`, `episodeParagraph`, `EpisodeSummariesContext`, `RECENT_WORKOUTS_HEADER`) justified by the deleted
  cache-attribution code.
  Closed `e584e225`.
- RV-26 (R3, INV-LLM-008, AC-CR1-8a) `agent-sdk.runtime.ts:594` `failure()` drops the events completed before a
  non-timeout failure (max_turns, execution error, CLI exit, usage mismatch): sets written by tools stay, their
  tool turns and llm_calls rows are lost.
  Closed `e584e225`: `AgentRunError` with events from every non-limit failure (`agent-sdk.runtime.ts`).
- RV-27 (R3, rule 2) `2e43d7ef` had no § 3 entry — closed by the entry above.
  Closed: § 3 round-1 entry.
- RV-28 (R3, rule 4) describes without ids: session-begin.integration, coach-quality-judge.unit (:120, :255),
  episode-summaries.v2.unit (:19).
  Closed `e584e225`.
- RV-29 (R3, rule 2) the begin 409 change had no task — closed by T13e above.
  Closed: T13e.
- RV-30 (R4) CLAUDE.md:44 "ADR draft"; RV-31 (R4, BR-CONV-022) "background jobs" in CLAUDE.md:48,
  ARCHITECTURE.md:82, DB_SETUP.md:247; RV-32 (R4) STATE.md:85 "Proposed"; RV-33 (R4) LOGGING_GUIDE phase field and
  examples; RV-34 (R4) ARCHITECTURE.md:184 ITrainingService method count; RV-35 (R4) user.spec BR-USER-028 cites
  retired BR-TRAINING-001/004/005; RV-36 (R4, AC-CR1-13d) inventory rows still DROP-CANDIDATE / FI-OPS-05.
  Closed `e584e225`: RV-30…RV-36 verified closed by the round-3 R4 reviewer.

### Round 3 (re-review 2026-12-06 of `e584e225`) — blocking

- RV-37 (R2, DRY) inline workout insert in `sync-user-data.integration.test.ts:86`; MCP-call emulation twice
  (`tool-call.ts callTool`, `scripted-query.ts runTool`, `serverTools` ×3). Closed `6922a28c`: one
  `tests/helpers/mcp-tools.ts`; the seeder move; the schema check it now applies exposed two invalid fact categories in
  workout-tools tests, fixed.
- RV-38 (R3, rule 2/4) no § 3 entry / closures for `e584e225`; D29 tests without ids. Closed: entry above, closure
  lines, `INV-TRAINING-007` describe.
- RV-39 (R4) training.spec port list stale; D29 had no durable home; BACKLOG entry about the verbatim-quote rule
  stale. Closed `6922a28c`: port list = 13 methods; INV-TRAINING-007 and INV-CONV-010; code comments cite them
  and INV-LLM-008 instead of D29/D27; entry removed.
- RV-40 (final live run, LC-05) the episode note's `userState` duplicates user facts and outlives their lifecycle.
  Closed `6922a28c` (D37): the note keeps four lists (topics, decisions, trainingFeedback, openItems); user state
  lives only in facts.

### Round 4 (live reruns 2026-12-06 of `6922a28c`) — blocking

- RV-41 (live, LC-05) an episode note is dated by `agent_sessions.closed_at`; a session closes on rollover, at the next
  message, so a conversation four days ago rode into the next context as "today 09:49" and the model treated its
  short states as current. Closed `ab12dbb5`: `EpisodeNote.endedAt` = the session's `last_turn_at`; notes are kept
  and ordered by it (`findRecentNotes`); conversation.spec, ARCHITECTURE and CONVERSATION_CONTEXT_ARCHITECTURE say so.
  Round-4 test hygiene by the guardian in the same commit: one `tests/helpers/recording-logger.ts`; durable ids
  replace D29 in test names.
- RV-42 (live, LC-03) a long-term fact past its review date is not raised: 3/3 passes in the earlier full runs, then
  4 failures in the last 5 runs. prompt-doctor: no request change between the passing and failing runs (byte-equal
  `<context>`, system prompt and tool texts); the `/knee/i` check passed on replies that applied the stale fact
  ("keep the brace on"), so it never measured the goal. Cause in the request: the course-check directive that carried
  the review intent was removed by this refactor, and the same fact rendered as unconditionally current in
  `## User Facts` next to an unexplained `Due for review` line. Three prose candidates rejected by evidence (0/3;
  3/3 with re-asking and leaks in LC-05; 2/5 with a leak). Closed `8266e41b`: the opening context renders a due fact
  as "stated <date>, not confirmed since; it may no longer apply" (ids from the same `dueForReview`, `dueIds`
  required); LC-03/LC-05 live checks assert a question about the subject (LC-03's is advisory since D41). Baseline 1/15 asked vs candidate 5/8
  (lc-03 + g07, blind judge), 0 leaks; guards lc-04, lc-05, g03, g04 unchanged. Durable: BR-CONV-026, S-0141,
  CONVERSATION_CONTEXT_ARCHITECTURE. Residual rate and the silent mark-asked on a miss: BUG-067.
- RV-43 (live under load, prompt-doctor runs) HTTP 500 `API call <id> has no message_delta` on a turn whose SDK
  result was success. Cause (bundled CLI, SDK 0.3.337): a mid-stream failure (529, idle timeout, connection error)
  abandons the attempt after its `message_start` and retries under a new id, or falls back to a non-streamed call;
  `result.usage` includes the abandoned attempt. The runtime treated both as contract breaks. Closed `9c63d572`:
  `abandoned_call` event and its own `llm_calls` row (`output_tokens` null), non-streamed calls accepted, tool calls
  recorded on their tool_result, input/cache usage reconciled exactly and output with the CLI estimate as a logged
  residual, CLI `api_retry`/`model_fallback` logged. Guardian red first (15 unit + 1 integration), hashes identical.
  Durable: ADR-0014 INV-LLM-008, LOGGING_GUIDE, inventory FI-AUD-03.

### Round 6 (close-out review 2026-12-06 of `1c8e6a04`, R1–R4) — blocking

Earlier closures re-checked by all four zones: none false.

- RV-44 (R1, rule 3) `ab12dbb5` (note dating), `8266e41b` (due-fact rendering, BR-CONV-026) and `9c63d572`
  (abandoned attempts, INV-LLM-008) change what durable rules mean with no owner record. Closed by D38/D39 below.
- RV-45 (R2, DRY/YAGNI) `agent-sdk.runtime.ts:645` writes every tool result twice (`toolCalls` and `events`);
  `CoachTurnResult.toolCalls`, `replyText`, `sessionId`, `durationMs`, `durationApiMs` and `CoachJobResult.totalUsage`,
  `costUsd`, `durationMs` are read only by tests. Closed `442419a4`: `CoachTurnResult` = events, totalUsage, costUsd,
  numTurns, rateLimit; `CoachJobResult` = output, events; tool calls derived from events once (verified by R2, round 7).
- RV-46 (R3, AC-CR1-8a, FI-AUD-01) a tool use carried by an abandoned attempt whose tool_result arrives has no
  `tool_call` transcript row (`coach-turn.service.ts:262`) and no record in the abandoned call's `llm_calls` row: the
  arguments of an executed write are recorded nowhere. Closed `442419a4`: an abandoned attempt carries its tool uses;
  one whose tool_result arrives gets its `tool_call` row and stays on its `llm_calls` row (verified by R3, round 7).
- RV-47 (R4, rule 7) stale durable docs: CICD.md:281/288 (exact request in `llm_calls`, old sizing); LOGGING_GUIDE:384
  (`prompt_blobs` rationale, recorder); ARCHITECTURE:287 (bot clears cached id), :53 (`ToolReturn`), :89
  (`opening-context` used by print-transcript); TESTING.md:579/606 (E2E body with `userId`). Closed `af60c043`
  (verified by R4, round 7).
- R4 advisories taken on this branch (no debt left): DB_SETUP `llm_calls` abandoned row; ARCHITECTURE § Conversation
  runtime fact-expiry and audit bullets; stale "summariser + verifier pipeline" / recorder / course-check comments
  (`user-facts.ports.ts`, `schema.ts`, `user-facts.repository.ts`, `fact-lifecycle.ts`, `prune-llm-calls.ts`);
  user.spec:9 parenthetical; STATE.md:96; README.md:8 link. R2 advisories taken: one logger port type; `replyAsks`
  via `questionsIn`; unused `blocks/index.ts` re-exports. R1 advisory taken: `CoachContextData` owned by the renderer
  input (no two-way module dependency).
- D38 (owner, 2026-12-06, asked in session): approved — an episode note is dated and ordered by its session's last
  turn; an attempt the CLI abandons and retries is its own `llm_calls` row (`output_tokens` null) and never fails
  the turn, the run row's tokens are the SDK result totals.
- D39 (owner direction 2026-12-06, rule chosen by the orchestrator under the goal order): long-term facts combine a
  review date and an expiry — a fact past its review date is raised once (as BR-CONV-026); if it is not confirmed
  within 7 days after it was raised, it is archived as expired, never asked again; a confirmation sets a new review
  date; permanent facts never expire. Replaces the open question of BUG-067 (a missed or ignored review no longer
  keeps a stale fact current).

### Round 7 (close-out review 2026-12-09 of `4441558c`, R1–R4) — blocking

Earlier closures re-checked by all four zones: RV-01…RV-47 none false; RV-45…RV-47 lacked closure lines (added above).

- RV-48 (R1 + R3 + R4, BR-CONV-026, SUPERPOWERS rule 3) `fact-lifecycle.ts:163` `reviewAfterOnConfirm` takes "the
  fact's own interval" as `reviewAfter − createdAt`; `createdAt` never moves, so every confirmation lengthens the
  interval (14 → 21 → 35 → … → 182 for weekly confirmations), while BR-CONV-026 and CONTRIBUTING_AI:182 promise the
  same interval. The formula and "a rewrite counts as a confirmation" were not recorded as a decision; a facts-job
  `update` rewrite gets the class minimum instead (R3 advisory); the rule's condition lives in the repository (R1
  advisory). Closed by D40.
  Closed `9147cdfa` by D40: stored interval, migration 0029, `reviewScheduleOnConfirm`; BR-CONV-026, CONTRIBUTING_AI, ADR-0009, DB_SETUP, ARCHITECTURE updated.
- RV-49 (R2, DRY) the SDK stream-frame builder exists three times: `tests/helpers/scripted-query.ts:256`
  `callFrames`, `agent-sdk.runtime.unit.test.ts:140` `apiCall`, `agent-sdk.runtime.job.unit.test.ts:77`
  `structuredCall`; usage payloads twice (`:84/:93` and `scripted-query.ts:181/:192`).
  Closed `9147cdfa`: one builder (`callFrames`, `wireUsage`, `deltaUsage`) exported by `tests/helpers/scripted-query.ts`, used by both runtime unit suites.
- RV-50 (R2, YAGNI) `scripted-query.ts:144` `JobQueryRecord` and the `jobQueries` field are recorded and read by
  nothing.
  Closed `9147cdfa`: `JobQueryRecord` / `jobQueries` deleted.
- RV-51 (R4, rule 7) `docs/CICD.md:80-81` says `evals/` and `tests/` import each other only through aliases; five
  test files still import across with parent-relative paths and the test override turns the rule off.
  Closed `9147cdfa`: cross-tree imports use the aliases; the two eslint rules enforce it; CICD.md names them.
- RV-52 (R4, rule 7) `docs/BUGS.md` BUG-067 still describes a missed fact as kept current and asks the owner what
  "asked" means; D39 answered it (an unconfirmed raised fact expires after 7 days).
  Closed 2026-12-09: BUG-067 restated under D39/D41 (severity Low, next step = measure the raise rate).
- RV-53 (R3, SUPERPOWERS rule 2) no § 3 entry for `442419a4` / `4441558c`, no closure lines for RV-45…RV-47, the
  guardian round 12 entry stale. Closed 2026-12-09 by the orchestrator's records above.
- RV-54 (R3, AC-CR1-10b) the LC-03 knee-question check was made advisory (`live-cases.ts:232`) with no plan record;
  the LC-03 table row and the RV-42 closure still describe it as asserted. Closed by D41 and the two edits above.
- D40 (orchestrator, 2026-12-09, under the owner's goal order "decisions are yours"; replaces the interval formula of
  `4441558c`): a long-term fact stores its review interval in days (`user_facts.review_interval_days`), set every
  time its review date is set from an interval — creation, an explicit `reviewInDays`, a change to long-term (class
  minimum when none is stated). Any confirmation of a long-term fact — the facts job's `confirm`, `rememberFact`
  outcome `updated`, a facts-job `update` rewrite — without an explicit `reviewInDays` sets the review date to now +
  the stored interval and never lengthens it; an explicit `reviewInDays` sets both. One domain function decides it;
  the repository writes what it returns. The migration backfills existing long-term rows with the clamp (14–182) of
  `review_after − created_at`, so a long-term fact without an interval is a loud error, never a guess.
- D41 (orchestrator, 2026-12-06, recorded 2026-12-09): the LC-03 check "the reply asks about the knee" is advisory.
  Under D39 a miss no longer keeps a stale fact current (it expires 7 days after it was raised unconfirmed); the hard
  LC-03 checks stay (the fact is listed once, no stale active knee fact after the answer); the raise rate is tracked
  as BUG-067 in every full live run.
- R1/R2/R3/R4 advisories taken on this branch (no debt left): the D40 rule in the domain, reusing `resolveLifecycle`'s
  clamp (R1, R2); one active-row check in `confirmFact` (R2); `src/` may not import `@tests/*` / `@evals/*` (R1);
  `TOOL_NAMES` in `t10b-groups.ts` derived from the built tools (R2); an abandoned attempt's `tool_result` never
  persisted before its `tool_call` (R3, `agent-sdk.runtime.ts:422`); port doc comments of `confirmFact` and
  `rememberFact` (R4). Kept as is: `evals/live/live-db.ts` uses the test seeding helper — both are test tooling, no
  production dependency (R1). To BACKLOG (filed 2026-12-09, section "claude-runtime-r1-workout close-out review
advisories"): two close-job fakes (R2) and every round 1/6 advisory still true at `4441558c` (re-verified; 12 found
fixed or obsolete). Taken on the branch from that list: `deploy.sh` agent-key check (R3, round 1), ADR-0014 decision
range (R4).

### Round 8 (close-out review 2026-12-09 of `9147cdfa`, R1–R4) — blocking

Closures RV-48…RV-54, D40, D41 re-checked by all four zones: none false, except the two doc statements RV-56/RV-57.

- RV-55 (R3, INV-LLM-008, AC-CR1-8a) `agent-sdk.runtime.ts:648` — since `9147cdfa` a still-open call's
  `tool_result`s are held in `heldResults` and released only by `message_delta` / `message_stop` / the next
  `message_start` / `result`; on every throwing path (stream ends without a result, CLI exit, the 400 s timeout, a
  later message throwing) the open call and its held results are dropped from the failure's events, so an executed
  write leaves no transcript row. A regression of the round-7 fix. Closed `d5162e7e`: one catch around
  the message loop flushes the open call (`abandoned_call` with its tool uses) and its held results on every throwing
  exit; guardian red first (5 unit + 1 coach-turn integration case), hashes identical after the implementer.
- RV-56 (R4, rule 7) `docs/CICD.md:84-86` says non-test files in `tests/` may not use parent-relative imports; the
  test override's glob covers every file under `tests/`. Closed 2026-12-09 (orchestrator): the sentence states the
  effective config.
- RV-57 (R4, BR-CONV-026) `docs/ARCHITECTURE.md:352-354` read as "old review date + interval". Closed 2026-12-09
  (orchestrator): it now points at BR-CONV-026 instead of restating the formula.
- RV-58 (R2, DRY) the D40 migration test copied the scratch-database migration harness of
  `runtime-cleanup-migration.integration.test.ts`; a third `connection()` in `sync-user-data.integration.test.ts`. Closed `d5162e7e`: `tests/helpers/scratch-db.ts`, used by all
  three suites.
- Advisories taken on this branch: the migration leaves a long-term row without `review_after` null instead of 14
  (R3; dev has none); `deploy.sh` rejects an empty quoted value (R3); the remaining test frame builders (assistant,
  synthetic API error, init, result) in one module (R2); a rewrite of a user-closed long-term fact carries its stored
  interval, pinned by a test (R3); the LC-03 comment names D41 (R1); FEAT-0009 S-0147 for the D40 clause and the
  backfill's null case in DB_SETUP (R4). Accepted as is (R3): the backfill takes `review_after − created_at`, which
  can be longer than first stated for a row corrected in place before D40 — on dev five long-term rows get 60–182
  days (checked 2026-12-09), recorded in DB_SETUP. To BACKLOG: a facts-job rewrite of a user-closed fact replaces its
  `user_closed` archive reason with `superseded` (noticed by the guardian, round 14).

### Round 9 (close-out review 2026-12-09 of `d5162e7e`, R1–R4) — clean

All four zones: no blocking finding; every round-8 closure true (R3 re-ran the runtime suites and five DB suites, and
checked the guardian hashes: 205 files unchanged).

- Advisories taken on this branch (orchestrator, 2026-12-09, the close-out commit): the CLI result ending a turn with
  a call still open is its own cause (`ended`), not a retry (R3); every definition of an abandoned attempt — port and
  runtime comments, transcript and audit comments, DB_SETUP, ARCHITECTURE, ADR-0014 INV-LLM-008, inventory FI-AUD-03 —
  names the failed and ended cases, and LOGGING_GUIDE lists their warns (R4). Runtime suites 149/149 after the change.
- To BACKLOG: the remaining inline test frame and the older migration suites' own `Pool`s (R2, R1 meta); the
  `consumeMessages` signature spelled twice and the two interacting `neverStops`/`resultsBeforeStop` options (R2);
  the `deploy.sh` key check rejects a quoted value followed by a comment (R3); no test name cites S-0147 (R3).

### Advisory (to BACKLOG via the backlog skill)

R1: agent-sdk.runtime.ts carries the MCP naming convention; CoachTurnService owns recorder duties and lives in infra;
workout-tools.ts outside tools/; buildCoachMcpServer scope typed loosely; domain cycle user ↔ conversation via
FactOperation; eslint domain boundary bans `@langchain/*` instead of the SDK; jobs/audit read `db` directly; coach
mode reaches set-writing tools by workout id (no durable scoping rule); durable docs cite plan D-ids.
R2: cache-share formula twice (metrics.ts / cache-report.ts); assistant-event guard ×5; usage re-summed on success;
`mcp__coach__` hard-coded in scripted-query; MUSCLE_GROUPS re-list; buildPlaceTools single tool; audit-importer
two-shape userMessage.
R3: max_turns / usage mismatch after committed writes → 500 and retry duplicates; facts-job evidence guard accepts a
1-char quote; malformed fact ops dropped silently; close jobs + turn can exceed the 420 s timeout; crash between close
and jobs leaves no marker; first-turn failure triggers close jobs on an empty session; recordSuccess outside try;
run-audited-job uses Date.now(); deploy.sh does not check agent env before the destructive migration; VPS_SETUP
cron still names prune-checkpoints; setup-env dummy env defaults; T10a/T5 evidence thin.
R4: ADR-0014 says D1–D33; ADR-0014 would orphan INV-LLM-006/008, BR-LLM-011; proposal says jobs run after the reply
and auth-agnostic; docs/README index, root README (LangChain), CICD Dockerfile section stale; code comments name
edit_last_workout / log_set; prompt-doctor.md names the verifier; ARCHITECTURE:422 progress marker; INV-AI-002 has
two meanings (REVIEW_FINDINGS:606).
