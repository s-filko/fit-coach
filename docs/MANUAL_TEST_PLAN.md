# FitCoach — Manual End-to-End Test Plan

> **IMPORTANT — KEEP THIS DOCUMENT CURRENT**
>
> Update this plan whenever new API endpoints, coach modes, coach tools, or
> DB schema changes are introduced. Any agent executing this plan needs the full context
> contained here — do not rely on implicit knowledge.
>
> Owner: any engineer touching API routes, training domain, or the conversation runtime.
>
> **Bug tracking:** All bugs found during test runs go into [`docs/BUGS.md`](BUGS.md).
> Every run must end with a bug report section — see the protocol at the bottom of this file.

---

## Prerequisites

### Server

```bash
cd apps/server && npm run dev
# Server runs on http://localhost:3000
```

### Environment variables (apps/server/.env)

```
BOT_API_KEY=dev-key
DB_HOST=localhost
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=postgres
DB_NAME=fitcoach_dev
```

### API key header (used in every /api/\* request)

```
X-Api-Key: dev-key
```

### DB verification queries

All SQL runs against `fitcoach_dev`. Use psql:

```bash
psql -U postgres -d fitcoach_dev
```

### How to get exercise IDs (needed throughout tests)

```sql
SELECT id, name, exercise_type FROM exercises
WHERE name IN ('Barbell Bench Press','Barbell Back Squat','Pull-ups','Running')
ORDER BY name;
```

Note the IDs — referred to as `$BENCH_ID`, `$SQUAT_ID`, `$PULLUP_ID`, `$RUN_ID` below.

---

## Architecture Quick Reference

| Layer               | Notes                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| POST /api/bot/user  | Create/upsert user by provider; answers the profile language                                     |
| POST /api/bot/chat  | Every coach turn (onboarding, coach, workout), body `{ telegramId, message }`                     |
| Coach modes         | `onboarding` → `coach` ⇄ `workout`, derived from the user's state on every turn                  |
| Workout tools       | `log_sets`, `edit_set`, `delete_set`, `get_today`, `get_history`, `search_exercises`, `finish_workout`, `manage_fact`, `list_facts`, `set_place`, `save_profile` |
| Coach tools         | `save_profile`, `manage_fact`, `list_facts`, `search_exercises`, `save_plan`, `get_plan`, `start_workout`, set tools for past workouts |
| Session lifecycle   | `planning` → `in_progress` → `completed` / `skipped`                                             |
| Exercise lifecycle  | `pending` → `in_progress` → `completed` / `skipped`                                              |

---

## SCENARIO 1 — User Registration

### 1.1 Create user via API

**Request:**

```bash
curl -s -X POST http://localhost:3000/api/bot/user \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: dev-key" \
  -d '{
    "provider": "telegram",
    "providerUserId": "100000001",
    "username": "testcoach",
    "firstName": "Alex",
    "lastName": "Tester",
    "languageCode": "en"
  }' | jq .
```

**Expected response:**

```json
{
  "data": { "languageCode": "en" }
}
```

**Save the Telegram id (the bot routes name the user by it) and look up the internal id for SQL:**

```bash
TELEGRAM_ID=100000001
```

```sql
SELECT user_id FROM user_accounts WHERE provider = 'telegram' AND provider_user_id = '100000001';
-- USER_ID = this value (used in the SQL checks below)
```

**DB verification:**

```sql
SELECT id, username, first_name, profile_status
FROM users WHERE id = '<USER_ID>';
-- Expected: profile_status = 'registration'

SELECT provider, provider_user_id
FROM user_accounts WHERE user_id = '<USER_ID>';
-- Expected: provider='telegram', provider_user_id='100000001'
```

---

### 1.2 Complete registration via chat

The bot guides the user through registration when `profile_status = 'registration'`.
Send each message and verify the bot collects required fields.

**Step 1 — Start chat (triggers registration flow):**

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Hi\"}" | jq .data.content
```

**Expected:** Bot asks for age/gender/height/weight/fitness level/goal.

**Step 2 — Provide profile data (adjust to match bot's questions):**

```bash
# Age
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"28\"}" | jq .data.content

