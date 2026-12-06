# Fit Coach API Spec (MVP)

This spec is the canonical definition of the MVP API. Code must match this document.

Base URL: `/`

## Security

API is split into two route groups with different auth:

### Bot routes (`/api/bot/*`) — machine-to-machine

- Header: `X-Api-Key: <BOT_API_KEY>`
- Used by the Telegram bot process
- 401 if header missing, 403 if invalid

### App routes (`/api/app/*`) — user-facing (Mini App)

- Header: `X-Init-Data: <Telegram initData string>`
- HMAC-SHA-256 validated against `TELEGRAM_TOKEN`
- User identity extracted from signed initData (no userId in body)
- 401 if header missing or signature invalid

### Public routes

- `/health`, `/docs`, `/docs/*`, `/public/*`

Swagger (OpenAPI) additions:

```yaml
components:
  securitySchemes:
    ApiKeyAuth:
      type: apiKey
      in: header
      name: X-Api-Key
    InitDataAuth:
      type: apiKey
      in: header
      name: X-Init-Data
```

## 1. Health

- GET `/health`
- Response 200: `{ status: "ok", version: string, commit: string, buildTime: string | null, env: string, uptime: number }`
  (`version` / `commit` / `buildTime` from `APP_VERSION` / `APP_GIT_SHA` / `APP_BUILD_TIME`, `uptime` in seconds)

## 2. Users

### 2.1 Create/Upsert User

- x-feature: FEAT-0001
- POST `/api/bot/user`
- Request body (Zod):

```ts
{
  provider: string(min:1),
  providerUserId: string(min:1),
  username?: string,
  firstName?: string,
  lastName?: string,
  languageCode?: string,
}
```

- `languageCode` seeds the profile language only when the user is created; an existing
  user is returned unchanged — no field of the body overwrites it (BR-USER-001). The profile
  language changes only through the `language` field of the coach's `save_profile` tool, on the
  user's explicit request (BR-USER-030).
- Responses:
  - 200 `{ data: { languageCode: string | null } }` — `languageCode` is the profile language
    (the bot uses it for its own fixed texts); no internal id leaves the server (BR-USER-029)
  - 400 `{ error: { message: string } }`
  - 401 `{ error: { message: string } }`
  - 403 `{ error: { message: string } }`

## 3. AI Chat

### 3.1 Send Chat Message

- x-feature: FEAT-0003
- POST `/api/bot/chat`
- Request body (Zod, strict — a body carrying any other key, e.g. `userId`, is rejected with 400):

```ts
{
  telegramId: number(int, positive),   // the sender's Telegram user id (from.id)
  message: string(min:1),
}
```

- Responses:
  - 200 `{ data: { content: string, timestamp: string } }`
  - 400 `{ error: { message: string } }`
  - 401 `{ error: { message: string } }`
  - 403 `{ error: { message: string } }`
  - 404 `{ error: { code: "USER_NOT_FOUND" } }` — no user is registered under the Telegram id
  - 409 `{ error: { code: "THREAD_BUSY" } }`
  - 429 `{ error: { code: "LIMIT_REACHED" } }` — the subscription's usage limit stopped the turn
  - 500 `{ error: { code: "CORE_ERROR" } }`
  - 503 `{ error: { code: "LLM_UNAVAILABLE" } }`

  Response fields:
  - `content` (string): the coach's reply — the texts of the turn's assistant messages, joined.
  - `timestamp` (string): ISO 8601 timestamp of the response

  Error bodies carry the `code` only — never exception text or a stack (INV-LLM-006). The full
  table of codes and their meanings lives in `ARCHITECTURE.md`.

  Notes:
  - **Every coach turn — onboarding, coach chat (plans, past-workout edits, facts) and the workout — goes through this
    one endpoint.** There are no REST endpoints for training writes; the coach writes through its tools.
  - The route resolves the Telegram id to the internal user and calls `ConversationRunPort.run`; its implementation is
    the coach turn service on the Claude Agent SDK runtime (`docs/ARCHITECTURE.md` § Conversation runtime). The mode of
    the turn (`onboarding`, `coach`, `workout`) is derived from the user's state on every turn; the agent session is
    resumed or rolled over by rule.

