# CI/CD Pipeline

Complete reference for the continuous integration and deployment infrastructure.

## 1. Architecture Overview

```
push dev  ──► GitHub Actions (Deploy Dev)  ──► SSH to VPS ──► deploy.sh dev
push main ──► GitHub Actions (Deploy Prod) ──► SSH to VPS ──► deploy.sh prod
PR to any ──► GitHub Actions (CI only)     ──► lint, format, types, tests
```

Each deploy workflow calls CI as a reusable workflow first. If CI fails, deploy is skipped.

On the VPS, `deploy.sh` pulls the latest code, backs up the database, builds Docker images, applies the SQL
migrations in `apps/server/drizzle/` (a one-shot `migrate` container, before any new container starts), runs
`docker compose up -d`, and verifies health.

### Three environments

| Property | Local | Dev (VPS) | Prod (VPS) |
|---|---|---|---|
| Branch | any | `dev` | `main` |
| Domain | localhost:3000 | fitcoach-dev.filko.dev | fitcoach.filko.dev |
| NODE_ENV | development | development | production |
| Telegram bot | @FitCoachLocalBot | @FitCoachDevBot | @FitCoachBot |
| DB | local postgres | fitcoach-dev-db container | fitcoach-prod-db container |
| Env file | `apps/server/.env` + `apps/bot/.env` | `/srv/docker/fitcoach/.env.dev` | `/srv/docker/fitcoach/.env.prod` |
| Deploy trigger | manual | push to `dev` | push to `main` |

Three separate Telegram bots prevent polling conflicts — if two bot instances use the same
token simultaneously, both break.

## 2. File Structure

```
.github/workflows/
├── ci.yml              # CI checks (reusable workflow)
├── deploy-dev.yml      # Dev deploy (push to dev)
└── deploy-prod.yml     # Prod deploy (push to main)

deploy/
├── deploy.sh           # Deploy script executed on VPS via SSH
├── docker-compose.yml  # Shared compose file (parameterized by DEPLOY_ENV)
└── VPS_SETUP.md        # One-time VPS setup guide

apps/server/
├── Dockerfile          # Server image (webapp build stage + node:22-slim runtime, tsx, bundled Agent SDK binary)
├── docker-entrypoint.sh # pgvector extension, exercise + embedding seeds, then starts the server
├── .dockerignore       # Excludes tests, docs, .env from build context
└── public/             # Static files (webapp.html for Telegram Mini App)

apps/bot/
├── Dockerfile          # Bot image (multi-stage: tsup build -> node runtime)
└── .dockerignore       # Excludes docs, .env from build context

VERSION                 # Semver version (manually updated, e.g. 0.1.0)
.nvmrc                  # Node.js version pin (22)
```

## 3. GitHub Actions Workflows

### ci.yml

Runs lint, format check, type check, and unit tests for the server app.

**Triggers:**
- `pull_request` to `main` or `dev` — standalone CI check for PRs
- `workflow_call` — called by deploy workflows as a reusable workflow

**Does NOT trigger on push.** Deploy workflows already call CI internally. Without this,
every push would run CI twice (once standalone, once inside deploy).

**Key details:**
- `working-directory: apps/server` — all steps run in the server directory
- Node version from `.nvmrc` (22)
- `npm ci` with cache from `apps/server/package-lock.json`
- Generates `.env.test` with mock values (CI has no real database or LLM)
- Steps: `npm run lint` → `npm run format:check` → `npm run type-check` → `npm run test:unit`
- `npm run lint` covers `src/`, `evals/` and `tests/` (since 2026-12-09). Enforced in `apps/server/eslint.config.js`
  (2026-12-09): production code under `src/` (outside `__tests__`) may not import from `tests/` or `evals/` at all,
  by alias or relative path (`import/no-restricted-paths`); a test file reaches `tests/` or `evals/` from another
  folder only through the `@tests/*` and `@evals/*` aliases — a parent-relative path that passes through a `tests` or
  `evals` folder is an error (`no-restricted-imports`, test-file override — it covers every file under `tests/`,
  helpers included). Files in `evals/` outside `__tests__` may not use parent-relative imports at all (the base
  `no-restricted-imports` rule). Files under `tests/` and test files may still use parent-relative paths that stay
  inside `tests/`, and may import `src/` modules by relative path.

