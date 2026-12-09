# Fit Coach Backend Architecture

This document is the single source of truth for the backend architecture. It exists to keep human and AI collaborators aligned, prevent accidental restructures, and ensure fast feature delivery with minimal friction.

The codebase has been successfully migrated to Fastify. All Express dependencies have been removed and the application now runs on Fastify with proper plugin architecture, dependency injection, and clean layering.

## Goals
- Fast iteration with predictable structure
- Strict layering and boundaries to avoid coupling
- Type-safe APIs with validated schemas and generated docs
- Minimal infra boilerplate for a solo/learning project

## Tech Stack (target)
- Runtime: Node.js, TypeScript
- Web framework: Fastify
- Validation: Zod (+ fastify-type-provider-zod)
- API docs: @fastify/swagger, @fastify/swagger-ui
- Logging: Pino (+ pino-pretty in dev)
- ORM: Drizzle ORM (PostgreSQL, pg/pgvector)
- Migrations: drizzle-kit
- Testing: Jest + supertest (or fastify.inject)

## High-level Module Layout

```
apps/server/src/
  app/                          # HTTP transport (Fastify adapters)
    routes/                     # Route handlers (thin controllers)
      chat.routes.ts            # Thin proxy to ConversationRunPort (DI token CONVERSATION_RUN_PORT_TOKEN): /chat, /chat/clear-context, /chat/compact
      telegram-user.ts          # Resolves the sender's telegramId to the internal user (404 USER_NOT_FOUND)
      voice.routes.ts           # POST /voice/transcribe — thin proxy to SpeechTranscriberPort (FEAT-0011)
    plugins/                    # Fastify plugins (routes, security, docs)
    middlewares/                # Error, logging, validation hooks
    server.ts                   # Builds Fastify instance (plugins, hooks, routes)
    types/                      # Fastify type declarations

  domain/                       # Business logic (framework-agnostic)
    user/
      ports/                    # One directory per domain; entry point is index.ts
        index.ts               # Re-exports for convenience
        repository.ports.ts    # Data access contracts (layer name allowed: one such contract)
        service.ports.ts       # Business logic contracts (layer name allowed: one such contract)
        user-facts.ports.ts    # User facts repository + service contracts
      services/
        user.service.ts        # User CRUD operations
        registration.validation.ts # Zod validators for registration fields (reused in tools)
        fact-*.ts              # Fact rules: lifecycle (TTL, review, archive), operations, conflicts, key, query, formats
    conversation/
      mode.ts                  # COACH_MODES (onboarding, coach, workout) + deriveMode(state) — the mode of every turn
      agent-session-rules.ts   # decideSession: resume the open agent session or close it (mode change, other workout, 3 h gap)
      episode-note.ts          # EpisodeNote (mode, endedAt = last turn, four lists) + IEpisodeNoteSource — the latest 3 by last turn ride in the coach <context>
      episode.ts               # EpisodeNoteLists, FactOperationSchema (the fact operation shape of the facts job and manage_fact)
      tool-outcome.ts          # ToolOutcome + ok/userError/llmError/systemError — pure tool contract (ADR-0014, kept from ADR-0013 §6)
      errors.ts                # LlmUnavailableError/LimitReachedError/ThreadBusyError/UserNotFoundError/CoreError + HTTP_STATUS_BY_CODE — mapped by the bot routes
      ports/
        coach-runtime.ports.ts        # CoachRuntime — one coach turn on the agent runtime (the MCP server is opaque to the domain)
        agent-session.ports.ts        # Agent session repository + close reasons (BR-CONV-020, BR-CONV-021)
        transcript.ports.ts           # TranscriptPort (appendRunMessages, appendSystemNote, lastHumanTurnAt) + TranscriptMessage — labelled { mode, at }
        conversation-run.ports.ts     # IConversationRunService.recordAgentRun (run rows, §8) + ConversationRunPort (run, clearContext, compact; token CONVERSATION_RUN_PORT_TOKEN)
        log.ports.ts                  # LogPort (info, warn, error) — the one log type of the agent runtime, the coach turn service, the session service and the close jobs; the app's pino logger satisfies it
        index.ts                      # Re-exports (incl. errors.ts's exports)
    speech/
      errors.ts                # NoSpeechError/SttUnavailableError + SPEECH_HTTP_STATUS_BY_CODE (422/503) — mapped by voice.routes.ts
      ports/
        speech-transcriber.ports.ts # SpeechTranscriberPort (isEnabled, transcribe; token SPEECH_TRANSCRIBER_TOKEN) — docs/domain/speech.spec.md
        index.ts               # Re-exports (incl. errors.ts's exports)
    training/
      ports/                   # Named by contract (rule 2)
        index.ts               # Re-exports
        embedding.ports.ts     # IEmbeddingService
        exercise.ports.ts      # IExerciseRepository, ExerciseSearchFilters
        workout-plan.ports.ts  # IWorkoutPlanRepository
        workout-session.ports.ts   # Session / session-exercise / session-set repositories
        training-service.ports.ts  # ITrainingService + result types (standing exception, rule 3)
      services/
        training.service.ts    # Workouts, sets, plans; set edit by exercise + set number (BR-TRAINING-051)
      sets.ts                  # workingSets() — the one working-set rule (warm-ups excluded, legacy NULL counts as working)
      types.ts                 # Training DTOs (SessionSet.setData inferred from set-data.types.ts Zod)
      set-data.types.ts        # Zod schemas for set_data — single source of truth for the SetData union

  infra/                        # Integrations + drivers
    agent/                      # The coach runtime on the Claude Agent SDK (claude-runtime-r1)
      agent-sdk.runtime.ts      # CoachRuntime adapter: one SDK query() per turn (resume by session id), the structured close-job calls; fails loudly on a missing token, a non-connected MCP server or an SDK error result
      coach-turn.service.ts     # ConversationRunPort impl: mode → agent session → <context> → MCP server → turn; persists transcript rows, llm_calls rows, the run row
      agent-session.service.ts  # Resolves the turn's agent session (resume / rollover), closes sessions for /compact and /clear_context
      coach-mcp-server.ts       # The in-process MCP server of one turn: each mode's toolset is composed here and only here (INV-CONV-008)
      tools/                    # MCP tool builders (set, fact, plan, profile, search, start-workout, place, today, finish-workout) + tool-support (reply shape, # Today snapshot)
      ops/                      # Business logic behind the tools, one op per action (log-set, save-plan, start-workout, manage-fact, …)
      context/load-context.ts   # What each mode's <context> is rendered from
      context/opening-context.ts # The opening <context> of a new agent session (one builder for the coach turn and `npm run print-context`, scripts/print-agent-context.ts)
      audit-importer.ts         # One llm_calls row per model API call of a turn; the system prompt stored once in prompt_blobs
      jobs/                     # Session close jobs (BR-CONV-022): episode note + facts extraction (BR-CONV-023), audited structured calls on COACH_AGENT_JOB_MODEL (INV-LLM-008)
    ai/
      prompts/agent/            # System prompts per mode (onboarding, coach, workout), shared directives, the <context> renderer, job prompts
      prompts/blocks/           # Pure context blocks rendered into <context> (profile, facts, episode notes, # Today, recent workouts, time gap, NOW)
      prompts/compose.ts, types.ts  # PromptModule / renderBlock plumbing
      messages/                 # Server-sent user texts (en/ru by profile language): empty_reply, context_cleared
      embedding.service.ts      # Local all-MiniLM-L6-v2 via @huggingface/transformers (ONNX)
      embedding-text.util.ts    # buildEmbeddingText() — composite text for exercise embeddings
      gemini-transcriber.ts     # SpeechTranscriberPort over Google AI Studio generateContent (STT_*)
    conversation/
      drizzle-transcript.service.ts        # TranscriptPort impl — one conversation_turns row per message (run_id + seq)
      drizzle-conversation-run.service.ts  # IConversationRunService impl — writes conversation_runs
      seq.ts                    # The one `conversation_turns.seq` policy (MAX(seq) per run_id + 1)
      keyed-mutex.ts            # createKeyedMutex({ waitMs }) — per-key in-process mutex; a waiter that can't start within waitMs rejects with ThreadBusyError (D-12)
      with-run-mutex.ts         # withRunMutex(port, opts) — serialises run/clearContext/compact per userId (D-A)
    db/
      schema.ts                 # Drizzle schema
      drizzle.ts                # Pool + drizzle init + health
      prompt-blobs.ts           # storePromptBlob — a system prompt stored once per distinct text (INV-LLM-008)
      repositories/             # Thin data access (users, facts, exercises, plans, workouts, sets, agent sessions)
      scripts/                  # db:prune-llm-calls, db:sync (sync-user-data.core.ts holds the copy logic)
    observability/
      transcript-reader.ts      # Reads a run/session/user window from conversation_runs + turns + llm_calls (+ prompt_blobs)
      transcript-formatter.ts   # Pure renderer: interleaves turns and API calls by (created_at, seq) for a human reader
      db-target.ts              # Names the database a script opened, and turns a schema-behind error into a sentence
      cache-report.ts           # Zero-LLM report of a user window: cache hit rate (read ÷ (input + read + write)) and cost from conversation_runs.cost_usd — `npm run cache-report`
    di/
      container.ts              # DI container with factory support + lazy initialization

  config/
    index.ts                    # Env loading + Zod validation

  shared/
    errors.ts                   # AppError and error helpers
    types.ts                    # Shared DTOs/utility types
```

