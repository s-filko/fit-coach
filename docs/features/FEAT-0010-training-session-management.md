# FEAT-0010 Training Session Management

> Rewritten 2026-12-06 to the Claude Agent SDK runtime (ADR-0014). Business rules are defined only in
> `docs/domain/training.spec.md`. Retired 2026-12-06 and not reused:
> - this file's own definitions of BR-TRAINING-010 … BR-TRAINING-013 (they collided with the domain spec's IDs; the
>   domain spec's meanings stand) and BR-TRAINING-014 … BR-TRAINING-026 and BR-TRAINING-032, which lived only here —
>   014 → INV-TRAINING-002 / BR-TRAINING-054, 015 (user context collection) → none, 016 → BR-TRAINING-051,
>   017 → INV-TRAINING-004, 018 → BR-TRAINING-053, 019 (explicit exercise completion) → status derived from logged
>   sets, 020 → BR-TRAINING-007, 021 → BR-TRAINING-012, 022 / 026 (history query shape) → `get_history` and the coach
>   `<context>`, 023 / 024 → INV-TRAINING-005, 025 (retrospective sessions) → none, 032 → INV-TRAINING-006;
> - S-0104 (a new start auto-closes the active workout — superseded by S-0142), S-0105 (user context stored),
>   S-0108 (session reloaded on every message — superseded by S-0143), S-0109 and S-0110 (explicit "next exercise" and
>   `addExerciseToSession` — superseded by S-0144), S-0115 (retrospective workout created from chat — no tool creates
>   a past workout);
> - AC-0200 … AC-0210 as defined here (no training REST at all, phases, session id in conversation context, user
>   context, session reload per message); AC-0200 … AC-0205 were also defined in FEAT-0008 and are retired there.
>   Superseded by AC-1436 … AC-1440.

## User Story

As a user, I want the coach to suggest today's workout from my plan, history and recovery, log my sets as I report
them, let me correct them, and finish the workout, so that I can train without manual bookkeeping.

## Behaviour

- **Recommendation** (coach mode): the opening `<context>` carries the profile, facts, the active plan, the last 5 real
  workouts, the recovery timeline and the last episode notes [BR-TRAINING-003].
- **Start**: `start_workout` (coach mode) creates the workout `in_progress` with the stated plan and optional place, or
  begins a workout prepared in the web app (`planning`) [BR-TRAINING-054][BR-TRAINING-008]. The next turn runs in
  workout mode [BR-CONV-019].
- **Workout mode** tools: `log_sets` (one call, several sets in order), `edit_set` / `delete_set` by exercise id + set
  number, `get_today`, `get_history`, `search_exercises`, `set_place`, `finish_workout`, fact tools, `save_profile`
  [INV-CONV-008]. Every write replies with the `# Today` snapshot [BR-TRAINING-051][BR-TRAINING-053].
- **Exercise status** is derived from logged sets: logging a different exercise ends the previous one completed (it
  has sets) or skipped (none); finishing records untouched planned exercises as skipped.
- **Finish**: `finish_workout` with optional feedback [BR-TRAINING-012]; a stale workout closes lazily
  [INV-TRAINING-005][BR-TRAINING-011].
- **Past workouts** (coach mode): `log_sets` / `edit_set` / `delete_set` with a `workoutId` of the user's own
  workout [BR-TRAINING-050][BR-TRAINING-049].
- **Web app**: prepares a workout (start in `planning`, reorder/delete planned exercises, begin) [BR-TRAINING-052].

## Scenarios

### Recommendation
- **S-0100**: Given a user with a complete profile and an active plan, When the user asks "What should I do today?", Then the coach proposes a session from the active plan, the last 5 real workouts, the recovery timeline and the current date [BR-TRAINING-003]
- **S-0101**: Given a user with no active plan, When the user asks for a workout, Then the coach says a plan is needed first and offers to create one (coach prompt)
- **S-0102**: Given a recent hard session for some muscle groups, When the user asks for a recommendation, Then the coach takes the recovery timeline into account (advisory; judged by evals, not code)

### Starting
- **S-0103**: Given the user approves the proposed session, When the coach calls `start_workout`, Then a workout `in_progress` is created with started_at, the session plan and the place if named, and the next message runs in workout mode (amended 2026-12-06: no session id is stored in conversation context) [BR-TRAINING-054][BR-CONV-019]
- **S-0142**: Given a workout already `in_progress`, When `start_workout` is called, Then it is refused with the active-session error and nothing changes; given a `planning` workout from the web app, Then `start_workout` begins that one (exercises in the call → refused) [BR-TRAINING-054][INV-TRAINING-002]

### Logging and editing
- **S-0106**: Given a workout in progress, When the user says "Did 10 reps with 50 kg", Then the coach calls `log_sets` for the current exercise and confirms the set from the snapshot [BR-TRAINING-051]
- **S-0107**: Given a set is logged live, When it is saved, Then `last_activity_at` advances [BR-TRAINING-010][INV-TRAINING-004]
- **S-0143**: Given a workout session, When the coach needs the workout's state, Then it uses the opening `<context>` and the latest tool reply's snapshot — the stored state, never chat memory [BR-TRAINING-053]
- **S-0144**: Given the user logs a set of an exercise not yet in the workout, When `log_sets` runs, Then a session exercise is created for it and the previous current exercise ends completed (has sets) or skipped (none) [BR-TRAINING-007]

### Finishing and history
- **S-0111**: Given a workout in progress, When the user confirms they are done, Then `finish_workout` sets status 'completed', completed_at and the duration, untouched planned exercises are recorded as skipped, and the next message runs in coach mode (amended 2026-12-06: no phase or context to clear) [BR-TRAINING-012][INV-TRAINING-006]
- **S-0112**: Given completed workouts, When the user asks about one, Then the coach answers from the recent workouts in its `<context>` or `get_history`
- **S-0113**: Given a workout in progress with `last_activity_at` older than 2 hours, When the user's next message arrives, Then it is closed with status 'completed' and `auto_close_reason='timeout'` [BR-TRAINING-011]
- **S-0114**: Given such an abandoned workout, When the next message arrives, Then completed_at = last_activity_at and the message is answered in coach mode, whose context lists the workout as closed automatically [INV-TRAINING-005]
- **S-0116**: Given completed workouts, When the user asks "Show my last workouts", Then the coach summarises them from its `<context>` (last 5 real workouts)

## Acceptance Criteria

- **AC-1436**: Coach writes to workouts happen only through tools in POST /api/bot/chat; the web app's REST routes only prepare a workout [BR-TRAINING-052]
- **AC-1437**: Workout mode is derived from a workout `in_progress`; no session id is stored in conversation state [BR-CONV-019]
- **AC-1438**: Every write tool replies with that workout's `# Today` snapshot [BR-TRAINING-051][INV-AI-003]
- **AC-1439**: Sessions auto-close after 2 hours of inactivity, lazily at the user's next message (no scheduled job) [INV-TRAINING-005]
- **AC-1440**: Set data is a discriminated union by type (strength, cardio_distance, cardio_duration, functional_reps, isometric, interval) [INV-TRAINING-003]

## API Mapping

- POST /api/bot/chat → coach / workout mode tools (`infra/agent/coach-mcp-server.ts`, `infra/agent/tools/*`)
- /api/app/session/* → web-app preparation (API_SPEC § 4.2 – § 4.5)

## Domain Rules Reference

- `docs/domain/training.spec.md`, `docs/domain/conversation.spec.md`, `docs/domain/ai.spec.md`
