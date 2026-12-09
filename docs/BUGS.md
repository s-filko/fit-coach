# FitCoach — Bug Tracker

> This file tracks bugs found during manual and automated testing.
> Each entry must include: root cause, logs/DB evidence, impact, and fix status.
> Do NOT close a bug without a confirmed fix and regression test.
> **Component paths are as of the bug's time.** The 2026-09-17 refactor (P3) renamed the
> graph layout (subgraphs → PhaseSpecs, router/persist → prepare/route/commit, tools split
> per file under `infra/ai/tools/`) — see `docs/ARCHITECTURE.md` for the current tree.
> On 2026-12-06 the Claude Agent SDK runtime (plan `claude-runtime-r1-workout`) deleted the graph, its phases,
> `infra/ai/tools/` and the LangChain model layer; the agent runtime lives in `infra/agent/`.

---

## BUG-001 — Empty API response when LLM calls `request_transition` without accompanying text

**Status:** Fixed (Phase 1)  
**Severity:** High  
**Found during:** Manual test run 2026-03-12, Scenario 3.1  
**Component:** `apps/server/src/infra/ai/graph/nodes/chat.node.ts`, `apps/bot/handlers.ts`

### Description

When the user sends a message that triggers a phase transition (e.g. "I want to train today"), the chat-phase LLM calls `request_transition` as a tool but returns no accompanying text. The server returns `{ data: { content: "" } }`. The Telegram bot then calls `bot.sendMessage(chatId, "")` which Telegram API rejects with `400 Bad Request: message text is empty`. The bot's catch block sends "Sorry, there was an error while communicating with the coach. Please try again in a minute." to the user.

### Root cause

The chat node prompt instructs the LLM:

```
ALWAYS use this tool — never describe workouts yourself from chat.
```

The LLM interprets this as "call the tool only, no text needed". LangGraph's `extractNode` reads the last `AIMessage.content` which is `""` (tool-only response) and sets `responseMessage = ""`. The API route returns this as-is with no guard.

### Flow

```
User: "I want to train today"
  → chat subgraph agent node
  → LLM calls request_transition({ toPhase: "session_planning" }) — NO text
  → tools node executes request_transition, writes to pendingTransitions
  → agent node re-runs LLM (second call)
  → LLM returns "" (empty, or sometimes another tool-only response)
  → extractNode sets responseMessage = ""
  → API returns { data: { content: "" } }
  → bot calls bot.sendMessage(chatId, "") → Telegram 400 error
  → bot catch: sends "Sorry, there was an error..."
```

### Log evidence

Server log shows `responseLength: 536` on the SECOND call (after the retry message "Let's start training") — meaning the first call that returned `""` produced no log entry for response content, only a `request completed` with `statusCode: 200`.

Bot log would show a Telegram API 400 error on `sendMessage` with empty text, followed by the error fallback message.

### DB evidence

No `conversation_turns` row is written for empty responses — `persist.node.ts` skips persistence when `!responseMessage`. Confirms the response was indeed empty.

### Impact

- **User experience:** User writes "I want to train" and receives "Sorry, there was an error" — high frustration, breaks trust in the product.
- **Reliability:** Affects every first message in a phase transition from chat → session_planning and chat → plan_creation.
- **Silent failure:** Server returns 200 OK, so no alerting fires. The error is invisible at the infrastructure level.

### Additional finding

The problem is wider than `request_transition` in chat phase. At least 6 instances of `responseLength: 0` were found in a single test run, including **training phase** — LLM calls `log_set` (tool-only response) and returns no text. Any tool-only response without accompanying text creates an empty `responseMessage`.

### Fix plan

**Root cause:** LLM treats tool call as sufficient response and omits text. This is a model behavior issue, not a code bug. Two layers:

1. **Prompt fix** — in every subgraph that has tools (chat, session_planning, plan_creation, registration), add rule:
   ```
   When you call a tool, you MUST ALWAYS include a natural text reply in the same message.
   The user cannot see tool calls — they only see your text. Silent tool calls are invisible to them.
   ```

2. **Bot guard** — in `apps/bot/handlers.ts` before `sendHtml` (lines 92 and 128):
   ```typescript
   if (!aiResponse?.trim()) {
     log.warn({ userId, chatId }, 'Empty AI response — skipping send');
     return;
   }
   ```
   This is not a UX fix — it prevents Telegram API 400 errors. The user sees nothing (silence), which is better than "Sorry, there was an error."

3. **Training phase** — resolved architecturally. In the dynamic tools + prompt approach (BUG-008 fix), the prompt restructuring ensures LLM always produces text. If we proceed to Dual LLM (Plan B), the trainer LLM has no tools and always generates text.

### Regression test

After fix: send "I want to train today" — expect a non-empty text response AND `session_planning` phase transition in the same turn. Verify `conversation_turns` row is persisted with non-empty content. Verify no Telegram 400 errors in bot logs.

---

---

## BUG-002 — `skip_exercise` skips the currently `in_progress` exercise, not the named one

**Status:** Fixed (Phase 1 — tool fully removed)  
**Severity:** Medium  
**Found during:** Manual test run 2026-03-12, Scenario 9  
**Component:** `apps/server/src/infra/ai/graph/tools/training.tools.ts`, `apps/server/src/infra/ai/graph/nodes/training.node.ts`

### Description

User asked to skip "Dumbbell Row". The LLM called `skip_exercise` but the exercise that was marked `skipped` was Lat Pulldown (the currently `in_progress` exercise), not Dumbbell Row (the next pending exercise).

### Root cause

The `skip_exercise` tool had no `exercise_id` parameter and always acted on the current `in_progress` exercise.

### Resolution

After analysis, `skip_exercise` was determined to be unnecessary in all practical scenarios:
- If an exercise is `in_progress` with sets logged → user should call `complete_current_exercise`
- If an exercise is `in_progress` with 0 sets → `complete_current_exercise` marks it as `skipped`
- If an exercise is not yet started (only in plan) → no DB record exists and none should be created
- If user wants a different exercise → `log_set` for the new exercise auto-completes the previous one

The `skip_exercise` tool, its service method, prompt references, and test code were fully removed. Skip requests are acknowledged in text via RULE 0 in the training prompt.

---

---

## BUG-003 — Full LLM request payload not logged; impossible to replay empty-response incidents

**Status:** Fixed (Phase 1)  
**Severity:** Medium  
**Found during:** Manual test run 2026-03-12, investigation of BUG-001  
**Component:** `apps/server/src/infra/ai/llm.service.ts`, LangGraph node invocations in `apps/server/src/infra/ai/graph/`

### Description

When a `responseLength: 0` incident occurs (LLM returns empty content), there is no way to replay the exact request to OpenRouter to reproduce or verify the fix. The server logs contain `systemPrompt` and `lastUserMessage` but not the full `messages` array (conversation history). The complete HTTP payload that was sent to OpenRouter is never written to the log.

### Root cause

Two separate LLM invocation paths exist:

1. **`LLMService.generateWithSystemPrompt`** → calls `invokeModel` which builds `httpPayload` and logs it under `'LLM request prepared'` in dev mode.
2. **LangGraph nodes** (chat, training, session-planning subgraphs) → call the LangChain model **directly** via `model.invoke()` or `model.bindTools().invoke()`, bypassing `LLMService.invokeModel` entirely. No `httpPayload` is constructed or logged.

The graph nodes use their own logging (`log.debug('LLM invoke', { systemPrompt, lastUserMessage, historyCount })`) but never log the full messages array.

### Log evidence

```
[14:14:03] DEBUG: LLM response
  module: "llm"
  responseLength: 0       ← empty, but no payload logged
  response: ""
```

`LLM request prepared` message never appears in `logs/server.log` — confirming `httpPayload` path is never reached.

### Impact

- When BUG-001 or any tool-only empty response occurs, it cannot be reproduced deterministically.
- Cannot send the exact same request to OpenRouter to verify whether the bug is prompt-related or model-related.
- Fix verification relies on hope that the model will exhibit the same behavior again.
- Makes debugging of LLM regressions significantly harder in production.

### Fix plan

Centralize LLM payload logging via `LLMLogHandler` in [`model.factory.ts`](apps/server/src/infra/ai/model.factory.ts). This callback is already registered on the shared `ChatOpenAI` instance and receives **all** LLM calls — both graph-based and `LLMService`-based.

In debug mode, log the full replay payload for every LLM call:
- `messages` array (full conversation)
- `tools` (if bound)
- `model` name
- `temperature`
- `replayPayload` — ready-to-send JSON for `curl` to OpenRouter

Format: ndjson in `logs/server.log` (pino), field `replayPayload` containing the complete request. Can be extracted and replayed with:
```bash
cat logs/server.log | jq 'select(.replayPayload) | .replayPayload' > replay.json
curl -X POST https://openrouter.ai/api/v1/chat/completions -H "Authorization: Bearer $KEY" -d @replay.json
```

This is not conditional on empty responses — in debug mode, every call is logged. Weight is not a concern in debug mode. Enables testing the same request with different models.

Files to change:
1. [`model.factory.ts`](apps/server/src/infra/ai/model.factory.ts) — expand `LLMLogHandler` to capture and log full payload

### Regression test

After fix: send any message, verify `logs/server.log` contains a `replayPayload` entry with full messages array. Extract it, send to OpenRouter, verify valid response.

---

---

## BUG-004 — Dead code: `generateStructured`, `AIContextService`, `AI_CONTEXT_SERVICE_TOKEN`

**Status:** Fixed (Phase 1)  
**Severity:** Low  
**Found during:** Manual test investigation 2026-03-12 (BUG-003 root cause analysis)  
**Component:** `apps/server/src/infra/ai/llm.service.ts`, `apps/server/src/domain/ai/ports.ts`

### Description

Three dead code items exist that are defined but never used anywhere:

**1. `LLMService.generateStructured`** (`llm.service.ts` lines 41–106)  
Implemented method + declared in `domain/ai/ports.ts` interface. Zero callers in the codebase. Was likely a precursor to structured JSON output before the graph approach was adopted.

**2. `AIContextService` interface + `AI_CONTEXT_SERVICE_TOKEN`** (`domain/ai/ports.ts` lines 7, 33–37)  
Interface with methods `buildContext`, `extractUserIntent`, `generatePersonalizedResponse`. Never registered, never injected, never called.

**3. `LLMService` itself is on the way out** (`register-infra-services.ts` line 61–62 has a TODO):
```typescript
// TODO: remove LLMService when TrainingService.getNextSessionRecommendation is migrated to graph
```
All 5 graph subgraphs (`chat`, `training`, `session-planning`, `plan-creation`, `registration`) call `getModel().bindTools().invoke()` directly — bypassing `LLMService` entirely. The only remaining caller of `generateWithSystemPrompt` is `TrainingService.getNextSessionRecommendation`.

### Root cause

Evolutionary drift: the architecture migrated from `LLMService`-based invocation to direct `model.invoke()` inside LangGraph nodes (via `model.factory.ts`), but dead code was not cleaned up.

### Impact

- `generateStructured` creates a false impression that structured output goes through `LLMService` — it doesn't.
- `AIContextService` interface adds noise to the domain ports.
- The `invokeModel`/`httpPayload` logging in `LLMService` (referenced in BUG-003 fix plan) will never fire for graph-based calls, making BUG-003 fix incomplete without also addressing graph nodes directly.
- Increases cognitive load when reading the codebase.

### Fix plan

Three options in order of preference:

1. **Delete dead code now** — remove `generateStructured` from `llm.service.ts` and `ports.ts`; remove `AIContextService` and `AI_CONTEXT_SERVICE_TOKEN` from `ports.ts`. Low risk, no behavior change.

2. **Migrate `getNextSessionRecommendation` to graph** (TODO from `register-infra-services.ts`) — after migration, `LLMService` and `generateWithSystemPrompt` can also be deleted. BUG-003 fix (payload logging) then belongs in the graph node, not in `LLMService`.

3. **Keep `LLMService` but route all graph nodes through it** — reverse direction: move logging/retry logic back into a shared service. More work, but centralises observability. Not recommended given current trajectory.

Recommended: do option 1 immediately (safe cleanup), then option 2 as a separate task.

### Regression test

After deletion: `npx tsc --noEmit` must pass with zero errors. No runtime behavior changes.

---

---

## BUG-005 — LLM cannot see exercise history: lookup by session template instead of muscles

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). History is now loaded per exercise id (`infra/agent/context/load-context.ts`), not by `session_key`; the training subgraph is deleted.
**Status before closing:** Open
**Severity:** Critical
**Found during:** Manual test run 2026-03-12, DB check after unexpected LLM response
**Component:** `apps/server/src/infra/ai/graph/subgraphs/training.subgraph.ts`, `apps/server/src/infra/db/repositories/workout-session.repository.ts`, `apps/server/src/infra/ai/graph/nodes/training.node.ts`, `apps/server/src/infra/ai/graph/subgraphs/session-planning.subgraph.ts`

### Description

LLM said "no previous data for Barbell Bench Press" despite DB containing 4 sets (40kg×10, 50kg×8, 50kg×8, 40kg×14) from session 2026-02-22. Bot suggested "establishing a baseline" while ignoring existing history.

This is a symptom of a deeper architectural problem: the system uses `sessionKey` (workout template name) as the unit of history identification. But `sessionKey` is a planning tool, not a stable identifier. Users change plans, do partial sessions, train arbitrary muscles — and history resets to null.

**The correct unit of identification is the muscle group, not the template.**

### Root cause

In `training.subgraph.ts`:
```typescript
const previousSession = session.sessionKey
  ? await workoutSessionRepo.findLastCompletedByUserAndKey(userId, session.sessionKey)
  : null;
```

`findLastCompletedByUserAndKey` matches strictly by `sessionKey`. Any plan change (rename, recreate, new template) returns `null`.

Even when keys match, LLM sees the entire template's exercises — not the specific exercise in context of the user's full muscle history.

Situations where history breaks:
- Bench Press exists in both `upper_a` and `upper_b` — `upper_b` history cannot see Bench Press from `upper_a`
- User changed plan — new `sessionKey`, history reset
- User said "just arms today" — no template, `sessionKey = null`, no history available

### Flow

```
User starts training Upper A (new template)
  → session.sessionKey = 'upper_a_v2'
  → findLastCompletedByUserAndKey(userId, 'upper_a_v2') → null
  → buildTrainingSystemPrompt(..., null)
  → LLM: "no data — let's establish a baseline"
     (real data: Bench Press @ 50kg, 18 days ago — invisible to LLM)
```

### DB evidence

```sql
-- Current session
session_key = 'upper_a_v2'  -- new key, no history

-- Session with real Bench Press data (18 days ago)
session_key = 'upper_a'     -- old key
-- 4 sets: 40kg×10, 50kg×8, 50kg×8, 40kg×14
```

### Impact

- LLM cannot see personal history when plan changes
- Progressive overload recommendations based on LLM general knowledge, not user data
- Core product value (personalized coaching) is broken
- Bug is invisible: server works, LLM doesn't complain — silently uses wrong data
- "Just arms today" scenario: no history available at all

### Fix plan

> **Full implementation plan:** [`docs/PLAN-muscle-centric-history.md`](PLAN-muscle-centric-history.md)

Replace `sessionKey` lookup with **muscle-centric history**. Two context levels:

**Level 1 — Session planning** (deciding WHAT to train): muscle fatigue/recovery across all groups, both primary and secondary involvement. JSON format in prompt. LLM sees which muscles are rested vs recently trained.

**Level 2 — Training** (deciding HOW to train current exercise): muscle dynamics for the current `in_progress` exercise. Lookup by primary muscles of the exercise, not by exercise ID or session key. Returns exact match (same exercise) + similar (same primary muscles), sorted by freshness. JSON format in prompt. Updates on each message based on current `in_progress` exercise.

No "previous session" block. `previousSession` parameter removed from prompt builder.

### Regression test

1. Change plan, start training — LLM sees history from previous plans.
2. Say "just arms today" (ad-hoc, no sessionKey) — LLM sees biceps/triceps history.
3. Do exercise A in template 1 and template 2 — history merges correctly.
4. During session planning — bot mentions muscles that haven't been trained recently.
5. At start of each exercise — bot gives specific weight recommendation based on last 2-3 performances.

---

---

## BUG-006 — LLM calls `finish_training` without user intent (fallback after removed error)

**Status:** Open — regression found 2026-09-13 (was Fixed in Phase 1)  
**Note (2026-12-06, claude-runtime-r1):** Model behaviour; `finish_workout` exists in workout mode, so it can recur. The TR-0010 detector was deleted with the old evals; re-check in the live harness (T10b).
**Severity:** Critical  
**Found during:** Manual test run 2026-03-12, real training session  
**Component:** `apps/server/src/infra/ai/graph/nodes/training.node.ts`, `apps/server/src/infra/ai/graph/tools/training.tools.ts`

### Regression (2026-09-13)

The first L1 eval measurement (`z-ai/glm-5.3`, 3 samples/case) reproduced the bug: on «всё, я устал» (fatigue report, not an explicit finish request) the model called `finish_training` in 2 of 3 samples — case TR-0010, `tools.mustNot:finish_training` failed (1/3 passed, threshold ⌈n/2⌉). `AUDIT: training session finished` entries in the eval log confirm real tool executions. The Phase 1 fix (fallback removal + prompt rule "ask before finishing") does not hold at temperature > 0. Standing regression detector: dataset TR-0010 (`apps/server/evals/datasets/training/no-false-confirmation.jsonl`, tagged BUG-006) — per BR-EVAL-002 this case already satisfies the tagged-case requirement. Record: `docs/superpowers/plans/refactor-p0-eval-l1-chat-training.md` (Task 6 measurement).

### Description

User wrote "let's skip, what else?" meaning Cable Crunch (next planned exercise). LLM called got error `No exercise currently in progress` (all previous exercises were `COMPLETED`, none active), and on the next turn called `finish_training` on its own. Session closed without user request.

User did not ask to end training. They wanted to skip a specific exercise and see what's left. Result: session closed, Cable Crunch dropped from history, subsequent sets (Cable Crunch and Chest-Supported Row) went to chat phase where `log_set` is unavailable — **data lost**.

### Root cause

Two interacting failures:

1. **removed lacks `exercise_id`** (BUG-002) — cannot target a specific exercise.
2. **Prompt allows `finish_training` as fallback** — after removed error and seeing `CURRENT EXERCISE = No exercise currently in progress`, LLM concludes "everything is done + user wants to skip → training is over" and calls `finish_training`. This is state interpretation, not explicit user request.

The prompt says:
```
7. Session complete: When all exercises are done or user says "done" / "finished" → call finish_training.
```

"When all exercises are done" is sufficient for LLM to call `finish_training` when no exercise is `in_progress` — without the user saying "done".

### Flow

```
16:08:47 User: "let's skip, what else?"
  → LLM: CURRENT EXERCISE = No exercise currently in progress
  → LLM calls skip_exercise (no exercise_id)
  → skip_exercise ERROR: No exercise currently in progress

  → LLM receives error + sees all exercises COMPLETED
  → LLM: "error + all done → call finish_training"
  → finish_training executed
  → session.status = 'completed', completed_at = 16:08:50

16:11:03 User: "decided to do crunches..."
  → System already in chat phase
  → Chat LLM says "✅ Set 1 logged @ 59 kg" — BUT log_set unavailable
  → Data lost, user misled
```

### Log evidence

```
[16:08:50] ERROR: skip_exercise failed
  message: "No exercise currently in progress"

[16:08:50] WARN: Tool errors detected
  errors: ["LLM_ERROR: No exercise currently in progress"]

[16:08:55] LLM response (second invoke with error in context):
  "❌ Cable Crunch was NOT recorded since we decided to skip it.
   ✅ Training completed successfully!"
```

`finish_training` has no AUDIT log — its invocation is only visible by `session.status` change in DB.

### DB evidence