Notes:
- Keep only one shared package. Prefer `packages/shared` if needed. Do not duplicate under `apps/shared`.
- Route handlers are thin controllers in `app/routes/`; domain services must not import Fastify.
- Repositories must remain thin (CRUD, simple joins). Business rules live in domain services.
- Fastify plugins encapsulate functionality and can be composed for different contexts.

## Clients
- Bots and any other clients are external applications that consume this API via HTTP only.
- No shared code or types between server and clients. Treat clients as out-of-repo.
- Protected endpoints require `X-Api-Key` per `docs/API_SPEC.md:1`.
- README is an overview; this document is authoritative for architecture decisions.

## Layering Rules
1) **app → domain; infra depends on domain.** Domain ports (repository/adapter interfaces) are declared in `domain/*/ports/` with modular organization. Port implementations live in `infra/*`. The domain does **not** import from `infra/*`.
2) Controllers call domain services via DI; do not use `new` inside controllers.
3) Repositories are injected into domain services via DI by ports (interfaces), not by concrete implementations.
4) Imports from `app/*` into `domain/*` and `infra/*` are forbidden. App must not import infra implementations (db/ai/repositories). Importing the DI container (`@infra/di/container`) for resolution is allowed; prefer resolving in composition/bootstrapping, but thin routes may resolve via container when necessary. Controllers interact exclusively through ports.
5) Transport DTOs live in `app/*` (schemas), domain types in `domain/*`, and DB models in `infra/db/schema`.

