# Raw LLM Exchange — the exact HTTP request and response of every model call, kept 14 days

- Status: planned
- Branch: plan/raw-llm-exchange
- Source: BUG-059 (run `b409d8b1`, 2026-10-09): the provider answered `finishReason: tool_calls` with an empty
  `toolCalls` and the call written as text. Its cause cannot be found: `llm_calls.response` holds LangChain's reading
  of the answer (`text`, `toolCalls`, `finishReason`, `usage`), not what the provider sent — `invalid_tool_calls`,
  the native finish reason, the provider's content blocks, the OpenRouter generation id and the routed provider are
  lost. The raw response already exists in memory (`model.factory.ts` sets `__includeRawResponse: true` for
  `usage.ts`) and is stripped before anything is stored.
- Owner decisions (2026-10-11): store detailed raw logs, at least short-term — **raw exchanges are kept 14 days**.
- Measured on dev 2026-10-11 (for sizing, not a target): ~550 model calls/month; request ≈ 40 KB as text, ≈ 19 KB
  stored (TOAST-compressed); response ≈ 1 KB. Raw exchanges add roughly 10–15 MB per 14 days.
- Executor: orchestrator session on the Orca host; workers per `docs/ORCHESTRATION.md`; Opus close-out review.
  Server code in `apps/server/src` (paths relative to it), commands from `apps/server`.

## 0. Rules for the worker

Same as `plan-and-tool-fixes.md` § 0: base on `origin/dev` (check `git merge-base --is-ancestor origin/dev HEAD`),
red first with the failing line recorded in § 3, one commit per task `feat(<area>): … (raw-llm-exchange T<N>)`, no
attribution lines, schema changes only through `npm run drizzle:generate`, no durable spec edits (the orchestrator
applies the owner-approved BR text in T5), escalate instead of guessing. A failure to record never fails or delays
the user's reply — it is logged at `error` level (no silent drop, no substitute data).

## 1. Tasks

### T1 — Capture the HTTP exchange at the transport (AC-RLX-1)

Do:
- In `infra/ai/model.factory.ts`, pass `configuration.fetch`: a wrapper over the global `fetch` that records, per
  HTTP call to the LLM endpoint: request URL, method, request body (exact string sent), response status, response
  headers (no `authorization`, no cookies), response body exactly as received (a streamed body is read from a
  `clone()` and stored as the full text), start/end time, and a network error (class + message) when there is no
  response. The caller receives the original response untouched.
- Correlation with the run: a run-scoped `AsyncLocalStorage` (`runId`, `userId`) entered where the conversation run
  starts (`conversation-run.adapter.ts`); a call outside any run (e.g. scripts) is stored with null `run_id`. The
  per-run sequence number follows the order the requests were sent.
- New table `llm_http_exchanges` (migration): `id`, `run_id` (nullable, no FK — like `llm_calls`), `user_id`,
  `seq`, `created_at`, `url`, `status` (nullable), `request_body text`, `response_headers jsonb`, `response_body
  text`, `error_class`, `error_message`, `latency_ms`.

Verify: unit tests with a stubbed `fetch` — JSON body and SSE body stored byte-for-byte; the caller still reads the
full body; the `authorization` header is absent from the stored row; a rejected fetch stores the error and the
rejection still reaches the caller; a recorder failure is logged and the response is still returned. DB-backed
integration test: one model call inside a run scope → one row with that `run_id`.

### T2 — `llm_calls` keeps what LangChain could not parse (AC-RLX-2)

Do: `llm-call-recorder.ts` also stores `invalid_tool_calls` (name, args, error) and the provider's native finish
reason from the raw response, when present.

Verify: unit test — an AIMessage with `invalid_tool_calls` and `tool_calls: []` → the stored `response` carries both.

### T3 — Retention: 14 days, run by the app (AC-RLX-3)

Fact: the existing `llm_calls` prune (`CICD.md` § 7b) depends on an owner-installed cron, and none is installed on
the VPS (`crontab -l`, 2026-10-11). A retention that depends on a manual step does not run.

Do: config `LLM_HTTP_EXCHANGES_RETENTION_DAYS` (default 14); the server deletes `llm_http_exchanges` rows older than
the window on startup and once a day; each pass logs the count deleted. A failed pass is logged at `error`.

Verify: unit test of the SQL builder (window from config); integration test — rows of 15 and 13 days, one pass →
only the 13-day row remains.

### T4 — `print-transcript --raw` (AC-RLX-4)

Do: `--raw` prints, per model call of the run, the stored HTTP status, response headers and response body (request
body only with `--raw-request`, it is large). Documented in `docs/LOGGING_GUIDE.md` next to `--payloads`.

Verify: unit test of the formatter; on dev after deploy, `print-transcript --run <id> --raw` on a fresh run shows the
provider's body with the OpenRouter generation id.

### T5 — Spec and docs (orchestrator, owner-approved text)

BR-LLM text for the raw exchange (what is stored, 14-day retention, no secrets); `CICD.md` § 7b gains the in-app
retention; `LOGGING_GUIDE.md` § print-transcript.

## 2. Acceptance

- AC-RLX-1 — every LLM HTTP call in a run leaves one `llm_http_exchanges` row with the exact request and response
  bodies (or the network error), linked to the run; no API key in the row.
- AC-RLX-2 — a response whose tool calls LangChain could not parse is visible as such in `llm_calls.response`.
- AC-RLX-3 — raw exchanges older than 14 days are deleted by the app without any manual step.
- AC-RLX-4 — `print-transcript --raw` shows the provider's own answer for a run.
- Live check on dev after deploy: one owner message → the run's raw row exists and carries the generation id.

## 3. Red-first record

(filled by the workers)

## Not in this plan

- The BUG-059 behaviour (what the run does when `finishReason: tool_calls` comes with no executable call) — owner
  decision pending (one retry vs a typed error); planned after this plan gives the evidence.
- The `llm_calls` 30-day prune that never runs (same cron gap as T3) — reported to the owner.
- VPS disk at 99 % (694 MB free; 8.8 GB in 179 deploy backups that `deploy.sh` never rotates) — reported to the
  owner; affects the deploy of this plan.
