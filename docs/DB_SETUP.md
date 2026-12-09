# Database Setup (PostgreSQL + pgvector)

## 1. Start Docker

The server requires a running **Docker** (container with PostgreSQL).

- **macOS:** open **Docker Desktop** and wait until the menu bar shows “Docker Desktop is running”.
- If Docker is not installed: https://docs.docker.com/get-docker/

Verify in the terminal:
```bash
docker info
```
If you do not see `Cannot connect to the Docker daemon`, you can proceed.

## 2. Start the database

**Always from the project root.** The db service mounts its data directory with a
*relative* path (`./data/local/postgres` in the root `docker-compose.yml`), so the
cluster is created relative to wherever you ran the command. Starting it from a git
worktree (or any subdirectory) silently creates a *second, empty* cluster there —
`data/local/postgres` under that worktree — and the container keeps that path until it
is recreated. Symptoms: `fitcoach_dev` appears to have lost its data, or a stray
`.worktrees/<slug>/data/local/postgres` directory turns up that nobody can explain.
Verify what the running container is actually bound to with:

```bash
docker inspect fitcoach-db --format '{{range .Mounts}}{{.Source}}{{end}}'
```

If that path is not `<repo root>/data/local/postgres`, recreate the container from the
repo root (`docker compose up -d --force-recreate db`) after checking which of the two
directories holds the data you want to keep.

```bash
docker compose up -d db
```

Compose brings up:
- host: localhost  
- port: 5432  
- user: postgres  
- password: postgres  
- db: fitcoach  

On first run, create a separate database for dev (if your `.env` uses `fitcoach_dev`):
```bash
docker exec fitcoach-db psql -U postgres -c "CREATE DATABASE fitcoach_dev;"
```

## 3. Server environment variables

File `apps/server/.env` (all fields required):

```
NODE_ENV=development
PORT=3000
HOST=0.0.0.0
DB_HOST=localhost
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=postgres
DB_NAME=fitcoach_dev
BOT_API_KEY=your_secret_key
TELEGRAM_TOKEN=your_bot_token
CLAUDE_CODE_OAUTH_TOKEN=...             # from `claude setup-token` (personal subscription), required
COACH_AGENT_CONFIG_DIR=/absolute/path   # a config dir that was never logged in, required
```

The coach runs on the Claude Agent SDK with the personal subscription token; the optional tunables
(`COACH_AGENT_MODEL`, `COACH_AGENT_JOB_MODEL`, `COACH_AGENT_EFFORT`, `COACH_AGENT_MAX_TURNS`) and the voice key are
listed in `apps/server/.env.example`.

## 4. Apply schema and start the server

From the `apps/server` directory:

```bash
cd apps/server
npm run db:local:migrate   # applies drizzle/ migrations to the local database
npm run dev
```

The server will be at http://localhost:3000. Verify: `curl http://localhost:3000/health` → `{"status":"ok"}`.

---

## Database Schema

The application uses Drizzle ORM with PostgreSQL. Schema is defined in `apps/server/src/infra/db/schema.ts`.

### Core Tables

#### users
User accounts and profile status.

```sql
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username TEXT,
  first_name TEXT,
  last_name TEXT,
  language_code TEXT DEFAULT 'en',
  gender TEXT,                    -- 'male' | 'female'
  age INTEGER,
  height INTEGER,                 -- cm
  weight INTEGER,                 -- kg
  fitness_level TEXT,             -- 'beginner' | 'intermediate' | 'advanced'
  fitness_goal TEXT,
  profile_status TEXT DEFAULT 'registration',  -- 'registration' | 'complete'
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);
```

#### user_accounts
Provider-based authentication linkage (Telegram, etc.).

```sql
CREATE TABLE user_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,         -- 'telegram', 'google', etc.
  provider_user_id TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(provider, provider_user_id)
);
```

#### agent_sessions
One Claude Agent SDK session per row (ADR-0014, INV-CONV-005); `id` is the SDK session id. At most one is open per user.