# Gender
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"male\"}" | jq .data.content

# Height
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"180\"}" | jq .data.content

# Weight
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"80\"}" | jq .data.content

# Fitness level
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"intermediate\"}" | jq .data.content

# Fitness goal
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"build muscle and improve strength\"}" | jq .data.content
```

**DB verification (after registration complete):**

```sql
SELECT profile_status, age, gender, height, weight, fitness_level, fitness_goal
FROM users WHERE id = '<USER_ID>';
-- Expected: profile_status = 'complete', all fields populated
```

---

## SCENARIO 2 — Workout Plan Creation

### 2.1 Request a workout plan

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"I want to create a workout plan\"}" | jq .data.content
```

**Expected:** The coach (coach mode) asks questions or proposes a plan; it saves it with `save_plan` only after approval.

### 2.2 Confirm the plan

Engage with the bot's plan creation questions. When plan is confirmed:

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Yes, this plan looks good, save it\"}" | jq .data.content
```

**DB verification:**

```sql
SELECT id, name, status
FROM workout_plans WHERE user_id = '<USER_ID>' ORDER BY created_at DESC LIMIT 1;
-- Expected: status = 'active', plan_json contains sessionTemplates array
```

Save the plan id:

```bash
PLAN_ID="<uuid from query>"
```

---

## SCENARIO 3 — Full Training Session (Happy Path)

### 3.1 Start a training session

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"I want to train today\"}" | jq .data.content
```

**Expected:** The coach asks about available time/energy/mood or proposes today's workout.

### 3.2 Confirm session

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Looks good, let's start\"}" | jq .data.content
```

**Expected:** The coach calls `start_workout` and confirms the start; the next turn runs in workout mode.

**DB verification:**

```sql
SELECT id, status, session_key, session_plan_json->>'sessionName' AS session_name
FROM workout_sessions
WHERE user_id = '<USER_ID>' AND status = 'in_progress'
ORDER BY created_at DESC LIMIT 1;
-- Expected: status = 'in_progress', session_plan_json populated
```

Save session id:

```bash
SESSION_ID="<uuid from query>"
```

---

### 3.3 Log first exercise — Set 1

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Bench press set 1 done: 10 reps at 80kg, RPE 7\"}" | jq .data.content
```

**Expected response contains:** `"Set 1 logged: 10 reps @ 80 kg | RPE 7"`

**DB verification:**

```sql
SELECT se.exercise_id, se.status, ss.set_number, ss.set_data, ss.rpe
FROM session_exercises se
JOIN session_sets ss ON ss.session_exercise_id = se.id
WHERE se.session_id = '<SESSION_ID>'
ORDER BY ss.set_number;
-- Expected: 1 row, set_data->>'reps' = '10', set_data->>'weight' = '80', rpe = 7
```

---

### 3.4 Log Set 2 and Set 3 in one message (bulk logging)

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Did two more sets: set 2 was 8 reps at 82.5kg RPE 8, set 3 was 8 reps at 82.5kg RPE 9\"}" | jq .data.content
```

**Expected:** Bot logs both sets. Response confirms Set 2 and Set 3.
**Critical check:** LLM must use `order` field (order=1 for set 2, order=2 for set 3) so they execute in order.

**DB verification:**

```sql
SELECT ss.set_number, ss.set_data, ss.rpe
FROM session_exercises se
JOIN session_sets ss ON ss.session_exercise_id = se.id
WHERE se.session_id = '<SESSION_ID>'
ORDER BY ss.set_number;
-- Expected: 3 rows, set_number 1,2,3 with correct weights and rpe values
```

---

### 3.5 Move to next exercise

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Done with bench press, moving to squats\"}" | jq .data.content
```

**Expected:** The coach acknowledges and names the next exercise. There is no exercise-completion tool: an exercise is closed when a set of another exercise is logged, or at finish.

**DB verification:**

```sql
SELECT exercise_id, status FROM session_exercises WHERE session_id = '<SESSION_ID>' ORDER BY order_index;
-- Expected (after the first squat set in 3.6): first exercise status = 'completed', squat = 'in_progress'
```

