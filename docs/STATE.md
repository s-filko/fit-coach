# Project State

Single orientation point for any working session: what is in progress, what is next,
what is in scope. Read this file first; update it on every status change (event-driven,
not end-of-session). Conventions are defined in `docs/SUPERPOWERS_INTEGRATION.md` § Status layer.

The block between the AUTO markers below is generated from
`docs/superpowers/plans/` + git facts by `node scripts/state.mjs --write` — never hand-edit it.
Everything below the block is hand-written: only facts no generator can derive.

<!-- AUTO:status BEGIN — regen: node scripts/state.mjs --write -->
_Generated 2026-12-06 from docs/superpowers/plans/ + git. Never hand-edit; regen with `node scripts/state.mjs --write`._

**In progress**
- `claude-runtime-r1-workout.md` — Claude Runtime — the whole coach runs on the Claude Agent SDK; LangGraph is deleted (direct on integration branch)
- `coach-simplification.md` — Coach Simplification — Master Plan (delete-first refactor of the coaching core) (direct on integration branch)

**Planned**
— none —

**Done**
- `2026-09-14-lint-glob-fix.md` — Lint Glob Fix Implementation Plan
- `cache-accounting.md` — Cache Accounting — Cached/Reasoning Tokens per Call and Cache-Miss Attribution Implementation Plan
- `chat-continuity.md` — Chat Continuity — Compaction Keeps the Recent Conversation, the Reply Answers the Latest Message Implementation Plan
- `coach-baseline.md` — Coach Baseline (Roadmap U1) Implementation Plan
- `coach-quality-proof.md` — Coach Quality Proof — the coach is friendly, honest, logs right and proposes weights that follow the history
- `coach-simplification-i1.md` — Coach Simplification I1 — New Training Turn Implementation Plan
- `course-check-and-constraints.md` — Course Check and Constraint Handling Implementation Plan
- `fact-lifecycle.md` — Fact Lifecycle — Storage, Conversational Tools, Summariser Operations Implementation Plan
- `fact-provenance.md` — Fact Provenance — the Summariser Stores Only What the User Said (BUG-040) Implementation Plan
- `fact-verification.md` — Fact Verification — a Model Checks Each Compaction Fact Against the User's Words (BUG-040 follow-up) Implementation Plan
- `llm-io-audit-trail-closeout.md` — LLM I/O Audit Trail — Close-out Remediation Implementation Plan
- `llm-io-audit-trail.md` — LLM I/O Audit Trail — Nothing the User Wrote, the Model Answered, or the API Received Is Lost Implementation Plan
- `load-facts.md` — Load Facts — Per-Exercise Load Metrics as a Facts-Only `LOAD PLAN` Block and `get_load_plan` (Roadmap U9a) Implementation Plan
- `load-plan-fixes.md` — Load Plan Fixes — zero-kg ladder, isometric holds, no-record with a reference (U9b follow-up) Implementation Plan
- `load-plan.md` — Load Plan — Decision Order, Progression Schemes, Recommendation Log, Breaks (Roadmap U9b) Implementation Plan
- `mandatory-plan-review.md` — Mandatory Plan Review Implementation Plan
- `migration-discipline.md` — Migration Discipline (HB-01) Implementation Plan
- `now-line-last.md` — NOW Line Last — Move the Current-Time Line out of Block 1 for Prompt Caching Implementation Plan
- `plan-and-tool-fixes.md` — Plan and Tool Fixes — one active plan, empty search, weight input (no carry-over)
- `ports-layout-consistency.md` — Ports Layout Consistency Implementation Plan
- `prompt-caching.md` — Prompt Caching (BUG-051) — Stable Prefix, Two Breakpoints, No Mid-Workout Rewrites Implementation Plan
- `refactor-p0-dead-code.md` — Refactor P0 — Dead Code Removal Implementation Plan
- `refactor-p0-eval-baseline.md` — Refactor P0 — Remaining Datasets and v0 Baseline Implementation Plan
- `refactor-p0-eval-harness-seeding.md` — Refactor P0 — Harness Episode Seeding and v0 Re-freeze Implementation Plan
- `refactor-p0-eval-harness.md` — Refactor P0 — Eval Harness (L0) Implementation Plan
- `refactor-p0-eval-l1-chat-training.md` — Refactor P0 — L1 Runner and Chat/Training Datasets Implementation Plan
- `refactor-p0-run-log.md` — Refactor P0 — Run Log Implementation Plan
- `refactor-p0-transcript-export.md` — Refactor P0 — Transcript Export Implementation Plan
- `refactor-p1-legacy-llm-retirement.md` — Refactor P1 — Legacy LLM Path Retirement Implementation Plan
- `refactor-p2-context-assembler.md` — Refactor P2 — Context Assembler Implementation Plan
- `refactor-p2-prompt-modules.md` — Refactor P2 — Prompt Modules Implementation Plan
- `refactor-p3-phase-spec.md` — Refactor P3 — PhaseSpec Factory and Shared Agent Node Implementation Plan
- `refactor-p3-run-context-commit.md` — Refactor P3 — Run Context, Commit Node and Conversation Run Port Implementation Plan
- `refactor-p3-tool-executor.md` — Refactor P3 — Shared Tool Executor Implementation Plan
- `refactor-p4-context-budget.md` — Refactor P4 — Context Budget and Domain Blocks Implementation Plan
- `refactor-p4-episode-memory.md` — Refactor P4 — Episode Memory Implementation Plan
- `refactor-p5-concurrency-delivery.md` — Refactor P5 — Concurrency and Delivery Hardening Implementation Plan
- `refactor-p6-facts-and-progress-blocks.md` — Refactor P6 — User Facts (Group 1) Implementation Plan
- `reply-latency-and-typing.md` — Reply Latency and Live Typing (BUG-019) Implementation Plan
- `retro-timestamps.md` — Retro Timestamps (BUG-043) — Investigation, Red Tests, Fix Implementation Plan
- `review-regression-proof.md` — Review Findings — Reproduction Before Remediation Implementation Plan
- `review-self-improvement.md` — Review Self-Improvement Implementation Plan
- `session-2026-09-21-repro.md` — Live-Session Findings (BUG-022…BUG-030) — Reproduction Before Remediation Implementation Plan
- `session-investigation-0925.md` — Live Session 2026-09-25 — Investigation and Red Tests Before Remediation Implementation Plan
- `set-kind.md` — Set Kind — Warm-up vs Working Sets, Dumbbell Load Basis, Session Place, Skipped Plan Items (Roadmap U4) Implementation Plan
- `smoke-test.md` — Smoke Test Implementation Plan
- `stale-session-autoclose.md` — Stale Session Auto-Close — a forgotten workout closes on return; the model edits a finished workout in place (BUG-053)
- `structured-output-fenced-json.md` — Structured Output — Fenced-JSON Recovery and the User-Facts Scenario Test Implementation Plan
- `structured-output-json-object-mode.md` — Structured Output — Provider Mode `json_object` for the Z.AI Route Implementation Plan
- `training-exercise-history.md` — Training Exercise History (BUG-030, Roadmap R1.3a) Implementation Plan
- `training-history-lookup.md` — Training History Lookup and Plan Name Check Implementation Plan
- `training-journey-scenarios.md` — Training Journey Scenarios — Deterministic over the Real Test DB + Live L3 Implementation Plan
- `transition-handoff.md` — Transition Hand-off (Roadmap U5) Implementation Plan
- `voice-transcription.md` — Voice Transcription — Telegram Voice Messages Answered as Text Implementation Plan