```sql
CREATE TYPE coach_mode AS ENUM('onboarding', 'coach', 'workout');
CREATE TYPE agent_session_close_reason AS ENUM('gap', 'mode_change', 'workout_changed', 'compact', 'cleared', 'missing');

CREATE TABLE agent_sessions (
  id UUID PRIMARY KEY,                       -- the SDK session id
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode coach_mode NOT NULL,
  workout_session_id UUID REFERENCES workout_sessions(id) ON DELETE SET NULL,
  started_at TIMESTAMP NOT NULL,
  last_turn_at TIMESTAMP NOT NULL,
  closed_at TIMESTAMP,
  close_reason agent_session_close_reason,
  note JSONB,                                -- the episode note (four lists); null until the note job ran, and for `cleared`
  jobs_finished_at TIMESTAMP,
  jobs_error TEXT
);

CREATE UNIQUE INDEX uq_agent_sessions_open_user ON agent_sessions(user_id) WHERE closed_at IS NULL;
CREATE INDEX idx_agent_sessions_user_closed ON agent_sessions(user_id, closed_at);
```

#### conversation_turns
Append-only transcript: one row per message of a coach turn, labelled with the turn's coach mode.

```sql
CREATE TYPE conversation_role AS ENUM('user', 'assistant', 'system');
CREATE TYPE conversation_turn_kind AS ENUM('human', 'ai', 'tool_call', 'tool_result', 'system_note');

CREATE TABLE conversation_turns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode coach_mode NOT NULL,
  role conversation_role NOT NULL,
  content TEXT NOT NULL,
  run_id UUID,                    -- null only for a /clear_context system_note
  kind conversation_turn_kind NOT NULL DEFAULT 'human',
  payload JSONB,                  -- tool call args / tool result status
  seq INTEGER,                    -- per-run monotonic order; null only on rows with no run_id and pre-migration rows
  created_at TIMESTAMP NOT NULL DEFAULT NOW()   -- the run clock of the turn
);

CREATE INDEX idx_conversation_turns_user_mode_created ON conversation_turns(user_id, mode, created_at);
CREATE INDEX idx_conversation_turns_run_id ON conversation_turns(run_id);
```

- **Not the prompt's history**: the model's memory is the SDK session; no coach turn prompt is built from this table
  (INV-CONV-009). The session-close jobs read a closed session's rows as their input.
- **Ordered per run**: rows of a run carry its `run_id` and a `seq` number (`infra/conversation/seq.ts`).
- **Cascade delete**: all conversation history is deleted when the user is removed.

#### conversation_runs
One row per coach turn (ADR-0014, kept from ADR-0013 §8; INV-LLM-009).

```sql
CREATE TYPE conversation_run_outcome AS ENUM('ok', 'llm_unavailable', 'core_error', 'limit_reached');

CREATE TABLE conversation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode coach_mode NOT NULL,
  agent_session_id UUID REFERENCES agent_sessions(id),   -- null when the turn failed before its session was resolved
  trigger TEXT NOT NULL DEFAULT 'user_message',
  client TEXT NOT NULL DEFAULT 'telegram',
  model TEXT,                      -- null when no model call completed
  tokens_in INTEGER,               -- the turn's totals over its API calls; null when none completed
  tokens_out INTEGER,
  tokens_cached INTEGER,           -- cache reads
  tokens_cache_write INTEGER,      -- cache writes
  cost_usd NUMERIC(12, 6),         -- the SDK's reported cost of the turn; null for a failed turn
  num_turns INTEGER,               -- the SDK's turn count; null for a failed turn
  rate_limit JSONB,                -- the subscription's rate-limit state the SDK reported
  latency_ms INTEGER NOT NULL,
  tool_calls JSONB,                -- [{ name, isError }] in order
  outcome conversation_run_outcome NOT NULL,
  error_class TEXT,                -- null for 'ok'
  error_message TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()   -- the run clock at the start of the turn
);

CREATE INDEX idx_conversation_runs_user_created ON conversation_runs(user_id, created_at);
```

#### llm_calls
One row per model API call of a coach turn or a session-close job, written by `infra/agent/audit-importer.ts`
regardless of `LOG_LEVEL` (INV-LLM-008, restated in ADR-0014). A job's rows carry `job` (`note` | `facts`) and a run id
of their own. The SDK does not expose the raw HTTP request,
so `request` holds what the server added to the session: the user message for the first call of a turn, the tool
results since the previous call for every later one; the system prompt is stored once in `prompt_blobs` and referenced
by `prompt_hashes`. A failed call is one more row with the error and no response. An attempt that never completes
(the CLI abandons it mid-stream and retries, or it is still open when the turn ends or fails) is a row of its own: its input and cache tokens, `output_tokens` null, and a `response` of
`{ messageId, abandoned: true, toolUses, usage }` (no text); after a retry, the retry resent the same input, so that
input is on the next row too. Payload columns age out (see
`LLM_CALLS_RETENTION_DAYS`); the rows themselves are never deleted.