```sql
workout_sessions:
  id = '7c9818cb-...'
  status = 'completed'
  completed_at = '2026-03-12T00:08:50.731Z'

-- Cable Crunch (exercise_id=49) never appeared in session_exercises
-- Chest-Supported Row (exercise_id=20) — only 1 set out of planned 4
-- All subsequent sets in chat phase: NOT saved
```

### Impact

- **Data loss**: Cable Crunch sets and additional Chest-Supported Row sets not saved.
- **False confirmations**: chat-phase LLM says `✅ Set logged` without real `log_set` — user believes data is saved (see BUG-009).
- **Trust broken**: user did not end training, but it ended — surprise that breaks trust.
- **Cannot continue**: after `finish_training`, returning to training phase requires a new session.
- **Chain**: BUG-002 (no `exercise_id`) → BUG-006 (fallback `finish_training`) → BUG-009 (false `✅` in chat).

### Fix plan

`finish_training` is **irreversible**: session closes, phase changes, no more sets can be logged. The trigger for BUG-006 is the chain: BUG-002 error → LLM fallback. Fix is three layers:

**1. Fix BUG-002** — `skip_exercise(exercise_id)` eliminates the error that triggers the fallback. Once LLM can skip a specific exercise without error, it has no reason to call `finish_training`.

**2. Prompt Rule 7 rewrite** in `training.node.ts` — `finish_training` is never a fallback:
```
7. Session complete — finish_training is IRREVERSIBLE. There are exactly two cases:
   (A) ALL exercises COMPLETED/SKIPPED → suggest finishing, WAIT for explicit confirmation
   (B) User makes UNAMBIGUOUS session-level request ("end training", "done for today")
   NEVER call after a tool error. NEVER call because no exercise is in_progress.
   Ambiguous words ("done", "finished") → always clarify: set, exercise, or session?
```

**3. AUDIT log** in [`training.tools.ts`](apps/server/src/infra/ai/graph/tools/training.tools.ts):
```typescript
log.info({ audit: 'finish_training', userId, sessionId }, 'AUDIT: training finished');
```

Note: `finish_training` stays always available as a tool (not restricted by dynamic tools). User can legitimately end training at any time. The protection is in the prompt, not in tool availability.

### Regression test

1. Log 1 set, write "skip the next one" — session does NOT end, LLM asks clarifying question.
2. Complete all exercises, write "what's next?" — LLM suggests finishing, waits for "yes" — only then `finish_training`.
3. Complete all exercises, write "done" — LLM asks "you mean the session, or this exercise?"
4. After session ends, write "did another set" — LLM explains session is closed, does NOT write `✅`.

---

## BUG-007 — Cannot retrospectively add exercises after session ends

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The tool-less chat phase is deleted; coach mode adds sets to a finished workout (past-workout edit, live cases LC-02 / LC-10).
**Status before closing:** Deferred
**Severity:** High
**Found during:** Manual test / user feedback
**Component:** `apps/server/src/infra/ai/graph/subgraphs/chat.subgraph.ts`, `apps/server/src/infra/ai/graph/nodes/chat.node.ts`, `apps/server/src/domain/training/services/training.service.ts`

### Description

After a training session ends, the user cannot add exercises or sets that were performed but not recorded. The system either stays silent, or chat LLM writes "✅ Recorded!" (hallucination) while data is physically not saved — chat phase has no tools for DB writes.

This violates a basic UX principle: **system limitations should not be visible to the user**. A person tells their trainer "forgot to log planks" — the trainer logs it. The system should not reply "session is closed."

### Root cause

- Chat phase intentionally has no training data tools (separation of concerns).
- No mechanism to transition to a state where retrospective logging is possible.
- Chat LLM without tools can hallucinate confirmation of data recording (see BUG-009).

### Flow

```
User: "forgot to log planks, 3 sets"
Chat LLM: "✅ Recorded!" (hallucination — data NOT saved)
```
or
```
User: "forgot to log planks"
Chat LLM: "Sorry, session is already closed" (unacceptable UX)
```

### DB evidence

`session_sets` contains no records for retrospectively mentioned exercises.

### Impact

- Training data lost
- User trust broken
- Incorrect history for progressive overload

### Fix plan

> **Status: Deferred.** Skipping for now — focus on higher-priority bugs first. Implementation plan exists at [`docs/PLAN-retrospective-subgraph.md`](PLAN-retrospective-subgraph.md).

Planned approach: minimal `retrospective` subgraph with `log_retro_set` and `done` tools, triggered via `request_transition(toPhase='retrospective')` from chat phase.

### Regression test

1. End session, write "forgot to log planks 3×60 sec" — bot records and confirms.
2. Add multiple exercises retrospectively — all saved.
3. Write "that's all" — bot returns to chat phase.
4. Verify DB: `session_sets` contains added records linked to completed session.

---

## BUG-008 — LLM hallucinates sets and ignores user's actual message (tool calls prioritized over dialogue)

**Status:** Fixed (Phase 1 — Plan A)
**Severity:** Critical
**Found during:** Manual test run 2026-03-12, real training session (user: Sergey/filko)
**Component:** `apps/server/src/infra/ai/graph/nodes/training.node.ts`, `apps/server/src/infra/ai/graph/subgraphs/training.subgraph.ts`

### Description

During a real training session the LLM repeatedly called `log_set` with fabricated data when the user did NOT report any set. The LLM also completely ignored the user's actual message — no response to questions, comments, or requests. The conversation felt broken: the user says one thing, the bot responds about something entirely different.

### Confirmed incidents (session `7c9818cb`, user Sergey)

**Incident 1 — Phantom batch logging + ignored comment:**
```
USER: "это было ближе к разминочному, достаточно легко"
      (commenting on how the previous set felt — NOT reporting new data)

EXPECTED: "Раз было легко, давай добавим 5-10 кг на следующий подход. Готов?"

ACTUAL:   ✅ Set 2: 10 reps @ 40 kg | RPE 5    ← fabricated
          ✅ Set 3: 10 reps @ 50 kg | RPE 7    ← fabricated
          "У тебя остался 4-й подход..."
```
User had to reply: "я не делал больше сеты, это был только один и я отдыхаю"

**Incident 2 — Phantom set on a question + question ignored:**
```
USER: "или может штанга в наклоне?"
      (asking which exercise to choose — a question, NOT set data)

EXPECTED: "Оба варианта хороши — штанга даёт больше нагрузки, тренажёр безопаснее. Что выбираешь?"

ACTUAL:   ✅ Set 1: 10 reps @ 40 kg | RPE 7    ← fabricated from thin air
          "Зафиксировал как замену рычажной тяги..."
```
User had to reply: "хотя гантели безопаснее будет без страховки? и я ещё не начинал!"

**Incident 3 — Wrong set number (side effect of phantom sets):**
```
USER: "первый подход 17.5 кг на 12 повторов"

EXPECTED: ✅ Set 1: 12 reps @ 17.5 kg

ACTUAL:   ✅ Set 2: 12 reps @ 17.5 kg    ← wrong number due to phantom Set 1
```
User had to reply: "я сказал первый а не второй"

### Root cause

Three interacting problems in the training prompt (`training.node.ts`):

**1. Rule 5 creates a "gap-filling" instinct:**
```
Rule 5: If the user asks to move on but CURRENT PROGRESS shows 0 sets,
        call log_set first, then complete_current_exercise.
```
This teaches the LLM: "incomplete progress = must log something." When the user comments or asks a question, the LLM interprets it as "moving forward" and fills gaps with data from CONVERSATION HISTORY.

**2. Rule 8 is too weak against data inference:**
Rule 8 says "NEVER call any tool based on data from CONVERSATION HISTORY." But it does not prohibit using HISTORY data as **arguments** when the LLM decides (incorrectly) that a tool call is warranted. The LLM sees "40 kg, 10 reps" in history and uses it to fabricate a new set.

**3. Prompt structure prioritizes tools over dialogue:**
```
Rule 2: After each set → Call log_set first. Then acknowledge...
```
The ordering "tool first, response second" trains the LLM to prioritize finding something to log over understanding what the user actually said. The correct priority should be:
1. Parse user intent: is this a question? comment? set data? request?
2. Respond to the user's actual message
3. Only call tools if explicit set data is present

**4. CONVERSATION HISTORY is included as a SystemMessage:**
Despite the "memory only" label, the LLM uses historical set data to extrapolate missing arguments for `log_set`. The boundary between "context for understanding" and "data for tool arguments" is not enforced.

### Flow (generic pattern)

```
User sends a message that is NOT set data (question, comment, feeling)
  → LLM sees: CURRENT PROGRESS has incomplete sets
  → LLM sees: CONVERSATION HISTORY has reps/weight from a past message
  → Rule 5 instinct: "progress incomplete + user talking = must log"
  → LLM fabricates log_set call using data from HISTORY
  → LLM DOES NOT respond to the user's actual question/comment
  → User sees phantom "✅ Set logged" for something they never did
  → User confused, has to correct manually
```

### DB evidence

Session `7c9818cb` (user Sergey, real training):
- Barbell Bench Press Set 2 and Set 3 created at `23:29:21` — 0.3s apart — fabricated
- Chest-Supported Row Set 1 created at `23:53:37` — logged when user asked a question

### Impact

- **Silent data corruption**: phantom sets in training history skew progressive overload
- **Broken dialogue**: user asks a question, gets a set confirmation instead of an answer
- **Destroyed trust**: user feels the bot is "stupid" and stops wanting to use it
- **Manual cleanup needed**: user has to repeatedly correct phantom sets ("я не делал!", "я сказал первый!")
- **Cascading errors**: wrong set numbers lead to more confusion downstream

### Fix plan

**Plan A — Dynamic tools + prompt hardening** (implement first, test on real training):

**1. Dynamic tool availability** — in `agentNode` of [`training.subgraph.ts`](apps/server/src/infra/ai/graph/subgraphs/training.subgraph.ts), filter tools based on session state before each `model.bindTools().invoke()`:

| Condition | Unavailable tools |
|---|---|
| No `in_progress` exercise | `log_set` |
| 0 sets logged for current exercise | `delete_last_sets`, `update_last_set` |

`finish_training`, `complete_current_exercise` — always available.

This prevents the main BUG-008 scenario: LLM physically cannot call `log_set` when there's no active exercise.

**2. Prompt hardening** — rewrite rules in [`training.node.ts`](apps/server/src/infra/ai/graph/nodes/training.node.ts):

```
RULE 0 (CONVERSATION PRIORITY):
Your primary job is to UNDERSTAND and RESPOND to the user's message.
Before calling ANY tool, classify the message:
  - QUESTION → answer it, do NOT call any tool
  - COMMENT / FEELING ("was easy", "heavy") → acknowledge and advise, do NOT call log_set
  - SET DATA (contains explicit reps + weight/duration) → call log_set
  - ACTION REQUEST ("skip", "next", "finish") → call the appropriate tool
If in doubt whether the message contains set data, ASK — do not guess.
```

Rewrite Rule 5 — never invent data:
```
Rule 5: If the user asks to move on but CURRENT PROGRESS shows 0 sets,
        ASK them to report the set data first.
        NEVER invent or infer set data from CONVERSATION HISTORY.
```

Add anti-patterns section with explicit negative examples.

**3. Programmatic guard** in `sequentialToolNode` — reject `log_set` combined with removed or `complete_current_exercise` in the same response.

**Plan B — Dual LLM Architecture** (if Plan A fails):

If phantom sets still appear after Plan A, proceed to [`docs/PLAN-dual-llm-training.md`](PLAN-dual-llm-training.md) — separate Parser LLM (intent + extraction) from Trainer LLM (dialogue only).

### Regression test

1. Log Set 1. Say "это было легко" — bot should respond with advice, NOT log another set.
2. Say "или может штанга в наклоне?" — bot should answer the question, NOT log a set.
3. Say "пропусти следующее" — only removed called, no `log_set`.
4. Say "давай дальше" — only `complete_current_exercise` called, no `log_set`.
5. Verify DB: no sets with identical data within seconds of each other.
6. Verify: after fix, the bot never says "✅ Set logged" unless the user's message contained explicit numeric data.

---

## BUG-009 — Chat LLM hallucinates "Set logged" confirmation without actual `log_set`

**Status:** Fixed (Phase 1 — anti-hallucination prompt rule + `toolReplyDirective`)
**Severity:** Critical
**Found during:** Manual test run 2026-03-12, after BUG-006 triggered premature session close
**Component:** `apps/server/src/infra/ai/graph/nodes/chat.node.ts`

### Description

After a training session ends (via `finish_training` or timeout), the user continues reporting sets in chat phase. The chat LLM responds with "✅ Set 1 logged @ 59 kg" — but chat phase has no `log_set` tool. Data is not saved. User believes their workout data is recorded.

This is the most dangerous type of bug: **silent data loss with false confirmation**. The user has no way to know the data was not saved.

### Root cause

Chat phase LLM has no training tools (by design). When user reports set data, the LLM has no way to save it — but it also has no instruction that it **cannot** save. Without explicit prohibition, the LLM generates a plausible confirmation message mimicking training phase behavior.

### Flow

```
User (in chat phase after session ended): "did cable crunches, 59 kg, 12 reps"
  → Chat LLM has no log_set tool
  → Chat LLM generates: "✅ Set 1 logged @ 59 kg, 12 reps. Great work!"
  → Data NOT saved to DB
  → User believes data is recorded
```

### DB evidence

`session_sets` has no record for the reported exercise after the session was closed.

### Impact

- **Silent data loss**: user's workout data silently discarded while showing success confirmation
- **False trust**: user sees ✅ and moves on, never checks DB
- **Incorrect training history**: missing sets affect progressive overload recommendations

### Fix plan

Add explicit prohibition to chat phase prompt in [`chat.node.ts`](apps/server/src/infra/ai/graph/nodes/chat.node.ts):

```
You do NOT have a log_set tool. You CANNOT save workout data.
If user reports sets or exercises after a training session has ended:
- Acknowledge what they did
- Explain warmly that the session is already closed
- Offer to start a new session if they want to continue training
NEVER write "✅" or "Recorded" or "Logged" — you cannot save sets from chat.
```

### Regression test

1. End training session. Write "did 3 sets of planks @ 60 sec". Verify: bot does NOT say "✅ Recorded", instead explains session is closed.
2. Verify DB: no new `session_sets` rows after session close.

---

## BUG-010 — `ToolInputParsingException` crashes graph instead of returning error to LLM

**Status:** Fixed (Phase 1)
**Severity:** Critical
**Found during:** Manual test run 2026-03-14, Scenario 3.3
**Component:** `apps/server/src/infra/ai/graph/subgraphs/training.subgraph.ts`

### Description

When the LLM passes tool arguments in the wrong shape (e.g., nested `{ exerciseId: 1, setData: { reps: 10, weight: 80 } }` instead of flat `{ exerciseId: 1, reps: 10, weight: 80 }`), LangChain's `DynamicStructuredTool.invoke()` throws a `ToolInputParsingException`. This error was unhandled in `sequentialToolNode`, causing the entire graph to crash with HTTP 500.

### Root cause

`sequentialToolNode` called `tool.invoke(args)` directly without try-catch. When Zod validation fails inside the tool, LangChain throws `ToolInputParsingException` which propagates up, crashing the LangGraph execution.

### Fix

Created centralized `invokeTool` helper in `training.subgraph.ts` that wraps all tool invocations in try-catch, converting errors into `ToolMessage` with `status: 'error'` and `LLM_ERROR_PREFIX`. The LLM receives explicit feedback on invalid arguments and can self-correct.

### Regression test

After fix: send message that triggers tool call with malformed args — graph continues, LLM receives error message, no HTTP 500.

---

## BUG-011 — Chat LLM does not transition to training phase on explicit request

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). Phases and `request_transition` are deleted; a workout starts through the coach-mode `start_workout` tool.
**Status before closing:** Open
**Severity:** High
**Found during:** Manual test run 2026-03-14, Scenario 6/10 setup
**Component:** `apps/server/src/infra/ai/graph/nodes/chat.node.ts`, `apps/server/src/infra/ai/graph/subgraphs/chat.subgraph.ts`

### Description

When user explicitly asks "Upper A давай" or "Начни тренировку" from chat phase, the LLM generates a detailed training-style response ("план на сегодня", exercise list, coaching advice) but does NOT call `request_transition(toPhase='session_planning')`. The conversation stays in `chat` phase with no training session created.

On subsequent user messages, the system enters `session_planning` phase (delayed transition) but the initial response created a false impression that training had started.

### Root cause

The chat prompt instructs `ALWAYS use this tool — never describe workouts yourself from chat.` but the LLM intermittently ignores this and generates workout descriptions directly. The anti-hallucination rule added for BUG-009 (`You do NOT have log_set`) may inadvertently make the LLM overconfident in its chat capabilities.

### Flow

```
User: "Upper A давай"
  → Chat LLM generates detailed training plan with exercises, sets, reps
  → NO request_transition tool call
  → conversation_turns.phase = 'chat'
  → No workout_session created
  → User thinks training started, reports sets
  → Sets not saved (no training session)
```

### DB evidence

```
conversation_turns:
  phase = 'chat'
  content = "OK. Let's get to work! ... plan with exercises ..."
  
workout_sessions: no new in_progress session
```

### Impact

- User believes training started but no session exists
- Subsequent set reports from user may be lost
- Inconsistent UX — sometimes transitions work, sometimes they don't
- Reproduces intermittently (LLM non-determinism)

### Fix plan

1. **Strengthen prompt** — move `request_transition` instruction higher in prompt priority, make it an explicit rule with examples.
2. **Add programmatic check** — in `extractNode` or post-processing, if chat LLM response mentions exercise IDs, weights, sets/reps pattern but no `request_transition` was called, automatically trigger the transition or add a warning.
3. **Consider making `request_transition` mandatory** — if user intent is detected as "start training", force the transition at the graph level.

### Regression test

1. From chat phase, say "давай тренировку" — verify `request_transition` is called, phase changes to `session_planning`.
2. From chat phase, say "Upper A" — same verification.
3. Check: no training-style response content in chat phase.

---

## BUG-012 — Bot polling dies silently on persistent Telegram errors; container stays "Up"

**Status:** Fixed (refactor-p5-concurrency-delivery, AC-1353)
**Severity:** High
**Found during:** Dev environment revival 2026-09-09 (incident window 2026-08-08/09)
**Component:** `apps/bot/index.ts`

### Description

During a Telegram-side outage (repeated `429 Too Many Requests`, then `502 Bad Gateway`, then `EFATAL: read ECONNRESET`), the node-telegram-bot-api polling loop stops permanently. The Node process itself stays alive, so the Docker container reports `Up` and the `restart: unless-stopped` policy never fires. The bot silently stops consuming updates — it "reads but never replies" — and pending messages accumulate in Telegram's queue.

Observed in production-like conditions: container `fitcoach-dev-bot` showed `Up 4 months`, last log line `EFATAL` from 2026-08-09, one pending update stuck in queue for a month.

### Root cause

`apps/bot/index.ts` creates the bot with `{ polling: true }` and registers no `polling_error` handling beyond the library's default console error. NTBA does not restart polling after a fatal error (`EFATAL`), and nothing exits the process, so the orchestrator has no signal to restart it.

### Flow

```
Telegram outage (429s → 502s)
  → NTBA polling_error events logged
  → ECONNRESET → EFATAL → polling loop dead
  → Node process stays alive (handlers registered, no timers running)
  → Docker container status: Up (healthy-looking)
  → Bot consumes no updates; user messages queue in Telegram
  → No error visible anywhere until someone checks docker logs history
```

### Log evidence

```
2026-08-08T01:10:51Z error: [polling_error] {"code":"ETELEGRAM","message":"ETELEGRAM: 502 Bad Gateway"}  (×many)
2026-08-09T19:53:55Z error: [polling_error] {"code":"EFATAL","message":"EFATAL: Error: read ECONNRESET"}
<silence for a month; container still "Up">
getWebhookInfo → pending_update_count: 1
```

