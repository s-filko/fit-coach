# Superpowers Integration — SDD Contract

This document defines how the Superpowers plugin (process methodology) and this repo's
documentation system (spec governance) work together without conflicts. It complements
`docs/DOCUMENTATION_GUIDE.md` and `docs/CONTRIBUTING_AI.md`; if instructions conflict,
the durable-docs rules (IDs, locations, English-only) win on **content**, Superpowers
skills win on **process**.

**Extensions, never contradictions.** This repo adds layers on top of Superpowers (the
Status layer, `STATE.md`, the backlog skill, the mandatory review phase); it does not
rewrite the plugin. Plugin files live in a versioned cache and are never edited — a change
there is lost on upgrade and invisible to git. Where this contract states something the
plugin does not, it extends it and is read first (the plugin's own rule: user instructions
take precedence over skills). Where both speak, this contract follows the plugin unless an
override is written down below, with its reason. Defaults adopted as-is need no note.

**Overrides in force:**

- Plan filenames are `<task-slug>.md`, not the plugin's `YYYY-MM-DD-<feature-name>.md`.
  The slug is the task ID: it names the branch (`plan/<slug>`), appears in the PR title,
  is referenced by `- After:`, and is parsed by `scripts/state.mjs`. A date would break
  that chain. Spec filenames keep the plugin default (dated).

## Division of roles

| Layer | Owner | Contents | Lifetime |
|---|---|---|---|
| Durable specs | Repo docs system (`docs/`) | ADRs, domain specs, feature specs (FEAT-####), API_SPEC, `PROMPT_EVAL_FRAMEWORK.md`; IDs INV/BR/S/AC (`LLM_CORE_REFACTOR_PLAN.md` is superseded by ADR-0014 and kept as history) | Long-lived, versioned, the law |
| Process artifacts | Superpowers | `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md` (brainstorm output, per `superpowers:brainstorming`), `docs/superpowers/plans/<task-slug>.md` (implementation plans) | Working documents, edited in place |

`docs/superpowers/**` is a recognized process-artifact area: files there are working
documents, not sources of truth. **Working documents are edited in place.** When a
design or plan is superseded, it is rewritten or deleted immediately — never kept
alongside its replacement: near-correct duplicate variants pollute the agent's context
and degrade output quality. Ordering/precedence between documents comes from
`docs/STATE.md` (priority/dispatch order), never from filenames. History
that matters (decisions, not drafts) lives in the durable layer — ADRs and specs with
IDs; file history is git's job.

## Workflow (one change)

```
idea
 └─ superpowers:brainstorming ──▶ design doc in docs/superpowers/specs/
      │                            must reference durable IDs (FEAT-####, BR-*, AC-*)
      │                            or mark "new IDs to be created"
 └─ docs-first gate: durable spec updated FIRST (feature/domain/API/ADR per
      DOCUMENTATION_GUIDE) — code never precedes the durable spec
 └─ superpowers:writing-plans ──▶ plan in docs/superpowers/plans/
      │                            every task references AC-#### it implements
      │                            + verification command (npm scripts / manual check)
 └─ superpowers:executing-plans + test-driven-development
      │                            executed by Orca-dispatched worker sessions
      │                            (GLM by default; `delegate-implementation` skill);
      │                            contract: docs/ORCHESTRATION.md
 └─ verification-before-completion
 └─ close-out-review (MANDATORY) ──▶ four zones: architecture, duplication,
      │                          correctness, documentation currency.
      │                          All four block. Uses requesting/receiving-code-review
      │                          as technique. Records `- Review:` in the plan.
 └─ finishing-a-development-branch  ── includes close-out (see Status layer):
 │                                  plan Status → done + STATE.md regen, BEFORE merge
 └─ docs reconcile: touched durable specs re-checked against what shipped
```

## Rules of engagement

1. **Durable content never lives only in `docs/superpowers/`.** A design doc may draft it,
   but anything that survives the change (a business rule, an endpoint, an invariant)
   lands in the durable layer with an ID. Design doc links to it, not vice versa.
2. **Plans carry traceability.** Each task in a superpowers plan cites the AC-#### (or a
   plan-scoped criterion, e.g. `AC-CR1-*`) it satisfies and the command that verifies it. A task without a verification path is not done.
3. **Escalation, never silent edits.** If execution reveals a durable spec is wrong, the
   agent stops and surfaces the conflict to the owner. Durable specs change through the
   owner, in the open, with IDs preserved. Owner delegation (2026-09-16): *obvious* errors
   with no behavior-change consequence — factual reconciliation of a durable spec with
   already-approved code (stale pointers, wrong counts, references to deleted files),
   test-only fixes, dead-reference cleanup — may be fixed without a prior owner decision;
   the session classifies each finding and states the class when reporting. Still
   owner-level without exception: anything that changes runtime behavior, anything that
   changes what a durable rule *means* (not merely what it points at), product-scope
   calls, trade-offs the plan does not settle, and push/merge/deploy.
