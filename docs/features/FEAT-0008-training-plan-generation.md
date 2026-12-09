FEAT-0008 Training Plan Generation

> Rewritten 2026-12-06 to the code (ADR-0014). Retired 2026-12-06 and not reused, as defined in this file: S-0057 …
> S-0062 and AC-0200 … AC-0205 (plan versions, `approvedAt` / `archivedAt`, the `planning` / `active` profile statuses,
> plan cycles and their tables, `WorkoutPlanService.updateContext`, the `plan_creation` phase — never implemented in
> that form or deleted with the graph). The same S and AC numbers were also defined, with other meanings, in FEAT-0009
> and FEAT-0010; those are handled in their files. Superseded by S-0132 … S-0136 and AC-1429 … AC-1432.

User Story

As a registered user, I want the coach to design a workout plan with me and save it once I approve it, so that my
workouts follow it.

Behaviour
- Plans are made in coach mode, in conversation [BR-CONV-019]: the coach asks what it needs in one message (days per
  week, time per session, split), finds catalog exercises with `search_exercises`, proposes the complete plan with its
  reasoning and asks for approval; it refines on feedback. The coach prompt (`infra/ai/prompts/agent/coach.ts`) holds
  this flow; the code holds the checks below.
- `save_plan` stores the plan (`workout_plans`: name, `plan_json`, status) as the user's only active plan
  [BR-TRAINING-046]. `get_plan` returns the active plan; the coach `<context>` also carries it.

Scenarios
• S-0132: Given a registered user asks for a plan, When the coach and the user agree on it and the user approves, Then `save_plan` stores it as the active plan and the reply states "Plan saved" with its name [BR-TRAINING-046]
• S-0133: Given the user already has an active plan, When a new plan is saved, Then the previous one is archived in the same transaction and readers see only the new one [BR-TRAINING-046][INV-TRAINING-001]
• S-0134: Given a plan names an exercise id that is not in the catalog, When `save_plan` runs, Then nothing is saved and the reply lists the unknown ids with catalog candidates
• S-0135: Given a permanent `physical_constraint` fact whose muscle group is a primary muscle of a planned exercise, When `save_plan` runs, Then the plan is refused with a reply quoting the fact; a non-permanent conflict is saved and stated in the reply
• S-0136: Given an active plan, When the user asks about it, Then the coach answers from `get_plan` or its `<context>`, target weights omitted

Acceptance Criteria
• AC-1429: A saved plan has a name, goal, training style, target muscle groups, recovery guidelines, 2–7 session templates with catalog exercises, and at least one progression rule (`SavePlanSchema`)
• AC-1430: A plan is saved only by `save_plan`, which the coach calls after the user's explicit approval; no other route or tool writes plans
• AC-1431: At most one active plan per user at any time [INV-TRAINING-001]
• AC-1432: Planned workouts reference the active plan: a workout started from chat stores the active plan's id or null [BR-TRAINING-054]

API Mapping
• POST /api/bot/chat (coach mode) → `save_plan` / `get_plan` (`infra/agent/tools/plan-tools.ts`, `infra/agent/ops/save-plan.op.ts`) → `IWorkoutPlanRepository.createActiveReplacingOthers()`
• GET /api/app/plan → the active plan for the web app (API_SPEC § 4.6)

Domain Rules Reference
• INV-TRAINING-001, BR-TRAINING-046, BR-TRAINING-054 from docs/domain/training.spec.md
• BR-CONV-019, INV-CONV-008 from docs/domain/conversation.spec.md
