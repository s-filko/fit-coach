# Functionality Inventory — acceptance checklist of the Claude runtime refactor

- Status: draft (written 2026-12-06 from the code on branch `plan/claude-cli-rewrite`, commit `a511abe9`)
- Parent: `docs/superpowers/specs/2026-11-29-claude-runtime-rewrite-proposal.md` (§ 4, § 5),
  plan `docs/superpowers/plans/claude-runtime-r1-workout.md` (D10: every KEEP / REPLACED-BY row must work at T14).
- Method: read from the code (routes, bot handlers, phase specs, tools, domain services, scripts), docs only for intent.

## How to read this

- **Fate**: `KEEP` — same user-visible behaviour through the new runtime/tools; `REPLACED-BY <mechanism>` — the
  behaviour survives through a named proposal mechanism; `DROP-CANDIDATE` — exists only for the old runtime or is
  explicitly deleted by the proposal (§ 5.5 / § 5.7); `DROP` — deleted on this branch (every former `DROP-CANDIDATE`
  row is `DROP` as of 2026-12-06). Nothing user-visible is dropped by this document; undecided
  items are listed in "Open questions for the owner".
- **Where today**: paths relative to `apps/server/src/` unless they start with `bot/` (`apps/bot/`), `webapp/`
  (`apps/webapp/src/`), `scripts/`, `evals/`, `tests/` (all under `apps/server/`) or `deploy/`.
- **Tests** abbreviations: `scn/X` = `apps/server/tests/integration/scenarios/X.integration.test.ts`; `api/X`, `db/X`,
  `svc/X`, `middleware/X` = `tests/integration/{api,database,services,middleware}/X.integration.test.ts`; a bare `X.unit` = the unit test of that
  name in the nearest `__tests__/` folder of the entry file; `bot:X` = `apps/bot/__tests__/X.unit.test.ts`.
- New tool names (`log_sets`, `edit_set`, `start_workout`, …) are those of proposal § 5.5.

## 1. Telegram bot (FI-BOT)

No inline keyboards, callback queries or `web_app` buttons exist in the bot code (checked 2026-12-06); the web app
is reached outside the bot code. Message types handled: text, `/start`, `/clear_context`, `/compact`, voice.

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-BOT-01 | Only private chats are served; in a group the bot answers once per chat (ru/en by Telegram code) and makes no API call | bot/handlers.ts:366 | none | KEEP | bounded set of 1000 noticed chats |
| FI-BOT-02 | Messages of one chat are processed strictly one at a time (client-side queue) | bot/queue.ts:24 | bot:queue | KEEP | server mutex stays the real guarantee (FI-API-05) |
| FI-BOT-03 | User is created/upserted on first contact (Telegram id, username, names, language code); id + profile language cached per sender; a 404 clears the cache and the next message re-registers | bot/handlers.ts:327 | bot:review-handlers, api/user.routes | KEEP | D10/T11: the server resolves the user from the Telegram id instead of a trusted `userId`; the bot-side cache may disappear, behaviour (auto-registration, self-heal) must not |
| FI-BOT-04 | `/start` → coach greeting (sends `hi` to the coach; in onboarding it starts registration) | bot/handlers.ts:429 | scn/greeting-and-edit | KEEP | |
| FI-BOT-05 | Plain text → coach reply | bot/handlers.ts:455 | api/chat.routes | KEEP | |
| FI-BOT-06 | Replies are sent as Telegram HTML; on an entity-parse error the same text is re-sent as plain text | bot/handlers.ts:14 | none | KEEP | coach prompt keeps the Telegram-HTML formatting directive (`infra/ai/prompts/agent/directives.ts`) |
| FI-BOT-07 | An empty coach reply is suppressed (nothing sent) | bot/handlers.ts:436 | none | KEEP | |
| FI-BOT-08 | Typing indicator pulses every 5.5 s while a reply is pending, ceiling 420 s | bot/typing-keepalive.ts | bot:typing-keepalive | KEEP | ceiling tied to server `requestTimeout` |
| FI-BOT-09 | Error replies per server error code (LLM_UNAVAILABLE, THREAD_BUSY, USER_NOT_FOUND, CORE_ERROR, unknown) in the profile language (ru/en) | bot/error-text.ts:58 | bot:error-text | KEEP | subscription limit exhaustion must map to a plain message (proposal § 2.2), never a silent switch |
| FI-BOT-10 | Voice: > 300 s → "too long" notice; < 1 s → "no speech" notice, no download | bot/handlers.ts:172 | bot:handlers.voice | KEEP | |
| FI-BOT-11 | Voice: download retried up to 3 times on network errors, transcribed by the server, transcript sent to the coach as the user's message | bot/handlers.ts:169 | bot:handlers.voice, voice.route.unit | KEEP | STT stays Gemini (proposal § 5.6) |
| FI-BOT-12 | Voice reply = quote of the transcript (expandable > 500 chars, cut at 3500) + coach reply, threaded to the voice note; split in two over 4096 chars; quote alone if the reply is empty; quote precedes the error text on a chat failure | bot/voice.ts | bot:voice, bot:handlers.voice | KEEP | |
| FI-BOT-13 | STT failure → localized notice (NO_SPEECH 422 / STT_UNAVAILABLE), the coach is not called | bot/handlers.ts:201 | bot:handlers.voice | KEEP | |
| FI-BOT-14 | `/clear_context` → conversation context wiped, "Context cleared" reply, note in the transcript | bot/handlers.ts:390 | api/chat.routes | REPLACED-BY closing the open agent session without a note (D15) | route `POST /api/bot/chat/clear-context` kept; system note in the transcript (BR-CONV-021) |
| FI-BOT-15 | `/compact` → "folded into memory" / "nothing to fold" reply | bot/handlers.ts:407 | bot:handlers.compact, chat-compact.route.unit | REPLACED-BY closing the open agent session with its close jobs (D15) | route `POST /api/bot/chat/compact` kept; `compacted` / `nothing_to_compact` (BR-CONV-021) |
| FI-BOT-16 | Polling watchdog exits the process on EFATAL or 10 errors in 2 min so Docker restarts the bot | bot/watchdog.ts:43 | bot:watchdog | KEEP | |
| FI-BOT-17 | Non-text, non-voice messages (photos, files, video notes) are ignored | bot/handlers.ts:455 | none | KEEP | |