### deploy-dev.yml

**Triggers:** push to `dev`, manual `workflow_dispatch`

**Concurrency:** group `deploy-dev`, `cancel-in-progress: true` — if a new push arrives
during deploy, the old deploy is cancelled.

**Flow:**
1. Calls `ci.yml` as reusable workflow
2. If CI passes, SSHs to VPS and runs `bash /srv/docker/fitcoach/deploy/deploy.sh dev`

### deploy-prod.yml

**Triggers:** push to `main`, manual `workflow_dispatch`

**Concurrency:** group `deploy-prod`, `cancel-in-progress: false` — prod deploys are never
cancelled mid-flight.

**Flow:** identical to dev, but runs `deploy.sh prod`.

### GitHub Secrets (required)

| Secret | Description |
|---|---|
| `VPS_HOST` | VPS hostname or IP address |
| `VPS_USER` | SSH user (e.g. `root`) |
| `VPS_SSH_KEY` | Private SSH key with access to VPS |

Uses `appleboy/ssh-action@v1` for SSH connection.

## 4. Deploy Script (deploy.sh)

Located at `deploy/deploy.sh`. Executed on the VPS by GitHub Actions via SSH.

### Full flow

```
1. Acquire deploy lock (/tmp/fitcoach.deploy.lock)
2. Verify .env.{dev|prod} exists and carries non-empty `CLAUDE_CODE_OAUTH_TOKEN` and `COACH_AGENT_CONFIG_DIR`
   (values never printed); either check failing aborts before anything changes
3. git fetch + checkout + reset --hard origin/{branch}
4. Export DEPLOY_ENV, DB_USER, DB_PASSWORD, DB_NAME
5. Create data/{env}/postgres and data/{env}/coach-agent directories
6. Backup database (pg_dump | gzip) if DB container is running; a failed dump aborts the deploy before anything changes
7. Capture the running containers' logs to `logs/{env}/{service}_{ts}.log` before they are recreated (a deploy replaces the container, and dockerd deletes the old one's json-file log with it); a failed capture never aborts the deploy
8. Read VERSION file, compute GIT_SHA and BUILD_TIME
9. Export GIT_SHA, APP_VERSION, BUILD_TIME
10. docker compose build (with build args)
11. Apply migrations: `docker compose --profile migrate run --rm migrate` on the just-built server image
    (`scripts/stamp-baseline.ts --through <tag>` where migration history is missing, then `drizzle-kit migrate`);
    a failed migration aborts the deploy and the old containers keep serving
12. docker compose up -d
13. Health check: 12 attempts × 5s = 60s timeout
14. On failure: print last 30 lines of server logs, exit 1
15. Prune Docker images and builder cache older than 72h
16. Release deploy lock (trap on EXIT)
```

### Deploy lock

- File: `/tmp/fitcoach.deploy.lock`
- **Global** — shared between dev and prod (prevents concurrent deploys)
- Auto-removes stale locks older than 600 seconds (10 minutes)
- Removed via `trap EXIT` on script completion (success or failure)

### Self-update race condition

`deploy.sh` updates itself in the `git reset --hard` step, but bash continues executing
the **old version** loaded into memory. This means:

- Changes to `deploy.sh` take effect on the **second** deploy after the commit
- Changes to `docker-compose.yml` take effect immediately (read from disk by `docker compose build` / `up -d`)
- Changes to `Dockerfile` and `docker-entrypoint.sh` take effect immediately (built by `docker compose build`)

(Steps are named, not numbered, here on purpose: inserting one into the flow above renumbers
every later step, and a citation by number silently starts pointing at the wrong one.)

This is a known and accepted limitation. Workaround: push a no-op commit to trigger
a second deploy.

## 5. Docker

### Server Dockerfile

Two stages (`apps/server/Dockerfile`, build context = repo root):