### Interface Organization Principles

This section is the single source of this rule. ADR-0002 records why the monolithic
`ports.ts` was split; its Decision section is historical and is not the current spec.

1. **Location.** Every domain port lives in `domain/<domain>/ports/`. No port file
   exists outside that directory — including sub-packages such as `agent/`.
   **Exception, and its limit:** a contract that cannot yet satisfy the domain's
   dependency invariants is *not* relocated into `ports/` merely to satisfy this rule —
   the move would plant the violation in the surface reserved for clean contracts. It
   stays where it is, and the exception names the ADR or task that retires it. An
   exception without a named closing task is not allowed.
2. **Naming by contract, not by layer.** A file name answers "a contract for what":
   `embedding.ports.ts`, `conversation-run.ports.ts`, `workout-plan.ports.ts`.
   Layer names (`repository.ports.ts`, `service.ports.ts`) are allowed only while a
   domain has exactly one such contract; once there are several, split by meaning.
3. **Size is a signal, not a limit.** A port file holds one contract. Exceeding the
   guide figures — an interface over ~7 methods, or a file over ~80 lines — does **not**
   block on its own; it obliges a review, whose outcome is recorded next to the port:
   - *Is all of it used?* A method with no call sites is dead code — delete it, do not
     carry it along.
   - *Is it all in the right place?* If the methods fall into groups called by different
     consumers, several APIs share one contract — separate them.
   - *One reason to change?* Groups with different reasons to change are different
     contracts.

   The review ends in exactly one of three outcomes: remove what is unused, split the
   contract, or record a justified exception naming the task or ADR that closes it.
   Silently exceeding the guide is not allowed; neither is splitting a file mechanically
   to satisfy a counter.
