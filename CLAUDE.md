# Claude Context — Fit Coach

## Where the environments live

**Do NOT run dev services locally.** All running environments (dev + prod) are on the VPS:

- `ssh filko.dev` → root@host.filko.dev (94.130.168.191) — separate from the Khadas home server (`kh`)
- Repo on VPS: `/srv/docker/fitcoach`
- Containers: `fitcoach-dev-{db,server,bot}`, `fitcoach-prod-{db,server,bot}`
- Env files on VPS: `/srv/docker/fitcoach/.env.dev` and `.env.prod` (gitignored, contain all secrets)
- Public endpoints: `https://fitcoach-dev.filko.dev` / `https://fitcoach.filko.dev` (NPM + Let's Encrypt)

## Deploy

```bash
ssh filko.dev
cd /srv/docker/fitcoach
./deploy/deploy.sh dev    # dev branch
./deploy/deploy.sh prod   # main branch
```

`deploy.sh` pulls the branch from origin, backs up the DB, rebuilds images, applies
DB migrations (stamp + `drizzle-kit migrate`) **before** starting containers, runs health check.
A failed migration aborts the deploy — old containers keep serving.
Local commits must be **pushed to origin** before deploying — the script does `git reset --hard origin/<branch>`.

## Logs / status

```bash
docker logs fitcoach-dev-server --tail 50
docker logs fitcoach-dev-bot --tail 50
docker compose -f deploy/docker-compose.yml -p fitcoach-dev ps
curl https://fitcoach-dev.filko.dev/health   # → 200
```

## LLM

- **Runtime (claude-runtime-r1, 2026-12): the Claude Agent SDK.** Every coach turn (onboarding, coach chat, workout)
  is one SDK `query()` with in-process MCP tools, inside `/api/bot/chat`; the model's memory between turns is the SDK
  session, resumed by the id stored in `agent_sessions`. LangGraph, LangChain, the OpenAI-compatible model layer,
  compaction, budgets and the course check are gone, and so are their knobs (`LLM_*` except `LLM_RUN_MUTEX_WAIT_MS`
  and `LLM_CALLS_RETENTION_DAYS`, `EPISODE_*`, `COURSE_CHECK_*`, `TRANSITION_HANDOFF_TARGETS`; left in an env file
  they are ignored). Architecture: `docs/ARCHITECTURE.md` § Conversation runtime; ADR-0014 (accepted)
  `docs/adr/0014-claude-agent-sdk-runtime.md`.
- **Auth: the personal Claude subscription**, not an API key: `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`)
  plus `COACH_AGENT_CONFIG_DIR`, an absolute path of a config dir that was never logged in (the SDK keeps its session
  files there). Both required — the server does not boot without them. Usage counts against the subscription's limits;
  a rejected rate limit answers `429 LIMIT_REACHED`.
- **Models:** `COACH_AGENT_MODEL` (default `sonnet`) for turns, `COACH_AGENT_JOB_MODEL` (default `haiku`) for the
  close jobs of a session (episode note, facts extraction), awaited inside the request that closes it (BR-CONV-022);
  `COACH_AGENT_EFFORT` (default `low`),
  `COACH_AGENT_MAX_TURNS` (default `8`). The agent binary is the one bundled with the pinned
  `@anthropic-ai/claude-agent-sdk` (platform optional dependency), not a separately installed `claude`.