## 2. Server routes (FI-API)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-API-01 | `POST /api/bot/user` upsert user by provider id, returns id + profile language | app/routes/user.routes.ts:16 | api/user.routes | KEEP | shape may change (D10) |
| FI-API-02 | `GET /api/bot/user/:id` | app/routes/user.routes.ts:50 | api/user.routes | DROP (D25) | deleted 2026-12-06 (T13d): no caller; the bot names users by Telegram id (BR-USER-029) |
| FI-API-03 | `POST /api/bot/chat` one coach turn → `{content}`; errors return only `{code}` (404/409/500/503) | app/routes/chat.routes.ts:86 | api/chat.routes, api/chat-error-mapping | KEEP | runtime = Agent SDK turn; error mapping becomes SDK error / exit / timeout mapping (proposal § 4 #8) |
| FI-API-04 | Inbound message persisted before the run, survives a failed run; failed run recorded | infra/ai/graph/conversation-run.adapter.ts:97 | scn/failed-run-transcript, api/chat-run-log | KEEP | plan T8 |
| FI-API-05 | Per-user mutex: a second message during a run → 409 THREAD_BUSY | infra/conversation/with-run-mutex.ts:32 | api/chat-concurrency, with-run-mutex.unit | KEEP | mandatory: concurrent resume corrupts a session |
| FI-API-06 | `POST /api/bot/chat/clear-context` | app/routes/chat.routes.ts:22 | api/chat.routes | KEEP (D15) | closes the agent session without a note (BR-CONV-021) |
| FI-API-07 | `POST /api/bot/chat/compact` | app/routes/chat.routes.ts:52 | chat-compact.route.unit | KEEP (D15) | closes the agent session with its close jobs, awaited in the request (BR-CONV-021, BR-CONV-022) |
| FI-API-08 | `POST /api/bot/voice/transcribe` base64 OGG → text; 422 NO_SPEECH, 503 STT_UNAVAILABLE (also when `AISTUDIO_API_KEY` unset) | app/routes/voice.routes.ts:32 | voice.route.unit, gemini-transcriber.unit | KEEP | |
| FI-API-09 | Bot routes authenticated by `X-Api-Key` | app/middlewares/api-key.ts:25 | middleware/auth | KEEP | key authenticates the bot process only after T11 |
| FI-API-10 | Web-app routes authenticated by Telegram `initData` (HMAC + expiry) | app/middlewares/init-data.ts:128 | init-data.unit, middleware/auth | KEEP | |
| FI-API-11 | `GET /api/app/profile` | app/routes/app/profile.routes.ts:25 | middleware/auth | KEEP | |
| FI-API-12 | `GET /api/app/plan` active plan or null | app/routes/app/plan.routes.ts:11 | db/workout-plan.repository | KEEP | |
| FI-API-13 | `GET /api/app/session/active`, `POST /session/start` (planning status), `PATCH /session/:id/plan` (reorder/delete), `POST /session/:id/begin` | app/routes/app/session.routes.ts:88 | svc/training.service | KEEP | the `planning` status stays for the web-app flow (BR-TRAINING-054) |
| FI-API-14 | `POST /session/:id/complete`, `/skip`, `GET /session/:id`, `POST /session/:id/exercise`, `POST /session/:id/set`, `GET /session/history` | app/routes/app/session.routes.ts:162 | svc/training.service | DROP (D25) | deleted 2026-12-06 (T13d): no web-app caller; workout writes are coach tools (BR-TRAINING-052) |
| FI-API-15 | Retired `POST /api/app/plan` and `POST /session/:id/recommend` answer 410 RETIRED | app/routes/app/session.routes.ts:304 | api/app-retired-endpoints | DROP (D25) | deleted 2026-12-06 (T13d): no caller |
| FI-API-16 | `GET /health`, `GET /debug`; `/docs` Swagger UI; static web app under `/public/` | app/plugins/health.plugin.ts:8 | api/server | KEEP (`/health`, `/docs`, `/public/`); `GET /debug` DROP | `GET /debug` redirected to a page calling the non-existent `/api/debug/llm`; removed on this branch. Deploy health check uses `/health` |
| FI-API-17 | Dev endpoints `/test`, `/test-config`, `/test-di`, `/test-profile-save` | app/plugins/test.plugin.ts:12 | none | DROP (D25) | deleted 2026-12-06 (T13d): dev-only, `/test-profile-save` trusted `userId` from the body |
| FI-API-18 | Request timeout 420 s (long plan-creation turns) | app/server.ts:79 | none | KEEP | re-measure after R2; bot typing ceiling follows it |

## 3. Web app (FI-WEB)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-WEB-01 | Tab bar: Plan / Workout / History; default route `/session` | webapp/app/Layout.tsx | none | KEEP | |
| FI-WEB-02 | Profile pill (name, profile fields), expandable | webapp/features/profile/ProfilePill.tsx | none | KEEP | |
| FI-WEB-03 | Plan page shows the active plan saved by the coach | webapp/features/plan/PlanPage.tsx | none | KEEP | plan JSON shape written by `save_plan` must stay readable |
| FI-WEB-04 | Workout page: "Start workout" button creates a session in planning | webapp/features/session/SessionPage.tsx:59 | none | KEEP | open question 5 |
| FI-WEB-05 | Planning view: reorder (drag) and delete (swipe) planned exercises, then "Begin" | webapp/features/session/PlanningView.tsx:65 | none | KEEP | open question 5 |
| FI-WEB-06 | In-progress session, History and Exercises pages are placeholders | webapp/features/history/HistoryPage.tsx | none | KEEP | nothing to preserve beyond the placeholder |

## 4. Onboarding (FI-ONB)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-ONB-01 | New user (profile incomplete) is in onboarding; coach collects age, gender, height, weight, fitness level, goal | infra/ai/graph/phases/registration.spec.ts:29 | scn/harness | REPLACED-BY derived mode "profile incomplete → onboarding" + onboarding prompt | |
| FI-ONB-02 | Field validation: age 10–120, gender male/female, height 100–250 cm, weight 20–300 kg, level beginner/intermediate/advanced, goal 1–100 chars; invalid values not stored, hints returned | domain/user/services/registration.validation.ts:49 | save-profile-fields.tool.unit | KEEP | via `save_profile` |
| FI-ONB-03 | Fields saved incrementally across messages | infra/ai/tools/save-profile-fields.tool.ts:26 | save-profile-fields.tool.unit | KEEP | `save_profile` |
| FI-ONB-04 | Registration completes only with all 6 fields and the user's confirmation of the summary; missing fields named | infra/ai/tools/complete-registration.tool.ts:24 | complete-registration.tool.unit | KEEP | `complete_registration` |
| FI-ONB-05 | After completion the conversation continues to plan creation or chat as the user chooses | infra/ai/tools/complete-registration.tool.ts:70 | complete-registration.tool.unit | REPLACED-BY derived mode (profile complete → coach) | no `toPhase` |
| FI-ONB-06 | Profile language seeded from Telegram language code at account creation | domain/user/services/user.service.ts:34 | svc/user.service | KEEP | |

## 5. Coach conversation and continuity (FI-CHAT)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-CHAT-01 | Free coaching chat with context of profile, facts, active plan presence, last 5 real workouts | infra/ai/graph/phases/chat.spec.ts:40 | scn/harness | REPLACED-BY one coach prompt + `<context>` (proposal § 5.3) | skipped/empty sessions excluded (BUG-031) |
| FI-CHAT-02 | Profile edits in chat (name, age, weight, …) | infra/ai/tools/update-profile.tool.ts:21 | update-profile.tool.unit | KEEP | `save_profile`; today `update_profile` has no range validation — the merged tool validates |
| FI-CHAT-03 | Moving between chat, plan creation and session planning on the user's request, answered in the same turn (hand-off) | infra/ai/tools/request-transition.tool.ts:30 | scn/chat-to-planning-handoff, scn/handoff-failure, handoff.unit | REPLACED-BY one coach mode (no transitions) | `request_transition` deleted (§ 5.5) |
| FI-CHAT-04 | NOW line in the user's timezone; relative day words ("yesterday", weekday) | infra/ai/prompts/blocks/current-time.v1.ts | current-time.v1.unit | KEEP | in the `<context>` part |
| FI-CHAT-05 | Time-gap note: after a pause the coach knows "the user returns after N h" | infra/ai/prompts/blocks/time-gap.v1.ts | time-gap.v1.unit, scn/a-greeting-after-pause | KEEP | in `<context>` |
| FI-CHAT-06 | Greeting rules (first contact, after pause, with an open session) and name usage | infra/ai/prompts/directives/greeting.v1.ts | directives.v1.unit, scn/greeting-and-edit | KEEP | coach prompt |
| FI-CHAT-07 | Fixed system notices: stale session closed → "Your training session has been completed…"; session lost → "could not be resumed" | infra/ai/messages/en.ts | catalog.unit | REPLACED-BY the coach's reply, with the auto-close fact in `<context>` (D25) | stale close: the coach context lists the workout as closed automatically (BR-TRAINING-011); lost session: closed as `missing`, a new one opens (BR-CONV-025) |
| FI-CHAT-08 | Empty model reply → "I couldn't come up with a reply" text | infra/ai/messages/en.ts | catalog.unit | KEEP | |
| FI-CHAT-09 | Tool-error budget exhausted → "Couldn't save the data after several attempts" | infra/ai/messages/en.ts | tool-executor.unit | DROP | error budgets deleted (§ 5.5); tool errors return to the model (G11) |
| FI-CHAT-10 | Coach cannot reveal other users' data; tools scoped to the caller | infra/ai/graph/state.ts | none | KEEP | tool closure over user id (G7) |
| FI-CHAT-11 | Coach does not reveal the operator account or environment | — (new risk) | none | KEEP | G14/G15: `setup-token` + empty config dir; add a guard eval |

## 6. Plan creation (FI-PLAN)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-PLAN-01 | Coach designs a multi-session plan with catalog exercises after discussion | infra/ai/graph/phases/plan-creation.spec.ts:36 | scn/harness | REPLACED-BY coach mode + `save_plan` | p95 317 s today |
| FI-PLAN-02 | Saved only on explicit approval; session templates, recovery guidelines, progression rules required | infra/ai/tools/save-workout-plan.tool.ts:93 | save-workout-plan.tool.unit | KEEP | `save_plan` |
| FI-PLAN-03 | Exercise names checked against the catalog (no invented exercises) | infra/ai/tools/exercise-name-check.ts | exercise-name-check.unit, db/plan-name-check | KEEP | proposal: ids only, unknown id → top-3 candidates |
| FI-PLAN-04 | Permanent constraint facts block conflicting exercises; other conflicts produce an advisory | infra/ai/tools/fact-constraint-guard.ts | fact-constraint-guard.unit | KEEP | tool validation |
| FI-PLAN-05 | One active plan: saving archives the previous one atomically | infra/db/repositories/workout-plan.repository.ts:10 | db/workout-plan.repository | KEEP | |
| FI-PLAN-06 | Coach can read the active plan | infra/ai/prompts/blocks/session-planning-active-plan.v2.ts | session-planning-active-plan.v2.unit | KEEP | `get_plan` |

## 7. Session planning and start (FI-SPL)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-SPL-01 | "What today": coach proposes today's session from the active plan, recent history and recovery timeline | infra/ai/graph/phases/session-planning.spec.ts:68 | session-planning-context.builder.unit, session-planning-blocks.v1.unit | REPLACED-BY coach mode with plan + dated history in `<context>` | |
| FI-SPL-02 | Workout starts only on explicit approval, with the session plan (exercises, targets) stored on the session | infra/ai/tools/start-training-session.tool.ts:53 | start-training-session.tool.unit | KEEP | `start_workout` is the only start (§ 5.5) |
| FI-SPL-03 | Optional place recorded at start only if the user named it | infra/ai/tools/start-training-session.tool.ts:53 | start-training-session.tool.unit | KEEP | arg of `start_workout` |
| FI-SPL-04 | Constraint guard + name check at start | infra/ai/tools/start-training-session.tool.ts:16 | start-training-session.tool.unit | KEEP | |
| FI-SPL-05 | At most one active session per user (unique index) | domain/training/services/training.service.ts:97 | db/one-active-session-migration | KEEP | |
| FI-SPL-06 | Sets can be logged when the user starts training without formal planning (planning-phase logging) | infra/ai/graph/phases/session-planning.spec.ts:68 | scn/planning-set-logging | REPLACED-BY `start_workout` + `log_sets` in one turn | |

## 8. Workout logging (FI-WRK)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-WRK-01 | Log strength sets (reps + kg) by exercise id or name; set number computed | infra/ai/tools/log-set.tool.ts:27 | log-set.tool.unit, svc/log-set, scn/b-full-workout | KEEP | `log_sets(sets[])`, ids only |
| FI-WRK-02 | Several sets reported in one message are stored in the stated order | infra/ai/graph/phases/training.spec.ts:79 | svc/tool-ordering.repro | REPLACED-BY one `log_sets` array call (G5) | priority table, `order`, batch dedup deleted |
| FI-WRK-03 | Warm-up vs working sets: warm-up only on the user's own words; warm-ups excluded from working-set stats | domain/training/sets.ts:10 | scn/set-kind, training-service-set-kind.unit | KEEP | |
| FI-WRK-04 | Dumbbell/kettlebell weight is per hand by default; "total" only when stated | infra/ai/tools/log-set.tool.ts:207 | log-set.weight-input.unit, scn/t1-weight-logging-journeys | KEEP | |
| FI-WRK-05 | Weight mode by exercise: weighted needs a weight (coach asks), bodyweight with optional added load | domain/training/weight-mode.ts:10 | training-service-weight-mode.unit, db/exercise-weight-mode | KEEP | |
| FI-WRK-06 | Isometric holds stored as duration, never reps | domain/training/services/training.service.ts:341 | scn/isometric-hold, training-service-isometric.unit | KEEP | |
| FI-WRK-07 | Cardio duration (bike), cardio distance (+ optional duration, incline 0–30 %) | infra/ai/tools/log-set.tool.ts:27 | log-set.tool.unit | KEEP | |
| FI-WRK-08 | RPE 1–10 rounded to 0.5, or mapped from "reps left in reserve" answer | infra/ai/tools/log-set.tool.ts:39 | log-set.tool.unit | KEEP | |
| FI-WRK-09 | Per-set user comment (feedback) | infra/ai/tools/log-set.tool.ts:27 | log-set.tool.unit | KEEP | |
| FI-WRK-10 | Retro timestamps: sets reported after > 2 h idle on a session with sets are stamped last activity + 5 min and do not move the activity clock; a late first set is live | domain/training/session-timing.ts:34 | scn/retro-timestamps, scn/c-catch-up-logging, session-timing.unit | KEEP | |
| FI-WRK-11 | Logging a different exercise switches the current one; the previous ends completed (has sets) or skipped (none); the coach reports its summary | domain/training/services/training.service.ts:178 | training-service-log-set-with-context.unit | REPLACED-BY status derived from sets (D3) + `# Today` snapshot reply | |
| FI-WRK-12 | "Done with this exercise" marks the current exercise completed | infra/ai/tools/complete-current-exercise.tool.ts:18 | complete-current-exercise.tool.unit | REPLACED-BY derived status (D3) | tool deleted (§ 5.5) |
| FI-WRK-13 | Write replies state the stored truth (`Set N logged — name: …`, retro/warm-up marks) | infra/ai/tools/log-set.tool.ts:96 | log-set.tool.unit | REPLACED-BY `# Today` snapshot returned by every write tool (T4) | |
| FI-WRK-14 | `# Today` / `# History` context: today's sets, previous performances, loads used, warm-up habit, trends, facts reported today | infra/ai/prompts/blocks/training-facts.ts:134 | training-facts.unit, today-snapshot.unit | KEEP | plan T4/T6 |
| FI-WRK-15 | Load recommendation for the next set from history; coach asks when unknown | infra/ai/prompts/blocks/training-facts.ts:276 | scn/n-load-weight-recommendation, scn/overlapping-load | KEEP | prompt + context |
| FI-WRK-16 | Recoverable set errors: the coach re-asks instead of a false "logged" | infra/ai/tools/set-preconditions.ts | scn/set-error-recovery, training-tool-rejection.unit | KEEP | tool `isError` replies (G11); set-preconditions file itself deleted |
| FI-WRK-17 | Audit log line per stored set | infra/ai/tools/log-set.tool.ts:100 | none | KEEP | |

## 9. Edits and deletes (FI-EDIT)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-EDIT-01 | Correct the last set of an exercise (weight, reps, RPE, feedback, cardio fields; add missing duration) | infra/ai/tools/update-last-set.tool.ts:22 | update-last-set.tool.unit, training-service-update-last-set.unit | REPLACED-BY `edit_set` by exercise + set number | |
| FI-EDIT-02 | Correct any set by number in the current workout | domain/training/services/training.service.ts:535 | training-service-update-set.unit, scn/set-edit | KEEP | T3, `edit_set` |
| FI-EDIT-03 | Delete the last N (1–10) sets of an exercise | infra/ai/tools/delete-last-sets.tool.ts:20 | delete-last-sets.tool.unit | REPLACED-BY `delete_set` (repeated per set) | |
| FI-EDIT-04 | Delete a set by number | domain/training/services/training.service.ts:623 | scn/set-edit | KEEP | `delete_set` |
| FI-EDIT-05 | Last finished workout: view its sets, add / update / delete a set; it stays finished; an exercise not in it is added | infra/ai/tools/edit-last-workout.tool.ts:90 | edit-last-workout.tool.unit, svc/edit-last-workout, training-service-edit-finished.unit, scn/review-training | REPLACED-BY `log_sets` / `edit_set` / `delete_set` with a past `sessionId` + `get_history` | today only the last finished workout; available in chat, planning, training |
| FI-EDIT-06 | Set type (warm-up/working, per-hand basis) kept consistent on edit | domain/training/services/training.service.ts:501 | training-service-set-kind.unit | KEEP | one converter (`toSetData`) replaces three paths (§ 3 debt) |
| FI-EDIT-07 | Sets of another user's session are unreachable | domain/training/services/training.service.ts:623 | scn/set-edit | KEEP | |

## 10. Finish, stale close, place, skipped items (FI-FIN)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-FIN-01 | Finish on the user's confirmation, with optional feedback; duration computed; completion never before start | infra/ai/tools/finish-training.tool.ts:19 | finish-training.tool.unit, session-timing.unit | KEEP | `finish_workout` |
| FI-FIN-02 | Finishing a stale session stamps completion at the last activity | infra/ai/tools/finish-training.tool.ts:19 | finish-training.tool.unit | KEEP | |
| FI-FIN-03 | Planned exercises never touched are recorded as skipped; in-progress exercises with no sets end skipped | domain/training/services/training.service.ts:738 | scn/bug-042-skipped-plan-items, training-service-finish-reconcile.unit | KEEP | |
| FI-FIN-04 | Stale auto-close: an in-progress session idle > 2 h is closed (reason `timeout`, completed at last activity, reconciled) on the user's next message / session read, and the user is told | domain/training/services/training.service.ts:712 | scn/stale-session-autoclose, stale-session-autoclose.unit | KEEP | the coach turn reads `getActiveSession`, which auto-closes first (BR-TRAINING-011); `findTimedOut` is per user |
| FI-FIN-05 | Change today's place after start ("I'm in another gym today") | infra/ai/tools/set-session-place.tool.ts:24 | set-session-place.tool.unit | KEEP (D18, D25) | `set_place` workout tool; `start_workout` also takes the place |
| FI-FIN-06 | After finishing, the conversation returns to normal coaching | infra/ai/graph/handlers/session-lifecycle.handler.ts:15 | scn/b-full-workout | REPLACED-BY derived mode + coach session rollover after a workout | |

## 11. Exercise catalog, search, history (FI-EX)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-EX-01 | Semantic exercise search (local MiniLM embeddings + pgvector) with category / equipment / muscle filters | infra/ai/tools/search-exercises.tool.ts:54 | search-exercises.tool.unit, embedding.service.unit | KEEP | add similarity floor (BUG-048/054) |
| FI-EX-02 | Name → exercise auto-resolve when the model passes a name | domain/training/services/training.service.ts:677 | training-service-hardening.unit | REPLACED-BY ids only; unknown id → error with top-3 candidates | |
| FI-EX-03 | Exercise history: up to 5 dated past performances with sets; "not in the records" is not an error | infra/ai/tools/get-exercise-history.tool.ts:40 | get-exercise-history.tool.unit, scn/exercise-history-lookup, scn/previous-session | KEEP | `get_history`; today only in the training phase, new in coach mode too |
| FI-EX-04 | Catalog seeding + embeddings, workout seeding | infra/db/seeds/exercises.seed.ts | scn/scenario-world-seed | KEEP | |

## 12. User facts (FI-FACT) — owner-gated area

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-FACT-01 | Coach saves / corrects facts the user states, with durability: permanent, long_term (review in 14–182 days + phase note), short (TTL 1–14 days, on expiry forget / ask once) | infra/ai/tools/manage-fact.tool.ts:101 | manage-fact.tool.unit, fact-lifecycle.unit, scn/fact-lifecycle | KEEP | `manage_fact` |
| FI-FACT-02 | Permanent gate: permanent only on explicit statement or ≥ 3 confirmations, else rejected | domain/user/services/fact-lifecycle.ts:35 | fact-lifecycle.unit | KEEP | |
| FI-FACT-03 | Retract ("no longer true") and delete ("forget it") by id or by query; ambiguous query returns candidate ids; closed facts are not resurrected by old statements | infra/ai/tools/manage-fact.tool.ts:154 | manage-fact.tool.unit, fact-query.unit, scn/review-memory-delete | KEEP | |
| FI-FACT-04 | "What do you remember about me": list by category with durability, confirmations, date, verbatim source quote; archived facts with reason on request | infra/ai/tools/list-facts.tool.ts:59 | list-facts.tool.unit, db/user-facts.repository | KEEP | `list_facts` |
| FI-FACT-05 | Active non-expired facts (cap 50) in every turn's context; facts reported today shown in `# Today` | infra/db/repositories/user-facts.repository.ts:83 | user-facts.v2.unit, user-facts.scenario.unit | KEEP | rendered once (today twice, § 4 #5) |
| FI-FACT-06 | Automatic fact extraction from conversation episodes (add / confirm / update / retract) with a verifier model call | infra/ai/graph/nodes/compact.node.ts:117 | compact.node.unit, verify-fact-operations.unit | REPLACED-BY session-close facts job with a verbatim-quote check in code (D13) | no verifier call; `manage_fact` stays for facts asked in conversation (BR-CONV-023) |
| FI-FACT-07 | Expiry: short facts past TTL archived (`forget`) or asked about once (`ask_once`) | infra/ai/course-check/course-check.step.ts:93 | course-check.step.unit, scn/fact-lifecycle | REPLACED-BY expiry at context build + `Due for review` (D14) | BR-CONV-026 |
| FI-FACT-08 | Long-term facts: coach asks on the review date | infra/ai/course-check/course-check.step.ts:93 | course-check.step.unit | REPLACED-BY `Due for review` line, raised once (D14) | BR-CONV-026; not confirmed within 7 days after it was raised → archived as expired, a confirmation sets a new review date (D39, 2026-12-06) |

## 13. Language and time (FI-LANG)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-LANG-01 | Coach replies in the profile language, never switches because one message is in another language | infra/ai/prompts/directives/language.v2.ts | language.v2.unit | KEEP | prompt is English; replies follow profile |
| FI-LANG-02 | Explicit "switch to English/Russian" changes the profile language (ru/en) | infra/ai/tools/set-language.tool.ts:24 | set-language.tool.unit | KEEP | merged into `save_profile` |
| FI-LANG-03 | User sets timezone (IANA, validated) | infra/ai/tools/timezone.tool.ts:19 | none | KEEP | merged into `save_profile` |
| FI-LANG-04 | Dates in context shown relative and in the user's timezone | infra/ai/prompts/blocks/training-facts.ts:134 | training-facts.unit | KEEP | |

## 14. Memory, compaction, course check (FI-MEM)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-MEM-01 | Conversation continues across messages within an episode (last turns verbatim) | infra/ai/graph/nodes/compact.ts:130 | chat-continuity.repro.unit | REPLACED-BY agent session `resume` (D2) | |
| FI-MEM-02 | After a 3 h gap the previous episode is summarised; the last 3 summaries ride in context, so the coach recalls earlier conversations | infra/ai/prompts/blocks/episode-summaries.v2.ts:47 | episode-memory.integration.unit, episode-summaries.v2.unit | REPLACED-BY session rollover + episode note job, chat-only sessions included (D16) | last 3 notes in the coach `<context>` (BR-CONV-020, BR-CONV-022) |
| FI-MEM-03 | Budget-driven compaction of long threads | infra/ai/context/budget.ts | compact.node.unit, compaction-deferral.unit | DROP | deleted (§ 5.7); runtime auto-compaction is the in-session net |
| FI-MEM-04 | Course check: once-per-change model call producing a directive (current course, constraints, questions, suspect facts) | infra/ai/course-check/course-check.step.ts:93 | course-check.step.unit, course-check.graph.unit | DROP | deleted (plan D9); its fact effects are FI-FACT-07/08 |
| FI-MEM-05 | Prompt caching across turns | infra/ai/context/cache-breakpoints.ts | prompt-cache-prefix.unit | REPLACED-BY runtime prompt cache (G3, 1 h TTL on subscription) | |
| FI-MEM-06 | LangGraph checkpoint state per user | infra/ai/graph/conversation.graph.ts | conversation.graph.unit | DROP | tables dropped by migration (T13) |
| FI-MEM-07 | Legacy summary import for old threads | infra/conversation/drizzle-summary.service.ts:75 | drizzle-summary.service.unit | DROP | old runtime only |

## 15. Background and scheduled behaviour (FI-BG)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-BG-01 | No timers in the server: stale close and fact expiry run on the user's next turn | infra/ai/graph/nodes/prepare.node.ts:44 | review-prepare.unit | KEEP | turn service runs stale close first |
| FI-BG-02 | Nightly prune of `llm_calls` payloads (owner-installed cron) | infra/db/scripts/prune-llm-calls.ts:102 | prune-llm-calls.unit, db/prune-llm-calls | KEEP | |
| FI-BG-03 | Nightly prune of checkpoints; orphan checkpoint cleanup | infra/db/scripts/prune-checkpoints.ts:151 | prune-checkpoints.unit, db/prune-checkpoints | DROP | checkpointer deleted |
| FI-BG-04 | Pre-deploy DB backup, migrations before start, health check | deploy/deploy.sh | none | KEEP | add agent config volume (T9, owner-gated) |

## 16. Audit trail (FI-AUD)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-AUD-01 | `conversation_turns`: every human / assistant / tool / system-note turn in order | infra/conversation/drizzle-transcript.service.ts:91 | svc/transcript-order, drizzle-transcript.service.unit | KEEP | transcript of record (§ 5.3); an executed tool use carried by an abandoned attempt (its tool result arrived) gets its `tool_call` row before its `tool_result` row (2026-12-06) |
| FI-AUD-02 | `conversation_runs`: one row per turn (phase, model, tokens incl. cache, latency, tool calls, outcome / error cause) | infra/conversation/drizzle-conversation-run.service.ts:4 | scn/run-error-cause, svc/conversation-run-cache-rollup | KEEP | audit importer from the SDK stream (T8) |
| FI-AUD-03 | `llm_calls`: request, response, usage, latency, error per model call | infra/ai/llm-call-recorder.ts | svc/llm-call-recorder, llm-call-recorder.unit | REPLACED-BY audit importer, one row per API call, jobs included (D27) | INV-LLM-008; job rows carry `llm_calls.job`; an API attempt the CLI abandoned and retried is a row of its own, `output_tokens` null, recording the tool uses it delivered (2026-12-06); a call still open when the turn fails is recorded the same way (2026-12-09) |
| FI-AUD-04 | `prompt_blobs`: system prompts stored once by hash | infra/db/prompt-blobs.ts:17 | db/conversation-transcript-summary | REPLACED-BY system prompt hash per call (T8) | |
| FI-AUD-05 | Cache-break attribution columns and warn log "Prompt cache break" | infra/ai/llm-call-recorder.ts | cache-break-attribution.unit, svc/cache-break-guard | DROP | provider breakpoint code deleted |
| FI-AUD-06 | Raw HTTP request/response of every model call kept 14 days | not implemented (plan `raw-llm-exchange`, planned) | none | DROP (D24) | the raw HTTP request is not exposed by the SDK; `llm_calls` stores response, request id, input delta, usage (INV-LLM-008) |
| FI-AUD-07 | `conversation_summaries` rows | infra/conversation/drizzle-summary.service.ts:54 | drizzle-summary.service.unit | REPLACED-BY episode notes (FI-MEM-02) | |

## 17. Owner scripts and evals (FI-OPS)

| ID | Capability | Where today | Tests | Fate | Notes |
|---|---|---|---|---|---|
| FI-OPS-01 | `npm run cache-report -- <userId> <from> <to>`: hit rate, cost split | scripts/cache-report.ts | svc/cache-report | KEEP | tokens from `llm_calls`, cost from `conversation_runs.cost_usd`; break classes went with FI-AUD-05 |
| FI-OPS-02 | `npm run print-transcript -- --run/--session` | scripts/print-transcript.ts | svc/print-transcript, transcript-formatter.unit | KEEP | |
| FI-OPS-03 | `npm run print-training-request`: offline print of the training request | scripts/print-training-request.ts | training-request.size.unit | REPLACED-BY print of the agent turn message (T6) | |
| FI-OPS-04 | `scripts/probe-fact-verifier.ts` live verifier probe | scripts/probe-fact-verifier.ts | none | DROP (D13) | verifier deleted; the facts job's quote check is code |
| FI-OPS-05 | `npm run evals` L0/L1/L3 scenarios, baselines, world seeding, DB assertions; `npm run smoke` | evals/run.ts | evals/levels/__tests__ | REPLACED-BY the live harness `evals/live` (`npm run evals`, `npm run smoke`) | `evals/run.ts`, the L0/L1/L3 levels and baselines deleted; the live harness runs scenarios against `fitcoach_live_test` with the real model |
| FI-OPS-06 | `npm run judge:coach-quality` | evals/judge/coach-quality-judge.ts | none | KEEP | |
| FI-OPS-07 | `npm run evals:export` redacted runs → draft cases | evals/export.ts | none | KEEP | reads the new audit rows |
| FI-OPS-08 | `npm run evals:ledger` (Z.AI quota) and `backfill:sidecars` | evals/ledger.ts | none | DROP | deleted (provider-specific quota ledger and graph request sidecars) |
| FI-OPS-09 | `npm run db:sync` user data between envs; `stamp-baseline` | infra/db/scripts/sync-user-data.ts | none | KEEP | `db:sync` copies conversation turns and `agent_sessions` |

## Open questions for the owner

1. **Facts extraction trigger** (proposal § 9 item 3, FI-FACT-06): post-episode background job with structured output,
   or `manage_fact` in conversation only? Does the verifier call survive (FI-OPS-04)?
2. **Fact check-ins without course check** (FI-FACT-07/08): who asks the one `ask_once` question after a short fact
   expires, and the review-date question for long-term facts — rendered as a due item in `<context>`, or dropped?
3. **`/compact` command** (FI-BOT-15, FI-API-07): keep as "end the coach session now and write the episode note", or
   remove the command?
4. **Chat-only memory across gaps** (FI-MEM-02): the proposal writes an episode note only after a workout; should a
   coach session that ends by gap also get a note, so chat-only conversations are still recalled?
5. **Web-app planning flow** (FI-API-13, FI-WEB-04/05): the proposal removes the `planning` status; keep it for the web
   app's start → reorder → begin, or redesign those screens?
6. **Place change after start** (FI-FIN-05): `set_session_place` has no § 5.5 equivalent; add a place field to an
   existing tool, or accept start-only place?
7. **Prod route** (proposal § 9 item 6): prod stays on Gemini until R3, or moves with dev; prod has other users only
   via an API key.
8. **Retired and caller-less endpoints** (FI-API-02, FI-API-14, FI-API-15): keep, or remove under D10?

## Decisions on the open questions (2026-12-06)

Taken under the owner's goal order of 2026-12-06 (the implementer decides); recorded as D13–D20 in
`docs/superpowers/plans/claude-runtime-r1-workout.md` § 0: facts extraction by a post-session job with quote check
(1), expiry and review dates through a `Due for review` context line (2), `/compact` kept as session close + note
(3), chat-only sessions also get a note (4), `planning` status kept for the web app (5), `set_place` kept (6), prod
untouched until the owner decides (7), uncalled routes deleted with evidence (8).