4. **One entry point.** Every `ports/` directory has an `index.ts` re-exporting its
   files, and imports always address the directory (`@domain/training/ports`).
   Importing a file past `index.ts` is forbidden and is enforced by ESLint.
5. **No flat `ports.ts`.** A single contract still gets a directory with an `index.ts`.

Standing exceptions (each names the task that closes it):

- `training/ports/training-service.ports.ts` — `ITrainingService`, 13 methods as of 2026-12-06 (four legacy
  LLM methods deleted in refactor P1; `skipSession` and `getTrainingHistory` deleted with their routes in
  claude-runtime-r1; `addExerciseToSession` deleted and `logSet`, `autoCloseTimedOutSessions` dropped from the
  port in claude-runtime-r1). Rule 3 review: the methods split by consumer (agent tools/ops vs. Mini App routes). Decomposition by role is tracked in `docs/BACKLOG.md` (rule 3).

### Enforced by ESLint (import boundaries)
- Domain (`src/domain/**`): cannot import `@app/*`, `**/app/**`, `@infra/*`, `**/infra/**`.
- App (`src/app/**`): cannot import infra implementations: `@infra/db/**`, `@infra/ai/**` (DI container access allowed).
- Infra (`src/infra/**`): cannot import `@app/*`, `**/app/**`.
- Domain (`src/domain/**`, tests excluded): cannot import `@anthropic-ai/claude-agent-sdk` (INV-CONV-007); the agent runtime lives in `infra/agent`.
- See `apps/server/eslint.config.js:1` for rules. Violations fail lint.

## Dependency Injection
- DI tokens and port interfaces live in `domain/*/ports/` with modular organization (or a neutral `shared/core` if a port is shared across domains).
- **DI tokens are declared as `unique symbol` next to their corresponding port interfaces** in the same file (e.g., `USER_SERVICE_TOKEN` alongside `IUserService`).
- Port implementations are located in `infra/*` and registered in the composition root.
- App / controllers and routes depend only on ports and tokens, NOT on implementations.
- Request‑scoped dependencies are used only when transactions are needed; singletons by default.
- **Composition Root = `src/main/**`**: dependency assembly (implementation registration, container, config, and server startup) is performed in `src/main/**`. App layer does not import or resolve implementations from the container.
- **Import Strategy**: import domain contracts through the ports directory
  (`@domain/<domain>/ports`), never a file inside it — § Interface Organization
  Principles rule 4, enforced by ESLint.