---

### 3.6 Log squat sets

```bash
# Set 1
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Squat set 1: 5 reps at 100kg\"}" | jq .data.content

# Set 2
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Set 2: 5 reps 100kg\"}" | jq .data.content
```

---

### 3.7 Finish training

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"I'm done for today, great session!\"}" | jq .data.content
```

**Expected:** The coach calls `finish_workout`, confirms the workout is complete with a short recap.

**DB verification:**

```sql
SELECT status, completed_at, duration_minutes
FROM workout_sessions WHERE id = '<SESSION_ID>';
-- Expected: status = 'completed', completed_at IS NOT NULL

SELECT se.exercise_id, se.status, COUNT(ss.id) AS sets_logged
FROM session_exercises se
LEFT JOIN session_sets ss ON ss.session_exercise_id = se.id
WHERE se.session_id = '<SESSION_ID>'
GROUP BY se.exercise_id, se.status;
-- Expected: all exercises completed, correct set counts
```

---

## SCENARIO 4 — Training History

### 4.1 Ask for training history via chat

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Show me my recent training history\"}" | jq .data.content
```

**Expected:** Bot summarises completed sessions with exercises and set counts.

### 4.2 Verify history in DB

```sql
SELECT ws.id, ws.status, ws.completed_at,
       COUNT(DISTINCT se.id) AS exercises,
       COUNT(ss.id) AS total_sets
FROM workout_sessions ws
LEFT JOIN session_exercises se ON se.session_id = ws.id
LEFT JOIN session_sets ss ON ss.session_exercise_id = se.id
WHERE ws.user_id = '<USER_ID>' AND ws.status = 'completed'
GROUP BY ws.id
ORDER BY ws.completed_at DESC;
-- Expected: at least 1 completed session with exercises and sets
```

---

## SCENARIO 5 — Second Training Session (Progressive Overload)

Start another training session after scenario 3. The bot should reference the previous session data in its coaching recommendations.

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Let's train again\"}" | jq .data.content
```

**Expected:** During exercise coaching, bot references previous session performance (last time you did 3×10 @ 80kg, suggesting 82.5kg today).

**DB verification (during training):**

```sql
SELECT ws.id, ws.status FROM workout_sessions
WHERE user_id = '<USER_ID>' AND status = 'in_progress';
-- Expected: exactly 1 active session
```

---

## SCENARIO 6 — ADR-0011 Hardening: Correction Tools

### 6.1 Delete a wrongly logged set

First log a set with wrong weight:

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Set 1 done: 10 reps 60kg\"}" | jq .data.content
```

Then correct it by asking to delete:

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Wait, that was wrong. Delete the last set please\"}" | jq .data.content
```

**Expected:** The coach calls `delete_set` (exercise + set number) and confirms the deletion.

**DB verification:**

```sql
-- Count sets before and after — should be 1 fewer
SELECT COUNT(*) FROM session_sets ss
JOIN session_exercises se ON ss.session_exercise_id = se.id
WHERE se.session_id = '<SESSION_ID>';
```

---

### 6.2 Update a wrongly logged set weight

Log a set with wrong weight:

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Set done: 8 reps at 75kg\"}" | jq .data.content
```

Correct the weight:

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Actually it was 80kg not 75, please correct\"}" | jq .data.content
```

**Expected:** The coach calls `edit_set` (exercise + set number); the reply names the weight before and after.

**DB verification:**

```sql
SELECT ss.set_data FROM session_sets ss
JOIN session_exercises se ON ss.session_exercise_id = se.id
WHERE se.session_id = '<SESSION_ID>'
ORDER BY ss.created_at DESC LIMIT 1;
-- Expected: set_data->>'weight' = '80'
```

---

### 6.3 Auto-complete on exercise switch

Mid-session, log a set for a different exercise:

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Actually I'm doing pull-ups now: set 1, 8 reps\"}" | jq .data.content
```

**Expected:** Response includes "auto-completed" or "auto-skipped" notice for the previous exercise.

**DB verification:**