1. **webapp-build** (`node:22-slim`): `npm ci` in `apps/webapp`, type-check, `vite build` → `dist/`.
2. **runtime** (`node:22-slim` + `postgresql-client` + `wget`): `npm ci --ignore-scripts` for the server, then the
   musl variant of the Agent SDK's per-platform CLI package is removed in the same layer (the image is glibc; the SDK
   uses the glibc binary — the bundled agent binary, no separately installed `claude`); copies `src/`, `scripts/`,
   `public/`, the webapp `dist/` into `public/webapp`, `tsconfig.json`, `drizzle/`, `drizzle.config.ts` and the
   entrypoint; creates `/var/lib/coach-agent` (the agent config directory, `COACH_AGENT_CONFIG_DIR`, mounted as a
   volume — see docker-compose). Build args `GIT_SHA`, `APP_VERSION`, `BUILD_TIME` become `APP_*` env vars.

**Why no tsup build:** the server's `tsup` config uses `nativeNodeModulesPlugin`, which conflicts with `.node.ts`
file extensions in the codebase. The server runs directly via `npx tsx src/index.ts`.

**Why --ignore-scripts:** the `prepare` lifecycle script runs `husky`, a dev tool that fails in Docker.

### Server Entrypoint (docker-entrypoint.sh)

Runs on every container start, with `set -e`, so any failing step stops the container (seeds fail loudly; nothing is
skipped silently):

1. `CREATE EXTENSION IF NOT EXISTS vector;` through `psql`.
2. `npx tsx src/infra/db/seeds/exercises.seed.ts` — the exercise catalog (skips existing rows).
3. `npx tsx src/infra/db/seeds/seed-embeddings.ts` — exercise embeddings (skips if present).
4. `exec npx tsx src/index.ts`.

The entrypoint runs no schema change: migrations are applied by `deploy.sh` before the container starts (§ 7).
`drizzle-kit push` is not used anywhere and is blocked by CI.

### Bot Dockerfile

Multi-stage build:
1. **Builder stage:** `npm ci` + `npm run build` (tsup → `dist/index.js`)
2. **Runtime stage:** `npm ci --omit=dev` + copies `dist/` → runs `node dist/index.js`

### docker-compose.yml

Three services plus the one-shot `migrate` runner, all parameterized by `DEPLOY_ENV`:

**db:**
- Image: `ankane/pgvector` (PostgreSQL with vector extension)
- Container: `fitcoach-{env}-db`
- Volume: `./data/{env}/postgres` (persistent, per-environment)
- Health check: `pg_isready`

**server:**
- Built from `apps/server/Dockerfile`
- Container: `fitcoach-{env}-server`
- Build args: `GIT_SHA`, `APP_VERSION`, `BUILD_TIME` (from deploy.sh exports)
- Env file: `../.env.{env}` (repo root)
- Environment overrides: `DB_HOST=db`, `DB_PORT=5432` (Docker internal)
- Networks: `default` + `nginx-proxy-manager_default` (for NPM access)
- Health check: `wget --spider http://127.0.0.1:3000/health`
- `stop_grace_period: 30s` for graceful shutdown
- Volume: `./data/{env}/coach-agent:/var/lib/coach-agent` — the Agent SDK's session files must survive container
  restarts; losing it closes open agent sessions as `missing` (BR-CONV-025)
- Depends on: `db` (condition: `service_healthy`)

**migrate** (profile `migrate`, run by `deploy.sh` only):
- Image: the just-built server image (`${PROJECT}-server:latest`)
- Command: `npx tsx scripts/stamp-baseline.ts --through ${STAMP_THROUGH} && npx drizzle-kit migrate`

**bot:**
- Built from `apps/bot/Dockerfile`
- Container: `fitcoach-{env}-bot`
- Environment override: `SERVER_URL=http://server:3000` (Docker internal)
- Depends on: `server` (condition: `service_healthy`)

**Logging:** all services use `json-file` driver, max 10 MB × 3 files.

**Networks:** `nginx-proxy-manager_default` is external (must exist on VPS).

## 6. Versioning

Two version identifiers:

| Source | Example | How it's set |
|---|---|---|
| Semver (VERSION file) | `0.1.0` | Manually edit `VERSION` in repo root |
| Git SHA | `f291441` | Automatically from `git rev-parse --short HEAD` |

Both are passed as Docker build args → baked into ENV → read by `/health` endpoint.

### /health response