### DI Container Implementation
- Container (`src/infra/di/container.ts`) supports both direct instance registration and factory-based lazy initialization.
- **Factory pattern**: `container.registerFactory(token, (container) => new Service(...))` allows lazy instantiation and access to other dependencies via the container parameter.
- **Lazy initialization**: Services registered with factories are instantiated only on first `container.get(token)` call, preventing circular dependencies and improving startup time.
- **Service registration order** (`src/main/register-infra-services.ts`): the app clock `now` is defined once at the
  top and passed to TrainingService and to every agent component [INV-TRAINING-007][INV-CONV-010].
  1. User repository, user facts, user service
  2. Training repositories, embedding service, TrainingService
  3. Speech transcriber (registered even without a key — it reports disabled)
  4. Conversation run service (`CONVERSATION_RUN_SERVICE_TOKEN`, the `conversation_runs` writer) and the transcript
     (`TRANSCRIPT_PORT_TOKEN`, `DrizzleTranscriptService`)
  5. The agent runtime: `AgentSdkRuntime` (SDK `query` + `getSessionInfo`, `CLAUDE_CONFIG_DIR` set from
     `COACH_AGENT_CONFIG_DIR` first), agent session repository, session close jobs, `AgentSessionService`,
     `CoachTurnService` — registered as `CONVERSATION_RUN_PORT_TOKEN` behind `withRunMutex`
- **Fastify decoration**: Services are decorated on Fastify app instance (`app.services.*`) for easy access in routes without manual DI resolution.

## Configuration
- Config layer lives under `apps/server/src/config/**` with alias `@config/*`.
- Load `.env` based on `NODE_ENV` (e.g., `.env`, `.env.test`, `.env.production`).
- `loadConfig()` validates env via Zod and exposes a typed `Env`.
- Allowed imports: app, domain, infra may import from `@config/*`.
- Config itself must not import from other layers (one‑way dependency: app/domain/infra → config).

## Composition Root (Main)
- Composition root lives under `apps/server/src/main/**`.
- Responsibilities:
  - Create DI container instance.
  - Register infra implementations with domain ports via `registerInfraServices(container, opts?)`.
  - Start Fastify server (`buildServer(container)`) and wire plugins/routes.
- Side‑effects (like DB schema ensure/migrations) are not executed by default on app start.
  - `registerInfraServices(container, { ensureDb: true })` may be used explicitly in integration setups.
- App layer does not import infra or the DI container implementation directly; dependencies are resolved in `main` and passed into app (as constructor/arguments) without crossing boundaries.

## HTTP Plugins & Security
- Docs & Static: exposed via `docs.plugin.ts` (Swagger/OpenAPI at `/docs`, static assets under `/public/*`).
- Security: API key guard (`apiKeyPreHandler`) is applied only to `/api/*` routes via `security.plugin.ts`.
- Public routes (e.g., `/health`, `/docs/*`, `/public/*`) are not checked by API key guard.
- Validate required env vars with Zod in `infra/config/index.ts`.
- Export a typed `config` object. Do not read `process.env` outside config.

## Logging
- Use Fastify's built-in Pino logger with structured logging.
- Logger is configured in `server.ts` with pino-pretty for development.
- Attach a request-id to each request automatically via Fastify.
- Do not use `console.log` in production code.

## Error Handling
- Use `AppError(status, message)` for expected errors.
- Fastify error handler maps:
  - `AppError` → `{ error: { code: string?, message: string } }` with `statusCode`
  - Other errors → 500 with generic message (log details)
- Never leak stack traces to clients.

## Validation & OpenAPI
- Define Zod schemas per route for params/query/body/reply.
- Use `fastify-type-provider-zod` to bind schemas to routes for typed handlers.
- Generate OpenAPI via `@fastify/swagger` and serve via `@fastify/swagger-ui`.
- Keep schemas adjacent to controllers or in a `schemas/` sibling directory.

## Database & Migrations
- Initialize `pg` Pool + Drizzle in `infra/db/drizzle.ts`.
- Export `db`; importing the module opens no connection — the pool connects on its first query (2026-12-09).
- Migrations via `drizzle-kit`. SQL lives under `apps/server/src/db/migrations` (or drizzle default). Do not edit generated SQL manually.

## API Conventions
- Base path: `/api` (no versioning for now). If added later: `/api/v1`.
- JSON only. Use consistent response envelopes:
  - Success: `{ data: <payload> }`
  - Error: `{ error: { message, code? } }` (general routes); the chat routes are the
    documented exception — see below.