4. **TDD conventions.** Tests follow `apps/server/TESTING.md`; `describe/it` names keep
   BR/AC references per CONTRIBUTING_AI. Superpowers red-green-refactor discipline
   applies inside those conventions.
5. **Refactor work uses phase criteria.** A multi-phase initiative defines its acceptance
   criteria once and each phase's plan cites them per task instead of inventing new ACs.
   (`LLM_CORE_REFACTOR_PLAN.md` and its `AC-13xx` are superseded by ADR-0014; they are
   historical and are not cited by new work.)
6. **Language.** Everything in `docs/` (including `docs/superpowers/`) is English-only.
7. **Review precedes close-out.** `Status: done` is not set until the `close-out-review` phase
   records `- Review: <date> | clean | <zones>` in the plan. All four zones block,
   documentation included: a durable spec that has drifted from the code actively misleads
   the next agent. Blocking findings are fixed; advisory findings leave the branch for
   `docs/BACKLOG.md`. Review precedes close-out, and close-out precedes merge.
   Findings about the phase *itself* — a misleading prompt, a gap between zones, a rule that
   should block but is written down nowhere — are `meta`: they change no verdict and go to
   `docs/REVIEW_FINDINGS.md`, which the owner triages periodically. Owner-raised ideas keep
   going to `docs/BACKLOG.md` via the `backlog` skill; the two streams stay separate.

## Status layer

Superpowers defines the process but records no cross-session state; this section adds
a status system (borrowed from the `digital-qa` spec). One point of orientation per
project, statuses derived from facts.

### Where status lives

| Artifact | Role | Owner |
|---|---|---|
| Plan header line `- Status: planned \| in progress \| done` | durable per-plan truth (in git) | executing agent |
| Plan header line `- Review: <date> \| clean \| <zones>` | the review phase passed (written only on a clean verdict; its absence means not reviewed) | close-out-review skill |
| Plan header line `- Branch: <name>` (optional) | the branch the plan executes on | executing agent |
| `docs/STATE.md` | project orientation point: in progress / next / scope / blocked | agent updates on every status change; AUTO block regenerated by script |
| `node scripts/state.mjs` | board / `--write` regen / `--check` gate | script (zero deps) |
| `.superpowers/sdd/<plan>/progress.md` | **runtime** resume state inside one plan execution (git-ignored, per Superpowers SDD) | subagent-driven-development |

Hierarchy: the SDD ledger is runtime state that dies with the plan; the `Status:` line
and `STATE.md` are the cross-session truth that survives. Close-out settles both.

### Lifecycle (tied to facts, not opinion)

- `planned` → `in progress`: execution starts — a branch/worktree is created, or the
  first commit lands if working directly on `dev`. Set `- Branch:` when it starts.
- `in progress` → `done`: **close-out before merge**, inside
  `superpowers:finishing-a-development-branch`: tick all plan checkboxes, set
  `Status: done`, run `node scripts/state.mjs --write`, commit. A merged branch whose
  plan is not `done` is close-out debt — `--check` fails on it.
- No "in review" status: an open PR is derived from git facts, not written into files.

### Rules

1. **Read `docs/STATE.md` first** in any working session; it is the entry point.
2. **Update STATE.md on every status change** (event-driven, like a commit), not at
   end of session. Hand-written sections carry only facts the generator cannot derive.
3. **Run `node scripts/state.mjs --check` before finishing** a task / closing a PR.
4. **Statuses never live in durable specs.** Durable docs stay forward-looking; phase
   progress surfaces only in `STATE.md`.
5. The AUTO block in `STATE.md` (between the markers) is never hand-edited.

## Task lifecycle & sequencing

### Identity

- **Task ID = the plan's slug** (`docs/superpowers/plans/<slug>.md`). No numeric task
  namespace; the filesystem is the uniqueness registry, slugs are never reused.
- The ID is assigned at **promotion** (backlog → plan), not at intake — most backlog
  entries die unnumbered.
- Branch convention: `plan/<slug>`. Commit messages reference the slug when useful.
- **PR title must contain the slug** — it is the anchor that lets the state script
  find merge facts even under squash-merge (where the merge commit carries the PR
  title, not the branch name).

### Sequencing

Three scoping levels:
1. **Initiative** — phases with Scope / Not in scope / Depends on / acceptance criteria
   (the superseded `LLM_CORE_REFACTOR_PLAN.md` was the model). Each phase leaves `dev` deployable; one phase is
   never merged inside another phase's PR.