**Close-out debt (merged but plan not done)**
— none —
<!-- AUTO:status END -->

## Scope now

- **Claude Agent SDK runtime** — plan `claude-runtime-r1-workout` (branch `plan/claude-cli-rewrite`):
  the LangGraph/LangChain runtime is replaced by the Claude Agent SDK on the personal-subscription
  token (ADR-0014, Proposed). No backward compatibility; the graph, gateway, course check, compaction
  node and the old evals are deleted. Functionality map: `docs/superpowers/specs/2026-12-06-functionality-inventory.md`.
  Primary verification is the live harness (`apps/server/evals/live`, `npm run evals`) against
  `fitcoach_live_test` with the real model.
- **Global backlog** — `BACKLOG.md` (re-triaged against the SDK runtime on 2026-12-06).
- **Bugs** — `BUGS.md` (`BUG-###` entries with their own Status fields; graph-only bugs closed 2026-12-06).

## Next (dispatch order)

1. Finish `claude-runtime-r1-workout`: green live run, close-out review, `Status: done`, merge into
   `dev`, deploy to dev (owner order 2026-12-06: dev only, `main`/prod untouched).
2. Owner tests behaviour on dev (`@MyFitAiCoachDevBot`).
3. Owner decisions listed below; then the open bugs in `BUGS.md` that the SDK runtime did not remove.

## Blocked / waiting on owner

- **Durable specs describing the deleted runtime** (owner-only edits): ADR-0001, 0004, 0006, 0007,
  0008, 0009, 0010, 0011, 0012, 0013; `LLM_CORE_REFACTOR_PLAN.md`; FEAT-0003, 0004, 0005, 0006, 0008,
  0009, 0010; `domain/training.spec.md` (BR-TRAINING-003, 036–047, phase wording); `API_SPEC.md`
  (§ 3.3 says the close jobs run in the background — they are awaited; shared types lack
  `WorkoutSession.place`, `SessionSet.setKind`, `setData.perHand`). ADR-0014 is to supersede
  0007/0010/0013 and partly 0001/0011 once accepted.
- **`coach-simplification` plan** (Status: in progress): its I2–I4 are largely carried out by
  `claude-runtime-r1-workout`; closing it is the owner's call.

## Notes

- Statuses live only in plan headers and this file; durable specs never carry progress markers.
- Task identity = plan slug; hard dependencies via `- After: <slug>`; dispatch rules:
  `SUPERPOWERS_INTEGRATION.md` § Task lifecycle & sequencing.
- **Test DBs:** `fitcoach_test` (unit/integration) and `fitcoach_live_test` (live harness, recreated
  per run) in the local container `fitcoach-db`. Never run suites from two worktrees against one DB at once.
- Handoffs before 2026-12-06 described the deleted LangGraph runtime and were removed; they are in git history.