- Names: plural resources (e.g., `/users/:id`). Custom actions are subresources (e.g., `/messages`).
- **`POST /api/bot/chat` error codes** (ADR-0014, kept from ADR-0013 §6; INV-LLM-006): the catch block maps
  a typed `ConversationError` (`domain/conversation/errors.ts`) through `HTTP_STATUS_BY_CODE`
  and replies `{ error: { code } }` — **no `message` field, no exception text, no stack**.

  | HTTP | `code` | Meaning |
  |---|---|---|
  | 503 | `LLM_UNAVAILABLE` | The model API (or the network path to it) failed or timed out; run row `outcome: 'llm_unavailable'` |
  | 429 | `LIMIT_REACHED` | The subscription's usage limit stopped the turn; run row `outcome: 'limit_reached'` with the rate-limit state |
  | 409 | `THREAD_BUSY` | The per-user run mutex rejected the request after `LLM_RUN_MUTEX_WAIT_MS`; the runtime was never entered, so **no run row is written** (D-D) |
  | 404 | `USER_NOT_FOUND` | No user is registered under the `telegramId`; the runtime was never entered, so no run row is written. The bot answers this by dropping its cache entry for the sender (the registration record with the sender's profile language), so the next message re-upserts the user through `/api/bot/user`; the failed message is not retried (AC-RRP-5, 2026-09-21) |
  | 500 | `CORE_ERROR` | Anything else (a bug, an unexpected exception); run row `outcome: 'core_error'` |

  `req.log.error({ err })` still carries the original message for logs — only the response
  body is restricted.
- **`POST /api/bot/voice/transcribe` error codes** (FEAT-0011, INV-SPEECH-003): same `{ error: { code } }` shape —
  422 `NO_SPEECH` (no clearly spoken words), 503 `STT_UNAVAILABLE` (disabled, provider error or timeout),
  500 `CORE_ERROR` (anything else).

## Testing Strategy
- Unit: domain services with repository stubs.
- Integration: Fastify app via `fastify.inject()` or supertest; seed DB for scenarios.
- E2E (optional): run server against a test DB (`.env`).

## Migration Status ✅ COMPLETED
The Express → Fastify migration has been successfully completed:

✅ **Phase 1**: Fastify server setup with plugins, error handling, CORS, sensible, swagger
✅ **Phase 2**: Zod schemas for all routes with OpenAPI documentation
✅ **Phase 3**: Pino logging integration with Fastify
✅ **Phase 4**: Clean DI pattern with `app.decorate('services', {...})`
✅ **Phase 5**: Plugin architecture with proper encapsulation
✅ **Phase 6**: Security plugin with API key authentication
✅ **Phase 7**: All Express dependencies removed

The application now runs entirely on Fastify with clean architecture, proper layering, and comprehensive test coverage.

## AI Collaboration Guardrails (read carefully)
These rules are for any AI assistant working in this repo:

1) Do not restructure folders or rename modules beyond the Migration Plan.
2) Do not introduce new frameworks or patterns not listed here.
3) Respect layering rules and DI tokens. No manual `new` of services in controllers.
4) Use existing error type `AppError`. Do not create parallel error classes.
5) Use Pino for logging; do not use `console.*` outside tests.
6) Validate all route inputs/outputs with Zod and keep schemas in the app layer.
7) Keep DB logic in repositories; do not call Drizzle directly from controllers or domain services.
8) Update this document if an architectural change is truly required; include rationale and impact.
9) For non-trivial changes, add an ADR entry under `docs/adr/` (see below).
10) Preserve `tsconfig.json` path aliases and update imports accordingly if files move.

## Conversation runtime (ADR-0014) [FEAT-0009]
- **One turn = one Claude Agent SDK `query()`** (`infra/agent/coach-turn.service.ts`), behind `ConversationRunPort`
  and `withRunMutex`. The turn's **mode** (`onboarding`, `coach`, `workout`) is derived from the user's state on every
  turn (`deriveMode`); it picks the system prompt (`infra/ai/prompts/agent/`), the `<context>` and the toolset.