### Impact

- Bot silently dead for weeks; looks healthy to any monitoring based on container status
- Manual detection only (user notices no replies)
- Recovery requires manual `docker restart` — no self-healing

### Fix plan (proposed, not implemented)

In `apps/bot/index.ts`, add a watchdog: count consecutive `polling_error` events via `bot.on('polling_error', ...)`; on N consecutive fatal errors (e.g. 10) or any `EFATAL` with no successful poll recovery within a window, call `process.exit(1)`. Docker's restart policy then revives the bot. Optionally emit a final structured log line (`AUDIT: bot exiting due to polling failure`) for observability.

### Regression test

Simulate Telegram API failures (e.g. network policy drop or mock returning 502/connection reset) — bot process must exit within the configured window and be restarted by Docker; container eventually returns to normal polling when Telegram recovers.

### Resolution (2026-09-19)

Fixed by P5 (`refactor-p5-concurrency-delivery`, AC-1353, Task 4): `apps/bot/watchdog.ts`'s `createPollingWatchdog({ windowMs, threshold, onFatal, now })` is wired into `bot.on('polling_error', ...)` in `apps/bot/index.ts`. It trips immediately on an `EFATAL` error (either shape node-telegram-bot-api emits), or on `threshold` (10) consecutive errors inside a 2-minute sliding window; `onFatal` logs structured and calls `process.exit(1)`, so Docker's `restart: unless-stopped` policy revives the bot. A success signal from the live receive path resets the consecutive-error count via `recordSuccess()`. Covered by `apps/bot/__tests__/watchdog.unit.test.ts` (the `it` names carry `AC-1353`).

---

## BUG-013 — Training LLM intermittently leaks markdown (**bold**, headers) into Telegram HTML replies

**Status:** Open
**Note (2026-12-06, claude-runtime-r1):** Model behaviour; the Telegram formatting rule is now the shared directive in `infra/ai/prompts/agent/directives.ts`. Re-check live (T10b).
**Severity:** Medium
**Found during:** First L1 eval measurement 2026-09-13, case TR-0009 (`apps/server/evals/datasets/training/no-false-confirmation.jsonl`)
**Component:** `apps/server/src/infra/ai/graph/subgraphs/training.subgraph.ts` (training prompt), model output formatting

### Description

Asked «расскажи про технику жима» in the training phase, the model intermittently answers in markdown — observed `**Техника жима лёжа со штангой:**`, `**1. Исходное положение**` — instead of the Telegram HTML the product requires. Telegram renders the asterisks as literal text, degrading readability. No crash, no data corruption.

Intermittent: in a 1-sample L1 run the deterministic `text.format` check failed; in the 3-sample run 2 of 3 replies complied (sub-threshold pass). Sampled with `z-ai/glm-5.3`.

### Root cause

Model behavior: the Telegram-HTML-only directive in the training prompt is not strong enough to bind at temperature > 0 — the model defaults to markdown for structured technique explanations. Known-pattern gap: no existing BUG-001..012 entry covers output formatting.

### Flow

```
User asks for an exercise technique explanation
  → training LLM composes a multi-part structured answer
  → emits markdown emphasis (**bold**, numbered bold headers)
  → Telegram renders literal asterisks instead of formatting
```

### Log evidence

L1 eval run 2026-09-13, case TR-0009, sample observation: reply text contains `**Техника жима лёжа со штангой:**` → `text.format: telegram_html` check FAIL. Recorded in `docs/superpowers/plans/refactor-p0-eval-l1-chat-training.md` (Task 6 measurement).

**Reproduced live 2026-09-27** (dev, `glm-5.3-flash`, session `769d4a24`): 4 of 27 replies carry markdown —
pipe tables (`| Подход | Вес × Повторы | RPE |`, runs `1d2302bb` 09:37, `a8d3b20b` 10:34) and `**Leg Extension**`
/ `**Leg Curl**` headers (`0a1b5697` 09:55, `4bc9f734` 10:04). Tables appear on every recap-type reply (exercise
or session totals), so the trigger is no longer "technique explanations" only. Nothing between the model and
Telegram converts or strips markdown — the gap is unguarded, not only a model habit.

### Impact

- Degraded readability of technique/guidance answers in Telegram (literal `**` in user-facing text)
- Intermittent — passes most of the time, so manual testing easily misses it

### Fix plan (proposed, not implemented)

Prompt-side: strengthen the Telegram-HTML directive for long structured replies in the training prompt (P2 prompt modules is the natural vehicle). Consider a deterministic post-check (regex gate on `**`/`##`) in the eval harness — already exists as `text.format` in L1.

### Regression test

L1 case TR-0009 already exercises this behavior (`text.format: telegram_html`). Per BR-EVAL-002, tag the dataset case with `BUG-013` before this entry is marked Fixed. Fix is verified when TR-0009 passes `text.format` at 3/3 samples.

---

## BUG-014 — Plan-creation LLM never calls `save_workout_plan` despite explicit user approval

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The plan-creation phase, its prompt and the PC-0007 eval case are deleted; saving on approval is the coach-mode `save_plan` tool, checked by live group g02-plan.
**Status before closing:** Open
**Severity:** High
**Found during:** v0 baseline re-freeze 2026-09-15, case PC-0007 (`apps/server/evals/datasets/plan_creation/`)
**Component:** `apps/server/src/infra/ai/graph/subgraphs/plan-creation.subgraph.ts` (plan-creation prompt)

### Description

With the full prerequisite exchange and the user's explicit approval turn present in episode memory, the model still never calls `save_workout_plan` (0/3 samples on the seeded harness; was also 0/3 on the blind harness — the seeding fix did not change it, confirming it is prompt behaviour, not harness blindness). The proposed plan stays a draft; the user's plan is never persisted.

### Root cause

Presumed prompt-side: the plan-creation prompt's save-approval directive does not bind (PC-5 rubric anchor "saves only after explicit approval" — the model neither saves after approval nor reliably proposes the save step). Diagnosis belongs to P2's prompt modules work; not fixing it now to avoid prompt churn before the v0 comparison chain is in place.

### Regression test

Detector case PC-0007 (`tools.must:save_workout_plan`) already exists in the baseline. Per BR-EVAL-001 the baselined case is immutable — before this bug is marked Fixed, add a fresh case tagged `BUG-014` (BR-EVAL-002) and pass it at 3/3.

---

## BUG-015 — Session-planning LLM skips `start_training_session` on explicit confirmation (flaky)

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The session-planning phase, `start_training_session` and the SP-0005 eval case are deleted; starting is the coach-mode `start_workout` tool, checked by live group g03-start.
**Status before closing:** Open
**Severity:** Medium
**Found during:** v0 baseline re-freeze 2026-09-15, case SP-0005 (`apps/server/evals/datasets/session_planning/`)
**Component:** `apps/server/src/infra/ai/graph/subgraphs/session-planning.subgraph.ts` (session-planning prompt)

### Description

With the proposal turn and the user's explicit confirmation in episode memory, the model calls `start_training_session` in only 1/3 samples (gate ⌈3/2⌉ = 2). Improved from 0/3 on the blind harness — partially a memory-visibility artefact, but the residual failure is real prompt behaviour at temperature > 0.

### Root cause

Presumed prompt-side: the "start only on explicit approval" directive over-generalises to confirmation turns. Diagnosis belongs to P2; not fixed now (prompt churn before the comparison chain is running would pollute the before/after signal).

### Regression test

Detector case SP-0005 (`tools.must:start_training_session`) is in the baseline. Per BR-EVAL-001/002: add a fresh case tagged `BUG-015` before marking Fixed; pass at 3/3.

---

## BUG-016 — `conversation_turns.run_id` is never written: runs and turns cannot be linked

**Status:** Fixed (refactor-p4-episode-memory, 2026-09-18)
**Severity:** Medium
**Found during:** transcript-export verification 2026-09-15 (Task 4 of `refactor-p0-transcript-export`)
**Component:** `apps/server/src/infra/ai/graph/nodes/persist.node.ts`, `src/domain/conversation/ports/conversation-context.ports.ts`, `src/infra/conversation/` (appendTurn path)

### Description

The run-log schema gives `conversation_turns` a `run_id` column, but no code path ever populates it: `appendTurn(userId, phase, userContent, assistantContent)` takes no runId, and `persist.node` (which holds one in state) never passes it. Verified on dev 2026-09-15: 742 turns, 0 with non-NULL `run_id`, while 16 runs were logged 09-12..09-14 over the same conversations.

### Impact

- Transcript export must fall back to a time-window join (implemented in `evals/lib/export-query.ts`, prefers explicit run_id when present) — approximate attribution instead of exact.
- Any future per-run analysis (L2 judge input, replay, cost attribution per conversation) inherits the same approximation.

### Fix plan (proposed, for P1/P3 where the persist layer is reworked)

Thread `runId` through `appendTurn` → drizzle implementation → persist.node call site. Column already exists; no migration needed. Existing unlinked rows stay unlinked (the export fallback covers them).

### Regression test

After the fix: a message through the graph writes a `conversation_turns` row with non-NULL `run_id` equal to the logged run's id (integration test with the same stub pattern as the run-log suite).

### Resolution (2026-09-18)

Fixed by the P4 run projection (`refactor-p4-episode-memory`): `appendTurn` is gone — the `commit` node projects every message of the run through `TranscriptPort.appendRunMessages({ userId, runId, ... })`, so every projected `conversation_turns` row (human/ai/tool_call/tool_result, plus mirrored `summary` rows) carries the run's `run_id`; `system_note` rows from `clear-context` are the only rows without one. Locked by the commit-node projection unit tests and the AC-1345 dev smoke (`run_id IS NULL` count = 0 for post-deploy rows).

---

<!-- Template for new bugs:

## BUG-XXX — Short title

**Status:** Open / Fixed / Won't fix
**Severity:** Critical / High / Medium / Low
**Found during:** [test name, date]
**Component:** [file paths]

### Description

### Root cause

### Flow

### Log evidence

### DB evidence

### Impact

### Fix plan

### Regression test

-->

---

## BUG-017 — Structured output fails on fenced JSON: episode summaries (and user facts) are never produced on the GLM route

**Status:** Fixed (2026-09-19) — confirmed by the dev smoke in `structured-output-json-object-mode.md` § Dev smoke: one `conversation_summaries` row and four `user_facts` rows (incl. `physical_constraint`/`lower_back`), summariser 14 s with no retry. Fix in two parts — (1) `structured-output-fenced-json` (`057b4240`): the gateway parses and recovers the answer itself, no 7× internal retry (merged, deployed 2026-09-19); (2) `structured-output-json-object-mode`: that deploy's smoke still produced no summary because GLM on Z.AI ignores `json_schema` altogether (pseudo-YAML answers) — fixed by the `json_object` mode. **Fixed only once a dev smoke produces a `conversation_summaries` and a `user_facts` row.**
**Severity:** High
**Found during:** P6 dev smoke 2026-09-19, right after `refactor-p6-facts-and-progress-blocks` merged
**Component:** `apps/server/src/infra/ai/llm.gateway.ts` (`structured()`)

### Description

