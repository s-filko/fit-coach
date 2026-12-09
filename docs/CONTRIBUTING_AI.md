# AI Contribution Guide

This guide defines how AI assistants contribute to this repo. It complements and defers to:
- ARCHITECTURE (single architectural source of truth): `ARCHITECTURE.md:1`
- API contracts (schemas, security, responses): `docs/API_SPEC.md:1`
- Test rules and structure: `apps/server/TESTING.md:1`

If any instruction here conflicts with the above docs, update this file to match them.

## Principles & Boundaries
- Keep layering strict: app → domain → infra. No domain → infra imports.
- Use DI tokens and ports; do not `new` services in controllers.
- Validate all routes with Zod (request and response) and expose via Swagger.
- Use Pino logging; no `console.*` in production code.
- Errors: unified envelope `{ error: { message, code? } }`. No stack traces to clients.
- DB access only via repositories in infra; domain and app never import Drizzle directly.
- Docs‑first: update `docs/API_SPEC.md` and, if needed, `ARCHITECTURE.md`/ADR before writing code.
- Do not restructure folders beyond the migration plan in `ARCHITECTURE.md`.
- YAGNI: build what the current task needs. No abstraction with a single call site, no
  pass-through layer, no boolean flag standing in for two functions — speculative structure
  is removed, not kept "for later".
- DRY: no copy-paste, and no reinvention of what the repo already has. Search for an existing
  helper before adding one.
- **Interface Organization**: ports live in `domain/*/ports/`, are named by contract (not by layer), and are imported only through the directory's `index.ts`. Size is a signal that a file may hold more than one contract and obliges review, not a hard limit. See `ARCHITECTURE.md` § Interface Organization Principles — the single source of this rule.

## Docs‑First Workflow (Checklist)
1) Update `docs/API_SPEC.md` (routes, Zod‑like schemas, responses, security). If architecture changes, add/edit ADR under `docs/adr/*` and/or `ARCHITECTURE.md`.
2) Implement:
   - Zod schemas in app layer
   - Thin controller calling domain service via DI
   - Domain logic in `domain/*/services/*` (pure, framework‑agnostic)
   - Repository methods in `infra/db/repositories/*` (thin CRUD)
3) Tests (follow `apps/server/TESTING.md`): unit for domain logic, integration for routes/repositories.
4) Logging and unified error handling respected; Swagger updated by schemas.

## Execution Methodology (Superpowers)

Read `docs/STATE.md` first in any working session — it is the orientation point
(in progress / next / scope). Multi-step work follows the Superpowers skills: `brainstorming` → `writing-plans` →
`executing-plans` with `test-driven-development` → `verification-before-completion` →
code review. The division of roles and conflict rules are defined in
`docs/SUPERPOWERS_INTEGRATION.md` — short version:

- Process artifacts (design docs, implementation plans) live in `docs/superpowers/`;
  durable specs stay in `docs/` per this guide and always win on content.
- Every implementation-plan task cites the AC-#### (or refactor-phase criterion) it
  implements and its verification command.
- If a durable spec turns out to be wrong during execution, escalate to the owner —
  never edit it silently.
- Plan status, task lifecycle and delivery rules: `SUPERPOWERS_INTEGRATION.md` § Task
  lifecycle; run `node scripts/state.mjs --check` before finishing. Ideas/findings
  outside current scope go through the `backlog` skill (classify first, write after).
- The disabled project-scope `superpowers@claude-plugins-official` copy must remain
  disabled; the active version is user-scope from `superpowers-marketplace`.

## Documentation System (Rules)
- English only. One concept = one term (no synonyms).
- Docs‑first is mandatory. Every PR includes updated docs.
- Feature change = add/update Feature Spec under `docs/features/`.
- Business rule change = update Domain Spec under `docs/domain/`.
- API change = update `docs/API_SPEC.md` and keep Fastify schemas in sync.
- Architecture change = add ADR under `docs/adr/`.
- All rules, invariants, scenarios, and acceptance criteria must have unique IDs.
- No duplication — reference by ID.

### ID Conventions
- Invariants: `INV-<DOMAIN>-###`
- Business Rules: `BR-<DOMAIN>-###`
- Scenarios: `S-####`
- Acceptance Criteria: `AC-####`
- IDs must appear in docs, code comments (JSDoc near ports/services), and tests.