### 3.2 Clear Context

- POST `/api/bot/chat/clear-context`
- Request body (strict): `{ telegramId: number(int, positive) }`
- Closes the user's open agent session without an episode note (`/clear_context`) and leaves a `system_note` in the
  transcript.
- Responses: 200 `{ data: { ok: true } }`; errors as § 3.1.

### 3.3 Compact

- POST `/api/bot/chat/compact`
- Request body (strict): `{ telegramId: number(int, positive) }`
- Closes the user's open agent session (`/compact`); its episode note and facts jobs run inside the request and are
  awaited before the response (a failed job is recorded on the session and does not fail the request, BR-CONV-022).
- Responses: 200 `{ data: { outcome: "compacted" | "nothing_to_compact" } }` (`nothing_to_compact`: no open session);
  errors as § 3.1.

### 3.4 Transcribe Voice Message

- x-feature: FEAT-0011
- POST `/api/bot/voice/transcribe` (route-level body limit 15 MiB)
- Request body (Zod, strict):

```ts
{
  telegramId: number(int, positive), // the sender's Telegram user id
  audioBase64: string(min:1),   // the Telegram voice file, base64
  mimeType: string(min:1),      // "audio/ogg" for Telegram voice (OGG/Opus)
}
```

- Responses:
  - 200 `{ data: { text: string } }` — the verbatim transcript, trimmed
  - 400 `{ error: { message: string } }` — request body fails the schema
  - 401 `{ error: { message: string } }` / 403 `{ error: { message: string } }` — as for every bot route
  - 404 `{ error: { code: "USER_NOT_FOUND" } }` — no user is registered under the Telegram id
  - 413 — body over 15 MiB (Fastify)
  - 422 `{ error: { code: "NO_SPEECH" } }` — the provider found no clearly spoken words
  - 500 `{ error: { code: "CORE_ERROR" } }`
  - 503 `{ error: { code: "STT_UNAVAILABLE" } }` — STT disabled (`AISTUDIO_API_KEY` unset), provider error or timeout

  The route only transcribes: it writes nothing and does not touch the conversation. The bot sends
  the transcript to `/api/bot/chat` (§ 3.1) as the user's message. Error bodies carry the `code`
  only (INV-LLM-006). Provider: Google AI Studio `generateContent` (`STT_MODEL`, default
  `gemini-3.8-flash`) behind `SpeechTranscriberPort` (`docs/domain/speech.spec.md`); configuration `STT_*` in `.env.example`.

### Notes

- Every message of a turn is stored in `conversation_turns` (append-only, labelled with the turn's coach mode, ordered
  by `run_id` + `seq`); one row per turn in `conversation_runs`; one row per model API call in `llm_calls`.
- The model's memory between turns is the agent session (`agent_sessions`, resumed by id); a closed session leaves an
  episode note, the last three of which ride in the coach `<context>`.

## 4. Mini App Endpoints (`/api/app/*`)

All endpoints authenticated via `X-Init-Data` header (Telegram initData HMAC validation).
User identity is extracted from the signed initData — no userId in request body.

### 4.1 Get Profile

- GET `/api/app/profile`
- Returns the full profile of the authenticated user
- Response 200:

```ts
{
  data: {
    id: string,
    username?: string | null,
    firstName?: string | null,
    lastName?: string | null,
    gender?: string | null,
    age?: number | null,
    height?: number | null,
    weight?: number | null,
    fitnessGoal?: string | null,
    fitnessLevel?: string | null,
    profileStatus?: string | null,
    timezone?: string | null,
  }
}
```

- 401 `{ error: { message: string } }` — missing or invalid initData
- 404 `{ error: { message: "User not found" } }` — no user row for the authenticated id

### 4.2 Get Active Session

- GET `/api/app/session/active`
- Returns the active workout session (status `in_progress` or `planning`) with exercises and sets, or `null`
- Response 200:

```ts
{
  data: WorkoutSessionWithDetails | null;
}
```

- 401 `{ error: { message: string } }`