```json
{
  "status": "ok",
  "version": "0.1.0",
  "commit": "f291441",
  "buildTime": "2026-03-01T14:28:37Z",
  "env": "production",
  "uptime": 3600
}
```

Locally (no Docker): `version: "local"`, `commit: "dev"`, `buildTime: null`.

### How to bump version

1. Edit `VERSION` file (e.g. `0.1.0` → `0.2.0`)
2. Commit and push — version is baked into Docker image at next deploy

## 7. Database Migrations (Drizzle)

Schema changes go through SQL migrations only (HB-01): `apps/server/drizzle/*.sql` with `drizzle/meta/_journal.json`.

- Create: change `apps/server/src/infra/db/schema.ts`, then `npm run drizzle:generate`; review the generated SQL
  (data-moving or destructive steps are written by hand, e.g. `0028_runtime_cleanup`).
- Apply locally: `npm run db:local:migrate`.
- Apply on dev/prod: `deploy.sh` runs the `migrate` service before starting the new containers (§ 4); a failed
  migration aborts the deploy with the old containers still serving, and the pre-deploy backup is kept by `deploy.sh` (gzipped `pg_dump`).
- `drizzle-kit push` is removed and blocked by CI.
- The baseline stamp (`scripts/stamp-baseline.ts`) only writes migration history where none exists; once history
  exists it is a no-op and `drizzle-kit migrate` applies only new files.

## 7a. LLM call payload pruning (BR-LLM-011)

`llm_calls` holds, per model API call, the response received and the input delta this server added to the
session for that call (INV-LLM-008: the SDK does not expose the raw request; the full request lives only in the SDK
session file); `prompt_blobs` holds each distinct system prompt once, referenced by hash.
The rows are never deleted — which call happened, when, on which model, how long it took and
whether it failed is kept without limit — but their payload columns age out, owner-run (there
is no in-app scheduler).

- Script: `apps/server/src/infra/db/scripts/prune-llm-calls.ts` (pure SQL builder,
  `buildPruneLlmCallsStatements`) + `prune-llm-calls.cli.ts` over the shared `prune-cli-runner.ts`.
- `npm run db:prune-llm-calls` — dry-run by default; `-- --apply` performs it. The window comes
  from `LLM_CALLS_RETENTION_DAYS` (default 30) and `-- --days N` overrides it.
- Two statements, in order: `llm_calls.request`/`response` are nulled past the window, then a
  `prompt_blobs` row's `content` is nulled once no unpruned call still references its hash via
  `llm_calls.prompt_hashes`. The hash row itself survives, so which prompt versions ever existed
  stays answerable.