Token columns follow Anthropic's usage: `input_tokens` is the uncached part of the prompt, `cache_read_tokens` and
`cache_write_tokens` are counted apart; null means "not reported", never 0. Cache hit rate and cost per user window:
`npm run cache-report -- <userId> <from> <to>` (hit rate = read ÷ (input + read + write); cost from
`conversation_runs.cost_usd`).

```sql
CREATE TABLE llm_calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL,           -- not an FK: a call is recorded independently of the run row
  user_id UUID,                   -- not an FK either
  call_index INTEGER NOT NULL,    -- 1-based within the run
  model TEXT NOT NULL,
  request JSONB,                  -- nullable: the payload ages out, the row does not
  response JSONB,
  input_tokens INTEGER,           -- uncached prompt tokens; null = not reported, never 0
  output_tokens INTEGER,
  cache_read_tokens INTEGER,
  cache_write_tokens INTEGER,
  latency_ms INTEGER NOT NULL,
  error_class TEXT,
  error_message TEXT,
  job TEXT,                       -- 'note' | 'facts' for a session close job; null for a coach turn
  prompt_hashes TEXT[],           -- prompt_blobs referenced by this call; never nulled by retention
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_llm_calls_run_id_call_index ON llm_calls(run_id, call_index);
-- The retention prune's blob-liveness check: array containment, not a scan of llm_calls (BR-LLM-011)
CREATE INDEX idx_llm_calls_prompt_hashes_gin ON llm_calls USING gin(prompt_hashes);
CREATE INDEX idx_llm_calls_user_created ON llm_calls(user_id, created_at);
```

Migration `0028_runtime_cleanup` (claude-runtime-r1 T13b) removed what the LangGraph runtime left: the checkpoint
tables, `conversation_summaries`, `load_recommendations`, the episode summary turns (`summary` kind/role; facts that
cited one keep their row with `user_facts.source_turn_id` set to NULL first), the `phase` columns (after backfilling
`mode`), the run columns `prompt_versions` / `transition` / `budget_report` / `tokens_reasoning`, and the `llm_calls`
reasoning and cache-attribution columns; a `budget_exhausted` run became `core_error`.

Migration `0029_review_interval` (2026-12-09, BR-CONV-026) added `user_facts.review_interval_days` (integer,
nullable): the review interval in days a long-term fact's `review_after` is set from; null for short and permanent
facts. It backfilled every existing long-term row (active or archived) that has a `review_after` with
clamp(round(days(`review_after` − `created_at`)), 14, 182); a long-term row without `review_after` stays null, so
confirming it fails loudly instead of guessing an interval. A row corrected in place before D40 had its review date
reset without moving `created_at`, so its backfilled interval can be longer than the one first stated (dev on
2026-12-09: five long-term rows, intervals 60–182 days).

#### prompt_blobs
Each distinct system message stored once by content hash, referenced from `llm_calls.request` instead
of being repeated per call. Content is nulled when no unpruned call still references it; the hash row
stays.

```sql
CREATE TABLE prompt_blobs (
  hash TEXT PRIMARY KEY,
  content TEXT,                   -- nullable: aged out by retention
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
```


### Schema Management

- **Migrations**: Managed by Drizzle Kit — the only mechanism that changes the schema
- **Schema generate**: `npm run drizzle:generate` (create a migration from `schema.ts` changes)
- **Apply locally**: `npm run db:local:migrate`
- **Durable environments** (dev/prod): migrations are applied only by `deploy/deploy.sh`
- **Schema location**: `apps/server/src/infra/db/schema.ts`

### Indexes

Current indexes:
- `idx_conversation_turns_user_mode_created` - Efficient conversation history queries (the per-table indexes are listed with each table above)

Future indexes (planned):
- User profile fields for filtering/search
- Compound indexes for analytics queries

---

## Test database

For integration tests, create `apps/server/.env.test` with the same variables and, if needed, a different database name (e.g. `fitcoach_test`). Run tests against the DB: `RUN_DB_TESTS=1 npm run test:integration`.