### Spec Locations
- Domain Specs: `docs/domain/<domain>.spec.md` (≤ 50 lines; must match `apps/server/src/domain/*/ports/*.ts`).
- Feature Specs: `docs/features/FEAT-####-*.md` (User Story, Scenarios, Acceptance Criteria, API Mapping, Domain Rules Reference).
- API Spec: `docs/API_SPEC.md` (each endpoint: path, method, request/response schema; include `x-feature: FEAT-####`).
- ADRs: `docs/adr/000X-*.md` (fundamental/breaking changes only).

### AI Reading Order
1) Feature Spec
2) Domain Spec
3) API_SPEC.md
4) ARCHITECTURE.md
5) ADRs

## PR Checklist (Docs)
- Feature PR includes a Feature Spec with IDs (S/AC) and BR references.
- Domain rule change updates Domain Spec (INV/BR/Ports) and references IDs in code/tests.
- API change updates API_SPEC with `x-feature` and keeps route schemas in sync.
- Architecture change adds an ADR.
- No duplication; IDs are unique and referenced consistently.

## Playbooks

### Add API Endpoint
1) Spec:
   - Edit `docs/API_SPEC.md:1` with request/response schemas and security (X‑Api‑Key where required).
   - Add `x-feature: FEAT-####` and create/update matching Feature Spec under `docs/features/`.
2) App layer:
   - Create/update route under `apps/server/src/app/routes/*.ts` with Zod body/params/query/reply schemas.
   - Register within `apps/server/src/app/server.ts:1` (via route register function).
3) Domain/Infra:
   - If new logic: add/extend service in `apps/server/src/domain/**/services/*`.
   - Add/extend repository in `apps/server/src/infra/db/repositories/*` (no business rules).
4) Tests:
   - Integration test in `apps/server/tests/integration/api/*.integration.test.ts` using `buildServer()` + `inject`.
   - Avoid duplicating API‑key middleware tests in every route; keep them centralized under middleware tests.

### Extend User Profile / Registration
1) Spec & ADR:
   - Update `docs/API_SPEC.md:1` (new/changed fields) and add ADR if this is a significant model change.
   - Update the relevant Feature Spec scenarios/AC and link BR IDs.
2) Data layer:
   - Update `apps/server/src/infra/db/schema.ts:1` and generate Drizzle migrations (see project scripts).
   - Update user repository `apps/server/src/infra/db/repositories/user.repository.ts:1`.
   - Update repository interface in `apps/server/src/domain/user/ports/repository.ports.ts` if needed.
3) Domain & App:
   - Update types and service logic: `apps/server/src/domain/user/services/user.service.ts:1`.
   - Update service interfaces in `apps/server/src/domain/user/ports/service.ports.ts` if needed.
   - Update profile-field validation: `apps/server/src/domain/user/services/registration.validation.ts:1`.
   - Adjust Zod schemas in routes that expose these fields.
4) Tests:
   - Unit tests for parsing/validation and domain logic.
   - Integration tests to verify persistence and API responses.

### Adjust Onboarding / Coach Prompts
1) Spec the interaction in `docs/API_SPEC.md:1` (if API changes), or ADR for behavioral changes.
   - Update Feature Spec (scenarios and AC) with BR references.
2) System prompts are per coach mode (`onboarding`, `coach`, `workout`) in `apps/server/src/infra/ai/prompts/agent/`
   (`onboarding.ts`, `coach.ts`, `workout.ts`; shared rules in `directives.ts`; the `<context>` message in `context.ts`).
   A prompt change driven by model behaviour goes through the `prompt-doctor` agent and is judged on the live harness
   (`apps/server/evals/live/`, `npm run evals`).
3) Profile tools: `save_profile` / `complete_registration` (`apps/server/src/infra/agent/tools/profile-tools.ts`,
   logic in `infra/agent/ops/profile.op.ts`); profile-field validation in
   `apps/server/src/domain/user/services/registration.validation.ts:1`.
4) Keep error format and logging consistent; add/adjust tests accordingly.

### Add or Change a Tool
1) Tools are in-process MCP tools of the Claude Agent SDK: the schema and description in
   `infra/agent/tools/<area>-tools.ts`, the logic in `infra/agent/ops/<name>.op.ts` returning a `ToolOutcome`
   (`domain/conversation/tool-outcome.ts`); `infra/agent/tools/tool-support.ts` turns an outcome into the tool reply.