- Growth to watch: per call, the input delta (the first call's `<context>` and user text, then the tool results)
  and the response; the system prompts are static per mode and job, so `prompt_blobs` stays at a handful of rows.
  No volume has been measured on the agent runtime. Storage, not query cost, is what bounds this.
- The owner installs the cron job; the app does not:
  ```
  0 5 * * * cd /srv/docker/fitcoach && docker exec fitcoach-prod-server npm run db:prune-llm-calls -- --apply
  ```

## 8. Networking and HTTPS

### Nginx Proxy Manager (NPM)

Already running on VPS in Docker. Handles HTTPS termination and reverse proxying.

**Dev proxy host:**
- Domain: `fitcoach-dev.filko.dev`
- Forward: `fitcoach-dev-server:3000`
- SSL: Let's Encrypt, Force SSL

**Prod proxy host:**
- Domain: `fitcoach.filko.dev`
- Forward: `fitcoach-prod-server:3000`
- SSL: Let's Encrypt, Force SSL

### How it connects

The server container joins `nginx-proxy-manager_default` external Docker network.
NPM resolves container names via Docker DNS. No IP addresses or port mapping needed.

NPM proxy hosts must be configured manually through the NPM web UI.

## 9. Database Backups

- **Automatic:** `deploy.sh` runs `pg_dump` before every deploy (if DB container is running)
- **Location:** `/srv/docker/fitcoach/backups/`
- **Naming:** `{env}_{YYYYMMDD_HHMMSS}.sql.gz` (gzipped plain dump; older ones may be `.sql`)
- **Gitignored:** `backups/` is in `.gitignore`
- **Backup failure aborts the deploy** — nothing is pulled, migrated or restarted without a fresh dump
- **Retention:** after each backup `deploy/rotate-backups.py` thins the automatic dumps of each
  environment: every dump younger than 2 days, then the newest per day up to 14 days, per ISO week up
  to 8 weeks, per month up to a year; nothing older. The newest dump of an environment is always kept.
  Manual dumps (any other name) are never touched. Dry run: `python3 deploy/rotate-backups.py backups`;
  tests: `python3 -m unittest deploy/test_rotate_backups.py`
- **Restore:** `gunzip -c backups/<file>.sql.gz | docker exec -i fitcoach-{env}-db psql -U {user} {dbname}`

### Manual backup

```bash
docker exec fitcoach-{env}-db pg_dump -U {user} {dbname} > backup.sql
```

### Restore

```bash
cat backup.sql | docker exec -i fitcoach-{env}-db psql -U {user} {dbname}
```

## 10. Environment Variables

### Combined .env.{dev|prod} (used on VPS)

Both server and bot read from a single `.env.{env}` file at the repo root on VPS.

| Variable | Required | Default | Description |
|---|---|---|---|
| `NODE_ENV` | Yes | — | `development` or `production` |
| `PORT` | Yes | — | Server port (always `3000`) |
| `HOST` | Yes | — | Bind address (always `0.0.0.0`) |
| `LOG_LEVEL` | No | `info` | `trace`, `debug`, `info`, `warn`, `error`, `fatal` |
| `DB_HOST` | Yes | — | `db` in Docker, `localhost` locally |
| `DB_PORT` | Yes | — | `5432` |
| `DB_USER` | Yes | — | Different per environment |
| `DB_PASSWORD` | Yes | — | Different per environment |
| `DB_NAME` | Yes | — | Different per environment |
| `BOT_API_KEY` | Yes | — | Shared secret between server and bot |
| `CLAUDE_CODE_OAUTH_TOKEN` | Yes | — | Subscription token from `claude setup-token` (Claude Agent SDK runtime) |
| `COACH_AGENT_CONFIG_DIR` | Yes | — | Absolute path of a dedicated, never logged-in agent config directory |
| `COACH_AGENT_MODEL` | No | `sonnet` | Model of coach turns |
| `COACH_AGENT_EFFORT` | No | `low` | `low`, `medium`, `high`, `xhigh`, `max` |
| `COACH_AGENT_MAX_TURNS` | No | `8` | Agent turns per coach turn |
| `COACH_AGENT_JOB_MODEL` | No | `haiku` | Model of the session-close jobs (episode note, facts) |
| `TELEGRAM_TOKEN` | Yes | — | Bot token from @BotFather (unique per environment) |
| `SERVER_URL` | Yes | — | `http://server:3000` in Docker, `http://localhost:3000` locally |

**Docker overrides in docker-compose.yml:** `DB_HOST=db`, `DB_PORT=5432`, `SERVER_URL=http://server:3000`
override values from .env file — these ensure Docker-internal networking works regardless
of what's in the env file.

### Build-time variables (not in .env)

| Variable | Source | Description |
|---|---|---|
| `APP_GIT_SHA` | Docker build arg from deploy.sh | Short git commit hash |
| `APP_VERSION` | Docker build arg from VERSION file | Semver version |
| `APP_BUILD_TIME` | Docker build arg from deploy.sh | ISO 8601 UTC timestamp |

## 11. Known Limitations and Gotchas

### Self-update race condition
Changes to `deploy.sh` take effect on the second deploy, not the first.
The script updates itself via `git reset --hard`, but bash keeps the old version in memory.

### Server tsup build broken
`tsup` in the server uses `nativeNodeModulesPlugin` which misinterprets `.node.ts` file
extensions as native Node modules. Server runs via `tsx` in Docker instead of a compiled build.
This adds ~2-3s to container startup but is functionally equivalent.

### Global deploy lock
Dev and prod deployments share a single lock file. They cannot run simultaneously.
If one deploy takes >10 minutes, the lock is considered stale and removed.

### Telegram bot polling conflicts
Running two bot instances with the same token causes both to fail. Each environment
must use a different bot token.

### force-push to dev
Safe — triggers a new deploy. History rewriting on `dev` is acceptable.
Never force-push to `main`.

### NPM manual configuration
Proxy hosts in Nginx Proxy Manager must be created manually through the web UI.
There is no automated provisioning.

### Backup on first deploy
The backup runs only when the DB container is running, so a first deploy (no database yet) skips it; a running
database whose dump fails aborts the deploy.

## 12. Checklists

### Add a new database table
1. Add the table definition to `apps/server/src/infra/db/schema.ts`, run `npm run drizzle:generate`, review the SQL
2. Apply locally (`npm run db:local:migrate`), commit the migration with the schema, push to `dev` (or `main`)
3. Deploy runs the `migrate` service before the new containers start → table created
4. Verify: `docker exec fitcoach-{env}-db psql -U {user} -d {dbname} -c '\dt'`

### Remove a database table
1. Remove it from `schema.ts`, generate the migration (`DROP TABLE`), review it, commit, push
2. Deploy backs up the database, then the `migrate` service drops the table

### Update environment variables on VPS
1. SSH to VPS: `ssh filko.dev`
2. Edit: `nano /srv/docker/fitcoach/.env.{dev|prod}`
3. Restart affected containers:
   ```bash
   cd /srv/docker/fitcoach
   export DEPLOY_ENV={dev|prod}
   eval "$(grep -E '^(DB_USER|DB_PASSWORD|DB_NAME)=' .env.${DEPLOY_ENV})"
   export DB_USER DB_PASSWORD DB_NAME
   docker compose -f deploy/docker-compose.yml -p fitcoach-${DEPLOY_ENV} up -d
   ```

### Bump application version
1. Edit `VERSION` file (e.g. `0.1.0` → `0.2.0`)
2. Commit and push
3. Next deploy bakes new version into Docker image
4. Verify: `curl https://fitcoach-{domain}/health`

### Rollback a deploy
1. `git revert HEAD` (or `git reset --hard {sha}` for dev)
2. Push to trigger redeploy with previous code
3. If database changes need reverting, restore from backup manually

### View logs
```bash
# Specific service
docker compose -f deploy/docker-compose.yml -p fitcoach-{env} logs -f server
docker compose -f deploy/docker-compose.yml -p fitcoach-{env} logs -f bot
docker compose -f deploy/docker-compose.yml -p fitcoach-{env} logs -f db

# All services
docker compose -f deploy/docker-compose.yml -p fitcoach-{env} logs -f

# Last N lines
docker compose -f deploy/docker-compose.yml -p fitcoach-{env} logs --tail=50 server
```

### Connect to database
```bash
docker exec -it fitcoach-{env}-db psql -U {user} -d {dbname}
```

### Check disk space
```bash
df -h
docker system df
docker system prune -a    # WARNING: removes all unused images/containers
```

### Manual deploy (without GitHub Actions)
```bash
ssh filko.dev
cd /srv/docker/fitcoach
bash deploy/deploy.sh {dev|prod}
```

### Trigger deploy without code changes
Use `workflow_dispatch` from the GitHub Actions UI, or push an empty commit:
```bash
git commit --allow-empty -m "chore: trigger deploy" && git push
```

## 13. VPS Directory Structure

```
/srv/docker/fitcoach/              # Git repo root
├── .env.dev                       # Dev environment (gitignored, created manually)
├── .env.prod                      # Prod environment (gitignored, created manually)
├── VERSION                        # Semver version
├── data/
│   ├── dev/postgres/              # Dev DB persistent data
│   └── prod/postgres/             # Prod DB persistent data
├── backups/                       # Auto-created pg_dump files (gitignored)
├── deploy/
│   ├── deploy.sh                  # Deploy script
│   ├── docker-compose.yml         # Shared compose
│   └── VPS_SETUP.md               # Setup guide
├── apps/
│   ├── server/                    # Server source + Dockerfile
│   └── bot/                       # Bot source + Dockerfile
└── .github/workflows/             # CI/CD workflows
```

Docker containers:

| Container | Dev | Prod |
|---|---|---|
| Database | fitcoach-dev-db | fitcoach-prod-db |
| Server | fitcoach-dev-server | fitcoach-prod-server |
| Bot | fitcoach-dev-bot | fitcoach-prod-bot |