- **Memory between turns is the SDK session**, resumed by the id stored in `agent_sessions`. At most one session is
  open per user; it closes by rule (`decideSession`): a mode change, another workout, a gap over 3 h in coach or
  onboarding mode, `/compact`, `/clear_context`, or a lost session file (the one designed recovery, logged at `warn`).
- **Session close jobs** (BR-CONV-022): a closed session (except `cleared`) gets an episode note (four lists) and a
  facts job, awaited in the request that closed the session; each fact operation must quote the user's words, and an
  operation whose quote is not a verbatim span of one user message of that session is dropped (BR-CONV-023). The last three episode notes ride in the coach `<context>`. Facts the user asks to keep
  are written in conversation through `manage_fact`.
- **Tools** are in-process MCP tools (`coach-mcp-server.ts`), fixed per mode (INV-CONV-008); the user id and, in
  workout mode, the active workout are closed over; in coach mode the set tools take a `workoutId` resolved among the
  user's own workouts. Tool replies state facts only; every workout write answers with the `# Today` snapshot.
  A `physical_constraint` fact with a `muscleGroup` is checked when a plan is saved or a workout started
  (`infra/agent/ops/fact-constraint-guard.ts` over `domain/user/services/fact-conflicts.ts`): a `permanent` one hit by
  a primary muscle rejects the call, any other conflict is stated in the tool reply.
- **Fact expiry** (BR-CONV-026) runs when a coach or workout turn builds its context (`loadDueForReview` in
  `infra/agent/context/load-context.ts`; the rule is `expiryAction` in `domain/user/services/fact-lifecycle.ts`, the
  repository only reads candidates). Archived as expired: a `forget` short fact past its TTL, an `ask_once` fact
  expired more than 7 days ago, and a long-term fact raised for review and not confirmed within 7 days after it was
  raised. Listed in the `Due for review` line: an `ask_once` fact expired within 7 days and a long-term fact past its
  review date not asked since; once the turn completes, `markReviewAsked` archives the `ask_once` fact and records
  `review_asked_at` on the long-term fact. Onboarding turns skip expiry; permanent facts never expire. A confirmation
  of a long-term fact re-schedules its review as BR-CONV-026 states, from the interval stored in
  `user_facts.review_interval_days` (`reviewScheduleOnConfirm`, 2026-12-09).
- **Transcript** (`conversation_turns`, append-only): the human row is written before the runtime runs (a failed turn
  still keeps what the user wrote), then one row per streamed message in stream order (`kind` human / ai / tool_call /
  tool_result; `system_note` from `/clear_context`, the one row with no `run_id`). Every row carries the turn's `mode`
  and the run clock; rows of a run are numbered by `seq` (`infra/conversation/seq.ts`).
- **Audit** (INV-LLM-008, INV-LLM-009): one `conversation_runs` row per turn (mode, agent session, tokens, the SDK's `cost_usd` and `num_turns`,
  rate-limit state, tool calls, outcome, error class/message); one `llm_calls` row per model API call
  (`audit-importer.ts`: what the server added to the session — the user message for the first call, the tool results
  for later ones — and the response with its usage; a failed call is one more row with the error; an attempt that
  never completes (the CLI abandons and retries it, or it is open when the turn ends or fails) is a row of its own with its input and cache tokens, `output_tokens` null, its message id and the
  tool uses it delivered, and never fails the turn); the system prompt is stored once in `prompt_blobs`. A tool use of
  an abandoned attempt whose tool result arrived was executed: it gets its `tool_call` transcript row before its
  `tool_result` row. The close jobs' calls are rows too, with `llm_calls.job` set and a run id of their own.
- **Database storage**: `agent_sessions`, `conversation_turns`, `conversation_runs`, `llm_calls`, `prompt_blobs`,
  `user_facts`. The LangGraph checkpoint tables, `conversation_summaries` and `load_recommendations` were dropped by
  migration `0028_runtime_cleanup`.