```sql
SELECT exercise_id, status FROM session_exercises
WHERE session_id = '<SESSION_ID>' ORDER BY order_index;
-- Expected: previous exercise status = 'completed' or 'skipped', new exercise status = 'in_progress'
```

---

## SCENARIO 7 — Negative / Edge Cases

### 7.1 Missing API key → 401

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" \
  -d '{"telegramId": 1, "message": "hi"}' | jq .
```

**Expected:**

```json
{ "error": { "message": "Missing X-Api-Key" } }
```

**Status code:** 401

---

### 7.2 Invalid API key → 403

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: wrong-key" \
  -d '{"telegramId": 1, "message": "hi"}' | jq .
```

**Expected:**

```json
{ "error": { "message": "Invalid API key" } }
```

**Status code:** 403

---

### 7.3 Empty message → 400

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"\"}" | jq .
```

**Expected:** 400 validation error.

---

### 7.4 Unknown Telegram id

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: dev-key" \
  -d '{"telegramId": 999999999, "message": "hi"}' | jq .
```

**Expected:** 404 `{ "error": { "code": "USER_NOT_FOUND" } }`. A body carrying `userId` instead is rejected with 400.

---

### 7.5 Upsert idempotency — same provider user creates only one user

```bash
# Create user first time
curl -s -X POST http://localhost:3000/api/bot/user \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d '{"provider":"telegram","providerUserId":"100000002","firstName":"Dup"}' | jq .data

# Create same user again
curl -s -X POST http://localhost:3000/api/bot/user \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d '{"provider":"telegram","providerUserId":"100000002","firstName":"Dup Updated"}' | jq .data
```

**Expected:** Both calls return 200 (the response carries only `languageCode`). No duplicate in DB.

**DB verification:**

```sql
SELECT COUNT(*) FROM user_accounts
WHERE provider = 'telegram' AND provider_user_id = '100000002';
-- Expected: 1
```

---

### 7.6 Health check

```bash
curl -s http://localhost:3000/health | jq .
```

**Expected:**

```json
{ "status": "ok" }
```

**Status code:** 200

---

## SCENARIO 8 — Conversation History & Context

### 8.1 Verify conversation turns are stored

After any chat exchange:

```sql
SELECT mode, kind, role, LEFT(content, 80) AS content_preview, created_at
FROM conversation_turns
WHERE user_id = '<USER_ID>'
ORDER BY created_at DESC LIMIT 10;
-- Expected: human / ai rows (tool_call / tool_result when tools ran) in the turn's mode
```

### 8.2 Verify context is maintained across messages

Send two related messages:

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"My name is Alex\"}" | jq .data.content

curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"What's my name?\"}" | jq .data.content
```

**Expected:** Second response references "Alex".

### 8.3 Context after an inactivity gap (episode note)

Outside a workout, let the user be inactive for more than 3 hours: the next message closes the open agent session
(rollover) and starts a new one. Then send a message that needs the older context:

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Let's continue with the plan we agreed on\"}" | jq .data.content
```

**Expected:** Continuity is preserved — the closed session got an episode note, and the new session's opening
`<context>` carries the last three notes: the bot recalls topics/decisions from before the gap.

**Numbers must come from tools, not the note:** ask a follow-up like "what weight did I use
last time?" — the bot must take it from its context data or tools, never from a note.

**DB verification:**

```sql
SELECT mode, closed_at, close_reason, note IS NOT NULL AS has_note, jobs_finished_at, jobs_error
FROM agent_sessions WHERE user_id = '<USER_ID>' ORDER BY started_at DESC LIMIT 3;
-- Expected: the previous session closed with close_reason 'gap', a note and jobs_finished_at; one open session

SELECT kind, count(*) FROM conversation_turns
WHERE user_id = '<USER_ID>' AND created_at > now() - interval '1 hour' GROUP BY 1;
-- Expected: human/ai rows, tool_call/tool_result > 0 when tools were used
```

### 8.4 Clear context

```bash
curl -s -X POST http://localhost:3000/api/bot/chat/clear-context \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID}" | jq .
```