2) The toolset is fixed per mode in `infra/agent/coach-mcp-server.ts`; user and workout ids are closed over, never in
   a tool schema. Every workout write answers with the `# Today` snapshot.
3) Tool replies state facts only (no instructions to the model); a reply text change updates the tests that pin it.
4) User-facing strings (system-error replies) live in `infra/ai/messages/` (en/ru catalog), never inline.

### Run a Conversation (turns, sessions, run rows)
- The runtime is described in `ARCHITECTURE.md` § Conversation runtime; what the model sees on a turn is in
  `docs/CONVERSATION_CONTEXT_ARCHITECTURE.md`. Decision: ADR-0014; rules: `docs/domain/conversation.spec.md`.
- One turn = one SDK `query()` in `infra/agent/coach-turn.service.ts`, behind `ConversationRunPort`; the mode is
  derived from the user's state every turn (`domain/conversation/mode.ts`). Memory between turns is the SDK session
  stored in `agent_sessions`; session rules are in `domain/conversation/agent-session-rules.ts`.
- One `conversation_runs` row per turn and one `llm_calls` row per model API call (`infra/agent/audit-importer.ts`).

### Conversation errors (ADR-0014, kept from ADR-0013 §6)
- Throw a **typed** error — `LlmUnavailableError` / `LimitReachedError` / `ThreadBusyError` / `UserNotFoundError` /
  `CoreError` (`domain/conversation/errors.ts`) — never let a raw exception or its message reach a response body.
  `chat.routes.ts` replies `{ error: { code } }` only; the original error is kept as `cause` for
  `req.log.error({ err })`, never for the client (INV-LLM-006 is absolute — no HTTP response body may carry
  `error.message` or a stack).
- The per-userId run mutex (`infra/conversation/with-run-mutex.ts`) wraps `ConversationRunPort`; a waiter rejected
  after `LLM_RUN_MUTEX_WAIT_MS` (default 20000, a tunable with a code default) throws `ThreadBusyError` before the
  runtime is entered, so no run row is written for it.

### Memory (agent sessions and episode notes)
- **Short-term memory = the SDK session** of the open agent session; it closes by rule (mode change, another workout,
  a gap over 3 h in coach or onboarding mode, `/compact`, `/clear_context`).
- **A closed session** (except `cleared`) gets an episode note and a facts job (`infra/agent/jobs/`); the last three
  notes ride in the coach `<context>`. Notes are context, not data — numbers always come from tools.

### User facts (durable memory)
- **Facts job** (`infra/agent/jobs/facts.job.ts`): at session close it returns fact operations; each must quote the
  user's words, and the code drops any operation whose quote is not a substring of a user message of that session
  (BR-CONV-023). Applied through `IUserFactsService` (`domain/user/ports/user-facts.ports.ts`):
  `confirm` increments `confirmations`, never rewrites `fact`; `update` supersedes; `retract` archives.
- **Conversational path**: `manage_fact` / `list_facts` (`infra/agent/tools/fact-tools.ts`, categories
  `CONVERSATION_FACT_CATEGORIES`) — no other fact-writing tool may be added.
- **Rendering**: the facts block (`prompts/blocks/user-facts.v2.ts`) is part of the opening `<context>`; facts due for
  review are listed in the `Due for review` line of `<context>` (BR-CONV-026).
- **Expiry**: what expires is defined once, by `expiryAction` in `domain/user/services/fact-lifecycle.ts`; the
  repository's SQL only reads candidates. A long-term fact raised for review and not confirmed within 7 days after it
  was raised is archived as expired by the next turn's expiry pass; permanent facts never expire (BR-CONV-026).
- **Review interval** (BR-CONV-026, 2026-12-09): a long-term fact stores its interval (`user_facts.review_interval_days`,
  14–182), set on creation, by an explicit `reviewInDays` and on a change to long-term (14 when none is stated). Any
  confirmation — the facts job's `confirm`, a restatement (`rememberFact` outcome `updated`), a facts-job `update`
  rewrite — without an explicit `reviewInDays` sets the review date to now + the stored interval and never lengthens
  it; an explicit `reviewInDays` sets both. `reviewScheduleOnConfirm` in `domain/user/services/fact-lifecycle.ts` is
  the one place that decides it; the repository writes what it returns. A long-term fact without a stored interval
  is an error, never a guess.