- **Audit:** one `conversation_runs` row per turn (with the SDK's `cost_usd` and `num_turns`), one `llm_calls` row per
  model API call (what the server added to the session; the system prompt once in `prompt_blobs`). Cost and cache hit
  rate per user window: `npm run cache-report -- <userId> <from> <to>`; a run in full: `npm run print-transcript`.
- **Voice (STT) needs `AISTUDIO_API_KEY`** (Google AI Studio; model `STT_MODEL`, default `gemini-3.8-flash`) —
  independent of the coach runtime. Unset = voice disabled (`Voice transcription requested while STT is disabled` in
  server logs).
- **Environments:** dev runs the SDK runtime. Prod is unchanged until the SDK runtime is promoted to `main`: it
  still runs the LangGraph runtime (OpenRouter, Google AI Studio PAYG BYOK, model `google/gemini-3-flash-preview`).
- Deployed API routes: `/api/bot/user`, `/api/bot/chat` (+ `/chat/clear-context`, `/chat/compact`),
  `/api/bot/voice/transcribe` — bodies name the sender by `telegramId`; auth header `X-Api-Key: <BOT_API_KEY>`. Mini
  App routes `/api/app/*` (`X-Init-Data`): `GET /profile`, `GET /plan`, `GET /session/active`, `POST /session/start`,
  `PATCH /session/:id/plan`, `POST /session/:id/begin`. Full contract: `docs/API_SPEC.md`.

## Bots

- Dev: `@MyFitAiCoachDevBot` (token in `.env.dev`)
- Prod: `@MyFitAiCoachBot` (token in `.env.prod`)
- Telegram polling errors (429/502) in old logs are transient Telegram-side outages, not config problems

## Gotchas

- **Bot can hang silently**: node-telegram-bot-api polling dies on persistent Telegram errors (502/ECONNRESET, seen 2026-08-08) without exiting the process — Docker restart policy never fires, bot just stops consuming updates. Fix = `docker restart fitcoach-dev-bot`. Proper fix (watchdog on `polling_error` → process exit) implemented in P5 (`apps/bot/watchdog.ts`, wired in `apps/bot/index.ts`): trips on `EFATAL` or 10 errors within 2 minutes, calls `process.exit(1)` so Docker restarts the bot
- **Bot logs only errors** — a working message flow shows just one "incoming message" INFO line and nothing else. Don't mistake this for a hang; verify via server logs (`docker logs fitcoach-dev-server`) looking for POST /api/bot/user + /api/bot/chat
- **Deploy workflows run the OLD deploy.sh**: GitHub Actions executes `bash /srv/docker/fitcoach/deploy/deploy.sh <env>` on the VPS before the script pulls the branch — the first deploy after any deploy.sh change runs the previous version. After editing deploy.sh, validate with a manual second run on dev: `ssh filko.dev "cd /srv/docker/fitcoach && ./deploy/deploy.sh dev"`
- Webapp build is part of the server Docker image (`apps/server/Dockerfile`)
- `docker restart` does NOT re-read `env_file` — to apply env changes: `DEPLOY_ENV=dev docker compose -f deploy/docker-compose.yml -p fitcoach-dev up -d <service>` (with DB_* vars exported from .env.dev, like deploy.sh does)

## Local development

- `docker compose up -d db` (root compose, Postgres on :5432, data in `data/local/postgres`). **Run it from the repo root only** — the volume path is relative, so starting it inside a worktree creates a second empty cluster there and the container stays bound to it; check with `docker inspect fitcoach-db --format '{{range .Mounts}}{{.Source}}{{end}}'` (see `docs/DB_SETUP.md` § 2)
- `cd apps/server && npm run dev` → http://localhost:3000 (logs tee'd to `logs/server.log`)
- `cd apps/webapp && npm run dev` → http://localhost:5173/public/webapp/ (vite, base path `/public/webapp/`)
- **Schema changes go through migrations only** (HB-01, 2026-09-11): `npm run drizzle:generate` to create a migration from `schema.ts`, `npm run db:local:migrate` to apply locally; durable envs migrate via `deploy.sh`. `drizzle-kit push` is removed and blocked by CI. The LangGraph `checkpoints*` tables (never in `schema.ts`) are dropped by migration `0028_runtime_cleanup` (claude-runtime-r1 T13b)
- Local bot would use the third Telegram token in `apps/server/.env` (8587616606, separate local bot) — start with `cd apps/bot && npm run serve-bot` if needed; not running by default

## Rules

- Respond in Russian (user preference)
- **Cleanup after a plan is the orchestrator's job; deleting live work is not (owner rule 2026-09-18, amended 2026-09-21).** This is the single normative statement; other docs and skills only point here. Two cases, never conflated:
  - **Done and merged → the orchestrator cleans up by procedure, without asking.** Once the plan is `Status: done`, merged into `dev` and pushed, and the worktree has no uncommitted changes and no commits `dev` does not have: release every finished worker (`orca orchestration worker-release --dispatch <ctx>`), close the plan's leftover agent tabs, then remove the worktree and delete the branch, local and remote. Leaving them for the owner is what produced the pile of stale tabs found on 2026-09-21. Release archives nothing — what a worker or an agent tab found must be written into the plan file, `BUGS.md` or `BACKLOG.md` **before** it is closed; where its raw transcript survives afterwards is in `docs/ORCHESTRATION.md` § The cycle.
  - **A finished task worktree → removed at once, without asking (owner 2026-09-25).** A per-task worktree (`<slug>-tN`, branch `task/<slug>-tN`) whose work is merged into the plan branch, with no uncommitted changes, and that no remaining task will reuse, is removed together with its branch as soon as that is known — not left for plan close-out.
  - **Anything else stays owner-gated:** a branch with unmerged commits, a worktree with uncommitted changes, a live agent session, an Orca session whose transcript was never archived, or any deletion the owner did not ask for and the procedure above does not cover. Report it as ready to clean up and wait for a command naming the target. Rationale unchanged: Orca binds sessions to worktrees, so one deletion kills every session on that branch and its history becomes unreachable.
  - The PreToolUse hook `.claude/hooks/owner-gate-branch-delete.sh` still forces an approval prompt on every `git branch -d/-D/--delete`, `git push --delete`/`:branch`, `git worktree remove/prune`, `git update-ref -d` and `orca worktree rm`. It stays: the procedure decides *when* to clean up, the prompt remains the last check that it is the right target.
- Docs in this repo are English-only; unique IDs (INV-*, BR-*, S-*, AC-*) — see `docs/DOCUMENTATION_GUIDE.md`

## Spec-Driven Development (Superpowers)

- **Read `docs/STATE.md` first** in any working session — it is the single orientation point (in progress / next / scope). Update it on every status change; never hand-edit its AUTO block (`node scripts/state.mjs --write`).
- Run `node scripts/state.mjs --check` before finishing a task or closing a PR — it fails on close-out debt (merged but plan not `done`) and stale STATE.
- Plan files carry a `- Status: planned | in progress | done` header line; `Status: done` is set as close-out **before** merge (see Status layer in the contract). Task identity = plan slug; hard deps via `- After: <slug>`; PR titles must contain the slug.
- Ideas/findings outside current scope → use the `backlog` skill (classify before writing into `docs/BACKLOG.md`).
- Process methodology: Superpowers plugin (brainstorming → writing-plans → TDD execution → verification/review). Design docs go to `docs/superpowers/specs/`, implementation plans to `docs/superpowers/plans/`.
- Durable specs (ADRs, domain/feature specs, API_SPEC, refactor master plan) stay in `docs/` per the docs-first workflow — they are the law; superpowers artifacts are working documents.
- Every plan task must reference the AC-#### it implements and its verification command. Never silently edit durable specs — escalate to the owner.
- **Plan execution is delegated**: an interactive session orchestrates (planning, review, decisions) and hands implementation to Orca-dispatched worker sessions in a plan worktree (GLM by default, Sonnet/Opus when agreed) via the `delegate-implementation` skill. Review, `Status:` transitions, merge and deploy are never delegated. Contract: `docs/ORCHESTRATION.md`
- **Prompt / context / tool-reply changes driven by model behaviour go through the `prompt-doctor` agent** (`.claude/agents/prompt-doctor.md`, owner rule 2026-10-05): cause found in the exact request first, delete/state/tool fixes before prose, no ban patches, accepted only by baseline-vs-candidate eval runs with guard cases.
- Full contract: `docs/SUPERPOWERS_INTEGRATION.md`