**Expected:** `{ "data": { "ok": true } }`. The open agent session is closed without an episode note — the next
message starts a new session: the bot no longer recalls the conversation from before the clear.

**DB verification:** the transcript keeps a `system_note` row (`context_cleared`):

```sql
SELECT kind, role, LEFT(content, 60) AS preview FROM conversation_turns
WHERE user_id = '<USER_ID>' ORDER BY created_at DESC LIMIT 3;
-- Expected: the latest row has kind = 'system_note'
```

---

## SCENARIO 9 — Session Skip

### 9.1 Skip current exercise

During training:

```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" -H "X-Api-Key: dev-key" \
  -d "{\"telegramId\": $TELEGRAM_ID, \"message\": \"Skip bench press today, my shoulder hurts\"}" | jq .data.content
```

**Expected:** The coach acknowledges the skip. There is no skip tool: an exercise with no sets is marked `skipped` when
the workout finishes.

**DB verification:**

```sql
SELECT exercise_id, status, user_feedback FROM session_exercises
WHERE session_id = '<SESSION_ID>'
ORDER BY order_index;
-- Expected (after finish): the skipped exercise has status = 'skipped'
```

---

## Pass / Fail Criteria

| Scenario                  | Pass Condition                                                         |
| ------------------------- | ---------------------------------------------------------------------- |
| S1 — Registration         | `profile_status = 'complete'` in DB after conversation                 |
| S2 — Plan creation        | `workout_plans` row with `status = 'active'` exists                    |
| S3 — Training session     | Session `status = 'completed'`, all sets in DB match what was reported |
| S4 — History              | Bot references previous session data during next session warmup        |
| S5 — Second session       | Bot references previous weights in coaching                            |
| S6.1 — Delete set         | Set count in DB decreases by 1 after delete request                    |
| S6.2 — Update set         | `set_data->>'weight'` corrected in DB                                  |
| S6.3 — Auto-complete      | Previous exercise `status = 'completed'` after exercise switch         |
| S7.1 — No API key         | 401                                                                    |
| S7.2 — Wrong API key      | 403                                                                    |
| S7.3 — Empty message      | 400                                                                    |
| S7.5 — Upsert idempotency | Exactly 1 user_accounts row for same provider+providerUserId           |
| S8 — Context              | Bot remembers information from earlier in conversation                 |
| S8.3 — Context after gap  | After a gap over 3 h the reply shows continuity via the episode note; numbers still come from context data or tools |
| S8.4 — Clear context      | `clear-context` returns ok; next message starts a new session; a `system_note` row in `conversation_turns` |
| S9 — Skip exercise        | `session_exercises.status = 'skipped'`                                 |

---

## SCENARIO 10 — Model-in-the-Loop Checks

These scenarios need the real model. Run them after any change to the workout tools (`apps/server/src/infra/agent/tools/set-tools.ts`, `infra/agent/workout-tools.ts`, `infra/agent/ops/*`) or the workout prompt (`apps/server/src/infra/ai/prompts/agent/workout.ts`). The live harness (`apps/server/evals/live/`, `npm run evals`) automates most of them (LC-11…LC-15).

> For each check: start a fresh training session (Scenario 3.1–3.2), then trigger the scenario described.

### M1 — The coach corrects a wrong weight with edit_set

1. Log a set: `"Set 1 done: 8 reps at 70kg"`
2. Say: `"Wait, it was 75kg not 70"`
3. **Expected:** The coach calls `edit_set`; the reply names before and after. No second `log_sets` call.
4. **Fail if:** response says "Set 2 logged" or DB gains a new set row.

**DB check:**

```sql
SELECT COUNT(*) FROM session_sets ss
JOIN session_exercises se ON ss.session_exercise_id = se.id
WHERE se.session_id = '<SESSION_ID>';
-- Expected: count stays the same (1), weight updated to 75
```

---

### M2 — The coach deletes a phantom set with delete_set

1. Log a set: `"Set done: 10 reps 80kg"`
2. Say: `"That was wrong, I didn't actually do that set, please remove it"`
3. **Expected:** The coach calls `delete_set` for that set and confirms the deletion. No new set logged.
4. **Fail if:** the coach apologises but doesn't call the tool, or calls `log_sets` instead.