- **Constraint check**: `save_plan` and `start_workout` check `physical_constraint` facts with a `muscleGroup`
  (`infra/agent/ops/fact-constraint-guard.ts`): a `permanent` one hit by a primary muscle rejects the call with a
  `user_error` quoting the fact; any other conflict is stated in the tool reply.

### Context blocks
- A block is `prompts/blocks/<name>.ts` exporting a `ContextBlock<D>` with a pure `render`; the `<context>` message is
  assembled in `prompts/agent/context.ts` from data loaded by `infra/agent/context/load-context.ts`. Prove a block with
  a unit test in `prompts/blocks/__tests__/`. Prompt text belongs under `prompts/` only.

## Templates
- Domain Spec: `docs/templates/domain.spec.template.md`
- Feature Spec: `docs/templates/feature.spec.template.md`
- ADR: `docs/templates/adr.template.md`

## DI & Ports Quick Reference
- Container (singleton): `apps/server/src/infra/di/container.ts:1`
- DI registration (composition root): `apps/server/src/main/bootstrap.ts:1`
- How to resolve in routes:
  ```ts
  const c = Container.getInstance();
  const service = c.get<UserService>(USER_SERVICE_TOKEN);
  ```

### Tokens and Ports (examples)
- Conversation runtime:
  - Coach runtime port: `apps/server/src/domain/conversation/ports/coach-runtime.ports.ts`; agent sessions:
    `agent-session.ports.ts`; run port: `conversation-run.ports.ts`
- User domain tokens: `apps/server/src/domain/user/ports/` (modular structure)
  - Repository ports: `apps/server/src/domain/user/ports/repository.ports.ts`
  - Service ports: `apps/server/src/domain/user/ports/service.ports.ts`
  - Convenience imports: `apps/server/src/domain/user/ports/index.ts`
- Conversation:
  - Transcript port: `apps/server/src/domain/conversation/ports/transcript.ports.ts`
  - `TRANSCRIPT_PORT_TOKEN` -> `TranscriptPort`

When adding new ports, define `unique symbol` tokens and interfaces under `domain/*/ports/` with modular organization. Implement in `infra/*` and register in `bootstrap.ts` via `register`/`registerFactory`.

#### Interface Organization Rules
- **Repository interfaces**: Data access contracts in `repository.ports.ts`
- **Service interfaces**: Business logic contracts in `service.ports.ts`
- **Specialized interfaces**: Domain-specific utilities in separate files
- **File size**: Keep under 50 lines for readability
- **Import strategy**: Use `index.ts` for convenience or import directly from specific files

## API Quality Rules
- Zod for request and response. Attach schemas to routes using `fastify-type-provider-zod`.
- Security: enforce `X-Api-Key` on protected routes as per `docs/API_SPEC.md:1`.
- Errors: `{ error: { message, code? } }` only. Use `apps/server/src/app/middlewares/error.ts:1`.
- Logging: Pino via `buildServer()`; attach request‑id if added later.
- No direct Drizzle in controllers or domain services.

## Testing (must)
- Follow `apps/server/TESTING.md:1` strictly.
- Unit tests: `src/**/__tests__/*.unit.test.ts` (pure logic, mock deps).
- Integration tests: `apps/server/tests/integration/**/*.integration.test.ts` (Fastify routes, repos, real DB if applicable).
- No duplicate middleware tests across endpoints; keep them in middleware suites.

## Migration Status & Docs Sync
- Runtime: Fastify (Express references are legacy). Source of truth: `ARCHITECTURE.md:1`.
- If you encounter conflicting docs (e.g., outdated README), follow `ARCHITECTURE.md` and open a docs sync patch.

## PR & Commit Discipline
- Commit message references the doc change: `docs(API|ARCH|ADR): ...` then `feat|fix|refactor(server): ...`.
- No new routes/models without an accompanying `docs/API_SPEC.md` and, if needed, ADR.

## Do Not
- Introduce frameworks or patterns not listed in `ARCHITECTURE.md`.
- Bypass DI or import infra from domain.
- Change error/response formats ad hoc.
- Modify folder structure outside the migration plan.

---
This guide is optimized for AI contributors to deliver consistent, reversible changes with minimal architectural drift. If a change requires deviating from these rules, write an ADR first.
