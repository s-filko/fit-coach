# Backlog

Permanent parking lot: ideas, findings, wishes — anything worth keeping that is not
yet planned. This file is not tied to any initiative: initiatives come and go, the
backlog stays. Managed via the `backlog` skill (`.claude/skills/backlog/SKILL.md`);
contract: `SUPERPOWERS_INTEGRATION.md` § Backlog.

Rules:

- **Intake is cheap**: one line = the idea + one-sentence context + source/date.
  Discipline arrives at promotion, not at intake.
- **Order = priority**, most important first. Never sorted by date.
- **Only two exits**: _promote_ (the entry leaves this file and lives where it was
  promoted to — a plan, a spec, a BUG) or _drop_ (delete; git keeps the history).
  Stale entries are never kept.
- **No duplicates**: before adding, verify the item is not already covered by code,
  a spec, an AC, an HB item, a BUG, or another entry below.
- The agent adds or changes entries **only with owner approval**.

## Ideas

- [ ] **Eval cases from real sessions — the safety net for correcting prompts in small strokes (owner,
      2026-09-21).** The owner's way of working on prompts is one small change at a time, "они не станут
      рабочими с одного редактирования, но и не сломать чтобы" — which needs a fixed set to run before
      and after each stroke, otherwise an improvement and a coincidence look alike. First candidate set
      is the 2026-09-21 training session: a set reported outside a workout → the reply must not claim it
      was logged (BUG-022); "напомни прошлый вес" → the most recent real session, with its date
      (BUG-030); "две планки по 45" → stored as a duration (BUG-023); a correction → one edit (BUG-027);
      the reply in the user's language (BUG-028). Mechanics: `npm run evals:export -- --since <date>`
      produces expectation-less drafts (BR-EVAL-003), a human adds the expectations; the live harness
      (`apps/server/evals/live/`, `npm run evals`) runs cases as a DB end state plus a reply property.
      Source: owner review of the 2026-09-21 dev training session; mechanics re-checked against the SDK
      runtime 2026-12-06.