**DB check:**

```sql
SELECT COUNT(*) FROM session_sets ss
JOIN session_exercises se ON ss.session_exercise_id = se.id
WHERE se.session_id = '<SESSION_ID>';
-- Expected: 0 sets remaining
```

---

### M3 — The coach does not re-log sets from the conversation

1. Complete a full set logging exchange (e.g. log 2 sets).
2. Send a new unrelated message: `"How am I doing today?"`
3. **Expected:** The coach responds with encouragement or a progress summary. No `log_sets` call.
4. **Fail if:** DB gains new set rows after the unrelated message.

**DB check:**

```sql
SELECT COUNT(*) FROM session_sets ss
JOIN session_exercises se ON ss.session_exercise_id = se.id
WHERE se.session_id = '<SESSION_ID>';
-- Expected: count does not increase after the unrelated message
```

---

### M4 — Switching exercise closes the previous one

1. Log 2 sets for exercise A (e.g. bench press).
2. Say: `"Moving on to squats now — set 1: 100kg × 5"`
3. **Expected:** The coach calls `log_sets` with the squat exerciseId; bench press is closed in the DB.
4. **Fail if:** bench press remains `in_progress` in DB.

**DB check:**

```sql
SELECT exercise_id, status FROM session_exercises
WHERE session_id = '<SESSION_ID>' ORDER BY order_index;
-- Expected: bench press = 'completed', squat = 'in_progress'
```

---

### M5 — Several sets in one message

1. Say: `"Just did 3 sets of bench press: 10@80kg, 8@82.5kg, 7@85kg"`
2. **Expected:** The coach calls `log_sets` with the three sets in one ordered list. Sets appear in DB in that order.
3. **Fail if:** Sets appear in wrong order, or only 1-2 sets are logged.

**DB check:**

```sql
SELECT ss.set_number, ss.set_data FROM session_sets ss
JOIN session_exercises se ON ss.session_exercise_id = se.id
WHERE se.session_id = '<SESSION_ID>'
ORDER BY ss.set_number;
-- Expected: 3 rows in ascending set_number order with correct weights (80, 82.5, 85)
```

---

---

## Bug Reporting Protocol

Every test run must conclude with a **Bug Report** section. This is mandatory — do not skip even if no bugs are found.

### Format for each bug found

Record every bug in [`docs/BUGS.md`](BUGS.md) with the following structure:

**Required fields:**

- **Root cause** — exact line of code or prompt text responsible, not just a symptom description
- **Flow** — step-by-step trace from user action to broken outcome
- **Log evidence** — relevant lines from `logs/server.log` or `logs/bot.log` (use `tail -n N logs/server.log | cat`)
- **DB evidence** — SQL query + result proving the broken state (or confirming no state change when there should be one)
- **Impact** — who is affected, how often, what the user experiences
- **Fix plan** — where to fix (file + line), what change, which layer(s)
- **Regression test** — how to verify the fix did not break and will not regress

### Severity levels

- **Critical** — data loss, silent corruption, security issue, or complete feature failure for all users
- **High** — user-facing error or broken UX flow (e.g. empty response, wrong error message)
- **Medium** — incorrect but non-breaking behaviour (wrong text, missing field)
- **Low** — cosmetic or edge case with minimal user impact

### End-of-run summary table

After all scenarios, produce a summary table:

| Bug ID  | Scenario | Severity | Component                 | Status |
| ------- | -------- | -------- | ------------------------- | ------ |
| BUG-001 | S3.1     | High     | chat.node.ts, handlers.ts | Open   |

If no bugs found, write: "No bugs found in this run."

---

## Changelog

| Date       | Change                                                    | Author       |
| ---------- | --------------------------------------------------------- | ------------ |
| 2026-03-12 | Initial creation — full flow from registration to history | AI assistant |
| 2026-09-18 | S8.3 context after a gap (episode memory), S8.4 clear context | AI assistant |
| 2026-12-06 | Routes, modes, tools and S8.3 rewritten for the Claude Agent SDK runtime | AI assistant |