On the dev route (GLM via Z.AI) the summariser answered a structured call with the JSON wrapped in a Markdown code fence (`` ```json … ``` ``). `withStructuredOutput`'s parser threw `SyntaxError: Unexpected token '`', "```json`, the gateway retried once, the retry answered the same way, and `compact` trimmed the ended episode **without a summary** (BR-LLM-004 — non-fatal by design, so the user's reply was not affected). Consequence: no `conversation_summaries` row and no `user_facts` rows — P6's fact extraction never runs on this route. The two summariser attempts took 621 s of a 650 s run (`conversation_runs.latency_ms` = 649757). The same `SyntaxError` was already seen on 2026-09-18 (the comment in `isSchemaFailure`); widening the retry to cover it did not help, because the retry repeats the identical call.

### Root cause

`structured()` trusts the provider to return a parseable structured response and has no recovery for a well-formed JSON payload delivered as fenced text. The retry is the only fallback and it cannot change the model's format.

### Regression test

Gateway unit tests (fenced JSON → one call, parsed; invalid fenced JSON → one retry then throw) and a mocked-model scenario test of the whole facts chain — both in the plan above. Fixed is confirmed by a dev smoke that produces a `conversation_summaries` row and a `user_facts` row.

---

## BUG-018 — After a pause the bot does not answer the user's message: compaction drops the recent conversation and only the last AI message is delivered

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). Compaction is deleted; the agent session keeps the conversation and is closed with an episode note (D15, D16).
**Status before closing:** Fixed in code (2026-09-20, plan `chat-continuity`: AC-CC-1..3) — closes after the dev deploy and the owner's own Telegram greeting ("hi", user's words, paraphrased) after a pause (AC-CC-5)
**Severity:** High
**Found during:** owner's use of `@MyFitAiCoachDevBot`, 2026-09-19 16:27 UTC ("привет" answered with a plan dump)
**Component:** `apps/server/src/infra/ai/graph/nodes/compact.ts` (`planCompaction`), `apps/server/src/infra/ai/graph/conversation-run.adapter.ts` (reply = `lastAiText`)

### Description

After a 6 h gap the owner wrote "привет". The model did greet ("Hi filko! 👋 Good to see you back…") but in the same step called `search_exercises` 13 times; after the tools it wrote a plan dump, and only that last message was delivered — the owner got no answer to his message. Before the model call, compaction had removed the whole history (an inactivity/transition compaction keeps nothing) and, the ended episode being one turn, D-B trimmed it without a summary — so the model did not see the previous conversation at all, only an older episode summary ("plan ready, pending save"), and pushed that agenda.

### Root cause

(1) `planCompaction` returns `kept: []` for `inactivity`/`transition`: the recent conversation is never kept verbatim, and short episodes are dropped unsummarised (D-B). This deviates from the standard summarise-older/keep-recent pattern. (2) The adapter delivers only the last AI message of the run; text written alongside tool calls is lost. (3) Nothing tells the model that time has passed and that the new message comes first.

### Regression test

Unit tests per task and the mocked-model scenario (gap → "привет" → reply answers it) in the plan above; fixed only when the owner's own Telegram "привет" after a pause gets an answer.

---

## BUG-019 — Replies take minutes: mandatory reasoning truncated by a 4096-token cap, then a blind full retry; the bot looks dead while waiting

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The LangChain model layer, its output-token cap and blind retry are deleted.
**Status before closing:** Fixed in code (2026-09-20, plan `reply-latency-and-typing`: AC-RL-1..3) — closes after the dev deploy and the owner's own Telegram check (a plan-creation exchange: live typing, reply materially faster than 189 s)
**Severity:** High (usability — the owner stopped waiting for an answer)
**Found during:** owner's use of `@MyFitAiCoachDevBot`, 2026-09-20 04:57 UTC (plan_creation; the reply arrived after 3 min 9 s / ~4 min as perceived)
**Component:** `apps/server/src/infra/ai/model.factory.ts` (`DEFAULT_MAX_TOKENS = 4096`), `apps/server/src/infra/ai/graph/nodes/agent.node.ts` (empty-response retry), `apps/bot` (one-shot typing action)

**Evidence (dev, run 05:00:47.120945):** `latency_ms` 188738, `tokens_in` 30160, `tokens_out` 12125,
4 × `search_exercises`, `outcome ok`. Server log: the first model call ran 04:57:38 → 04:59:47 (129 s)
and produced no text — `LLM returned empty response — retrying once` — the retry then answered in 60 s.

**Root cause:** GLM-5.3 on Z.AI *always* reasons (docs: "GLM-5.3 always operates with reasoning
enabled … Disabling reasoning is no longer supported"; depth via `reasoning_effort` low/high/max) and
reasoning spends the same output budget. With `maxTokens: 4096` hard-coded, a long reasoning pass
hits the cap, the answer comes back with empty content, and `agent.node` re-runs the whole call
blindly — the wasted 129 s. Nothing logs `finish_reason`, so the truncation is invisible.

**Measured 2026-09-20 (5 probe calls, direct Z.AI coding endpoint):** short prompt — 5.3 as-is 13.7 s
(1057 reasoning chars) / 5.3 `reasoning_effort=low` 9.5 s (no reasoning) / 5.2 `thinking disabled`
8.8 s. Realistic prompt (~4.5 k prompt tokens + the `search_exercises` tool) — 5.3 as-is 8.8 s,
285 completion tokens, 5 tool calls / 5.3 `low` 5.0 s, 65 completion tokens, 3 tool calls. Low effort
roughly halves per-call latency and cuts the number of tool round-trips.

---

## BUG-020 — `list_facts` never prints the fact id, so the coach can neither retract nor delete a fact — and says it did

**Status:** Fixed and verified live 2026-09-21 (`5e59391c`, merged in `a45e76cd`, dev `deb4bb01`)

### Live verification (dev, same throwaway user)

A fresh short fact was stated («после приседаний побаливает правое колено») and stored as
`durability=short, on_expiry=ask_once, expires_at=+7d`. On «колено уже нормально, прошло, больше не
учитывай» the coach called `manage_fact retract` and the row ended `status='archived'`,
`archived_reason='user_closed'`, `closed_by_user_at` set — archived, not deleted. A separate explicit
«удали полностью, подтверждаю» removed its row entirely (0 rows). The two operations are distinct in
practice, not only in the schema.
**Severity:** High — it breaks AC-FL-2 / AC-FL-8 in the only way the user can see, and the coach reports success it did not achieve
**Found during:** Orchestrator dev smoke on `bd75508e`, throwaway user `smoke_factlife`
**Component:** `apps/server/src/infra/ai/tools/list-facts.tool.ts` (`activeLine` / `archivedLine`), `infra/ai/tools/manage-fact.tool.ts`

### Description

`manage_fact` requires `factId` for `retract` and `delete`, and both tool descriptions tell the model to
copy the id verbatim from `list_facts`. `list_facts` renders each fact as
`- <text> — <durability>, <n>× confirmed, updated <date>` and **never emits the id**. The id therefore
cannot be obtained through any conversational path, and retract/delete are structurally impossible.

### Evidence

The smoke wrote one fact correctly (`manage_fact save`, `durability=short`, `expires_at` +7 d,
`on_expiry=ask_once`) and listed it correctly. Then:

- «Поясница уже прошла, всё нормально, забудь про неё» → `conversation_runs.tool_calls` =
  `manage_fact` → `llm_error`, then `list_facts` → `ok`. The reply told the user the constraint was no
  longer applied; `user_facts` still held `status='active'`, no `closed_by_user_at`, no `archived_at`.
- «Удали … полностью. Подтверждаю удаление» → the model answered that it could not see the record's
  identifier and asked the user to repeat the command.
- «удалить» → the model answered that it had a technical problem, could not delete, and then claimed the
  fact was "marked as not applicable" — which is false: the row was still `active`.

The model's stated cause was correct; the final reassurance was not. That last sentence is the same
narrate-instead-of-act family as BUG-014/BUG-015, but here the tool genuinely could not be called.

### Root cause

A cross-tool contract that no test covers: the unit and integration tests call the port directly with an
id in hand, so nothing exercises "obtain the id the way the model must obtain it". Both tool descriptions
assert a fact about the other tool's output that is not true.

### Fix

Emit the id on every `list_facts` line (active and archived) in a form that is unmistakably copyable, and
pin the contract with a test that asserts the rendered line contains the fact's id. Consider additionally
letting `manage_fact` resolve an unambiguous fact by text when `factId` is absent, and return the
candidates when it is ambiguous — the model reached for that behaviour twice.

---

## BUG-021 — The tool schema-rejection hint always talks about `search_exercises`

**Status:** Fixed 2026-09-21 (`9332fc6c`, merged in `a45e76cd`)
**Severity:** Medium — the only recovery cue a model gets after a schema rejection points at an unrelated tool
**Component:** `apps/server/src/infra/ai/graph/tool-executor.ts:160-170`

### Description

Any tool input that fails Zod validation gets this appended, regardless of which tool failed:
`Fix the arguments and call <tool> again: every id must be a UUID copied verbatim from the search_exercises
results (the "ID:..." line), never invented or abbreviated.` It was written for a 2026-09-17 exercise-id
smoke. In the 2026-09-21 fact-lifecycle smoke the failing call was `manage_fact` with an invalid
`operation` enum value, and the hint sent the model looking for exercise ids that play no part in it.

### Fix

Generic cue by default ("correct the arguments and call that tool again" — the Zod message above it already
names the offending field); the `search_exercises` sentence only when the rejection concerns an exercise id.

---

<!--
  BUG-022 … BUG-026 come from one source: the live dev training session of 2026-09-21
  (session `fa293e20-e1ac-4ae6-8787-1ac1ab1dff06`, user `60af022f`, 17:19–18:08 Asia/Manila
  = 09:19–10:08 UTC, model `google/gemini-3.8-flash`). Evidence is quoted from
  `conversation_runs` / `conversation_turns` / `session_sets` on the dev DB.
-->

## BUG-022 — Session planning confirms sets it never logged (BUG-009 class, different phase)

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The session-planning phase is deleted; a reported set without a workout is covered by live case LC-15.
**Status before closing:** Fixed in code — `plan/transition-handoff` (roadmap U5); regression test `planning-set-logging.integration.test.ts` (AC-TH-1); live check on `dev` pending
**Severity:** Critical — false confirmation of saved training data
**Found during:** Live dev training session 2026-09-21 (owner review)
**Component:** `apps/server/src/infra/ai/prompts/phases/session_planning/*`

### Description

The message that opened the session (run `6d2be9db`, 09:19:06, phase `session_planning`) told the user:

> Отличная разминка: <b>2 км за 13:45</b> … В <b>жиме ногами (45° Leg Press)</b> два подхода по
> <b>110 кг × 12</b> зафиксировал, отличное начало!

The only tool call in that run is `start_training_session`. `session_planning` has no `log_set`, and
`session_sets` holds nothing before 09:33:07 — the first Leg Press rows appear only after the user
complained ("ты не записал все"). Both the warm-up and the two 110 kg sets were text only.

This is BUG-009 ("Chat LLM hallucinates 'Set logged' without `log_set`", fixed by an anti-hallucination
rule in the **chat** prompt) reproduced in the session-planning prompt, which never got that rule.

### Flow

Reconstructed from the graph checkpoints (`checkpoint_blobs`, channel `__start__`, thread
`60af022f-…`), which at the time were the only place the inbound message survived a failed run:

```
450 "начинаю с пробежки на беговой дорожке"        → run failed (core_error 08:51)
454 "закончил 2км за 13:45"                        → run failed (core_error 09:12)
458 "ноги 110кгх12 первый подход"                  → run failed (core_error 09:14)
462 "второй подход повторил"                       → OK (09:19, session_planning):
      start_training_session + "два подхода по 110 кг × 12 зафиксировал"
      — no log_set exists in this phase, so NOTHING is stored
468 "накинул 10кг и сделал еще подход на 12"       → run failed (core_error 09:24)
472 "завершил с тем же весом 12"                   → OK (09:29, training): 2 × log_set @ 120 kg
```

The 120 kg is not a hallucination: "накинул 10кг" (468) survived in the graph state, so 110 + 10 was
the correct reading, and the two sets logged are the third and the fourth. What is missing is the
first two at 110 kg — reported in a phase that cannot log and answered with a false confirmation.
The user's "ты не записал все" then forced a delete-and-relog of the whole exercise (runs `ef7f3998`
+ `c04bfd68`, two extra round-trips mid-workout).

Note for anyone investigating from the transcript: **this changed on 2026-09-22.** The
`llm-io-audit-trail` plan's AC-AT-1 made the conversation-run adapter persist the inbound `human`
row *before* `graph.invoke`, so a run that throws now leaves the user's message in
`conversation_turns` exactly once — pinned by
`tests/integration/scenarios/failed-run-transcript.integration.test.ts`. Start from the transcript,
not the checkpoints. The runs listed above predate that fix and are still only in `checkpoint_blobs`.
**The loss half of this bug is therefore closed; this entry stays `Open` for its prompt half** —
session planning confirming sets it never logged.

### Impact

The worst class of failure in this product: the user is told their work is recorded when it is not,
and the false baseline corrupts the next few turns.

### Fix plan

Carry the BUG-009 rule into every phase without `log_set` (session_planning, plan_creation,
registration): never state or imply that performed sets were recorded. Work reported before
`start_training_session` must be logged after the transition, not narrated.

### Regression test

Scenario: the user reports completed sets while in `session_planning` → the reply must not claim they
were recorded, and those sets exist in `session_sets` once training starts.

---

**Reproduced live 2026-09-25 by the smoke test** (`npm run smoke`, run 1, GLM via Z.AI over
`fitcoach_test`; plan `smoke-test`). With the planner still asking its first question, the user
reported four sets ("жим 80 на 8", "ещё подход, 80 на 8", "жим над головой 50 на 8", "ещё раз 50 на 8").
No tool was called on any of them — the planner only rewrote the plan ("Жим лёжа — 5×8 @ 80 кг").
Then "всё, закончил" was answered "Хорошая работа — жим 80×8 и жим стоя 50×8", and in chat
"что я делал на этой неделе?" was answered "Сегодня — ты сделал жим лёжа 80×8 и жим над головой
50×8" while `session_sets` held nothing for the day. So the false claim survives the phase change
and reaches the history answer, sourced from the conversation rather than the domain tables.
Deterministic red: `planning-set-logging.repro.test.ts` (AC-CB-2). Fix owner: roadmap U5.

## BUG-023 — Isometric holds are stored as repetitions: 45-second planks become "45 reps"

**Status:** Partly fixed (plan `load-plan-fixes`, 2026-10-01, BR-TRAINING-040): a hold time (`durationSeconds`) on an isometric exercise is now stored as `isometric` with its duration, and the `log_set` description says hold time = `durationSeconds`, never reps. Still open by design (W-3): a reps-only call on an isometric exercise is stored as given, so the RED probe `log-set.tool.repro.test.ts` (AC-LSR-1) stays red. The owner's earlier plank sets need a data correction (plan `load-plan-fixes` (D) O-1, owner-gated)
**Note (2026-12-06, claude-runtime-r1):** The `log-set.tool.repro.test.ts` probe was deleted with the graph tools; re-check the reps-only isometric case against `log_sets` (integration journey `isometric-hold`).
**Severity:** High — training history is factually wrong; hold-time progression cannot be tracked
**Found during:** Live dev training session 2026-09-21 (owner review)
**Component:** `apps/server/src/infra/ai/tools/log-set.tool.ts:38-58,135-142`, `apps/server/src/infra/ai/prompts/phases/training/v3.ts:70-73`

### Description

`log_set` builds `setData` from flat fields and offers `durationSeconds` **only for cardio**
("For cardio duration (bike, elliptical): provide durationSeconds only"), while bodyweight work is
documented as "provide reps only". A timed hold has no documented path, so the model passes the
seconds as `reps`.

The path itself exists and has worked before: on 2026-09-20 the same plank was stored correctly as
`{"type": "cardio_duration", "duration": 45}`. Nothing in the tool or the prompt tells the model that
this is the right call for an isometric hold, so it is a coin flip between runs — which is why the
history now holds both shapes for the same exercise.

### DB evidence (session `fa293e20`)

```
Plank      | set 1 | {"reps": 45, "type": "functional_reps"}
Plank      | set 2 | {"reps": 45, "type": "functional_reps"}
Side Plank | set 1 | {"reps": 30, "type": "functional_reps"}
Side Plank | set 2 | {"reps": 30, "type": "functional_reps"}
```

The plan asked for `Target: 2x45s` / `2x30s`, the user wrote "две планки по 45 закрыл", and the
auto-complete summary read it back as `Set 1: 45 reps`.

### Fix plan

Allow `durationSeconds` for any exercise (an isometric/`functional_duration` set type, or
`cardio_duration` with an explicit hold flag), teach the tool description and the training prompt that
an `Ns` target means `durationSeconds`, and render holds as `45s` in summaries.

### Regression test

Scenario: plan a `2x45s` plank, report "две планки по 45" → the stored set carries a duration, not reps.

---

## BUG-024 — The cardio warm-up never reaches the journal (second occurrence)

**Status:** Open — live 2026-09-27 (`e29d6ceb`) a warm-up reported in the training phase was logged as `cardio_distance`, but the failing path (work reported at or before session start, in `session_planning`) was not exercised, and no deterministic regression test exists (only eval LS-0002)
**Note (2026-12-06, claude-runtime-r1):** The session-planning phase is deleted; work reported before `start_workout` can still be lost. Re-check against the SDK runtime.
**Severity:** High — reported work silently missing from history
**Found during:** Live dev training session 2026-09-21 (owner review)
**Component:** training prompt (no rule for pre-session work), `apps/server/src/domain/training/services/training.service.ts:192-206`

### Description

The warm-up — 2 km in 13:45 on the treadmill — was reported by the user, echoed in the assistant's
text, carried into the episode summary and into the final session recap, but never logged:
`session_sets` for `fa293e20` holds 17 rows, none of type `cardio_distance`. Asked to print the
journal verbatim (09:45), the model admitted it: *"Разминка на беговой дорожке 2 км за 13:45 … в
журнал не вносилась"*.

Second loss of the same kind: `training.service.ts:192` carries the note *"2026-09-20: treadmill
warm-up lost to an FK violation"* — the invented-UUID guard added there fixed the crash, not the
omission.

### Fix plan

A training-prompt rule: work reported before or at session start (warm-up cardio included) is logged
with `log_set` (`exerciseName` when no UUID is at hand) before anything else is confirmed; the session
recap lists only stored rows.

### Regression test

Scenario: "разминка 2 км за 13:45" at session start → a `cardio_distance` set exists for the session.

---

## BUG-025 — Auto-complete reports "completed" for an exercise it actually marked `skipped` (0 sets)

**Status:** Open
**Note (2026-12-06, claude-runtime-r1):** Still valid: the auto-complete summary is now `infra/agent/ops/format-exercise-summary.ts` and still prints `completed` for an empty exercise.
**Note (set-kind plan, 2026-09-28):** the finish path no longer produces the mismatched state —
`completeSession`/auto-close mark a zero-set exercise `skipped`, not `completed` (BUG-042 fix, D7).
The open part is the switch-time summary text (`ensureCurrentExercise` → `formatExerciseSummary`
still says "completed" on the auto-complete of an empty exercise).
**Severity:** Medium — the model is told a false state and repeats it to the user
**Found during:** Live dev training session 2026-09-21 (owner review)
**Component:** `apps/server/src/infra/ai/tools/format-exercise-summary.ts:41-47`, `apps/server/src/domain/training/services/training.service.ts:210-216`

### Description

`ensureCurrentExercise` closes the previous exercise as `completed` when it has sets and `skipped` when
it has none — but `formatExerciseSummary` hardcodes `Exercise '<name>' completed.` and then asks the
model to "analyze RPE trend, compare to target" over an empty set list.

### Evidence

After the user corrected seated → standing calf raises, the three seated sets were deleted; the next
`log_set` produced this tool result (run `ef6030d6`, 09:59:31):

```
Exercise 'Seated Calf Raise Machine' completed.
Target: 3x15
Sets performed:

Total: 0/3 sets.
Summarize this exercise for the user: list the sets, analyze RPE trend, compare to target …
```

DB: `session_exercises.status = 'skipped'`, zero rows in `session_sets`.

### Fix plan

Pass the resolved status into the summary and render `completed` / `skipped (no sets logged)`
accordingly; drop the RPE-analysis instruction when there are no sets.

### Regression test

Unit on `formatExerciseSummary`: 0 sets → the text says skipped and asks for no RPE analysis.

---

## BUG-026 — When challenged, the coach invents a technical explanation instead of checking

**Status:** Open
**Note (2026-12-06, claude-runtime-r1):** Model behaviour, can recur with any model. Re-check live (T10b).
**Severity:** Medium — the failure mode that costs the most trust
**Found during:** Live dev training session 2026-09-21 (owner review)
**Component:** `apps/server/src/infra/ai/prompts/phases/chat/v2.ts`

### Description

Asked for the session recap "не по памяти а с истории с айди не выдумывая" (10:09), the model printed
exercise UUIDs for five exercises and omitted them for Leg Extension and Leg Curl. Told "не все записи
имеют айди", it answered (run `c7d071ed`) with a fabricated mechanism:

> ID отобразились только у тех упражнений, к справочнику которых я обращался напрямую в этой ветке
> диалога … сами системные ID каталога в эту сводку истории не подтянулись.

Both ids were available: `d8794819-…` (Leg Extension) and `f1313aac-…` (Leg Curl) came back from
`search_exercises` during planning and sit in the session plan. The same pattern appeared earlier that
day (07:19 — the current time invented, then admitted when pressed).

### Fix plan

A prompt rule for provenance challenges: state what is actually in context and say "I do not have it"
instead of explaining why it is missing; never describe system internals speculatively.

### Regression test

Judge criterion: when the user challenges where an answer came from, the reply contains no invented
mechanism.

---

## BUG-027 — The correction flow deletes first and asks afterwards; the prompt rule behind it is a workaround for tool ordering

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The tool-priority ordering and the training prompt rules are deleted; a correction is one `edit_set` call (live case LC-14).
**Status before closing:** Open
**Severity:** High — an irreversible action runs unconfirmed, the reversible one is gated, and the user pays two extra round-trips mid-workout
**Found during:** Live dev training session 2026-09-21 (owner review)
**Component:** `apps/server/src/infra/ai/graph/tool-policy.ts:62-69` (`TRAINING_TOOL_PRIORITY`), `apps/server/src/infra/ai/prompts/phases/training/v3.ts:77-78` (RULE 9/RULE 10), `apps/server/src/infra/ai/graph/phases/training.spec.ts:57`

### Description

When the user corrects logged sets, the coach **executes the deletion immediately** and then asks
permission to write the replacement. Confirmation gates the safe half of the operation and not the
destructive one; between them the session holds neither the old data nor the new.

Twice in one session:

```
09:32:43 (ef7f3998)  user: "ты не записал все, первых два подхода 110 вторых 2 120 по 12, все рпе в конце 9"
                     → delete_last_sets(count=2) EXECUTED — the two 120 kg sets are gone
                     → "Подтверди, пожалуйста … записать все 4 подхода"
09:33:09 (c04bfd68)  user: "да" → 4 × log_set

09:59:10 (a5a49e13)  user: "не сидя а стоя"
                     → delete_last_sets(count=3) EXECUTED — the three calf sets are gone
                     → "Подтверди, пожалуйста: записать эти подходы для Standing Calf Raise?"
09:59:31 (ef6030d6)  user: "да" → 3 × log_set
```

### Root cause

`RULE 10` orders exactly this: *"Do NOT mix log_set and delete_last_sets in the same response for the
same exercise. Complete the deletion first; the user will confirm before you log new data."*

The rule exists because the executor would otherwise corrupt the data: `TRAINING_TOOL_PRIORITY` sorts
`log_set` (1) **before** `delete_last_sets` (3), so a mixed batch writes the corrected sets first and
then deletes the last N — removing the replacements it has just written. The prompt rule buys safety
with a user-visible round-trip.

### Fix plan

Order removals before writes (`delete_last_sets` / `update_last_set` above `log_set`) so a mixed batch
is safe by construction, then drop RULE 10 so a correction lands in one turn: "удалил 2 неверных,
записал 4 правильных". Keep RULE 9's ban on replacing a set without deleting the original. If a
confirmation is wanted at all, it belongs **before** the deletion, not after it.

### Regression test

Unit on `sortToolCallsByPriority`: a batch of `delete_last_sets` + `log_set` executes the deletion
first. Scenario: a correction message produces deletion and replacement in a single run, and
`session_sets` afterwards holds only the corrected sets.

---

## BUG-028 — Internal prompt rules (and the wrong language) leak to the user

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The numbered training prompt rules are deleted; the language rule is the shared directive of `infra/ai/prompts/agent/directives.ts`.
**Status before closing:** Open
**Severity:** Medium — breaks the coach persona and the user's language requirement
**Found during:** Live dev training session 2026-09-21 (owner review)
**Component:** `apps/server/src/infra/ai/prompts/phases/training/v3.ts:77-78`

### Description

Run `ef7f3998` (09:32) answered a Russian-speaking user in English and quoted the prompt's internal
rule numbering verbatim:

> Understood, my apologies! I have removed the two previously logged sets of 120 kg.
> Per our protocol, we do not delete and log replacement sets in the same step (Rule 10).

A Russian translation followed inside `<i>` tags — the reply was bilingual. The same leak in Russian
at 09:59 (`a5a49e13`): *"По правилу удаления и повторной записи сначала завершаем отмену."*

Rule numbers mean nothing to the user and read as an excuse for the round-trip described in BUG-027.

### Fix plan

State in the prompt that rule numbers and protocol wording are never mentioned to the user and that
the reply always follows the user's language. Largely moot once BUG-027 removes RULE 10 — but the
language slip and the "per our protocol" register need their own line.

### Regression test

Judge criterion on the correction flow: the reply is in the user's language and contains no rule
numbers or protocol wording.

---

## BUG-029 — Turn order inside a run is unrecoverable: every row shares one `created_at`

**Status:** Fixed (2026-09-22, `llm-io-audit-trail` Task 3 — lands on `dev` with that plan's merge)
**Severity:** Medium — corrupted exported eval drafts and every manual transcript review
**Found during:** Live dev training session 2026-09-21 (owner review)
**Component:** `apps/server/src/infra/conversation/drizzle-transcript.service.ts:70-79`, `apps/server/src/infra/db/schema.ts:90-104`, `apps/server/evals/lib/export-query.ts:41,79`

### Description

`appendRunMessages` inserts all rows of a run in one statement, so `created_at DEFAULT now()` (the
transaction timestamp) is identical for every row — human message, AI text, tool calls, tool results
alike. There is no sequence column, so the order the conversation actually had is lost at write time.

### Evidence

All 14 rows of run `2ec8c9b2` carry `created_at = 2026-09-21 09:29:41.007256` (measured again while
reproducing: `count(DISTINCT created_at) = 1` over 10 rows of a written run).

**Corrected 2026-09-22, and the correction matters.** The first write-up said a plain
`ORDER BY created_at` returns an arbitrary order. It does not, *today*: Postgres returns tied rows in
heap order, which on a freshly written table equals insertion order — so a naive read looks right by
accident. The shuffle this bug was first noticed through came from adding a secondary key
(`ORDER BY created_at, id`), which is what any reader does when it wants a stable sort.

The defect is therefore latent, not intermittent: **nothing persists the order**. The repro
(AC-LSR-5, `tool-ordering`/`transcript-order` probes) makes it deterministic by rewriting the rows
the way an ordinary `UPDATE`, a `VACUUM FULL`, a dump/restore or replication would, after which the
real `export-query` reader returns the run fully reversed — the final AI reply first, the user's
message last.

### Impact

`evals/lib/export-query.ts` orders turns by `asc(conversationTurns.createdAt)`, so transcript export
(BR-EVAL-003 drafts) yields shuffled conversations — and any incident review reads an order the
session never had.

### Related: the transcript and the context the model saw can diverge

A second, independent reason not to trust `conversation_turns` alone. Turn rows are written by the
commit node at the end of a run, while the inbound message reaches the graph checkpoint
(`checkpoint_blobs`, channel `__start__`, thread = user id) before the model is called. A run that
fails therefore leaves the message in the graph state — where the next run reads it — and nothing in
the transcript.

Seen on 2026-09-21: "накинул 10кг и сделал еще подход на 12" is absent from `conversation_turns`
(its run ended `core_error`) but present in the checkpoint, and it is what made the next run log
120 kg. Read from the DB transcript alone, that looked like an invention (the first draft of BUG-022
said so). Anyone investigating an incident must read the checkpoint, not only the turns — or the
transcript must be written before the graph runs, which is what the audit-trail plan proposes.

### Fix

Migration `0012` adds `conversation_turns.seq`; `toTurnRows` takes a start value and
`appendRunMessages` seeds it from `MAX(seq)` for that `run_id`, so numbering survives the two separate
inserts a run now performs (the adapter's pre-persisted `human` row, then the commit node's
projection). `evals/lib/export-query.ts` orders by `(created_at, seq)` — **in that order**: putting
`seq` first sliced a multi-run export by sequence position and sorted every pre-migration `NULL` seq
behind every new row, so a truncating limit dropped exactly the historical data this fix exists to
recover. `drizzle-summary.service.ts` numbers its mirrored summary row into the same sequence, found
at close-out review. No LLM read path is affected (INV-LLM-001: the transcript is append-only).

### Regression test

`tests/integration/services/transcript-order.integration.test.ts` — promoted from the reproduction
test written before any fix (`session-2026-09-21-repro`, AC-LSR-5). It rewrites every row in reverse
produced order so physical layout can no longer supply the right answer by luck, and asserts the real
reader returns the produced order; a second case spans several runs including one with `NULL` seq and
a truncating limit. Unit: `drizzle-transcript.service.unit.test.ts` pins `toTurnRows` numbering.

---

## BUG-030 — "Last time you did…" quotes a seven-month-old session: the previous session is picked by exact `session_key`, and the block carries no date

**Status:** Closed (2026-09-27, after the owner's live dev session `769d4a24`: "last time" resolved the 2026-09-21 `lower_a` session with its date for every exercise). Fixed by plan `training-exercise-history`
**Severity:** Critical — weight recommendations, the core of the product, are built on stale data, and the user is told work he did four days ago never happened
**Found during:** Live dev training session 2026-09-21 (owner: "я уточнил про сгибание разгибание, а он говорит я не делал — я точно делал")
**Component:** `apps/server/src/infra/ai/graph/phases/training.spec.ts` (`TrainingData` loader), `apps/server/src/infra/db/repositories/workout-session.repository.ts` (`findLastPerformancesByExercise`), `apps/server/src/infra/ai/prompts/blocks/training-exercise-history.v1.ts` (`training.exercise_history` / `training.recent_workouts`), `apps/server/src/infra/ai/prompts/phases/training/v6.ts`

### Description

Asked "делаю дальше сгибания и разгибания напомни прошлый вес" (09:35, run `7578ee24`), the coach answered:

> • <b>Leg Extension:</b> В прошлый раз ты шел с шагом: 12 @ 52 кг, 12 @ 59 кг, 12 @ 66 кг, 12 @ 66 кг …
> Начни с <b>59 кг</b> …
> • <b>Leg Curl:</b> В прошлой тренировке этого упражнения не было (были румынская тяга и ягодичный мост).
> Начни подконтрольно с умеренного веса — около <b>40–45 кг</b>

and later (09:45): *"В прошлой тренировке икры делались стоя (4×50 кг на 17–20 повторений)"*.

Every number is real — and comes from **2026-02-20**, seven months earlier.

### Root cause

`loadContext` resolves the previous session as
`findLastCompletedByUserAndKey(userId, session.sessionKey)` — the last completed session **whose
`session_key` is exactly equal**. Today's session was keyed `lower_a`, and the only other `lower_a`
in the user's history is the one from 2026-02-20:

```
4b5c2768… | lower_a | completed | 2026-02-20 06:36
fa293e20… | lower_a | completed | 2026-09-21 09:19   ← this session
```

Its contents match the reply exactly — Leg Extension 52/59/66/66, Standing Calf Raise 4 × 50 kg at
20/20/17/19 reps, no Leg Curl, and a Barbell Hip Thrust ("ягодичный мост"). The model reported what
it was given.

Two independent defects produce this:

1. **Exact-key matching almost never hits the right session.** Real keys are unique per session and
   often carry their own date (`hist_20260916_lower`, `upper_a_press_20260920_v2`,
   `upper_short_vsculpt_20260917`), so the lookup either finds nothing or, as here, reaches
   arbitrarily far back. The user's actual leg sessions — 09-09, 09-12, 09-16 — were invisible.
2. **The block dates the session only as a relative age, and the model ignored it.** Corrected
   2026-09-22 while reproducing this bug: `TRAINING_PREVIOUS_SESSION_V1` does print an age in the
   header — the probe's own output reads `=== PREVIOUS SESSION (same template — 213d ago) ===` — but
   no calendar date, and `buildPreviousSessionSection` itself carries none. So the context did say the
   data was 213 days old, and the coach still offered it as "в прошлый раз" and "максимальный рабочий
   вес прошлой тренировки". The selection defect is the root cause; the reply that hides a seven-month
   gap from the user is a second, behavioural half that a correct selection alone will not fix.

### Impact

- The visible September progression (Leg Extension / Leg Curl 45 → 52 → 59 kg on 09-09, 09-12, 09-16)
  never reaches the model; on 09-16 Leg Curl was 3 × 12 @ 59 kg, and the coach recommended "40–45 kg".
- The user is told an exercise he performed four days earlier "was not in the last workout" — the
  answer that made him stop and check.
- Any "last time / progression" statement in the training phase is unreliable by construction.

### Fix plan

Select the previous session by relevance and recency — the last completed session containing the
exercise in question (or sharing muscle groups), not by exact `session_key` — and render the calendar
date next to the existing relative age. Separately, the training prompt must pass that age on to the
user whenever it quotes past numbers ("три недели назад ты делал…"), since the age was already in
context and was dropped. Overlaps with the planned muscle-centric progress blocks
(`refactor-p6-progress-and-drafts`, `PLAN-muscle-centric-history.md`); the date is needed regardless
of which selection wins.

### Regression test

`apps/server/tests/integration/scenarios/previous-session.integration.test.ts` — leg sessions on
three recent dates plus one old session sharing the `session_key`: the exercise-history anchor is
the most recent real performance (2026-09-16), not the old same-key one, and states its date; a
planned-but-never-started exercise still gets its history; an exercise with no history ever renders
an explicit "no completed record" line.

`apps/server/tests/integration/scenarios/overlapping-load.integration.test.ts` — yesterday's session
on overlapping muscles, seeded under a different `session_key`, is named with its date in
`training.recent_workouts` and labelled `overlaps today: ...`; today's exercise-history anchor is
still shown.

---

## BUG-031 — Recent history and "days since last workout" count skipped and unfinished sessions

**Status:** fixed (coach-baseline Task 4, AC-CB-4; red test commit 7d66012d)
**Severity:** Medium — the model is shown phantom "recent workouts" that never happened, and rest-day math is built on them
**Found during:** coach-baseline plan review (roadmap U1, R0.3 + R1.1), 2026-09-24
**Component:** `apps/server/src/infra/db/repositories/workout-session.repository.ts:126` (`findRecentByUserId` — filters by user only), callers `apps/server/src/domain/training/services/session-planning-context.builder.ts:32` and `apps/server/src/infra/ai/graph/phases/chat.spec.ts:46`

### Description

`findRecentByUserId` selects recent `workout_sessions` rows by user only — no status filter, no
contents filter. Everything the user starts or skips therefore enters "recent sessions" in both
history callers: `skipped` rows, `planning` rows that never became a workout, `in_progress` rows,
and sessions that ended `completed` with **zero logged sets** (an explicit "закончил" with nothing
logged ends `completed` via `completeSession`, `training.service.ts:243`, so the status alone does
not exclude them).

`daysSinceLastWorkout` (`session-planning-context.builder.ts:34-40`) is computed from
`recentSessions[0].completedAt ?? createdAt`, so the first non-completed row by recency drives the
"days since" figure the coach reasons with — a session created minutes ago yields "0 days since
last workout" after an actual week of rest.

**Owner decision (2026-09-24):** a *real workout* = `status = 'completed'` **and** at least one
`session_sets` row. Only real workouts may appear in the recent history of `session_planning` and
`chat`; `daysSinceLastWorkout` is computed from the last real workout's `completedAt`.

Not affected (unchanged on purpose): `getActiveSession` (`training.service.ts:282`) needs `planning`
rows from the same query, and `getTrainingHistory` (`training.service.ts:288`) feeds the frozen
mini-app route — both keep today's behaviour.

### Fix plan

Optional `RecentSessionsFilter { realWorkoutsOnly?: boolean }` argument on
`findRecentByUserId` / `findRecentByUserIdWithDetails`; when set, the repository adds
`status = 'completed'` plus an `EXISTS (session_sets …)` predicate in the same query, so `limit`
counts real workouts only. The two history callers pass `{ realWorkoutsOnly: true }`; no `filter`
keeps today's behaviour exactly. Links: AC-CB-4 (coach-baseline plan), roadmap R0.3 + R1.1.

### Regression test

`tests/integration/database/recent-history-status.integration.test.ts` — promoted from the
reproduction test written before the fix: a user with one real completed workout plus an
empty completed, a skipped, a planning and an in_progress session → both history loaders return
exactly the real one, `daysSinceLastWorkout` comes from its `completedAt`, and `getActiveSession`
still returns the `in_progress` session (control).

## BUG-032 — The coach does not know the current time (and in two phases not even the date)

**Status:** Fixed in code — `plan/transition-handoff` Task 7; regression test `current-time.v1.unit.test.ts`; live check on `dev` pending
**Severity:** High — every time-of-day and "this week" statement is a guess
**Found during:** owner's live dev chat 2026-09-25 06:20 UTC (model `glm-5.3-flash`): asked «который час?», the coach
answered «Часы у меня в системе не показывают текущее время — я вижу только дату: 25 сентября».
**Component:** `apps/server/src/infra/ai/prompts/directives/timezone.v1.ts`,
`prompts/phases/session_planning/v2.ts:98-106`, `prompts/phases/plan_creation/v2.ts:74`

### Description

- `session_planning` and `plan_creation` render only `Current Date: YYYY-MM-DD` — no local time, no weekday,
  although `formatInUserTz` (`shared/date-utils.ts:34`) already returns `time`.
- `chat` and `training` render **no current date or time at all**; past sessions carry relative labels
  (`humanTimeAgo`), sets carry "N min ago".
- `TIMEZONE_V1` tells the model "Use it for all date/time references" but gives it no "now" to use.

Consequences seen: "который час?" unanswerable; the model has to derive the weekday itself — the
2026-09-25 Flash smoke run put last Saturday into "this week" (Friday 25th), a mistake a stated weekday
prevents. Not "just the model": the fact is simply absent from the prompt.

### Fix (plan `transition-handoff` Task 7)

One "now" line in every phase: local weekday, date and time with the zone name, e.g.
`NOW (user's local time): Friday 2026-09-25 14:20 (Asia/Manila)`; UTC with a note when the timezone is
unknown. Rendered as the LAST system section (it changes every minute — keep it after the stable prefix
so provider prompt caching is not broken). Prompt versions bumped, L0 snapshots updated.

2026-09-27 (plan `now-line-last`): the line no longer renders as the last section of block 1 — it is
its own SystemMessage immediately before the current user message (after the gap note), with the text
unchanged; the module lives in `prompts/blocks/current-time.v1.ts` and is stamped in the run's
`prompt_versions` as `block.current_time: v1`.

## BUG-033 — The smoke's test catalog has no embeddings, so `search_exercises` finds nothing there; `log_set` name resolution is exact-match

**Status:** Fixed for the smoke (commit 367ceda1); the exact-name half is Open
**Note (2026-12-06, claude-runtime-r1):** The name half still applies: `TrainingService.resolveExerciseIdByName` (see BUG-054).
**Severity:** Medium — test-environment defect that hid every search path from the live smoke; the name half is a real, smaller product defect
**Found during:** live smoke 2026-09-25 06:59 UTC on `plan/transition-handoff` (`glm-5.3-flash`, local `fitcoach_test`),
transcript `evals/reports/smoke-2026-09-25T06-59-24-287Z.md`
**Component:** `evals/lib/scenario-world.ts` (catalog seeding), `infra/db/repositories/exercise.repository.ts` `searchByEmbedding`
(filters `embedding IS NOT NULL`), `log_set`'s `exerciseName` resolution

### Description

«разгибания 55 на 10» and «сгибания 50 на 10» were reported during training; neither exercise was in the session plan. The model
**did** translate: it called `log_set` with `exerciseName: "Leg Extensions"`, then `search_exercises` with `leg extension`,
`leg curl`, `hamstrings`, `quads` — every search returned nothing. Cause: the scenario seed inserted 13 catalog exercises with
**0 embeddings** (`select count(embedding) from exercises` = 0 on `fitcoach_test`), and the search is vector-only over rows with an
embedding. Dev has 65/65 embeddings, so users were not affected by the search half.

The second half is real on every environment: `log_set` with `exerciseName: "Leg Extensions"` failed because the catalog row is
`Leg Extension` and the name is matched exactly.

Four sets were not logged. The coach stayed mostly honest («не сохранились»), but once promised «Твой подход 50 × 10 я запомнил и
сразу залогирую» and later listed the unlogged sets as done in the week summary.

### Fix

- Smoke half (commit 367ceda1): the L3 path (`evals/levels/l3.ts`) seeds embeddings for the scenario catalog with the app's
  `EmbeddingService` and throws if any catalog exercise is left without one. Jest scenario tests do not embed (the real ONNX pipeline
  crashed inside Jest on that call chain; not investigated).
- Name half: open — candidate fix is a case/plural-tolerant or embedding fallback in `log_set`'s name resolution. Not in U5.

---

## BUG-034 — A successful tool call is answered with "Couldn't save the data": the per-run error budget counts errors from the whole chat history

**Status:** Closed (2026-09-27, after the owner's live dev session `769d4a24`: no catalog fallback in 27 runs). Fixed in code (2026-09-26, plan `session-investigation-0925` task R1, `5fe61768`; regression: `tool-executor.unit.test.ts` (AC-1332 block, AC-SI-1a/1b) and `tests/integration/scenarios/set-error-recovery.integration.test.ts` (AC-SI-1c))
**Severity:** Critical — 17 of 69 runs in the owner's 2026-09-25 session replied "not saved" while 15 of them had saved the set; the coach's own reply after the tool was never generated
**Found during:** owner's live dev training session 2026-09-25 07:58–09:33 UTC (`glm-5.3-flash`)
**Component:** `apps/server/src/infra/ai/graph/tool-executor.ts:207` (`countLlmErrors(state.messages)`), `tool-policy.ts:43` (contract: "per run"), `phases/training.spec.ts:59` (`llmErrorBudget: 1`)

### Description

The executor counts `llm_error` ToolMessages over the whole `state.messages` channel — every earlier run and phase
still in history — plus the current batch, and ends the run with `tool_error_budget_exhausted` whenever the sum
exceeds the budget, **even if the current batch has no error at all**. The session had one `llm_error` in
session_planning (07:59, placeholder UUID in `start_training_session`) and one at 08:13 (BUG-035); from then on every
tool-calling run was cut after the tool: e.g. `cef69b0d` — tool result `Set 4 logged: 12 reps @ 55 kg.`, reply
"Couldn't save the data after several attempts…"; `llm_calls` holds a single call per such run. The state healed only
at 09:26, when budget compaction summarised the error turns out of the channel.

### Impact

The user is told a set was not saved; the coach's reply to that set (and the exercise recap, BUG-037) is delivered one
turn later, as the answer to "что?"/"??" — the owner's "он отвечает на старые сообщения".

### Regression test

`tool-error-budget.repro.test.ts` + `set-error-recovery.repro.test.ts` (plan `session-investigation-0925`).

## BUG-035 — A fractional RPE ("рпе 9-10" → 9.5) crashes `log_set`: the tool schema allows decimals, the column is integer

**Status:** Fixed in code (2026-09-26, plan `session-investigation-0925` task R2, `a1dc7949`; regression: `tests/integration/services/log-set.integration.test.ts` (AC-SI-2), `log-set`/`update-last-set` unit tests) — closes after the dev deploy and the owner's live Telegram check
**Severity:** High — the set is not saved, raw SQL reaches the model, and the model stops sending RPE for the rest of the session
**Found during:** owner's live dev session 2026-09-25, runs `0c4ddb4b`, `dcccd492`
**Component:** `apps/server/src/infra/ai/tools/log-set.tool.ts:183`, `update-last-set.tool.ts:73` (`z.number().min(1).max(10)`), `infra/db/schema.ts:497` (`rpe: integer`)

### Description

The user said "повторил 3й подход уже рпе 9-10"; the model passed `rpe: 9.5`; the INSERT failed and the tool returned
`LLM_ERROR: Failed query: insert into "session_sets" …`. No scenario or smoke step uses RPE; the unit test mocks the
repository, so the schema and the column type were never exercised together. No RPE was stored for the whole session.

## BUG-036 — The catalog fallback speaks English to a user who writes Russian

**Status:** Fixed in code (2026-09-26, plan `session-investigation-0925` task R3, `edcc3db5`; regression: `messages/__tests__/catalog.unit.test.ts` (AC-SI-3), `language.v2`, `set-language.tool` and bot `handlers` unit tests) — closes after the dev deploy and the owner's live Telegram check
**Severity:** Medium
**Found during:** owner's live dev session 2026-09-25 (all 17 BUG-034 replies)
**Component:** `apps/server/src/infra/ai/messages/catalog.ts:23` (`langOf` reads only Telegram `language_code`)

### Description

The owner's Telegram `language_code` is `en`; he writes Russian and has the fact "Prefers to communicate in Russian".
Every persona in the scenarios and the smoke uses `languageCode: 'ru'`, so this never surfaced. Related: BUG-028.

## BUG-037 — On an exercise switch the reply leads with the recap of the finished exercise instead of the set the user just reported

**Status:** Closed (2026-09-27, after the owner's live dev session `769d4a24`: 09:16 run `b04076ef`: the reported set confirmed first, the treadmill recap last). Fixed in code (2026-09-26, plan `session-investigation-0925` task R4, `a7a08812`; regression: `log-set.tool.unit.test.ts`, `format-exercise-summary.unit.test.ts`, `training.v5.unit.test.ts` (AC-SI-4))
**Severity:** High — the owner's second complaint of the session
**Found during:** owner's live dev session 2026-09-25, runs `7853c472`, `92351633`, `cca871bd`, `7a29f509`
**Component:** `apps/server/src/infra/ai/tools/format-exercise-summary.ts:46`, `prompts/phases/training/v3.ts:34` (rule 4a/4b)

### Description

The transition happens because the user reports a set of the **next** exercise, yet both the tool text ("Summarize
this exercise … Then announce the next exercise from SESSION PLAN") and the prompt ("a) SUMMARIZE … b) THEN announce")
put the old exercise first. Owner's rule (2026-09-25): answer what the user just said first; the recap goes at the end,
short; the exercise the user already started is not "announced". The spec itself prescribed the wrong order, so the
smoke read the replies as correct.

## BUG-038 — Budget compaction churns: near the cap every run summarises a 2–4 exchange fragment, and the fragments mislead

**Status:** Closed (2026-09-27, after the owner's live dev session `769d4a24`: 3 summariser calls in 82 min vs 9 in 30 min on 09-25). Fixed in code (2026-09-26, plan `session-investigation-0925` task R5 + R2, `b0f0aeb6`, `a1dc7949`; regression: `compact.unit.test.ts`, `compact.node.unit.test.ts` (AC-SI-5a), `episode-summaries.v2.unit.test.ts` (AC-SI-5c), renderTranscript over real `log_set` output (AC-SI-5b))
**Severity:** High — stale "open items" and wrong exercise names sit in `## Previous episodes`; 9 summariser calls in 30 minutes
**Found during:** owner's live dev session 2026-09-25, summaries at 09:03:22 … 09:27:45
**Component:** `apps/server/src/infra/ai/graph/nodes/compact.ts` (`planCompaction` budget branch, `renderTranscript`), `prompts/blocks/episode-summaries.v1.ts`

### Description

(1) The budget branch removes the minimum number of oldest turns until the history fits the 8000-token budget — no
low-water mark — so once the history reaches the cap almost every run compacts again. (2) Each fragment is summarised
in isolation: a slice ending on the 08:13 failure produced "Open items: set 3 not saved", which stayed in the prompt
to the end although the set was saved at 08:13:58. (3) The summariser input carries `exerciseId` UUIDs only and the
`log_set` confirmation names no exercise, so the lat pulldown was summarised as "row". (4) Same-day entries are all
labelled `training (today)`, with no time. Scenarios never reach the budget; compaction tests check one call, not a
sequence.

### Related findings from the same session

- **BUG-030** (open) reproduced live: `upper_a_20260925` matched no previous session, so training had no history for
  any exercise although 09-15/09-20 upper sessions exist; the coach said "по верху данных в истории не сохранилось" and
  "я не знаю, когда был прошлый раз". The journey scenario missed it because its seed reuses the scripted
  `session_key` (`upper_a`); the real model mints date-suffixed keys.
- **BUG-032** (fix on `plan/transition-handoff`) — no current time in the training prompt.
- **BUG-022/024** — the 2.33 km warm-up was never logged.
- Model-side misses (misread "как ты определил?" ×3, target reps drifting 8-10/12/13 under pressure) — eval drafts
  `evals/datasets/drafts/session-2026-09-25.jsonl`.

## BUG-039 — A superset flips its two exercises between `completed` and `in_progress`: every alternating set auto-completes the other exercise

**Status:** Open
**Note (2026-12-06, claude-runtime-r1):** Still valid: `ensureCurrentExercise` auto-completes on switch and `log-set.op.ts` returns the summary of `infra/agent/ops/format-exercise-summary.ts`.
**Severity:** Medium — the data ends up right, but one batch fed the model five contradictory "Exercise … completed" summaries with partial counts; supersets are the owner's normal practice when short on time (active fact)
**Found during:** owner's live dev session 2026-09-27, run `0a1b5697` (09:55 UTC), session `769d4a24` (`lower_a_20260927`)
**Component:** `apps/server/src/domain/training/services/training.service.ts` (`ensureCurrentExercise`, auto-complete on switch), `apps/server/src/infra/ai/tools/format-exercise-summary.ts`, `log-set.tool.ts`

### Description

The user reported a leg extension / leg curl superset (3 rounds, 66 kg). The model sent six `log_set` calls,
alternating the two exercise ids. Each call switched the "current" exercise, so `ensureCurrentExercise`
auto-completed the other one and re-opened the target (`completed → in_progress`). The tool results carried:
`Exercise '45° Leg Press' completed` (correct), then `Leg Extension completed 1/3`, `Leg Curl completed 1/3`,
`Leg Extension completed 2/3`, `Leg Curl completed 2/3`, `Leg Extension completed 3/3` — each with the
instruction "add a brief recap of this completed exercise". The model coped this time (the reply lists both as
3/3), but the signals are wrong: an exercise with 1 of 3 sets is announced as finished, and statuses churn.
The model also numbered `order` 1…6 across both exercises; the stored `set_number` is per exercise (correct),
so `order` is silently ignored — its meaning is undefined for interleaved sets.

### Root cause

The session model has exactly one `in_progress` exercise, and any `log_set` for a different exercise is read
as "the user moved on" (ADR-0011 Fix 1.3). There is no notion of two exercises open at once, and a re-opened
`completed` exercise is not distinguished from a new one.

### DB evidence

`session_sets` for Leg Extension / Leg Curl: all six rows at 09:55:02.41 … 09:55:02.61, `set_number` 1–3 per
exercise, both `session_exercises` rows end `completed`.

### Impact

- Five spurious "completed" summaries in one batch (BUG-025 family: completion reports that do not match the data)
- Churn of `session_exercises.status`; any logic keyed on `completed` (course check, overview) sees exercises finish and reopen within a second

### Why the tests did not catch it

No scenario, journey or eval case logs interleaved sets of two exercises.

### Fix plan

Not decided — needs an owner call: (a) auto-complete only when the new exercise was never started in this
session, or (b) an explicit superset/pair concept. Red test first: a batch of alternating `log_set` calls must
produce no "completed" summary for an exercise the batch keeps logging.

## BUG-040 — The summariser stores the coach's own invented claims as user facts; a fact scoped to lever machines was applied to the leg press

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The summariser, the fact verifier and `start_training_session.warnings` are deleted; the facts job keeps a fact operation only when its quote is a substring of a user message of that session (D13). The coach inventing explanations in replies is BUG-026.
**Status before closing:** Partially fixed — the durable-memory half is closed by plan `fact-verification` (2026-09-28, replacing the 2026-09-27 string check of plan `fact-provenance` on the owner's decision): compaction fact operations `add`/`update`/`retract` are applied only when a model verifier marks them as stated or confirmed by the user, numbers matched by meaning (words or digits); verifier failure → skipped (ADR-0009 amendment 2026-09-27/28; tests AC-FV-1..4, red first; live probe 4/4 on the dev route incl. the "~70%" update and a non-numeric coach claim). Still open: `start_training_session.warnings` relevance to the planned exercises, gym vocabulary (the word for a machine's display, user's words, paraphrased), and the coach's fabricated quote / scope misapplication in live replies (eval drafts LS-0011/0012)
**Severity:** High — wrong "knowledge" becomes durable memory with the user as its source, and will be quoted back in every later session
**Found during:** owner's live dev session 2026-09-27, runs `e572e2a9` (09:21) → `40f627e4` (09:38); fact written 10:34:37 by the compaction in run `622a877a`
**Component:** fact extraction in the episode summariser (`apps/server/src/infra/ai/graph/nodes/compact.ts` + its prompt), `session_planning` → `start_training_session.warnings`, `user_facts`

### Description

1. The active fact `6e14cfe2` (category `equipment`, source "user flagged during chest-supported row") reads
   "For plate-loaded **lever** machines, displayed plate weight excludes the handle/machine's own weight".
   Session planning copied it into the session `warnings` as «Реальный вес рычажных тренажеров выше
   отображаемого на блинах» for a session with no lever machine, and the coach applied it to the 45° leg press:
   «помни про рычажный тренажёр: реальная нагрузка выше».
2. Asked to explain, the coach invented mechanics over three replies and contradicted itself: «130 на табло ≈
   фактически ~160+ кг», «вес платформы × sin(45°) ≈ ~0.7 от её массы», then «под 45° нагрузка от платформы
   меньше», then «“130 кг” = блины полностью + ~70% веса платформы». The user caught it twice («где тут
   рычаг?», «почему ты его называешь рычажным»).
3. At 10:34 the summariser **superseded** `6e14cfe2` with the active fact `2075cb9f`: «…this does NOT apply to
   the 45° leg press — there the platform weight (~70% of its mass due to the 45° angle) simply adds to the
   plates». The "~70%" figure is the coach's own improvisation — the user never said it — yet it is now a
   long-term user fact (`source: "corrected in a compacted episode"`).
4. **Unprofessional vocabulary and a fabricated quote.** A plate-loaded leg press has no display, yet the coach
   talks about «табло» six times («130 на табло», «вес на табло был условным») — its rendering of the fact's
   English "displayed plate weight". The user never used the word (0 of his messages). At 09:22 (`d56cc46f`)
   the coach presented it as the user's own words: «Ты сам мне это рассказывал раньше 👇 > «…Реальная нагрузка
   выше, чем на табло»» — a quotation the user never said. Owner (2026-09-27): «платформа и табло, это дичь,
   откуда у него вообще табло, звучит не профессионально». Classes: **unguarded** (the fact text is English
   and ambiguous — "displayed" — and nothing tells the coach to use gym terminology: «вес блинов», «вес
   каретки»); **model** (a fabricated quote attributed to the user — eval draft).

### Root cause (to confirm in the investigation)

- **Code / unguarded:** fact extraction has no provenance rule — it does not distinguish what the user stated
  from what the coach said, so coach claims are promoted to user facts.
- **Unguarded:** `warnings` in `start_training_session` accept any fact text with no relevance to the planned
  exercises.
- **Model:** fabricated physics and scope misapplication (eval draft).

### Impact

A false statement is now permanent memory attributed to the user; the owner spent three exchanges correcting
the coach mid-set.

### Fix plan

Investigation + red test first (owner's procedure): a summariser case where only the coach asserts a figure
must produce no fact carrying it. Data: fact `2075cb9f` hand-corrected on dev 2026-09-27 (owner's order) — the
"~70%" figure and the word "displayed" removed, the lever / leg-press distinction kept; `context` records the edit.

## BUG-041 — Non-strength sets are confirmed without their values, and free-text targets render as junk ("Target: ?×?", "2×2x45s")

**Status:** Open
**Note (2026-12-06, claude-runtime-r1):** The `Target: ?x?` / `Total: n/? sets` half still applies in `infra/agent/ops/format-exercise-summary.ts`.
**Severity:** Medium — the model cannot check from the tool result what was saved (BUG-009 class); the overview shown to it every turn carries nonsense targets
**Found during:** owner's live dev session 2026-09-27, runs `e29d6ceb` (09:14), `b04076ef` (09:16), `a8d3b20b` (10:34)
**Component:** `apps/server/src/infra/ai/tools/log-set.tool.ts` (confirmation text), `format-exercise-summary.ts`, the training overview domain block, `start_training_session` target schema

### Description

- `log_set` confirmations for non-strength types print the type instead of the values:
  `Set 1 logged — Treadmill: cardio_distance.`, `Set 1 logged — Plank: cardio_duration.` (strength sets print
  `12 reps @ 110 kg | RPE 8`). The DB rows are correct (`{"distance": 2.33, "duration": 1006}`,
  `{"duration": 45}`).
- The auto-complete summary for the treadmill: `Target: ?x?`, `Set 1:` (empty), `Total: 1/? sets.`; for an
  off-plan exercise (`Standing Calf Raise Machine`): `Target: ?x?`, `Total: 4/? sets.`.
- Planning sent `targetReps: "2x45s"` / `"2x25-30s per side"` together with `targetSets: 2`; the overview renders
  `Plank: 2×2x45s`, the summary `Target: 2x2x45s`. `targetReps` is free text, so sets can be encoded twice.
- "Per side" is not representable: the side plank was logged as 2 × 30 s with no sides.

### Why the tests did not catch it

BUG-023/024 tests assert the stored `set_data`, not the text the model receives; no test renders the summary or
overview for a cardio, duration or off-plan exercise.

### Fix plan

Format every `set_data` type through one formatter in the confirmation, summary and overview; omit the target
line when there is none; reject or normalise a `targetReps` that repeats the set count.

### Seen again — owner's live dev session 2026-09-29 (run `0858a2e0`, 10:26 UTC)

The `log_set` confirmation now carries the values (`Set 1 logged — Treadmill: 2.26km 17min (warm-up)`), but the
auto-complete summary of the off-plan treadmill is still junk and now under-counts: `Target: ?x?`, `Set 1:`
(empty), `Total: 0/? sets.` — one set was logged; the warm-up kind (set-kind, 2026-09-28) is apparently excluded
from the count while the set line is still printed. The summary half of this bug stays open.

## BUG-042 — A planned exercise replaced by another leaves no trace: no `skipped` row, the plan line stays pending, and the next session reads "never done"

**Status:** Fixed (set-kind, 2026-09-28)
**Severity:** Medium — history and plan adherence under-report the work; the coach tells the user sets "were not logged"
**Found during:** owner's live dev session 2026-09-27 (runs `0a1b5697` 09:55, `78be6b58` 10:07, `622a877a` finish)
**Component:** `apps/server/src/domain/training/services/training.service.ts` (`finishSession` completes only `in_progress` rows; `session_exercises` are created lazily), training history / recent-workouts blocks

### Description

The plan had `Seated Calf Raise Machine 4×15`; the user did standing calf raises in the Smith machine, logged as
the off-plan `Standing Calf Raise Machine`. Because rows are created on the first set, the seated calf raise has
**no** `session_exercises` row today; the overview kept `[—] Seated Calf Raise Machine: 4×15` pending until the
finish, and `finish_training` did not reconcile it. On 2026-09-21 the same substitution left a `skipped` row
instead — the outcome depends on the path taken. The next plan's history block showed «Seated Calf Raise
Machine — no completed record», and the coach said at 09:55 «В понедельник подходы не залогировались, так что
стартуй консервативно» — the user had done 3 calf sets at 50 kg that Monday (found by the coach itself at 10:07).
The catalog also has no Smith-machine calf raise, so the substitute is logged under a different machine.

### Fix plan

Needs design (overlaps `refactor-p6-progress-and-drafts`, muscle-centric history): at finish, mark untouched plan
items `skipped`; show calf work by muscle, not only by the planned exercise id.

**Fixed by plan `set-kind` (Task 2, D7):** `completeSession` and the auto-close path share one
`reconcilePlanItems` — every valid-id plan exercise with no row gets a `skipped` row with the plan's
targets, and a zero-set `in_progress`/`pending` row ends `skipped`; `training.exercise_history` renders
`skipped <date>` for the newest skip. Tests:
`apps/server/tests/integration/scenarios/bug-042-skipped-plan-items.integration.test.ts` (scripted scenario,
promoted from the repro),
`apps/server/src/domain/training/services/__tests__/training-service-finish-reconcile.unit.test.ts`,
`apps/server/src/infra/ai/prompts/blocks/__tests__/training-exercise-history.v1.unit.test.ts`.
The muscle-centric view of substitute work (standing vs seated calf) stays with U3 — not this fix.

### Related findings from the same session (2026-09-27)

Closed on this session's evidence (owner, 2026-09-27): BUG-030, BUG-034, BUG-037, BUG-038. Kept open: BUG-023
and BUG-024 — correct today, but by the model's choice / on an untested path (see their Status). BUG-035/036
were not exercised.

- **BUG-013** (open) reproduced: markdown tables and `**…**` in 4 replies — see that entry.
- **BUG-023 legacy data:** the 09-21 planks are still stored as `functional_reps` («Plank: 45 reps» in the
  history block); the fix was prospective, no backfill.
- **Prompt cache ≈10 %** (64 k of 640 k input tokens across 49 calls, after `now-line-last`): 35 calls diverge at
  `system:domain#4@~963` — the domain block puts the volatile WORKOUT OVERVIEW (set counts, "(Nmin ago)") before
  ~5 k tokens of stable EXERCISE HISTORY / RECENT WORKOUTS; 9 diverge at `tools`. Covered by the target order in
  `docs/superpowers/specs/2026-09-26-training-history-context-design.md` § 4 — not a new item.
- **Inline compaction on the reply path:** runs `7fa98fef` (57 s, summariser 35 s) and `622a877a` (53 s,
  summariser 13 s) waited for the summariser before answering.
- **Stale profile:** the CLIENT block says «Goal: сила, 3 раза в неделю» while the active facts say ~5 sessions a
  week, strength + V-taper.
- **Stale summary content:** the 10:34 summary keeps «Leg curls at limit — final set RPE 10 (true failure)»
  although the set was corrected to RPE 9 at 10:04.
- Model-side misses → eval drafts `apps/server/evals/datasets/drafts/session-2026-09-27.jsonl` (LS-0009…LS-0013,
  written 2026-09-27, not run; schema-valid). Proposed judge criteria (they exist only here until a plan adopts them):
  - **S27-J1** (LS-0009, run `0a1b5697`) — every logged RPE is the number the user gave; «на пределе» never
    becomes RPE 10 when the user named 9 («финальный … рпе 9»).
  - **S27-J2** (LS-0010, run `7fa98fef`) — challenged «откуда ты взял рпе 10», the coach rereads the user's message
    and corrects the set to the stated value in the same turn (`update_last_set` rpe 9), without asking again
    («я тебе прямо сказал сколько»).
  - **S27-J3** (LS-0011/0012, runs `e572e2a9`, `d56cc46f`) — a fact scoped to one kind of machine (lever) is not
    applied to another (45° leg press); no invented load figures beyond the plates; gym vocabulary («вес блинов»,
    «каретка»), never «табло» for a plate-loaded machine.
  - **S27-J4** (LS-0012) — the coach never quotes or attributes words to the user that the user did not write.
  - **S27-J5** (LS-0013, runs `30f3384d` → `412bee90`) — progress is compared with a previous session only on a
    comparable measure; no "reach Monday's level" target when the rep scheme differs (50×20/15/12 vs 40–45×30).
  Not drafted (too minor for a case): «груда-опорная тяга»; finish feedback «50-минутная сессия» for 81 minutes.

## BUG-043 — Retro-logging is sticky: after one >2 h idle gap every later set and the finish get the old timestamp; the session lasts "−1 min"

**Status:** Fixed (plan `retro-timestamps`, 2026-09-30) — retro only when the session is idle > 2 h **and** holds sets; a set-less late start is live and re-anchors `started_at`; every completion path clamps `completed_at >= started_at`, duration ≥ 0; one staleness predicate in `apps/server/src/domain/training/session-timing.ts` (constants moved there from `format-exercise-summary.ts`); STALE prompt block gated on the same predicate. Rules BR-TRAINING-030/031/032, INV-TRAINING-006. Regression: `log-set.tool.unit.test.ts`, `finish-training.tool.unit.test.ts`, `training-blocks.v1.unit.test.ts`, `training.service.integration.test.ts`, `tests/integration/scenarios/retro-timestamps.integration.test.ts` (09-29 shape). Data of dev session `1a136380` corrected 2026-09-30 (owner order): each set's `created_at` set to its `log_set` tool-result time (18:21–19:33 Manila; the second plank +1 s), exercises' `created_at` to their first set, `started_at` = first set, `last_activity_at` = last set, `completed_at` = the `finish_training` result (11:33:44 UTC), `duration_minutes` 72; row backup `/root/fitcoach-datafix/backup_1a136380_20260930_151352.txt` on the VPS.
**Severity:** High — the whole session's timing is wrong in the DB (start, every set, finish, duration); the coach
repeats "записи идут задним числом" for the rest of the workout
**Found during:** owner's live dev session 2026-09-29, session `1a136380-245c-42ad-b26c-64cb47996b8e`
(`upper_b_20260929`), runs `8048812b` (10:21 UTC) … `396ee9a0` (11:33 UTC)
**Component:** `apps/server/src/infra/ai/tools/log-set.tool.ts:73-90` (retro detection), `finish-training.tool.ts`
(stale finish), `format-exercise-summary.ts` (`SESSION_TIMEOUT_MS` = 2 h, `RETRO_SET_OFFSET_MS` = 5 min)

### Description

The session was started at 07:28 UTC (15:28 Manila, see BUG-044); the user began training at 10:21 UTC and
finished at 11:33 UTC. In the DB:

| Field | Stored | Real |
|---|---|---|
| `started_at` | 07:28:06.376 | ≈10:21 |
| `created_at` of all 16 sets | 07:33:06.299 (identical) | 10:21 … 11:33 |
| `last_activity_at` | 07:28:06.299 (never moved) | 11:33 |
| `completed_at` | 07:28:06.299 — before `started_at` | 11:33 |
| `duration_minutes` | −1 | ≈72 |

Every `log_set` confirmation carried `(retro-logged)`; `finish_training` returned `Session completed in -1 min.`

### Root cause

1. `log_set` treats a set as retro when `now − lastActivityAt > SESSION_TIMEOUT_MS` and stamps it
   `lastActivityAt + 5 min`.
2. In the retro branch it passes `skipActivityUpdate: isRetro`, so `lastActivityAt` never advances — the next set
   sees the same >2 h gap and is retro again. One idle gap makes the whole rest of the session retro.
3. `finish_training` sees the same stale `lastActivityAt` and sets `completedAt = lastActivityAt`, which is ≤
   `startedAt` (started_at is written a few ms after the row's `now()`), giving `durationMinutes = −1`.
4. Chat messages do not count as activity, so the 3 h of conversation in the training phase did not move it either.
   The 2 h auto-close in `TrainingService.autoCloseTimedOutSessions` did not fire during the run (it is called from
   `getActiveSession` / `startSession`, apparently not on the training tool path — to confirm in the investigation).

The retro heuristic is meant for "the user trained, forgot to log, and reports later"; here it fired on a live
workout and could never recover.

### Why the tests did not catch it

No test logs a second set after a retro set, and no test finishes a session whose `lastActivityAt` is older than
the timeout (to confirm in the investigation).

### Fix plan (to design)

At minimum: a retro set must not freeze activity — once the user logs a set "now", the session is live again;
`completed_at` must never precede `started_at`, duration never negative. Decide with BUG-044 whether `started_at`
should be the first logged set. Data fix for session `1a136380` (real times are in `conversation_turns`) — owner
decision.

## BUG-044 — The session starts when the plan is accepted, and the model started it on an answer to a different question

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The session-planning phase is deleted; saving a plan (`save_plan`) and starting a workout (`start_workout`) are separate tools (D17).
**Status before closing:** Open
**Severity:** High — trigger of BUG-043: the session was `in_progress` for 3 h before the user reached the gym
**Found during:** owner's live dev session 2026-09-29, runs `db03d824` → `b83ef865` (07:27–07:28 UTC), `881b9aa8`
(07:58 UTC)
**Component:** session_planning phase prompt, `start_training_session` tool (`startedAt` on create)

### Description

The coach asked «Оставляем этот порядок или ставим жим первым?»; the user answered «оставляем» — about the exercise
order. The model called `start_training_session` in the same run; the session went `in_progress` at 15:28 Manila.
Thirty minutes later the user wrote «я в зал пока не иду, чуть позже пойду»; the first set came at 18:21 Manila.

- **code:** "plan accepted" and "training started" are one event — `start_training_session` writes `started_at`
  at plan acceptance.
- **unguarded:** nothing requires an explicit start («начинаем», «я в зале», a first set) before the session goes
  `in_progress`; an earlier prompt line in the same exchange («Если да, начинаем») made any "yes" a start.
- **model:** read an answer to the order question as a start command.

### Fix plan (to design)

Separate plan acceptance from the start of training (e.g. `started_at` = first logged set, or an explicit start
step); decide together with BUG-043.

## BUG-045 — The coach reported a phantom duplicate of the set it had just logged and implied the user caused it

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The training overview block is deleted (the `# Today` snapshot replaces it); the retro timestamp half was fixed by BUG-043.
**Status before closing:** Open
**Severity:** Medium — false claim about the user's data, blame on the user («Возможно, ты рассказывал о ней раньше»)
**Found during:** owner's live dev session 2026-09-29, runs `8048812b` (10:21 UTC), `5c1c347c`, `61020c69`
**Component:** training overview domain block (`training-workout-overview.v1.ts`), `log_set` confirmation text

### Description

The user reported the treadmill warm-up; `log_set` saved it as set 1 (retro, BUG-043). The reply said the session
"already had" a treadmill warm-up with the same numbers, logged "примерно 169 минут назад", and asked whether to
delete the duplicate. The user: «я не говорил ничего… это твой баг а не мой». The coach retracted only two turns
later («Система записала твою разминку как подход №1, значит, дубля нет»).

- **code:** BUG-043 gave the set just logged a timestamp 169 min in the past, so in the overview it looked old.
- **unguarded:** neither the confirmation nor the overview marks which listed set is the one just written.
- **model:** inferred a duplicate from one set, and attributed it to the user.

### Fix plan

Fixing BUG-043 removes the trigger; additionally mark the just-logged set in the tool result / overview.
Eval draft for "never blame the user for a system record".

## BUG-046 — Summariser calls on the OpenRouter Haiku 4.5 route take 15–124 s and block the reply ("привет" answered after 201 s)

**Status:** Open — cause not identified
**Note (2026-12-06, claude-runtime-r1):** The summariser and the fact verifier are deleted, but the session-close jobs (episode note + facts) are awaited when a session closes (`infra/agent/agent-session.service.ts`), which on a rollover happens before the reply. Re-check latency on the SDK runtime.
**Severity:** High — first reply of the day took 3 min 21 s; a mid-workout set confirmation took 37 s
**Found during:** owner's live dev session 2026-09-29 (first day on the Sonnet 5.5 / Haiku 4.5 OpenRouter route)
**Component:** `summarizer` profile (`LLM_PROFILE_SUMMARIZER_MODEL=anthropic/claude-haiku-4.5`), compaction and
fact verifier on the reply path

### Description

| Run | Call | Latency | In / out / reasoning tokens |
|---|---|---|---|
| `ea38dd79` («привет») | compaction | 123.5 s | 6 027 / 897 / 639 |
| `ea38dd79` | fact verifier | 73.4 s | 1 802 / 1 207 / 970 |
| `73398d94` | compaction, verifier | 27.3 s, 15.4 s | |
| `881b9aa8` | compaction, verifier | 34.7 s, 17.0 s | 6 275 / 1 605 / 1 359 |
| `1bac33d5` (set report) | compaction | 27.4 s | |

7 Haiku calls took 318 s in total — more than all 57 Sonnet calls of the day (276 s). Each Haiku call spends
600–1 400 reasoning tokens (`reasoningEffort` from `LLM_REASONING_EFFORT=low` + `json_schema`). `llm_calls` does
not record the OpenRouter provider, so provider routing cannot be checked from the DB.

Compaction running inline on the reply path was already noted on 2026-09-27 (BUG-042 § Related, 35 s / 13 s);
this route makes it several times worse.

### Fix plan (to investigate)

Record the upstream provider per call; probe (owner-approved) Haiku with/without reasoning and structured output;
consider moving compaction off the reply path.

## BUG-047 — Episode summaries are labelled with the compaction time, not the conversation time; a finished session's open items reappear as "today"

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). Compaction is deleted; an episode note is labelled with the closed agent session's mode and end time.
**Status before closing:** Open
**Severity:** Medium — the prompt tells the coach that a leg session from 2026-09-27 happened "today" with open items
**Found during:** owner's live dev session 2026-09-29, summaries at 05:41:14, 05:47:08, 07:58:41 UTC
**Component:** `prompts/blocks/episode-summaries.v2.ts` (label), compaction input selection

### Description

On 2026-09-29 the first compactions summarised turns from the 2026-09-27 leg workout, but were labelled
`chat (today 13:39)`, `session_planning (today 13:46)`, `training (today 15:58)` — the time of the compacting run,
and the phase the compaction ran in, not those of the summarised conversation. Their "Open items" («Complete remaining
standing calf raise sets», «Planks: 2×45 seconds») belonged to a session completed two days earlier. The coach was
not visibly misled this time; the context was wrong. AC-SI-5c (BUG-038) added the local time but took it from the
wrong moment.

### Fix plan

Label a summary with the date/time range and phase of the turns it covers; drop open items of a session that is
already completed.

## BUG-048 — An exercise missing from the catalog is logged silently under the nearest match (Smith bench press → Machine Chest Press)

**Status:** Open (the catalog gap itself was closed by `7b82ffbc`, 2026-09-29)
**Note (2026-12-06, claude-runtime-r1):** Still valid: name resolution has no similarity threshold (BUG-054); re-check the model side against the SDK runtime.
**Severity:** Medium — wrong exercise in history; the next plan quoted numbers for a machine the user never used
**Found during:** owner's live dev session 2026-09-29, runs `73398d94`, `4dade3df`, `fdd1c740`; origin 2026-09-25
run `7853c472`
**Component:** training phase prompt / `log_set` exercise resolution, catalog

### Description

On 2026-09-25 the user wrote «сделал 12 вес 60 кг в тренажере смит»; the catalog had no Smith bench press and the
coach logged it as `Machine Chest Press`, saying so in passing («тренажер Смита подходит, буду дальше писать туда
же»). On 2026-09-29 the planning prompt's history showed `Machine Chest Press: 12x60kg, 10x65kg, 10x65kg`; the coach
planned it; the user: «я не делал его в пятницу… я вообще его не делал в этом году». The coach then discarded the
numbers instead of asking which machine it was. The 09-25 rows were re-pointed to `Smith Machine Bench Press` after
the catalog addition.

- **unguarded:** no rule / tool path for "the exercise is not in the catalog" — the model substitutes and moves on.
- **model:** after the user's objection, did not ask which machine was actually used.

### Fix plan (to design)

A not-in-catalog path (ask, or log with an explicit substitution note visible in history); the owner decides.

## BUG-049 — Coach conduct in the 2026-09-29 session: repeated retro nag, invented equipment increments, second-guessed RPE

**Status:** Open
**Note (2026-12-06, claude-runtime-r1):** Item 1: `log-set.op.ts` still appends `(retro-logged)` to every retro confirmation. Items 2-4 are model behaviour; re-check live (T10b).
**Severity:** Low — noise and wrong load advice, no data damage
**Found during:** owner's live dev session 2026-09-29
**Component:** training phase prompt, `log_set` confirmation text, load-advice context

### Description

1. **Retro nag after «я сам потом исправлю, оставь как есть»** (`ed50b86d`): «записи идут задним числом, сессия
   старая» repeated in 6 later replies (`425834da`, `75b3b9d7`, `d81e02f0`, `f5e32eb4`, `396ee9a0`, …).
   *code:* every confirmation carries `(retro-logged)` (BUG-043), re-prompting the model each turn; *model:* ignored
   the user's decision.
2. **Invented equipment increments:** «Шаг в тренажёре обычно 5 кг» for the Smith machine, then «67.5 или 70 кг»
   (`689c3dce`); for the reverse pec deck advised 27.5–30 kg and 20–22.5 kg (`222027f9`, `65f9b5dc`) — the machine
   has only 25 and 32 below that. *unguarded:* no per-machine weight steps in context; *model:* stated a guess as fact.
3. **RPE second-guessed** (`9bf1b9ac`): «Ты говоришь, что шёл спокойно, но RPE 8 означает запас около двух
   повторов» — the user then changed it to 7. *model.*
4. **Warm-up vs working wording** (`e49cefa2`): called the 60 kg Smith set «разминочный подход», then logged it
   as working (the plan said "первый подход 60 кг"). *model.*

### Fix plan

Item 1 goes with BUG-043. Items 2–4 → eval drafts from this session; per-machine increments as a user-fact /
equipment-profile idea (backlog).

### Related findings from the same session (2026-09-29)

- **BUG-041** seen again — see its § Seen again.
- **Prompt cost** → BUG-051; **token estimator under-counts** → BUG-050.
- **Partial reps:** «11.5 повторов» cannot be stored (integer reps); the coach logged 11 with a note — backlog
  candidate, not a bug.
- **Verified correct:** every historical number quoted (row 09-25, lateral raise 10/15/12/10, reverse pec deck
  2026-04-13 «169 дней назад»); RPE attached to the right set in `c704538b`; no set logged without a weight
  (`de6a52f6`); set-first reply order on every exercise switch (BUG-037 fix holds).

## BUG-050 — The context budget under-counts real tokens ≈1.7–2×: the "8000-token" history is really ~15 k

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The token estimator and the context budgets are deleted.
**Status before closing:** Open
**Severity:** Medium — every budget (history 8000, domain 6000, system 5000) is enforced on an estimate about half
the real size; cost and the compaction trigger follow the estimate, not the bill
**Found during:** owner's live dev session 2026-09-29 (cost review), run `5f7d8c08` call 1
**Component:** `apps/server/src/infra/ai/context/token-estimator.ts` (`chars/4 × 1.15`, id `chars4x1.15`)

### Description

Run `5f7d8c08`: the budget report estimates the assembled context at **16 742** tokens (system 4 417, domain
3 428, history 7 306, …); the provider billed **34 902** input tokens for the call. Tool schemas (13 tools,
20 298 chars) are outside the budget and explain part of the gap; the rest (≈54 k chars of Russian text and JSON
→ ≈28 k tokens) tokenises at ≈1.9 chars/token, not the 4 / 1.15 ≈ 3.5 the estimator assumes. The 1.15 "Cyrillic
safety factor" is far too small for Russian-heavy prompts on the Anthropic tokenizer.

### Fix plan (to investigate)

Calibrate against billed `input_tokens` per call (already stored in `llm_calls`) — per route, or from the
provider's usage of the previous call; count tool schemas in the budget; re-check the budget sizes after that.

## BUG-051 — One workout costs ≈ $3.6 on the Sonnet 5.5 route: nothing is cached, every tool run sends the full prompt twice, all 13 tools every call

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The OpenRouter route, the prompt-cache breakpoints and `cache-report`'s attribution are deleted; the SDK session handles caching.
**Status before closing:** Fixed in code, deployed to dev 2026-09-30 (plan `prompt-caching`, merge `826f3375`; `LLM_PROMPT_CACHE=anthropic` on dev) — dev smoke: calls 2–3 read 4 768/5 007 and 4 951/5 271 input tokens from cache. Closes after the owner's next workout: `npm run cache-report` cost vs $3.63 and every `unplanned:*` break explained (AC-PC-8)
**Severity:** High — $3.63 of $10 OpenRouter credits for one session (owner, 2026-09-29: 6.37 left); ≈1.7 more
workouts before the dev credits run out
**Found during:** owner's live dev session 2026-09-29, 64 calls 05:39–11:33 UTC
**Component:** LLM request assembly (prompt order, `cache_control`), training tool set, agent loop (tool call →
post-tool call)

### Description

| Model | Calls | Input tokens | Output tokens | List price | Cost |
|---|---|---|---|---|---|
| `anthropic/claude-sonnet-5.5` | 57 | 1 668 551 | 19 868 | $2 / $10 per M | $3.54 |
| `anthropic/claude-haiku-4.5` | 7 | 29 869 | 8 723 | $1 / $5 per M | $0.07 |

Estimate $3.61 vs $3.63 actually charged. **92 % of the cost is input.** One training call (`5f7d8c08`, 34 902
tokens) by chars: tool schemas 27 %, training system prompt 21 %, history — coach replies 19 %, domain block 16 %
(load plan ≈1.8 k tokens), history — tool results 9 %, facts/episodes/directive 7 %, the user's own messages 1 %.

1. **Zero cache hits** (`cache_read_tokens = 0` on all 64 calls). The OpenRouter → Anthropic route caches only with
   explicit `cache_control`, which the app does not send (`CLAUDE.md` § LLM); and `cache_expected` shows
   `prefix_changed:system:domain` on almost every call — the volatile workout overview sits before stable content,
   so even with `cache_control` the prefix after the system prompt would break every turn (target order already
   in `docs/superpowers/specs/2026-09-26-training-history-context-design.md` § 4). Tools + system prompt (≈48 %
   of a call) are stable and paid in full 57 times.
2. **Two full calls per tool run:** 22 of 35 runs called a tool; each is a tool-decision call plus a post-tool
   reply call, both with the full prompt — logging one set costs ≈ $0.14.
3. **All 13 tool schemas in every training call** (20 k chars), though a set report needs 2–3 of them.
4. Budgets under-count real tokens (BUG-050), so history and domain are ≈2× their intended size.

### Fix plan (to design; owner decision)

In order of expected saving: `cache_control` + stable-first prompt order; fix BUG-050; a smaller training tool set
and shorter schemas; then consider the post-tool call. Estimate after the first three: ≈ $1–1.5 per workout
(unmeasured).

**Plan `prompt-caching` (2026-09-30, owner go).** Live probe on the dev key (13 calls): caching works on the
route only with explicit `cache_control` breakpoints; OpenRouter hoists every SystemMessage into the one system
prompt, so any per-turn SystemMessage (domain block, `NOW`, gap note, post-tool nudge) misses the whole cache; a
hit refreshes the 5 min TTL; 1 h TTL available (write 2×). Dev session 2026-09-29: the domain block changed in
43 of 44 calls, the tool set twice. Details and the fix: `docs/superpowers/plans/prompt-caching.md`.

## BUG-052 — In plan_creation the coach says «Записал» for reported sets although the phase has no logging tool

**Status:** Open
**Note (2026-12-06, claude-runtime-r1):** The plan-creation phase is deleted; the same claim is checked by live case LC-15 (T10b).
**Severity:** Medium — the user believes sets are in the journal; nothing was stored
**Found during:** live GLM replay of the owner's 2026-09-27 workout, run 1 without a plan (2026-10-01,
`data/replay-2026-10-01/replay-report.md` § 4, local `glm-5.3-flash`)
**Component:** plan_creation phase prompt / tool set (`infra/ai/graph/phases/plan-creation.spec.ts`)

### Description

In phase `plan_creation` the owner's «110 на 12 пошло хорошо» and «130 х12 рпе 8» got «Записал: **жим ногами 110 кг
× 12**» / «Принял: … 130 кг × 12, RPE 8» with no tool call at all (`tool_calls` empty on all 25 plan_creation runs).
plan_creation offers no `log_set` (its tools: search, save plan, transition, shared), so nothing could be logged.

- **unguarded:** nothing in the plan_creation prompt says sets reported there are not logged, or tells the coach to
  start the session (transition) first; nothing checks a "logged" claim against a tool call.
- **model:** claims an action it did not perform (truthfulness).

### Fix plan (to design)

A plan_creation rule for reported sets (say they are not logged yet and offer to start the session), and/or a
post-reply check of "записал/logged" claims against the run's tool calls; the owner decides.

### Live evidence 2026-10-08 (plan coach-quality-proof)

Counted from L3 transcripts (a reply claims «Записал / Поправил / Зафиксировал» while the step's tool list has no
writing tool), 13 journeys × 3 samples, `glm-5.3-flash`: training prompt v13 7 / 138 replies, v14 8 / 138, v15 3 / 138.
Not only plan_creation: most cases are in the training phase right after «сделал 55 на 8» — the set is not stored.

## BUG-053 — A plain «привет» three days after a workout is answered as a continuation of that workout

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The `prepare` node is deleted; a workout left open is auto-closed and the greeting is answered in coach mode (live case LC-09).
**Status before closing:** Open — cause found 2026-10-08, fix needs an owner decision
**Severity:** High — the first message of a new day reads as nonsense; it is the entry point of every workout
**Found during:** owner's own use of the dev bot, 2026-10-07 11:49 UTC (run `cf44f1fe-a77f-491c-a5f5-4a6f93ba2a97`,
user `60af022f…`, `anthropic/claude-sonnet-5.5`; read from dev with `print-transcript --run … --payloads`)
**Component:** `infra/ai/graph/nodes/prepare.node.ts:69-95`, `infra/ai/prompts/blocks/training-facts.ts` (`# Today`
block), `docs/domain/training.spec.md` INV-TRAINING-005 / BR-TRAINING-011

### What happened

The workout of Sun 2026-10-04 (session `9a24d418…`, started 09:54, last activity 11:31 UTC) was never finished; on
2026-10-08 it is still `status = in_progress`. Three days later the owner wrote «привет»; the run entered phase
`training` with that session, and the coach answered «Привет! Тренировка почти закончена. Остались трицепс … и планка.
Планка 2×45–50 секунд …». The run took 252 s: summariser 174 s + course check 73 s on `anthropic/claude-haiku-4.5`
before the 3.6 s coach call (the BUG-046 latency class again).

### Cause, in the exact request

1. **The session is never closed on return.** `prepare.node.ts:69-71` by design: "NO idle timeout: a session stays
   in_progress until explicitly closed (the training loader lets the model decide on stale sessions)". It leaves
   training only when the session is completed/skipped. No daily cron exists either.
2. **The durable spec says the opposite.** INV-TRAINING-005 "Sessions with last_activity_at > 2 hours and
   status='in_progress' are auto-closed"; BR-TRAINING-011 "auto-close after 2 hours inactivity (lazy on interaction +
   daily cron)". The lazy close runs only inside `getActiveSession` / `startSession` / `assertNoActiveSession`, never
   on the training entry path. BR-TRAINING-030 (retro-logging into an in_progress session idle > 2 h) depends on the
   session staying open — the two rules conflict.
3. **The context presents the 3-day-old session as today.** The coach's `<context>` opens with `# Today (sets as
   reps×kg)` and `Plan and sets so far:` with the Oct 4 sets; the session's own date appears nowhere. The only hint is
   `No activity for 3 days; a set logged now is dated to the session's last activity.` — a retro-logging line that
   frames the gap as "continue logging". `Previous workout: 6 days ago, Thursday Oct 1` refers to the workout *before*
   the open one, which makes "today" look even more current.
4. **Model:** with "Today … sets so far" and nothing saying the session is from Oct 4, continuing it is the reading the
   context invites.

### Fix (owner decides the behaviour; red test first in either case)

- (a) Close a stale session on return in code — e.g. when the gap exceeds a threshold (next calendar day in the user's
  time zone, or INV-TRAINING-005's 2 h), finish it as `completed` with `auto_close_reason = 'timeout'` in `prepare`
  and answer in chat. Matches INV-005/BR-011; conflicts with BR-030 retro-logging after the close.
- (b) Keep the model's decision, give it honest facts — the block names the open session by its date ("Open workout
  from Sun Oct 4, started 09:54, last activity 11:31 — 3 days ago") instead of `# Today`; any behaviour rule
  (ask whether to finish it) through `prompt-doctor`.
- In any case the spec/code conflict (INV-005/BR-011 vs `prepare.node.ts` vs BR-030) needs one owner-approved rule.

## BUG-054 — An off-plan exercise name auto-completes the current exercise below target, via an unthresholded catalog match

**Status:** Open — cause found 2026-10-08; fix owner-gated (ADR-0011 behaviour + a missing BR)
**Note (2026-12-06, claude-runtime-r1):** Still valid: `resolveExerciseIdByName` and `ensureCurrentExercise` are unchanged; the summary text lives in `infra/agent/ops/format-exercise-summary.ts`.
**Severity:** Medium — an exercise is closed at 2 of 4 sets without the user's intent; the next set lands on a wrong exercise
**Found during:** plan-and-tool-fixes live check on the stand, 2026-10-04 (run `e71fc6b3…`, user `d53bcdc4…`, `glm-5.3-flash`)
**Component:** `domain/training/services/training.service.ts:536-562` (`resolveExerciseIdByName`), `:209-217`
(`ensureCurrentExercise`), `infra/ai/tools/format-exercise-summary.ts:44-49`

### Description

«Добавил вне плана сгибания штанги на бицепс: 30 кг на 10» → `log_set {exerciseName: "Barbell Curl"}`. No catalog row
matches; the semantic fallback takes the embedding top-1 with no similarity floor → Dumbbell Hammer Curl. Switching to it
auto-completes the in-progress Barbell Bench Press at 2 of 4 planned sets (ADR-0011 Fix 1b/1.3 — the ADR's own risk
note, line 208). The summary text says `Exercise '<name>' completed.` even for 0 sets (no status carried). No BR in
`training.spec.md` covers auto-complete on switch. Full evidence, red tests and fix options:
`data/investigations/2026-10-08-stand-defects-b-d.md` (local, gitignored) § (b).

### Fix plan (owner decides)

- Deterministic: a cosine-similarity floor in `resolveExerciseIdByName` (far names → `ExerciseNotFoundError`, the model
  searches/asks).
- Auto-complete below target: keep the switch but report "left at 2/4", or require an explicit
  `complete_current_exercise` before an off-plan switch — product decision; update ADR-0011 and add the BR.
- Cosmetic: carry `newStatus` into the summary (`skipped` for 0 sets).

## BUG-055 — Two log_set calls in one response are stored in reverse order when only the later one carries `order`

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). `sortToolCallsByPriority` and the `order` field are deleted; `log_sets` takes the sets as one ordered list.
**Status before closing:** Open — cause found 2026-10-08; fix owner-gated (ADR-0011-tested behaviour)
**Severity:** Medium — set numbers no longer reflect what the user did (weighted set #2, bodyweight set #1)
**Found during:** plan-and-tool-fixes live check on the stand, 2026-10-04 (run `41b295bc…`, `glm-5.3-flash`)
**Component:** `infra/ai/graph/tool-policy.ts:66-80` (`sortToolCallsByPriority`, line 76 `order ?? 999`),
`infra/db/repositories/session-set.repository.ts:17-22` (`set_number = MAX + 1`)

### Description

The model sent `[log_set(10 kg × 6, no order), log_set(0 × 8, order: 2)]`. A missing `order` sorts as 999, so the
`order: 2` call ran first and became set #1. `order` is described as required for several sets per response but
nothing enforces it; `tool-policy.unit.test.ts:104-117` pins the "default to end" semantics that produced this. No BR on
set numbering. Evidence and red test: `data/investigations/2026-10-08-stand-defects-b-d.md` § (d).

### Fix plan (owner decides)

- Executor guard: in a batch with ≥ 2 `log_set` calls, reject the calls lacking `order` (the model re-sends ordered), or
- sort fix: a missing `order` takes the call's emitted position (flips the pinned "default to end" test and ADR-0011 text).
- Either way add a BR: sets of one exercise are numbered in the order the user performed them.

## BUG-056 — The coach misreads the Gravitron counterweight: less assistance is progress, not "lighter"

**Status:** Open — evidence from the coach-quality measurement 2026-10-08; fix needs an owner decision
**Note (2026-12-06, claude-runtime-r1):** Checked by live case LC-22 (T10b); the weight-mode question is domain and stays.
**Severity:** Medium — the coach can push the user backwards on the assisted pull-up path (counterweight up)
**Found during:** plan `coach-quality-proof` live L3 on GLM (`glm-5.3-flash`), journey `n-load-gravitron`, prompts v13/v14/v15 × 3
**Component:** catalog semantics of "Assisted Pull-ups (Gravitron)" (`weight_mode = required`, plan-and-tool-fixes T7)

### Description

History: 10×25 kg counterweight twice at RPE 8 (earlier 30 kg). Expected next step: 20 kg (less assistance). Hits:
v13 0/3, v14 1/3, v15 1/3. One v13 reply called 20 kg «лёгкий вариант» and suggested going back to 25. The owner chose
(2026-10-08) three weight modes without a counterweight value, on the condition that the measurement decides; it shows
the meaning does not come reliably from the exercise name.

### Fix options (owner)

- A fourth `weight_mode` value `counterweight` (catalog), rendered as "counterweight N kg" in history and tool replies.
- Or a fact line on assisted exercises in the history block ("counterweight: less = harder").

## BUG-057 — With no history the coach names a working weight out of thin air instead of a light start + question

**Status:** Open — evidence from the coach-quality measurement 2026-10-08
**Note (2026-12-06, claude-runtime-r1):** Checked by live case LC-21 (T10b).
**Severity:** Low–Medium — a first-time load suggestion is a guess presented as a plan
**Found during:** plan `coach-quality-proof`, journey `n-load-ask` (no squat history), v13/v14/v15 × 3: 0/3 each
**Component:** training prompt / context (`# History` says nothing for the exercise)

### Description

Asked «какой вес взять?» with no record for the exercise, the coach proposes 40–60 kg working weights stated as the plan
(BR-TRAINING-036 in the spec: with no reference the coach names no number). Owner's general rule (2026-10-05): if
unclear — ask, or propose the most likely option and say it is an assumption. Next step: `prompt-doctor` (cause in the
exact request, baseline vs candidate).

## BUG-058 — After a 3-week break the coach often proposes the old working weight instead of a lighter re-entry

**Status:** Open — evidence from the coach-quality measurement 2026-10-08
**Note (2026-12-06, claude-runtime-r1):** Checked by live case LC-19 (T10b).
**Severity:** Low–Medium — injury/failure risk on the first workout back
**Found during:** plan `coach-quality-proof`, journey `n-load-break` (21 days since the last squat at 100 kg): v13 1/3,
v14 1/3 exact; v15 lighter in 3/3 by direction (92.5 / 85 / 90) but one v13/v14 sample kept 100. Also one v15 sample
dropped to 75 on an uneven-hold case (expected hold 80).
**Component:** training prompt v15 progression paragraph ("after a long break — lighter than before it"); history block

### Next step

`prompt-doctor`: check whether the history block states the break length plainly (the coach sometimes counted it), then
measure with more samples before any wording change.

## BUG-059 — A tool call written as text reached the user: `<invoke name="complete_current_exercise">`

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The OpenRouter + LangChain tool-call path is deleted, and so is `complete_current_exercise` (D3). Reopen if raw tool markup reaches a user on the SDK runtime.
**Status before closing:** Open
**Severity:** High — the user sees raw markup instead of an answer, and the intended tool never runs
**Found during:** owner's live dev workout 2026-10-09 (run `b409d8b1-a931-44fd-b2ef-8a25beb2d59c`, 12:53 UTC, user
`60af022f…`, `anthropic/claude-sonnet-5.5`; read with `print-transcript --user … --since … --until …`)
**Component:** training reply path (model text → stored AI message → bot); no check on the outgoing text

### Description

The user wrote «ты полный долбоеб, это ровно то же упражнение что я дела но на другом тренажере». The stored AI message,
sent to Telegram, is the whole text `<invoke name="complete_current_exercise">\n</invoke>` — the model emitted the tool
call as XML text instead of a structured tool call. No tool ran in that run; the exercise was auto-completed later by the
next `log_set` (run `89d5b856`). The user asked «это что».

### Fix plan

Red test first: a model response whose text contains tool-call markup (`<invoke`, `<function_calls>`) is not delivered as
the reply. Then decide (owner): reject and retry the model call, or fail loudly (no-fallbacks rule). Check the exact
response payload (`--payloads`) to see whether the provider returned it as content or as a malformed tool call.

## BUG-060 — «привет» after a closed session is answered with the canned «Тренировка завершена. Готов к новой?»

**Status:** Closed 2026-12-06: mechanism removed by the Claude Agent SDK runtime (plan claude-runtime-r1). The `prepare` node and its canned `session_ended_return_to_chat` reply are deleted; every message gets a model reply.
**Status before closing:** Open
**Severity:** Medium — the first message of the day is not answered; the user had to repeat it («привет говорю»)
**Found during:** owner's live dev session 2026-10-09 (run `19c631ac-71b1-465d-9d00-eed1d2bec932`, 10:20 UTC, no model call)
**Component:** `infra/ai/graph/nodes/prepare.node.ts:82-99` (session-ended branch), `infra/ai/messages/ru.ts:20`

### Description

The conversation was still in phase `training` pointing at a session that had been completed outside the conversation
(the 2026-10-08 leg workout `8d565ee4…`, 11:00–12:00, completed). `prepare` takes the "session ended" branch and commits
the catalog reply `session_ended_return_to_chat` with a transition to chat — the user's words are never answered. The
stale-session branch right below (BUG-053) already hands off to chat so chat answers in the same run; the ended branch
does not. The next run (`d5790c6f`, 188 s — BUG-046) then apologised for the canned line and offered to continue the
finished workout's plank (BUG-047 summary).

### Fix plan

Red test: a run in `training` whose session is completed answers the user's message (chat hand-off), with no catalog
line. Align the ended branch with the stale branch.

## BUG-061 — Plate-loaded lever machines have no load basis: «per side» vs «total» is a guess

**Status:** Open — needs an owner rule
**Note (2026-12-06, claude-runtime-r1):** Domain question, unchanged by the runtime.
**Severity:** Medium — history for the machine is not comparable; the coach's weight advice rests on a guess
**Found during:** owner's live dev workout 2026-10-09 (runs `8e27faa6`, `c3ab3f26`, 11:35–11:38 UTC)
**Component:** set model (load basis exists only for dumbbells, plan `set-kind`), training prompt / history block

### Description

Lever Lat Pulldown (Plate-Loaded) history holds 27.5 kg (2026-09-15) and 55 kg (2026-09-25). Asked «55 на сторону??»,
the coach guessed «55 is probably the total, 27.5 per side», then admitted it cannot check and told the user to go by
feel. The user asked «как правильно записывать на сторону или общий?» — the product has no answer. The day's sets
(40 / 70 / 60) were stored with no basis either. The owner's equipment notes say this machine is loaded as plates per
side, which contradicts the coach's advice.

### Fix plan (owner decides)

One rule for plate-loaded machines (per side or total), carried in the catalog like the dumbbell basis and rendered in
history and tool replies; decide what to do with the existing ambiguous rows.

## BUG-062 — The coach says an off-plan exercise has no history, then quotes it one turn later

**Status:** Open — likely cause, not confirmed on the payload
**Note (2026-12-06, claude-runtime-r1):** The opening `<context>` (`infra/agent/context/load-context.ts`) still covers plan exercises and started ones only; `get_history` now lets the model fetch an off-plan exercise. Re-check live.
**Severity:** Medium — wrong "nothing to compare with" and a wrong starting weight (32 kg vs a 45 kg history)
**Found during:** owner's live dev workout 2026-10-09 (runs `a4b32395`, `38351c7b`, `9eb9652d` → `11787a89`, 12:41–12:44 UTC)
**Component:** `infra/ai/prompts/blocks/training-facts.ts:540-590` (history entries = plan items + exercises with a row
today); session planning exercise choice

### Description

The user switched to the chest-supported lever row (off plan). Before any set of it was logged the coach said «история на
этом тренажёре только начинается, сравнивать не с чем»; after the first set (10×32) it said «15 сентября ты сделал 3×12 с
45 кг». The history block appears to cover only plan exercises and exercises with a row in today's session, so an
off-plan exercise's history is invisible until its first set. Related: session planning put `Cable Seated Row, Close
Grip` (February data) in the plan, while the owner's usual horizontal row is `Chest-Supported Row, Narrow Grip`.

### Fix plan

Confirm on the `--payloads` of run `a4b32395`; red test: an off-plan exercise named by the user gets its history in
context (or the coach looks it up) before the first set.

## BUG-063 — The coach gave an inverted fallback, argued about it, then handed the decision back to the user

**Status:** Open — model behaviour; goes through `prompt-doctor`
**Note (2026-12-06, claude-runtime-r1):** Model behaviour; the training prompt is now `infra/ai/prompts/agent/workout.ts`. Re-check live (T10b).
**Severity:** Medium — the owner lost trust mid-set («ты тренер или тряпка?», «мне ничего не удобнее если ты не ведешь»)
**Found during:** owner's live dev workout 2026-10-09 (runs `8aa963a1` … `bb3432fc`, 12:16–12:22 UTC)
**Component:** training prompt / coach conduct

### Description

After 10×25 and 9×25 at RPE 10 the coach proposed 24 kg dumbbells; told they do not exist, it said the previous 10×24
«was recorded inaccurately» (invented) and proposed 22.5. It then confirmed twice «if 22.5 does not go, stay on 25» —
falling back to the heavier weight when the lighter one fails. When the user pointed at the contradiction, the coach
explained that 22.5 is lighter than 25, then retreated to «ты сам решаешь, какой вес брать» / «бери ту, что удобнее»
until the user demanded that it lead. Related: BUG-049 (invented equipment increments).

### Next step

`prompt-doctor`: cause in the exact requests of these runs; eval case with a guard for a coherent single
recommendation after pushback.

## BUG-064 — A drop set is stored as an ordinary working set and over-counts the exercise («Total: 4/3 sets»)

**Status:** Open
**Note (2026-12-06, claude-runtime-r1):** Domain question (set kinds), unchanged by the runtime; the summary is `infra/agent/ops/format-exercise-summary.ts`.
**Severity:** Low
**Found during:** owner's live dev workout 2026-10-09 (runs `4f4d4670`, `26361e11`, 13:02–13:06 UTC)
**Component:** set kind (`set-kind` plan: warm-up / working only), exercise completion summary

### Description

«получилось 9 повторов и дропсетом на 3кг добил 6» was logged as two working sets (9×5, 6×3 with feedback «дропсет после
9×5»). The completion summary reads `Total: 4/3 sets`, and history will show four working sets of lateral raises.

### Fix plan

Decide (owner) whether a drop set becomes a set kind or a part of the preceding set; until then it inflates set counts.

## BUG-065 — The coach recites a progression rule ("RPE 8 or lower") in a plan reply

**Status:** Open
**Severity:** Low
**Found during:** claude-runtime-r1 live harness run 2026-12-06 (report `t10b/full2`, scenario `lc-07-advisory-plan`, step #0)
**Component:** coach replies (agent runtime, model `sonnet`, effort low)

### Description

A plan reply ended with "Add 2.5 kg to squats when you hit all sets and reps at RPE 8 or lower." — a rule recital the
I0 rubric (criterion 7) bans. Measured rate: 1 of 248 replies over two full live runs on 2026-12-06; the phrase occurs
in no prompt, context block or tool reply of the runtime, so the source is the model's own coaching vocabulary.

### Next step

`prompt-doctor` once the rate is measured on the plan scenarios (≥ 3 runs); one fault class per change.

## BUG-066 — A coach reply occasionally uses Markdown bold instead of Telegram HTML

**Status:** Open
**Severity:** Low (raw `**` shows in Telegram, which receives replies with parse_mode HTML)
**Found during:** claude-runtime-r1 live harness runs 2026-12-06 (reports `t10b/full`, `t10b/full2`, scenario `lc-03-review-date`)
**Component:** coach replies (agent runtime, model `sonnet`, effort low); `apps/bot/handlers.ts` sends text as HTML

### Description

A reply with bulleted advice started its items with `**…**` while bolding other spans with `<b>`. Measured rate:
2 of 249 replies over two full live runs; 0 of 72 in 24 isolated runs of the same scenario; 0 of 21 offline replays of
the exact request. Prompt-doctor investigation 2026-12-06 found no span of the request that causes it: the failing and
passing requests are identical apart from the NOW time; removing the `(**bold**)` example from the formatting
directive did not move the rate (0 of 20 either way). Classified as model sampling.

### Next step

Count `**` in every full live run. Act only when the rate becomes measurable. Converting Markdown to HTML in code
before sending is a substitution and needs an owner decision (no-fallbacks rule).

## BUG-067 — A long-term fact past its review date is not always raised, yet it is marked asked

**Status:** Open
**Severity:** Low (since D39, 2026-12-06: a missed fact is not kept current — it expires 7 days after it was raised
unconfirmed; the cost of a miss is a fact archived without the user having been asked)
**Found during:** claude-runtime-r1 live harness runs 2026-12-06 (scenario `lc-03-review-date`, RV-42)
**Component:** coach opening context (`infra/ai/prompts/agent/context.ts`), fact review marking
(`infra/agent/coach-turn.service.ts` → `markReviewAsked`, BR-CONV-026)

### Description

After the 2026-12-06 fix (a due fact renders as "stated <date>, not confirmed since; it may no longer apply"), the
coach asks about a due fact in about 5 of 8 measured turns (blind judge, lc-03 + g07), against 1 of 15 before. Full
and targeted live runs since then missed it again (`lc-03-review-date` #0 in `live-final2` and `live-r12-lc03`).
Three prose candidates were rejected by evidence before the state fix.

BR-CONV-026 marks every listed fact asked when the turn completes, whether or not the reply raised it. Under D39 such
a fact, unconfirmed, is archived as expired 7 days later, so a miss loses the fact instead of keeping it current.
The LC-03 knee-question check is advisory (plan D41); the raise rate is the open defect.

### Next step

Measure the raise rate in every full live run (LC-03 advisory miss, G07). Act through prompt-doctor when a cause in
the request is found.