2. **Task** — a plan is the unit of "pick up → finish → deliver": ideally
   **one plan = one PR**, bounded by the ACs its tasks cite. A task without a
   verification path is not done.
3. **Order** — `docs/STATE.md` *Next* is the dispatch authority. After a phase is
   carved into plans, *Next* lists the concrete slugs, top = pick this one.

Hard dependency is an explicit header line in the plan: `- After: <slug>` (do not
start until that plan is `done`). Soft preference is never written into plans — it
lives only in *Next*'s ordering.

**Dispatch rules:** a new task does not start while (a) close-out debt exists, or
(b) its `After:` target is not `done`. Enforced by agent discipline (`--check`
covers git facts, not dependencies — the agent checks `After:` itself).

### Delivering ("done means delivered")

Full delivery of one task: `merge to dev → deploy.sh dev → AC verification →
close-out recorded`. Some ACs require the live dev environment (e.g. AC-1304);
since close-out lands before merge, those resolve as follows:

- **Code close-out happens before merge** (checkboxes, `Status: done`, regen).
- **ACs that need live dev are the entry ticket of the next task**: verified as the
  first step of the following plan, or by a dedicated micro-task
  (`<slug>-verify-on-dev`). The next phase's `Depends on` reads as *including*
  that verification.

### Edge cases

- **Cancelled task**: delete the branch/worktree first, then the plan file — an
  abandoned task leaves no corpse in `plans/`.
- **Partial completion**: no "half-done". Either finish, or split — the completed
  part closes out, the remainder becomes a new plan (or returns to the backlog).
- **Merged without close-out** (human pressed merge early): `--check` flags the
  debt; clear it with a post-factum close-out commit on `dev` (status + regen).
  Debt is cleared, never ignored.
- **Blocked mid-execution**: status stays `in progress`; the task moves to
  `STATE.md` *Blocked / waiting on owner* so the board does not lie.
- **Wrong order discovered**: fix `After:` and *Next* in place (working documents),
  with the owner aware.
- **Urgent out-of-turn task**: insert at the top of *Next*; two parallel `in
  progress` tasks are fine unless they share an `After:` target.

### Carving a phase into tasks

The `superpowers:writing-plans` step for a phase produces the slugs and *Next* is
immediately rewritten from phase-level to the concrete slug sequence.

### Checkable outcomes

- Every plan task defines its **checks** — concrete statements of what will be
  verified to conclude the task is ready — **before implementation starts**.
  Implementation is designed to be checkable.
- **A task with zero checks is a planning failure**: redesign or split it, don't
  execute it.
- Each check names how it is verified: an automated test, the prompt-eval fleet
  (the live harness, `npm run evals` from `apps/server`), a deterministic command (`grep`/SQL/curl), or
  manual observation on dev. The method vocabulary is worked out in practice and
  codified here after the first real plan.
- Close-out is a final checklist pass: every check is closed **with its result**
  (what was done, what the check showed). `Status: done` requires every check
  closed — an unticked check means not done, no exceptions. TDD (test-first for
  code) remains the implementation-level law per `superpowers:test-driven-development`.

## Backlog

`docs/BACKLOG.md` is the project's **permanent parking lot**: ideas, findings, and
wishes that are not yet planned. It is not tied to any initiative — initiatives
(including the refactor) come and go; the backlog stays. Intake and triage are
governed by the `backlog` skill (`.claude/skills/backlog/SKILL.md`); the essential
rules:

1. **Classify before writing.** Already covered → reference, don't add; bug →
   `BUGS.md`; in scope of the refactor initiative → phase refinement / HB backlog,
   not here; architectural decision → ADR candidate; only the rest lands in the
   backlog. Duplicates are context pollution.
2. **What lives there**: unplanned ideas/findings/wishes only — never bugs, ACs,
   decisions, or current work.
3. **When it updates**: on anything surfacing (immediately, with owner approval);
   on owner-driven reprioritization; on promotion/drop. Order = priority.
4. **Two exits only**: promote (entry leaves — its truth now lives in the plan/
   spec/BUG it became) or drop (delete; git keeps history).
5. **Agent writes only with owner approval** — adding, reordering, promoting, dropping.

Lifecycle: `backlog (unplanned) → planned (superpowers plan with Status) → done`.
`docs/STATE.md` *Next* considers the backlog's top entries alongside the initiative's
own sequence.

## Plugin notes

- Installed: `superpowers@superpowers-marketplace` v6.3.0, user scope.
- A second copy `superpowers@claude-plugins-official` v5.1.0 (project scope) exists and
  must stay **disabled** — one version, one source of process instructions.
- New sessions load the plugin's skills automatically (SessionStart hook).