## LLM Integration
- **Claude Agent SDK** (`@anthropic-ai/claude-agent-sdk`, exact version pinned) with the agent binary bundled as its
  platform optional dependency. Auth is the personal subscription token `CLAUDE_CODE_OAUTH_TOKEN` (`claude
  setup-token`) with a dedicated, never logged-in `COACH_AGENT_CONFIG_DIR` (ADR-0014); both are required at boot.
- Models: `COACH_AGENT_MODEL` (default `sonnet`) for turns, `COACH_AGENT_JOB_MODEL` (default `haiku`) for the close
  jobs; `COACH_AGENT_EFFORT` (default `low`), `COACH_AGENT_MAX_TURNS` (default `8`).
- No fallbacks: a missing token, an MCP server that is not `connected`, or an SDK error result fails the turn with a
  logged, typed error.
- Speech-to-text is separate: Google AI Studio behind `SpeechTranscriberPort` (`STT_*`).

## ADRs (Architecture Decision Records)
- Create `docs/adr/` and add numbered ADRs for major decisions.
- Example: `docs/adr/0001-fastify-as-web-framework.md` with context, decision, consequences.

### Current ADRs
- **ADR-0001**: AI system integration via LangChain (partly superseded by ADR-0014)
- **ADR-0002**: Interface organization by functional areas (modular ports)
- **ADR-0003**: Config layer with Zod validation
- **ADR-0004**: User profile and context storage model
- **ADR-0005**: Conversation context with sliding window and phase transitions (partly superseded by ADR-0014)
- **ADR-0006**: Session plan storage
- **ADR-0007**: LangGraph migration (superseded by ADR-0014)
- **ADR-0008**: Centralized logging with Grafana/Loki
- **ADR-0009**: User long-term memory (PROPOSED; amended; extraction path superseded by ADR-0014)
- **ADR-0010**: Conversation thread summarization (superseded by ADR-0014)
- **ADR-0011**: Training tool execution hardening (PROPOSED; partly superseded by ADR-0014)
- **ADR-0012**: Exercise catalog vector search
- **ADR-0013**: LLM core target architecture (superseded by ADR-0014, except the parts ADR-0014 keeps in force)
- **ADR-0014**: Claude Agent SDK runtime (ACCEPTED 2026-12-06) — the runtime this codebase runs on; restates the
  INV-LLM/BR-LLM rules still in force

## Docs-first Workflow (mandatory)
All changes go through docs before code:

1) Update `docs/API_SPEC.md` (routes, request/response schemas) and, if needed, `ARCHITECTURE.md` or an ADR.
2) Share a short summary in commit message referencing the doc change.
3) Only after docs are merged/approved, implement code to match the spec.
4) If implementation reveals a mismatch, update docs first, then code.

Change control:
- No new routes, models, or modules without a corresponding API_SPEC or ADR update.
- Keep docs minimal but precise (Zod-like schema snippets or OpenAPI examples).

## How to Add a Feature (checklist)
1) Define the route(s) and Zod schemas (request/response).
2) Write a controller using DI-resolved domain services.
3) Implement missing domain logic in `domain/*/services/*`.
4) Add/extend repository methods if needed.
5) Add tests (unit/integration) and update Swagger examples.
6) Ensure logs and errors follow conventions.

## Naming & Style
- Use explicit, descriptive names (no 1–2 letter vars).
- Keep functions small; handle edge cases early; avoid deep nesting.
- Prefer multi-line, readable code over clever one-liners.

## Current Architecture State
- Fastify with a plugin architecture.
- DI through `app.decorate('services', {...})` in the composition root.
- All environment configuration is centralized in `@config/index`.
- Layering with import boundaries enforced by ESLint.
- OpenAPI documentation generated, served by Swagger UI.
- API key authentication for `/api/bot/*`, Telegram `initData` authentication for `/api/app/*`.
- Coach turns run on the Claude Agent SDK runtime (ADR-0014).

---
This document defines architectural contract for the backend. Changes to this contract must be explicit, reviewed, and documented via ADR.