- [ ] **Training places and the user's own machines — a load number means something only on a known
      machine in a known place (owner, 2026-09-27).** Catalog names are generic ("lever row", "calf raise
      machine"), but real machines vary between gyms and even within one gym, and for cable and lever
      machines the same number on the plates/stack gives a different effort; many machines also have their
      own moving weight (carriage, lever arm), so "added 5 kg" sits on top of an unknown base. Free weights
      are simpler, though bars differ too. Parts:
      (1) **Places** — a user has one or more training places: a named gym, or home (not a gym: what matters
      is the equipment actually there); each place has its inventory of equipment.
      (2) **Machine instances** — once identified, a machine becomes the user's own record: catalog exercise
      + place + a permanent description in the user's words (how it is built, how the load is applied, own
      weight if known), reused in every later session at that place.
      (3) **Coach clarifies** — when a machine is first mentioned or the name is ambiguous, the coach asks
      which one exactly ("уточни, какой именно — если есть сомнения"); the user may also describe it
      unprompted at any time; the answer is stored on the instance, not as a loose fact.
      (4) **Comparability** — history, "last time" and load advice compare weights only within the same
      machine instance (or the same free-weight kind); across places or variants they are shown as
      separate lines, never as progress.
      Points 1–4 above remain open; the session place (recorded per workout) is delivered by plan `set-kind`.
      **Owner's first step (2026-10-05): per-user exercise notes.** A separate user ↔ exercise table where
      the user keeps short notes about *their* version of an exercise — the plate or stack step, a
      non-standard bar weight, which machine exactly ("the one on the second floor" in a two-floor gym),
      a name of their own, a limited home plate set (e.g. only 20 and 10 kg plates, so +10 kg is
      impossible) — any fact about the equipment, written as short notes. The model sees the notes when it
      fetches and plans the exercise, so it stays on the same page as the user: it can ask for missing
      details or just keep them in mind (e.g. suggest only loads reachable with the available step). Works
      for system and individual exercises alike (see "Off-catalog exercises" below). Simpler than full
      places + machine instances: notes hang on the exercise, not on a place; points 1–4 may grow from it.
      Already exists, partly: fact category `equipment` (free text, no link to a place or a machine —
      e.g. the lever-machine fact that BUG-040 misapplied to the leg press); `docs/domain/user.spec.md`
      BR-USER-018…020 specify `trainingLocation` (home|gym|outdoors, one value) and `equipmentPresent[]`, but
      the `users` table has neither column; `exercises.equipment` is a generic type (machine/cable/…);
      `2026-09-24-load-advisor-design.md` § 11 lists "machines differ between gyms" (#3) and "equipment weight
      step as a user/gym fact" (#7) as data prerequisites of the load advisor — named, not designed. Not
      covered anywhere: several places per user, per-place inventory, machine instances, a machine's own
      weight, the clarifying question. A new domain entity — needs a spec and an ADR before planning; a
      prerequisite of roadmap R4 (load advisor). Source: owner, during the 2026-09-27 dev training session
      (examples: lateral raise machine, chest-supported row facing the floor, 45° leg press).

- [ ] Grafana dashboards + alert rules built on `conversation_runs` / `llm_calls`: reply latency p95 per
      coach mode, `outcome` error rates, token usage and cost over time. Source: ADR-0008 implementation
      tracker review (2026-09-11); restated for the SDK runtime 2026-12-06.
- [ ] Production Docker image hardening — carried by HB-02 of the refactor backlog
      until the initiative closes. Source: tracker review (2026-09-11).
- [ ] Workout prompt: no praise of technique/form (it cannot be assessed without visual feedback).
      The rest of the 2026-09-11 tone wish (earned praise only, concise during a workout) is in
      `infra/ai/prompts/agent/workout.ts`. Source: TODO coach-tone review (2026-09-11); narrowed
      2026-12-06.

## Findings

- [ ] **Voice notes without speech are transcribed as invented words — must be eliminated (owner 2026-09-27: "мне надо избавиться от этого, не сейчас так в будущем").** `gemini-3.8-flash` with the `<NO_SPEECH>` instruction returns the sentinel on noise only 1–7 of 10 per noise type (`low`); `medium`, `high` and a JSON `has_speech` field do not fix it, `high` truncates long monologues; the coach then answers the invented phrase. Measured options without local installs: `gemini-3.5-flash` rejects noise 20/20 but answers "0 0 0" on digital silence and is slower (3 s short / 14 s for 148 s); Google Cloud Speech-to-Text V2 (Chirp 3) is the dedicated service and returns empty on non-speech by design, but needs a GCP service account (API keys → 401, verified) and sync `recognize` is limited to ~60 s (longer: streaming via gRPC client = new dependency, or batch via Cloud Storage); a hybrid Chirp ≤60 s / Gemini >60 s needs no new package. A local VAD (Silero + Opus decoder) was prototyped and rejected — new dependencies/local installs. Any fix is a new adapter behind `SpeechTranscriberPort`. Source: voice-transcription live probes (2026-09-27).
- [ ] **An empty exercise search was told to the user as a database outage — model half open.** On a fresh local stand (empty `exercises` table, `glm-5.3-flash`, 2026-10-05) every `search_exercises` call found nothing and the coach wrote «база упражнений сейчас не отвечает — похоже, временный сбой». The code half is fixed by plan `plan-and-tool-fixes` T2 (zero matches return a factual `ok` result naming the query and filters, not an error; now `infra/agent/ops/search-exercises.op.ts`). Open: whether the model still invents a cause on the factual empty result — a live case would settle it (via `prompt-doctor`, no prose ban); re-check against the SDK runtime (2026-12-06). Related: BUG-033. Source: owner's first message to @MyFitAiCoachTestBot (2026-10-05).

- [ ] **Name → exercise resolution has no similarity threshold (found 2026-09-26,
      training-history-lookup D13).** `TrainingService.resolveExerciseIdByName` falls back to the
      top pgvector hit with no distance cut-off (`searchByEmbedding` does not even select the
      distance), and the embedding model is English-only. So `log_sets` given a Russian or garbled
      name resolves to an arbitrary exercise instead of "not found" (BUG-054).
      Mitigated by prompt text, not by code. Fix: select the distance, reject above a threshold
      measured on the catalog.
      **Shared exercise-similarity task (owner, 2026-10-05).** One measured notion of "the same exercise"
      serves three places, so it is designed once, not three times: (1) this name → exercise resolution
      (match vs "not found"); (2) `search_exercises` results (today any nearest hit is returned, however far);
      (3) the creation guard for individual exercises (see Ideas → "Off-catalog exercises": a
      high-similarity match means reuse the existing exercise + the user's note, not a new row). Needs: the
      distance exposed by `searchByEmbedding`; a labelled set of same/different name pairs from the catalog
      (incl. Russian and garbled names — the embedding model is English-only) to pick the threshold(s);
      possibly two cut-offs (confident match / ambiguous → confirm with the user).

- [ ] **BOT UX — plan creation made the user wait minutes in silence (owner priority, 2026-09-19).**
      The owner's position: a bot must answer in seconds, or tell the user it is working. On the old
      runtime `plan_creation` averaged 72 s (p95 317 s) because one turn generated a whole multi-session
      plan as one structured answer. `requestTimeout` was raised 30 s → 420 s (`apps/server/src/app/server.ts`)
      so the answer is not truncated — a band-aid, to be lowered once plan creation is measured on the SDK
      runtime (`COACH_AGENT_MAX_TURNS` is the other knob, plan `claude-runtime-r1-workout` T10b). Fixes to
      weigh then: an interim message, or splitting plan creation into steps the user sees arriving.
      Re-check against the SDK runtime (2026-12-06). Source: P5 Task 6 latency calibration + owner
      instruction (2026-09-19).

- [ ] **Off-catalog exercises: how should they be created at all? (owner, 2026-09-21).** The catalog has
      no dumbbell calf raise, so three sets done standing with two 25 kg dumbbells were logged against
      **`Standing Calf Raise Machine` at 50 kg** — a machine load is not comparable to dumbbells, and the
      next session will read that 50 kg as a working weight on the machine. The planned
      `Seated Calf Raise Machine` stayed in the session as `skipped`. Today the only paths are
      `exerciseId` (catalog) or `exerciseName` (resolved against the catalog, `ensureCurrentExercise`),
      so anything absent silently lands on the nearest catalog row. To think through: when a user does
      an exercise the catalog lacks, do we create a real catalog entry, a per-user/ad-hoc one, or a
      variant of an existing exercise (same movement, different equipment)? Who approves it, what does it
      carry (equipment, muscles, how the load is expressed), and how do the progression blocks compare
      loads across equipment. May grow into an ADR. Source: owner review of the 2026-09-21 dev training
      session (session `fa293e20`, runs `48d59d0e` / `a5a49e13` / `ef6030d6`).
      **Owner's answer (2026-10-05): system and individual exercises in one table.** Exercises are either
      *system* (today's catalog) or *individual* — absent from the catalog, or the user's own invention.
      An individual exercise is created through a separate mechanism, lives in the same `exercises` table
      with a flag marking it individual and a link to its owner user, and is visible only to that user —
      so nothing silently lands on the nearest catalog row. Later the owner can convert them: when many
      users created the same missing exercise, either add an equivalent system exercise and leave the
      individual ones as they are, or add it and migrate those users from their individual exercise to the
      system one. System vs individual is purely internal — the user never sees the distinction.
      **Creation guard (owner, 2026-10-05):** a new exercise gets a normalized, commonly accepted name
      (not the user's wording), and creation must first check for an existing match (system exercises and
      the user's own individual ones); on a high-similarity match nothing is created — the existing
      exercise is used and the user's specifics go into their per-user note instead. Needs a measured
      similarity threshold — the shared exercise-similarity task in Findings ("Name → exercise resolution
      has no similarity threshold").
      Per-user notes on any exercise: see "Training places and the user's own machines" above. A schema
      change with lasting consequences — needs a spec and an ADR before planning.

- [ ] **Decompose `ITrainingService` by role**: rule-3 review (ARCHITECTURE.md, recorded as a
      standing exception) found one contract serving two different consumers — HTTP routes
      (`app/routes/app/*.routes.ts`) and the agent tool ops (`infra/agent/ops/*`). Natural split:
      planning / session lifecycle / execution-and-correction. Touches `training.service.ts` (757
      lines) plus DI registration and every consumer, so it needs its own plan.
      Source: close-out-review R1 + rule-3 review (2026-09-14); consumers re-checked 2026-12-06.
- [ ] **Unused `ITrainingService` methods**: `addExerciseToSession`, `logSet`, `deleteLastSets`,
      `updateLastSet` and `completeCurrentExercise` have no caller outside `training.service.ts` and its
      port in `apps/server/src`, `apps/webapp/src` or `apps/bot` (counted 2026-12-06, tests excluded; the
      agent tools use `logSetWithContext`, `updateSet` and `deleteSet`). Deleting them removes their
      contract lines, implementations and tests. Source: rule-3 review (2026-09-14); recounted after the
      SDK runtime (2026-12-06).
- [ ] **Registration-era feature specs reference the deleted `LLMService`**:
      FEAT-0004:23 and FEAT-0005:30 (generateResponse never existed; no named downstream
      owner — P7 names only FEAT-0003). Extend the existing FEAT-0006 entry below with its
      LLMService mentions (lines 40, 96-97, 326, 347-348). Source: refactor-P1 close-out
      review R4 (2026-09-16).
- [ ] **Prune the archival docs cluster**: MVP_TRAINING_SESSION_MANAGEMENT.md (draft
      posing as a durable spec, references a prompt path that never existed),
      PLAN-implementation.md (executed TODOs reading as live debt), BUGS.md Fixed sections
      citing line numbers in deleted files. Source: refactor-P1 close-out review R4
      (2026-09-16).
- [ ] `apps/server/evals/` is invisible to lint: the `lint` script is scoped to `src/**/*.ts`
      and `eslint.config.js` declares no `evals/` boundary element or rule override; `format:check`
      (prettier) has the same blind spot. The tree is now the live harness (`evals/live/`), the judge
      and `evals/lib/`; the 2026-09-13 error counts were for the deleted harness — re-count. Needs an
      `evals/` override (or an `@evals/*` alias decision) plus a decision on whether lint/format scripts
      should cover it. Source: close-out-review, R1 + execution (2026-09-13); re-check against the SDK
      runtime (2026-12-06).
- [ ] The hand-added `kind` backfill in `drizzle/0002_conversation_runs.sql` has no
      automated test — its only evidence is a one-off psql check. Consider an integration
      test that applies migrations to a scratch DB and asserts role→kind mapping.
      Source: close-out-review, R3 (2026-09-12).
- [ ] `deploy.sh` cannot deploy a feature branch: branch is hardcoded per env
      (`deploy.sh:6` — dev → `dev`, prod → `main`), so a plan branch pushed for
      pre-merge live verification (like refactor-p0-run-log's AC-1304) silently
      deploys `origin/dev` instead — deploy reports OK while the new code never
      ships. Teach the script a branch override (e.g. `deploy.sh dev
plan/refactor-p0-run-log`) or define the merge-first flow as the contract.
      Source: refactor-p0-run-log Task 6 blocked mid-execution (2026-09-12).
- [ ] Superpowers plugin skills do not load in worktree sessions: project
      `.claude/skills/` reach the worktree (committed in git), but the user-scope
      `superpowers@superpowers-marketplace` plugin (enabled in `~/.claude/settings.json`)
      did not surface its skills in a session started from
      `.worktrees/refactor-p0-run-log`, so plans requiring `superpowers:executing-plans`
      had to be driven by reading SKILL.md from the plugin cache on disk. Diagnose
      (`/plugin`, `/doctor` in a worktree session); durable fix if systematic — vendor
      the skills into the repo so any clone/worktree is self-contained.
      Source: refactor-p0-run-log session start (2026-09-12).
- [ ] No anomaly guard before logging: `log_sets` accepts any weight/reps (e.g.
      27.5 kg after three 10 kg sets) with no confirm-first rule and no kg/reps
      unit-confusion check (`training.service.ts` `logSetWithContext` does zero
      validation). Options: a tool-level threshold check returning a "confirm with user"
      ToolOutcome, or a prompt rule + a live case. Source: TODO validation review (2026-09-11).
- [ ] Abandoned `planning` sessions (prepared in the web app, never begun) may never be closed:
      the 2026-09-11 finding was that the 2 h auto-close fires only on `startSession`/`getActiveSession`.
      Needs a one-off/cron cleanup; mid-workout staleness stays model-mediated — do not reintroduce a
      hard timeout. Verify first with
      `SELECT count(*) FROM workout_sessions WHERE status='planning' AND created_at < now() - interval '1 day'`.
      Re-check against the SDK runtime (2026-12-06): `autoCloseTimedOutSessions` and the coach turn
      service may cover it now. Source: FEAT-0010 tracker review (2026-09-11).
- [ ] A pure-deletion plan can pass its own acceptance checks while removing behaviour proof:
      AC-1302 is `type-check && lint && test:unit`, none of which can prove the DI container still
      resolves after a registration is dropped (`register-infra-services.ts` is exercised only by
      integration tests, gated behind `RUN_DB_TESTS=1`). R3 verified it manually by invoking
      `registerInfraServices()` against `.env.test`. Consider: deletion plans touching DI name
      `npm run test:integration` in their verification line.
      Source: close-out-review, R3 (2026-09-12).
- [ ] `docs/features/FEAT-0006-registration-data-collection.md` is marked `Status: ✅ Implemented`
      while describing `PromptService.buildUnifiedRegistrationPrompt(user)` as the live mechanism
      (:20, :38, :77, :83-84, :324, :346, :348). The method was a stub returning `''` before it was
      deleted in refactor-p0-dead-code. P7 scope item 1 names FEAT-0003 but not FEAT-0006, so this
      file has no downstream owner.
      Source: close-out-review, R4 (2026-09-12).
- [ ] `docs/CHAT_PHASE_JSON_FIX.md` is a one-off fix note describing edits to a `prompt.service.ts`
      that no longer exists. It is a root-level `docs/` file governed by no document type in
      `DOCUMENTATION_GUIDE` § Structure and owned by no phase — archive it to `docs/archive/` or
      delete it.
      Source: close-out-review, R4 (2026-09-12).
- [ ] `SessionRecommendation` / `RecommendedExercise` (hand-written interfaces in
      `domain/training/types.ts:231,243`) duplicate `RecommendedExerciseSchema` /
      `buildSessionRecommendationSchema` (Zod, `domain/training/session-planning.types.ts:50,55`) and must
      be kept in sync by hand. `z.infer` from the schemas would collapse each pair.
      Source: close-out-review, R2 (2026-09-12).
- [ ] `close-out-review` and superpowers' final whole-branch review both sweep the same diff —
      two full review passes per plan, neither deduplicated against the other in
      `SUPERPOWERS_INTEGRATION.md` or the design spec. Decide whether the final review narrows
      to what the four zones do not cover, or whether it is dropped for plans that ran the phase.
      Source: close-out-review first live run, R2 (2026-09-12).
- [ ] `.claude/skills/close-out-review/SKILL.md` now carries two artifact-writing responsibilities
      (Step 5 writes the plan, Step 6 the self-observation log) and will gain a third once the
      `state.mjs` review gate (design spec section 7) lands. Consider splitting orchestration from
      artifact-writing then, not before.
      Source: close-out-review live runs, R1 (2026-09-12, ×2).
- [ ] `stamp-baseline.ts`'s three `client.query<...>` calls repeat the `{ n: number }` row-shape
      generic inline (lines ~43, 51, 60) instead of a shared `type CountRow = { n: number }` —
      minor DRY cleanup, not worth its own task. Source: `lint-glob-fix` close-out review, R2
      (2026-09-14).
- [ ] `docs/ARCHITECTURE.md`'s "enforced by ESLint" / "Violations fail lint" claims (around the
      ports-index rule and import-boundary rules) became true only once `lint-glob-fix` fixed
      `npm run lint`'s glob to actually scan all of `src/` (previously 7 of 137 files) — nothing in
      a durable doc records that the enforcement was newly activated on 2026-09-14; the claim
      itself needs no correction, only a note of when it started being true. Source: `lint-glob-fix`
      close-out review, R4 (2026-09-14).

P2 close-out review batch (refactor-p2-prompt-modules, 2026-09-16):

- [ ] **`User` type imported from a service module**: `infra/ai/prompts/types.ts` and
      `prompts/agent/context.ts` import `User` from `@domain/user/services/user.service`
      rather than a dedicated domain type module — type-only so the dependency still points
      inward, but the prompt layer couples to a service file's module graph. Source: P2 review R1.
- [ ] **`Section.required` and `requiredSections` (`infra/ai/prompts/types.ts`) were read by the
      deleted L0 harness only**: check for readers on the SDK runtime and drop the fields if none.
      Source: P2 review R2 (2026-09-16); restated 2026-12-06.
- [ ] **Record rail-bite proofs**: Task 6 Step 5's "prove the ESLint rail bites" (temp
      inline prompt → lint error → revert) left no recorded evidence — paste the one-line lint
      error into the plan when a plan asks for a bite proof. Source: P2 review R3.
- [ ] **Stale pointers to deleted prompt builders and graph files** (docs sweep):
      FEAT-0003:96-98 + FEAT-0008:31 (builder functions as live prompt homes), PLAN-training-phase-fix.md,
      PLAN-dual-llm-training.md, PLAN-muscle-centric-history.md, PLAN-implementation.md,
      PLAN-retrospective-subgraph.md, LLM_CORE_REFACTOR_PLAN.md:87, ADR-0007, ADR-0010, ADR-0012 — the
      durable ones are owner edits. Source: P2 review R4 (2026-09-16); re-listed 2026-12-06.

## Wishes

- [ ] Strip the `Co-Authored-By: Claude …` trailer from every commit in history — 215 of 852
      commits carry it (counted 2026-09-25); attribution is now off in both Claude profiles
      (`~/.claude-personal`, `~/.claude` settings `attribution: {commit: "", pr: ""}`). It is a
      full history rewrite (`git filter-repo --message-callback`): every SHA changes, so
      `main`/`dev`/all branches need a force-push, every worktree and Orca session must be
      re-synced, and SHAs cited in plans, `BUGS.md`, `STATE.md`, `COST_LEDGER.md` go stale
      (map old→new via filter-repo's `commit-map`). Run only when no plan is in flight. Source:
      owner request (2026-09-25).
- [ ] Replace the `§` section sign across `docs/` — owner dislikes the notation; use
      "section N" or named references instead. Touches 10 files, including durable specs
      (`DOCUMENTATION_GUIDE.md`, `adr/0013-llm-core-target-architecture.md`,
      `CONTRIBUTING_AI.md`) and `STATE.md`. The 2026-09-12 mandatory-plan-review spec is
      already written without it; this covers the pre-existing files. Source: spec review
      (2026-09-12).

## P3 close-out review advisories (2026-09-18)

- [ ] ADR-0007/0012 reference sections point at now-deleted files as current homes; adopt
      an "as-of / superseded paths" note convention instead of editing history.
      Source: close-out-review, R4 (2026-09-18).

## P4 close-out review advisories (2026-09-18)

- [ ] `docs/features/FEAT-0009-conversation-context.md` still describes the pre-P4 context (sliding
      window, `ChatMsg[]`, PostgresSaver) as live — needs a superseded banner or a rewrite against
      `docs/CONVERSATION_CONTEXT_ARCHITECTURE.md` (rewritten for the SDK runtime 2026-12-06); durable
      spec, owner edit. Source: close-out-review, R4 (2026-09-18).

## P4 context-budget close-out review advisories (2026-09-19)

- [ ] Block depth steps (`depths`, `fullDepth`, the `depth` argument of `render` in
      `infra/ai/prompts/blocks/types.ts` / `index.ts`) were built for the deleted context-budget
      resolver; every caller now renders at full depth. Simplify the block contract. Source:
      close-out-review, R2 (2026-09-19); restated 2026-12-06.

## P5 close-out review advisories (2026-09-19)

- [ ] `infra/conversation/keyed-mutex.ts:43-52` — a waiter that later times out still holds its
      chain slot until its own settle, so a third caller queues behind a timed-out second caller
      rather than being freed when that waiter's window expires. Behaviourally harmless (each
      waiter races its own timeout), but the chain length is bounded by concurrent callers, not
      by successful completions — worth a comment saying so. Source: close-out-review, R3 (2026-09-19).
- [ ] No test exercises `chatQueue.enqueue` wired through `registerBotHandlers` — two rapid
      messages to one chatId producing two sequential HTTP calls. Consistent with D-E's stated
      pure-unit test boundary for the bot, so not an AC gap, but nothing proves that seam
      end-to-end. Source: close-out-review, R3 (2026-09-19).
- [ ] `app/routes/chat.routes.ts` duck-types the thrown error's `code` field instead of using
      `instanceof` against the exported error classes. This is D-B's explicit intent (one shared
      status table, no instanceof chain) and is correct — recorded only so the divergence from
      the usual discriminated-class style is a deliberate choice on record.
      Source: close-out-review, R1 (2026-09-19).
- [ ] `conversation_runs.created_at` is stored **without a timezone, in local time**, while
      Postgres `now()` returns UTC — so `WHERE created_at > now() - interval 'N minutes'`
      silently returns zero rows even when the runs exist (cost a confused query during the P5
      dev smoke, 2026-09-19; the P4 smoke's own SQL in the plan has the same latent flaw).
      Either store it as `timestamptz` (migration) or fix every query and the plans that carry
      them. Source: P5 dev smoke (2026-09-19).

## P6 facts (Group 1) close-out review advisories (2026-09-19)

- [ ] Near-duplicate facts create separate `user_facts` rows — the idempotency key is a
      code-normalised text (`fact_key`, `domain/user/services/fact-key.ts`), so the same fact in
      different words is two rows. A similarity-based merge needs an eval to judge it. Source: plan
      refactor-p6-facts-and-progress-blocks D-C (2026-09-19).
- [ ] `domain/user/services/fact-conflicts.ts` works entirely over exercise muscle involvement
      (the fact only supplies the constrained muscle) — its substantive domain is "which
      exercises are safe", arguably `domain/training/services/`. Not a boundary violation
      (lint-clean, domain→domain imports are existing practice). Source: close-out-review, R1 (2026-09-19).

## structured-output-fenced-json close-out review advisories (2026-09-19)

- [ ] `docs/ARCHITECTURE.md`'s module-layout tree omits `domain/user/services/fact-conflicts.ts`
      and `domain/user/services/fact-key.ts` (the tree is illustrative and non-exhaustive).
      Source: close-out-review, R4 (2026-09-19).

## chat-continuity close-out review advisories (2026-09-20)

- [ ] Long pauses read as hours in the time-gap note (`infra/ai/prompts/blocks/time-gap.v1.ts`: two
      weeks → "336 h"); days would be friendlier to the model.
      Source: orchestrator at Task 2 acceptance (2026-09-20).

## fact-lifecycle (wave A) close-out review advisories (2026-09-21)

- [ ] The SQL visibility filter and `isActiveForPrompt` are now twins by construction (both check
      status, durability and expiry) but still live in two languages. If a third read path appears,
      give them one shared description instead of a third copy.
      Source: close-out-review, R2 (2026-09-21), partially addressed in `38f84746`.
- [ ] **Model behaviour, not code:** in the 2026-09-21 dev smoke the coach answered a failed tool call
      with a confident claim that the action had been performed — twice, including "факт помечен как
      неприменимый" while the row was still `active` (BUG-020 era; BUG-014/BUG-015 family). Worth one
      deterministic live check: a tool that returns an error must never be followed by a success claim.
      Re-check against the SDK runtime (2026-12-06). Source: orchestrator dev smoke (2026-09-21).

## Recurrence → `physiological_pattern` promotion is unimplemented (2026-09-21)

- [ ] The owner's durability model (2026-09-20) says a short state that keeps recurring is promoted to
      a `physiological_pattern` fact — "that is how the archive turns into knowledge instead of
      garbage". **Nothing performs that promotion** (the only mentions are comments in
      `user-facts.repository.ts` / `user-facts.ports.ts`; live case LC-06 asserts that no pattern fact is
      invented). What makes it possible: a closed key re-stated later creates a new row linked by
      `supersedes_id` while the old row keeps its archive, so N occurrences leave an N-row chain that a
      promotion could count.
      **Three owner decisions before this can be planned:** (1) who promotes — code at the Nth
      occurrence, or the coach through `manage_fact` when the context shows the chain;
      (2) identity — `fact_key` is normalised text, so three differently-worded statements of the same
      ache do not share a key (category + `muscle_group` grouping is cheap but coarse; model-judged
      identity is accurate but costs a call); (3) the threshold and the window (3 within N days?).
      Source: wave-B Task 3 `ask` + orchestrator decision (2026-09-21); restated for the SDK runtime
      2026-12-06.

## course-check (wave B) close-out review advisories (2026-09-21)

- [ ] `user-facts.repository.ts` `expiredAt(now)` re-expresses `isExpired`'s clause (active + short +
      `expires_at <= now`) as raw SQL — a second statement of the rule that owns its numbers in
      `domain/user/services/fact-lifecycle.ts`, next to the existing `visibleAt` / `isActiveForPrompt`
      twin. SQL cannot call the TS predicate, so this is structural, but a change to the `<=` edge will
      not fail to compile if the SQL drifts — only fail behaviourally.
      Source: close-out-review, R2 (2026-09-21).

## coach-baseline close-out review advisories (2026-09-25)

- [ ] Move embedding-session teardown into the DI container: `embedding.service.ts` keeps a module-level `liveInstances` registry and `disposeAllEmbeddingServices()` whose only caller is `src/app/test/setup.ts`, so DI-created instances are tracked outside the container; a container shutdown/dispose hook would own the lifecycle and also serve graceful shutdown. Source: coach-baseline close-out review R1 (2026-09-25).
- [ ] Document the `forceExit: false` failure mode: a future leaked handle now makes jest hang (reported by `detectOpenHandles`, ended only by a CI timeout) instead of exiting — the intended trade-off for AC-CB-1, but nowhere written down for whoever meets the hang. Source: coach-baseline close-out review R3 (2026-09-25).
- [ ] Harden the hidden-overlap assertion in `tests/integration/scenarios/overlapping-load.integration.test.ts`: `expect(context).toContain('Overhead Press')` could pass without the recent-workouts line (e.g. a substitutes list); tie the exercise name to yesterday's date. Source: coach-baseline close-out review R3 (2026-09-25); file re-checked 2026-12-06.
- [ ] Two `SeedSession` types of different shapes: `recent-history-status.integration.test.ts:31` and `tests/integration/scenarios/session-seed.ts:12`; the separate seeding loop is justified (the shared seeder cannot express `skipped`/`planning` or custom timestamps), the duplicate type name is a trap — rename one or widen the shared seeder. Source: coach-baseline close-out review R2 (2026-09-25).

## smoke-test close-out review advisories (2026-09-25)

- [ ] One runtime source for the exercise category list: `['compound','isolation','cardio','functional','mobility']` is typed by hand in `infra/agent/ops/search-exercises.op.ts:33` (`CATEGORIES`), `src/domain/training/types.ts:73`, `infra/db/seeds/exercises.seed.ts:16` and `infra/db/seeds/embed-pending-exercises.ts:63`. Same class `db6c0a94` fixed for muscle groups and exercise types. Source: smoke-test close-out review R2 (2026-09-25); copies recounted 2026-12-06.

## voice-transcription close-out review advisories (2026-09-27)

- [ ] STT instruction is an inline constant in `infra/ai/gemini-transcriber.ts`, not a versioned prompt module under `infra/ai/prompts/` — a wording change is not traceable like other prompts (ADR-0013 D-09 applicability unclear for run-less calls). Source: voice-transcription review A1 (2026-09-27).
- [ ] `domain/speech` shape nits: HTTP status map in the domain (`errors.ts:45`, copies the conversation precedent), unused `SpeechError` union (`errors.ts:42`), "disabled" detected twice (`isEnabled()` in the route + the adapter's throw), JSDoc of `NoSpeechError`/port still says "empty transcript" only (sentinel since R1). Source: voice-transcription review A2/A4/A6/A16 (2026-09-27).
- [ ] STT logging: latency/text length logged by both the route and the adapter; `NoSpeechError` (an expected outcome) logged at error level; Gemini usage parsed by hand in the adapter. Source: voice-transcription review A7/A9/A15 (2026-09-27).
- [ ] Bot voice nits: voice IO flow lives in `handlers.ts` (could be its own module); bilingual record + `ru` rule duplicated between `voice.ts` and `error-text.ts`; an entity-dense transcript can still exceed 4096 after escaping the 3500-char cut. Source: voice-transcription review A5/A8/A11 (2026-09-27).
- [ ] voice-transcription run-2 advisories: duplicated `sendReply` empty-check closures (`/start`, text path); one-call-site `beforeErrorText`; exported-unused `FetchLike`; ADR-0007 Guardrail 3 has no pointer to the ADR-0013 §7 STT carve-out and ADR-0013 §11 map lacks `domain/speech`; bot notices sent outside try (a Telegram failure → unhandled rejection); a failing quote send in `beforeErrorText` skips the error text and mislabels the log; `route-error.ts` uses `in` (prototype chain) — `Object.hasOwn` is exact; `docs/README.md`/`README.md` indexes lack speech/FEAT-0011 (and FEAT-0010). Source: voice-transcription review run 2 (2026-09-27).
- [ ] voice-transcription run-3 advisories: `getFileStream` pipes through `pump`, so any download failure surfaces as ERR_STREAM_PREMATURE_CLOSE and is retried, and a non-2xx file answer is base64-encoded as audio; `isNetworkError` matches codes inside messages and every EFATAL; retry tests use real timers and do not assert the give-up text; the error text after the threaded quote is sent unthreaded; `route-error.unit.test.ts` describe has no id. Source: voice-transcription review run 3 (2026-09-27).
- [ ] Voice test hygiene: `handlers.voice.unit.test.ts:231` name claims the 3500 cut but asserts only expandable (unused `chatId`); the split fixture's reply alone exceeds 4096; AC ids only in header comments of `voice.route.unit.test.ts`/`voice.unit.test.ts`. Source: voice-transcription review A12/A13/A14 (2026-09-27).

## fact-provenance close-out review advisories (2026-09-27)

- [ ] The facts job's verbatim-quote rule (plan `claude-runtime-r1-workout` D13: an operation is kept only when its quote is a substring of a user message of the session) has no BR-*/INV-* id; candidate home `docs/domain/user.spec.md`. Source: fact-provenance review R4 (2026-09-27); restated for the SDK runtime 2026-12-06.

## fact-verification close-out review advisories (2026-09-28)

- [ ] `manage_fact` (live path) stores no quote: the tool's context does not carry the current user message, so `user_facts.evidence` stays NULL for conversational facts (`infra/agent/ops/manage-fact.op.ts`). Needs the message threaded into the tool scope. Source: fact-verification Task 5 (2026-09-28); re-checked 2026-12-06.
- [ ] The ADR-0009 2026-09-27 amendment was rewritten in place when the string check was replaced (only a one-sentence record of the old rule remains). Source: fact-verification review R1 (2026-09-28).

## set-kind close-out review advisories (2026-09-29)

- [ ] `log_sets` confirmation for non-strength sets (formatted set data via `formatSetData`) is untested; AC-SK-3/-4 DB halves (legacy NULL rows over the migration; a dumbbell `perHand` step) are covered only by unit tests. Source: set-kind review R3 runs 1–2; re-check against the SDK runtime (2026-12-06).
- [ ] Set-kind values `['warmup','working']` are written by hand in three places (two `z.enum`s in `infra/agent/tools/set-tools.ts`, the `pgEnum` in `schema.ts`) plus the `SetKind` union — declare one domain `SetKindSchema` and derive. `findLastSkipsByExercise` re-builds the `findLastPerformancesByExercise` anchor query — share a condition base. The plan-row builder and the zero-sets → skipped rule are duplicated between `reconcilePlanItems` and `ensureCurrentExercise`. Source: set-kind review R2 runs 1–2; re-checked 2026-12-06.
- [ ] Interface fit: `CreateSessionExerciseDto` cannot carry a status (create-then-update); `SessionSet.setKind` is both optional and nullable for fixtures. Source: set-kind review R1 run 1; re-checked 2026-12-06.
- [ ] Tool-result strings changed (`(warm-up)`, `per hand`, update before/after kind, working-set `Total:`) and context blocks changed output in place with no version record — the "tool output change = format id bump" rule was never applied and no code defines the id any more (see REVIEW_FINDINGS rule candidate). Source: set-kind review R1 run 1; restated 2026-12-06.
- [ ] Docs drift: `API_SPEC.md` shared types lack `WorkoutSession.place`, `SessionSet.setKind`, strength `setData.perHand` (live via `/api/app/session/*`); ADR-0011 tool-priority table describes the deleted graph tools. Durable specs, owner edits. Source: set-kind review R4 run 1; re-checked 2026-12-06.

## load-facts close-out review advisories (2026-09-29)

- [ ] Query burst: the workout context loads up to 60 past performances per today-exercise (`PERFORMANCES_FOR_LOADS` in `infra/agent/context/load-context.ts`, one query per exercise) plus 14 recent workouts with details. Correct, unexamined under concurrent users; a single joined query or a date-bounded window would cut it. Source: load-facts review R3 (2026-09-29); restated for the SDK runtime 2026-12-06.
- [ ] `tests/integration/api/chat-concurrency.integration.test.ts` failed once in a full `test:integration` run (2026-09-29, load-facts pre-merge) and passed 2/2 alone — timing-sensitive under suite load; make it deterministic. Source: load-facts D22.

## load-plan replay findings not fixed by load-plan-fixes (2026-10-01)

- [ ] Unguarded, model-revealed: "RPE 8" said by the owner, the set logged without RPE (U3); «суммарно 30 … по 10» logged as 10 reps with nothing asking "30 or 10?" (U4); prose arithmetic «~44 тонны» for a real 6.06 t (U5). Each needs a code/prompt guard, not a model swap; re-check against the SDK runtime (2026-12-06). Source: replay report U3–U5 (2026-10-01).

## load-plan-fixes close-out review advisories (2026-10-01)

- [ ] Clarifications become extra sets: «11 с комментарием» (a correction of the last Smith set) was logged as a fourth set; the lower calf exercise got 6 sets for the owner's 4. Unguarded, model-revealed (GLM); re-check against the SDK runtime (2026-12-06). Source: local GLM replay after the load-plan-fixes merge (2026-10-01, `8c2a45dd`).
- [ ] Coach misreads an RPE correction as reps («ну значит не 8 а 7» → reps 10→7 and RPE 7): an ambiguous correction should be asked, not applied to both fields. Unguarded, model-revealed; re-check against the SDK runtime (2026-12-06). Source: local GLM replay of upper_b after load-plan-fixes items 1–3 (2026-10-01).

## stale-session-autoclose close-out review advisories (2026-10-08, pass 2)

- [ ] Docs behind the code: FEAT-0010 promises a 3 AM daily cron (S-0114, BR-TRAINING-024, AC-0207) that never existed; the `ITrainingService` port list in `training.spec.md` lacks `autoCloseTimedOutSessions`, `getLastFinishedSession`, `deleteSet` and `updateSet`. Durable specs, owner edits. Source: stale-session-autoclose review R4 (2026-10-08); re-checked 2026-12-06.

## plan-and-tool-fixes close-out review advisories (2026-10-04)

- [ ] `CreateWorkoutPlanDto.status?` is dead after `create` was retired: `createActiveReplacingOthers` always inserts `active` and silently drops the field, so a caller passing `'archived'`/`'draft'` would get an active plan and archive the real one; and `IWorkoutPlanRepository.update(planId, Partial<WorkoutPlan>)` can still set `status: 'active'` around BR-TRAINING-046 (no production caller today). Remove the field / narrow `update`. Source: plan-and-tool-fixes review run 2 R1+R2+R3 (`domain/training/types.ts:249`, `workout-plan.ports.ts:21`).
- [ ] BR-TRAINING-046 under concurrency: two overlapping saves for one user at READ COMMITTED can both stay `active` (no lock, no unique index — the plan ruled the index out while dev data holds duplicates); `findActiveByUserId` has no tie-break after `created_at DESC`. A per-user lock (`SELECT … FOR UPDATE` / advisory lock) and `id` as a second key; a partial unique index after the dev data fix. Source: plan-and-tool-fixes review run 1–2 R3 (`workout-plan.repository.ts`).
- [ ] BR-TRAINING-046 is enforced by an infra repository method (`createActiveReplacingOthers`) called directly from the `save_plan` op (`infra/agent/ops/save-plan.op.ts`); no domain service owns the plan lifecycle. Source: plan-and-tool-fixes review runs 1–2 R1; re-checked 2026-12-06.
- [ ] "Weight 0 = bodyweight" lives in two layers — `infra/agent/ops/set-input.ts` for new sets, `TrainingService` correction rules for edits — and `logSetWithContext` still accepts a 0 kg strength set from any other caller; one domain-level normalisation would cover both. Source: plan-and-tool-fixes review runs 1–2 R1/R2/R3; re-checked 2026-12-06.
- [ ] `search_exercises` empty-result line lists `category/equipment/muscleGroup` by hand instead of building it from the `filters` object (`infra/agent/ops/search-exercises.op.ts`). Source: plan-and-tool-fixes review run 2 R2; re-check against the SDK runtime (2026-12-06).
- [ ] `scripts/state.mjs` reports `plan-and-tool-fixes.md` as "(direct on integration branch)" although it lives on `plan/plan-and-tool-fixes` (`state.mjs:130` did not detect the plan branch). Source: plan-and-tool-fixes review run 1 R4.
- [ ] Pass 4 (2026-10-08): `IWorkoutPlanRepository` still offers `update(planId, Partial)` / `archive` that can set a second plan active or archive the only one (BR-TRAINING-046); `set-format.ts` is the shared tool-reply set text but lives under `prompts/blocks`. Source: plan-and-tool-fixes review pass 4; re-checked 2026-12-06.
- [ ] Pass 5 / closure (2026-10-08): weight-mode tests prove the startedAt re-anchor order and the single catalog read only by reading, not by a test; an invented exerciseId can re-anchor startedAt before "Unknown exerciseId"; `ensureCurrentExercise` exposes a `catalogVerified` bypass option; the set-shaping rules (per-hand, isometric, weight mode) and the 757-line TrainingService keep growing. Source: plan-and-tool-fixes review pass 5 + closure check.

## coach-quality-proof close-out advisories (2026-10-08)

- [ ] Weight oracle gaps (`evals/lib/weight-oracle.ts`, the verdicts of live cases LC-16…LC-22): one-session growth, the ≤ 0 kg guard, rebuild/restart tiers, the assisted working-weight choice with two recurring loads, and a too-narrow acceptable set after a break (92.5 between 90 and 97.5
  counted as a miss). Source: coach-quality-proof review R3 + report.
- [ ] The 689-line judge file (`evals/judge/coach-quality-judge.ts`) mixes parsing, scoring, reporting and CLI spawning; split along those lines. Source:
  coach-quality-proof review R1.