### 4.3 Start Session

- POST `/api/app/session/start`
- Creates a new workout session in `planning` status
- Response 200:

```ts
{
  data: WorkoutSession;
}
```

- 401 `{ error: { message: string } }`
- A start never conflicts: it creates a `planning` session even while another workout is `in_progress`; the
  conflict is checked by Begin (§ 4.4).

### 4.4 Begin Session

- POST `/api/app/session/:id/begin`
- Transitions session from `planning` → `in_progress` (sets `startedAt` and `lastActivityAt` to now)
- Response 200:

```ts
{
  data: WorkoutSession;
}
```

- 401, 403 (not the user's session), 404 (no such session) — `{ error: { message: string } }`
- 409 `{ error: { message: string, code: "SESSION_NOT_PLANNING" } }` — the session is not in `planning` status
- 409 `{ error: { message: string, code: "ACTIVE_SESSION_EXISTS" } }` — another workout of the user is already
  `in_progress` (INV-TRAINING-002)

### 4.5 Update Session Plan

- PATCH `/api/app/session/:id/plan`
- Replaces the planned exercises of the session after the user's edits (reorder, delete)
- Request body:

```ts
{
  exercises: Array<{
    exerciseId: string,
    exerciseName?: string,
    targetSets: number,
    targetReps: string,
    targetWeight?: number,
    restSeconds: number,
    notes?: string,
  }>
}
```

- Response 200: `{ data: WorkoutSession }`
- 401, 403, 404

### 4.6 Get Active Plan

- GET `/api/app/plan`
- Response 200: `{ data: WorkoutPlan | null }` — the user's active plan, or `null`
- 401 `{ error: { message: string } }`

Every other workout write (logging sets, finishing, editing a past workout) is a coach turn through
`/api/bot/chat`. The routes that duplicated it, the two retired 410 routes, `GET /api/bot/user/:id` and the dev-only
`/test*` endpoints were deleted on 2026-12-06 (ADR-0014 Decision 9): no client called them.

### Shared Types (Session API)

```ts
type SessionStatus = 'planning' | 'in_progress' | 'completed' | 'skipped';

interface WorkoutSession {
  id: string, userId: string, planId: string | null, sessionKey: string | null,
  status: SessionStatus,
  place: string | null,              // where the workout happened, in the user's words; null = not stated
  startedAt: string | null, completedAt: string | null, durationMinutes: number | null,
  userContextJson: object | null, sessionPlanJson: SessionRecommendation | null,
  lastActivityAt: string,
  autoCloseReason: 'timeout' | 'new_session_started' | 'manual' | null,
  createdAt: string, updatedAt: string,
}

interface WorkoutSessionWithDetails extends WorkoutSession {
  exercises: SessionExerciseWithDetails[],   // each: session exercise + exercise (with muscles) + sets: SessionSet[]
}

interface SessionSet {
  id: string, sessionExerciseId: string, setNumber: number,
  rpe: number | null, userFeedback: string | null,
  createdAt: string, completedAt: string | null,
  setData: SetData,
  setKind?: 'warmup' | 'working' | null,   // null = recorded before set kinds existed (counts as working)
}

type SetData =
  | { type: 'strength', reps: number, weight?: number, weightUnit?: 'kg'|'lbs', restSeconds?: number,
      perHand?: boolean }   // true: dumbbell/kettlebell weight is per hand (set by the server from the catalog)
  | { type: 'cardio_distance', distance: number, distanceUnit: 'km'|'miles'|'meters', duration: number,
      inclinePct?: number /* 0–30 */, pace?: number, restSeconds?: number }
  | { type: 'cardio_duration', duration: number, intensity?: 'low'|'moderate'|'high', restSeconds?: number }
  | { type: 'functional_reps', reps: number, restSeconds?: number }
  | { type: 'isometric', duration: number, restSeconds?: number }
  | { type: 'interval', workDuration: number, restDuration: number, rounds?: number }
```

## Notes

- All responses are JSON.
- Errors follow `{ error: { message, code? } }`.
- On future DB integration, user payloads may expand; this spec will be updated first.
