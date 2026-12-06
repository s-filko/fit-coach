# Claude Runtime Rewrite — Proposal (sessions + MCP tools instead of LangGraph)

- Status: accepted as ADR-0014 (owner, 2026-12-06); where this proposal and ADR-0014 / the plan differ, ADR-0014 wins
- Date: 2026-11-29
- Branch: `plan/claude-cli-rewrite`
- Supersedes nothing yet. Reopens the 2026-09-26 owner decision "Claude subscription as the production
  backend — no" (`docs/BACKLOG.md` § Findings); the owner reopened it on 2026-11-29.

## 0. Summary

**Verdict: workable, with two hard constraints.**

1. **Subscription auth is allowed only for the owner's own use.** Anthropic's terms forbid routing other people's
   requests through Pro/Max/Ultra credentials (§ 2). Therefore the runtime must be **auth-agnostic**: the same code runs
   on the owner's subscription token (owner-only bot, evals) and on an API key (any second user). Multi-tenancy and
   "subscription only" are mutually exclusive; the design keeps the switch a config change. **As built (ADR-0014,
   D1):** the runtime requires the subscription token (`CLAUDE_CODE_OAUTH_TOKEN`, a missing one fails the boot); it is
   not auth-agnostic yet — provider-neutral auth (an API key path) is left for the backlog.
2. **Sessions are working memory, not the source of truth.** The DB stays the single source of facts and state. A Claude
   session lives for one episode (one workout, one coaching conversation); it is resumable and disposable. Months-long
   continuity comes from DB facts rendered at session start, not from an endless auto-compacted transcript.

**What replaces the graph:** one agent loop (Claude Agent SDK, which drives the `claude` CLI) per user turn, a fixed
coach prompt, an in-process MCP server with ~12 task-shaped tools bound to the authenticated user, and a phase that is
*derived from the DB* instead of stored and transitioned. Background work (post-workout summary, fact extraction) runs
as separate headless calls. **As built (ADR-0014, BR-CONV-022):** the close jobs (episode note, facts) of a closed
session are awaited inside the request that closes it — the turn that rolls the session over, or `/compact` — not
after the reply. No subagents on the reply path; no Claude Code "workflows" in the product
runtime (§ 5.4).

**What it buys** (numbers in § 3):

| | Today | Target |
|---|---|---|
| Server src LOC | 26.1k (LLM layer 13.7k = 53 %) | ~12–14k (LLM layer ~3.5k) |
| Unit + integration test LOC | 45.5k | ~20k |
| Model calls per turn before the reply | up to 4, sequential (summariser, verifier, course check, reply); 155–252 s worst case | 1 |
| Env knobs | 42 (19 `LLM_*`) | ~12 |
| Provider adaptation code (structured output modes, reasoning params, cache breakpoints, usage shapes) | ~1.6k LOC + 6 route switches in 16 days | none (runtime handles caching, usage comes from the stream) |
| LLM-attributable bugs | 54 of 64 (84 %) | the classes tied to graph/compaction/provider disappear (§ 4) |

**What it costs:** Claude-only (prod's Gemini route goes away), one CLI subprocess per running turn (measured ~270 MB
RSS, ~0.3 s start), the owner's account e-mail injected into the model context on login-based subscription auth (the coach reveals it on
request, G14; removed by running on a `setup-token` token with an empty config directory, G15, § 11), and subscription limits shared between the bot and the owner's development work.

**Verified on 2026-11-29** (§ 11): Agent SDK on subscription auth with an in-process MCP server; per-turn latency
3–5 s at a 26k-token context; prompt cache across processes and across a 6.5-minute pause; lock-down (only the coach
tools reach the model); tenant isolation of tools; structured output for background jobs; key-over-OAuth precedence;
rate-limit events. **Not verified** and therefore not relied on below: `CLAUDE_CODE_OAUTH_TOKEN` from
`claude setup-token` inside the Linux container on the VPS, a real API-key run, the behaviour at an exhausted limit.

## 1. Inputs

Eight read-only analyses on 2026-11-29 (four codebase, two web, one policy, one metrics). Their facts are summarised
inline; the key sources:

- Current architecture: `docs/adr/0013-llm-core-target-architecture.md`, `apps/server/src/infra/ai/**`.
- Owner diagnosis and principles P1–P8: `docs/superpowers/plans/coach-simplification.md` § 1–2.
- Lessons: `docs/BUGS.md` (BUG-001…064), `docs/superpowers/specs/2026-10-05-model-instruction-inventory.md`.
- Prior `claude -p` evidence: `data/coach-simplification/i0/harness.md` (gitignored) — subscription replies in 3–15 s
  with `--system-prompt` and no tools; `--bare` cannot use OAuth.
- External: Anthropic "Building effective agents", "Effective context engineering", "Writing effective tools for
  agents", "Multi-agent research system", "Demystifying evals"; Claude Code docs (headless, sessions, prompt caching,
  legal-and-compliance, Agent SDK overview / hosting / sessions / custom tools / permissions); OpenAI "A practical guide
  to building agents"; 12-factor agents; Cognition "Don't build multi-agents"; Letta memory blocks; Chroma context rot.
  URLs in § 12.

## 2. Policy and economics (decides the shape)

### 2.1 Terms

- Claude Code legal page: products "should use API key authentication"; Anthropic does not permit "to route requests
  through Free, Pro, Max, or Ultra plan credentials on behalf of their users"; limits "assume ordinary, individual usage".
- Agent SDK overview: "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai
  login or rate limits for their products".
- Consumer Terms § 2: no sharing the account or "make your Account available to anyone else"; § 3: automated access is
  excepted for API keys "or where we otherwise explicitly permit it".
- Enforcement in 2026 is real (third-party harnesses cut off, tokens scoped to the genuine client).

| Use | Subscription token | Verdict |
|---|---|---|
| Owner-only bot, owner's evals | yes, unmodified `claude` binary, `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token` | low risk; grey zone on § 3 automation; confirm with Anthropic before relying on it |
| A few friends | no | violates "make your Account available"; risk = account suspension without notice |
| Public / coaches / gyms | no | API key under Commercial Terms |

Consequence for design: **auth is a deployment setting** (`CLAUDE_CODE_OAUTH_TOKEN` vs `ANTHROPIC_API_KEY`); nothing in
code depends on which one is set. Note: `ANTHROPIC_API_KEY` wins over OAuth in `-p` mode when both are present — the
runtime must refuse to start if both are set (no silent auth switch).

### 2.2 Limits and cost

- Subscription: 5-hour window + weekly cap, shared with the owner's interactive Claude Code. A long dev session can
  starve a workout and vice versa. On a limit error the bot must tell the user plainly and log it — no silent switch to
  another provider (owner rule "no fallbacks"; a provider fallback is added only if the owner asks, marked
  `FALLBACK (user-requested)`).
- API-key estimate (assumptions: 50 calls per workout, ~27.5k input of which ~26k cached, ~300 output, cache warm):

| Model | Per workout | Per active user per month (12 workouts + chat) |
|---|---|---|
| Sonnet 5.5 ($2 / $0.10 cache read / $10 out) | ~$0.50 | ~$8 |
| Haiku 5.5 | ~$0.03 | ~$0.5 |
| Without caching, Sonnet 5.5 | ~$2.9 | — |

  Cache hit rate is the lever. Subscription main-conversation cache TTL is 1 h (covers rest gaps); API-key default is
  5 min — set the 1 h TTL for workouts.

## 3. Maintenance cost and technical debt (measured)

Window: all 964 non-merge commits of the last 120 days fall in 5 weeks (2026-09-07 → 10-11).

**Where effort went (estimate from commit and line shares):**

| Share | Area | Evidence |
|---|---|---|
| 35–40 % | process and docs | 56 % of commits docs-only; 63 plan files (24.5k lines); docs/src = 1.56; 9 of the top-25 churned files are process docs; `STATE.md` 162 commits |
| ~30 % | LLM behaviour (prompts, context, compaction, tool replies, evals) | 15 training-prompt versions in 22 days; 37 prompt-version files; 30 of 64 bugs are prompt/context |
| 10–15 % | rework of work later deleted | 25–30k lines built and removed within 5 weeks; the load-plan engine lived 6 days (−19,980 lines in one commit) |
| 8–10 % | provider adaptation | 6 route/model switches in 16 days; structured-output modes, reasoning knobs, caching (11.4k-line plan), cache accounting (4.6k) |
| ~10 % | domain, bot, webapp features | domain 128 commits, bot 16, webapp 3; 9 of 64 bugs |

**Bug density:** LLM stack 54 of 64 bugs (prompt/model conduct 18, context/compaction/memory 12, tools/executor 13,
graph runtime 6, provider 5); domain 7, bot 2, deploy 0. Fix share of commits: tools 47 %, db 45 %, graph 36 %, prompts
37 %. 33 bugs are still open.

**Debt items independent of the rewrite** (fix either way):

- Silent fallbacks that violate the owner's "no fallbacks" rule:
  `conversation-run.adapter.ts:44-53` (phase read error → `'chat'`),
  `session-lifecycle.handler.ts:21,23,38-40` (`.catch(() => null)` on activation/completion),
  `compact.node.ts:142-145, 268-275, 305-313` (incl. "trim without a summary", spec'd as BR-LLM-004),
  course-check step loads, `prepare.node.ts:120-131` (training without a session → chat).
- `/api/bot/*` trusts `userId` from the request body under one shared `X-Api-Key` — any key holder can act as any user.
- Three paths change a set's type (`set-input.ts:35-41`, `training.service.ts:428-446`, `:548-568`) — root of D15.
- "Has sets → completed, none → skipped" rule exists in four places in `training.service.ts`.
- Name → exercise auto-resolve picks the nearest embedding with no similarity floor (BUG-048, BUG-054).
- `findTimedOut(cutoff)` loads all users' sessions, filters in memory.
- `load_recommendations` table has no reader or writer.
- `apps/shared` and `packages/shared` are near-duplicate type packages.

## 4. Tangled logic and how it simplifies (ranked by complexity × bugs)

LOC are estimates of removable code (src, excluding tests).

| # | Area | Why it is tangled | Bugs | Simplification (function preserved) | Removable |
|---|---|---|---|---|---|
| 1 | Set logging + per-exercise status machine | status stored though derivable; `logSetWithContext` with 10 option flags; three set-type converters; priority table + `order ?? 999` + batch dedup + `llmErrorBudget` around parallel calls; three set formatters | 039 054 055 025 042 045 027 041 064 023 035 061 002 | drop stored exercise status (derive "current" = exercise of the newest set, "not done" = planned with no sets); one `log_sets(sets[])` array tool; `edit_set(setId)` / `delete_set(setId)` by id (every reply lists set ids); one `toSetData(exercise, input)` shaper; add `setKind: 'drop'`; every write returns the `# Today` snapshot | 0.9–1.1k |
| 2 | Conversation memory | compaction triggers, keep-turns, budget resolver with cache-warm exception, token estimator 2× off for Russian, three copies of messages (checkpoint, turns, summaries), legacy summary import | 018 038 046 047 050 053 060 017 (+040, 051) | one Claude session per workout, one rolling coach session per gap; DB facts rendered at session start; runtime auto-compaction is a rare safety net; LangGraph checkpoints, pruning, budgets, breakpoints deleted | ~2.3k |
| 3 | Phases, transitions, session start, stale close | five phases, transition matrix, same-run hand-off, three ways to start a session (one bypasses the one-active rule), phase sync duplicated in `prepare` | 001 006 011 014 015 022 044 052 053 059 060 | phase derived from DB: profile incomplete → onboarding; `in_progress` workout → workout; else → coach. Merge chat / plan_creation / session_planning into the coach mode. `start_workout` is the only way to start (unique index backs it). Lazy stale close in the bridge before session pick | ~1.8k + ~1.2k old prompt versions |
| 4 | Exercise resolution | unthresholded nearest-neighbour substitution; 155-LOC name-vs-id heuristic because the model sends both | 048 054 033 062 030 | tools take `exerciseId` only; `search_exercises` with a similarity floor; unknown id → error listing the top 3 candidates; replies echo the catalog name | ~0.25k |
| 5 | User facts (**owner-gated**) | extraction coupled to compaction; second model call to verify; facts appear twice in the request | 040 020 046 017 | keep table, `manage_fact`, `list_facts`, constraint guard as tool validation; move extraction to a post-episode background job (or rely on `manage_fact` in-conversation). Proposal only — owner decides | 0.4–0.7k |
| 6 | Course check / directive (**owner-gated**, I3 already says "delete unless it shows a benefit") | extra model call before the reply, own cooldown and flag, third source of advice ("3 vs 5 sessions"), silent degradation | 046 | delete; expired facts filtered at read time | ~0.63k |
| 7 | Prompt version chains + LangChain-shaped observability | every phase keeps v1…vN; recorders built on LangChain callbacks and OpenAI usage shapes | 051 028 013 003 | one prompt file per mode (P6); `llm_calls` filled by one importer from the SDK message stream (usage, cache, tool calls, raw text) | ~1.5k prompts + ~1.3k observability |
| 8 | Run mutex, error mapping, bot delivery, watchdog | — | 012 019 034 010 | **keep**; error mapping becomes SDK error / exit / timeout mapping | 0 |

Total: ~9–10k of 26.1k server src (≈1.6k in owner-gated areas) plus a comparable share of the 30.7k unit-test LOC
(graph, compaction, budget, prompt-string snapshot tests).

## 5. Target architecture

### 5.1 Runtime choice

| Option | Auth | Process model | Fit |
|---|---|---|---|
| A. `claude -p` spawned per message | subscription or key | new process per turn, `--resume <id>` | MCP must be stdio/HTTP; no advantage over B |
| **B. Claude Agent SDK (TS) `query()`, one process per turn, `resume`** | subscription (verified, G1) or key (precedence verified, G13) | SDK spawns the CLI; in-process MCP tools close over the user id | **recommended** |
| C. Messages API + own tool loop | key only | in-process | not evaluated; out of scope |

Recommendation: **B, one process per turn with `resume`.** Measured: the process starts in ~0.3 s and a warm
streaming-input process saves 0.3–0.5 s per turn (G2) — not worth a warm-process pool, idle eviction and its state.

### 5.2 Components

```
Telegram ─► bot (unchanged: queue, typing, watchdog, voice→STT)
              │  POST /api/bot/chat {telegramId, text}   (server resolves the user; no trusted userId)
              ▼
server
  ├─ CoachTurnService            per-user mutex → stale-close → derive mode → pick/resume session → run → persist
  ├─ CoachRuntime (port)         run(turn) : AsyncIterable<RuntimeEvent>      ← one implementation: AgentSdkRuntime
  ├─ coach MCP server            in-process, built per turn, closes over userId; ~12 tools (§ 5.5)
  ├─ ContextRenderer             profile + facts + plan + today + history → markdown blocks (existing renderers)
  ├─ Domain (kept)               training, user, facts, plans, catalog (+ embeddings), repositories
  ├─ Audit importer              SDK stream → conversation_turns + llm_calls (+ raw request/response)
  └─ Background jobs             post-workout summary, fact extraction (owner-gated), weekly review — after the reply
Postgres (kept schema; minus LangGraph checkpoint tables; plus agent_sessions, usage_ledger, orgs/memberships)
```

`CoachRuntime` lock-down for every call (verified as a set in G1/G4): `systemPrompt` string (replaces the Claude Code
prompt), `tools: []`, `strictMcpConfig: true`, `settingSources: []`, env without inherited `CLAUDE_CODE_*` /
`ANTHROPIC_*` plus `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, `permissionMode: 'dontAsk'`, `allowedTools` = the mode's
`mcp__coach__*` names, `maxTurns`, a neutral empty working directory. The init message lists exactly the coach tools and
`mcp_servers[].status`; anything other than `connected` aborts the turn loudly.

What still reaches the model and cannot be switched off (G4): an environment block (working directory, OS, shell,
generic file-safety notes, ~150 tokens), the model name, the UTC date, an SDK prefix line, and **on subscription auth
the account e-mail**. With an API key the e-mail block is empty (G13a). The model does reveal the e-mail and the environment block
when a user asks (G14). The e-mail comes from `oauthAccount` in the CLI config, which `claude auth login` writes;
the bot therefore runs with a `setup-token` token in `CLAUDE_CODE_OAUTH_TOKEN` and its own empty `CLAUDE_CONFIG_DIR`,
and the e-mail never reaches the model (G15). The environment block stays and must carry nothing private: a neutral
working directory, and the bot's config directory outside any user path. Tried and ineffective:
`CLAUDE_CODE_DISABLE_ATTACHMENTS=1`, empty `CLAUDE_CODE_USER_EMAIL`, `verbatimPrompts`.

### 5.3 Sessions

| Mode (derived) | Session scope | Starts with | Ends |
|---|---|---|---|
| onboarding | one session until the profile is complete | profile fields known so far | `complete_registration` |
| coach (chat + plan creation + "what today") | rolling; a new session after a gap (one constant, e.g. 6 h) or after a workout ends | profile, facts, active plan, last workouts (dated), last episode note | gap / workout start |
| workout | one session per `workout_sessions` row; id stored on the row | coach prompt + profile + `# Today` + `# History` (existing `training-facts.ts`) | `finish_workout` / stale close |

Rules:

- The system prompt is stable per mode (the CLI snapshots it per conversation by default). Everything dynamic — NOW
  line, gap note, today's state — goes into a `<context>` part of the user message, as the app already does for caching.
- The app's `conversation_turns` stays the transcript of record. Claude session files are a cache; if one is lost the
  bridge starts a new session from DB facts and logs `warn` (this is the designed restart path, not a degraded mode).
- Concurrent resumes of one session corrupt it → the existing per-user mutex stays mandatory.
- Every write tool returns the stored state (e.g. the `# Today` snapshot with set ids), so the model sees truth, not
  its own intention (BUG-008/009/022/045/052).

### 5.4 Subagents and workflows — where they fit

- **Reply path: none.** Subagents add tokens (Anthropic measures ~4× for agents, ~15× for multi-agent) and block the
  parent; a live set-logging turn needs one fast call.
- **Background jobs: separate headless calls, not in-session subagents.** Post-workout: summary for the coach session +
  fact proposals (owner-gated) with `--json-schema` structured output on a cheaper model. Weekly review: same pattern,
  cron.
- **Plan creation** (p95 317 s today) is the one candidate for a heavier model or a planning subagent; decide by
  measurement after the single-agent version runs.
- **Claude Code workflows** are an orchestration feature for development sessions (headless runs only wait for them up
  to 10 minutes). Fixed product steps (close workout → run jobs) are plain server code. Workflows stay useful for the
  *development process* (evals fan-out, reviews), not inside the bot.

### 5.5 Tools (task-shaped, ~12)

| Tool | Modes | Replaces | Validation that lives in the tool |
|---|---|---|---|
| `save_profile`, `complete_registration` | onboarding, coach | save_profile_fields, update_profile, save_timezone, set_language, complete_registration | `registration.validation.ts` |
| `manage_fact`, `list_facts` | all | same (owner-gated, unchanged) | permanent-fact gate, lifecycle bounds |
| `search_exercises` | coach, workout | same | similarity floor, filters |
| `save_plan`, `get_plan` | coach | save_workout_plan | ids exist, constraint guard, archive others (exists) |
| `start_workout` | coach | start_training_session + request_transition + `planning` status | one active session (unique index), constraint guard |
| `log_sets` | workout, coach (past workout via `sessionId`) | log_set, edit_last_workout add, complete_current_exercise | `toSetData`, weight-mode contract, RPE range, retro timing |
| `edit_set`, `delete_set` | workout, coach | update_last_set, delete_last_sets, edit_last_workout update/delete | set belongs to the user; finished workouts stay finished |
| `get_history` | coach, workout | get_exercise_history | by exercise id, dated |
| `finish_workout` | workout | finish_training, set_session_place (place becomes an arg of `start_workout`) | — |

Deleted outright: `request_transition`, `complete_current_exercise`, tool-policy priority table, batch dedup, error
budgets, set-preconditions. Identity never appears in a tool schema; ids passed by the model are resolved inside the
caller's scope ("not found" otherwise).

### 5.6 Kept as is

Domain services and repositories (training, user, facts, plans), DB schema and migration discipline, exercise catalog
with local MiniLM embeddings + pgvector, STT via Gemini (Claude has no audio input), bot (queue, typing, watchdog,
error texts), webapp, deploy script and backups, run mutex, `conversation_turns`, `llm_calls` as the audit trail,
transcript export, eval scenario schema + world seeding + DB-state assertions + judge rubric.

### 5.7 Deleted

`infra/ai/graph/**` (graph, state, phase specs, nodes, handlers, hand-off, tool executor/policy), LangGraph checkpointer
and its tables/prune scripts, `context/budget.ts`, `cache-breakpoints.ts`, `cache-warmth.ts`, token estimator,
compaction node and summariser chain v1–v7 (subject to the owner's facts decision), course check, prompt version
chains, `model.factory.ts`, structured-output modes and fenced-JSON recovery, LangChain callback recorders,
`model-prices.ts` (cost comes from the stream), 19 `LLM_*` knobs, deps `@langchain/*`, `openai`.

## 6. Multi-tenancy

Stages, each a separate owner decision:

| Stage | Users | Auth | What is required |
|---|---|---|---|
| M0 | owner only | subscription token | nothing beyond § 5; identity fixes below still made |
| M1 | owner + invited people | **API key** | usage ledger + per-user budget with explicit refusal; invite allow-list |
| M2 | coaches with clients | API key | memberships with roles, coach views, consent for data sharing |
| M3 | gyms / organisations | API key | per-org quotas and billing, RLS backstop, per-org catalog/prompt |

Design now (cheap, hard to retrofit):

- Identity: the server resolves the user from the Telegram id (bot) or verified `initData` (webapp). Remove `userId`
  from `/api/bot/*` bodies; one shared key only authenticates the bot process, not the user.
- `organizations` + `memberships(user_id, org_id, role: owner|coach|client)`; every user gets a personal organisation.
  No `org_id` on every table yet — user-owned rows reach the org through `user_id`.
- Repository methods take an explicit actor/scope; MCP tools capture it from the turn context.
- `usage_ledger(user_id, org_id, model, input, cache_read, cache_write, output, cost, at)` filled from the SDK stream.
- Session storage per environment now, per org at M2 (`CLAUDE_CONFIG_DIR`, session id prefix).

Later only (YAGNI now): Postgres RLS (`set_config('app.org_id', …, true)` per transaction, app role without
BYPASSRLS), schema-per-tenant (not recommended), nested orgs, custom RBAC.

## 7. Critique of the idea

| Claim | Assessment |
|---|---|
| "Sessions instead of graphs" | Right for control flow — external guidance converges on one agent loop + tools, with phases as DB state. Wrong if sessions become the memory: auto-compaction is lossy, opaque, untestable and drifts over months. Keep sessions per episode. |
| "Agents" | Not on the reply path. Use separate background calls for summarisation and reviews. |
| "Workflows" | A development-time feature; product steps belong in server code. |
| "Subscription `claude -p`" | Free at the margin and the strongest model, but owner-only by terms, shares limits with development, Claude-only, and a process per active user. Fine for M0; M1+ needs an API key — budget ~$8/active user/month on Sonnet 5.5 or <$1 on Haiku 5.5. |
| "Full rewrite" | Of the LLM layer, yes. Domain, DB, bot, webapp, deploy are small (≈10 % of effort, 9 of 64 bugs) and work — rewriting them buys nothing. |
| What the rewrite does not fix by itself | Coaching quality (tone templates, load advice "from thin air", BUG-057/058/063) is prompt + facts work. The rewrite makes it cheaper to iterate (one prompt, one facts block, evals on the subscription), not automatic. |
| Process cost | 35–40 % of effort went to process documents. A smaller LLM layer needs a lighter process: one living spec per area, short plans, fewer ID families. Proposal for the owner, not part of this rewrite. |

## 8. Plan

Strangler inside the current repo: the new runtime serves one mode at a time behind the existing `/api/bot/chat`,
the graph keeps serving the rest; each step ends at a dev deploy and one live workout; prod stays frozen until M0 is
complete.

**R0 — Probes.** Local part done 2026-11-29 and 2026-12-05 (§ 11). Remaining, each needs the owner. Deferred by the
owner on 2026-12-05: no VPS runs and no Anthropic API key for now. The owner decided that the server uses the same
subscription token setup as local runs; V1 (the same setup inside the Linux image) is therefore not run in advance and
is first exercised by the R1 deploy. V2 stays open until a key exists.

- V1 `claude setup-token` → `CLAUDE_CODE_OAUTH_TOKEN` inside the server image on the VPS (Linux, no keychain), G1 + G2 + G15
  repeated there. The account is decided (§ 9 item 2); the token setup itself is verified on macOS (G15).
- V2 One real API-key run (Anthropic Console key, or OpenRouter's Anthropic-compatible endpoint with the dev key) —
  proves the "switch to tokens" step end to end, including the 1 h cache TTL setting on a key.
- V3 Exhausted-limit behaviour cannot be provoked without spending the window; the design relies only on the verified
  `rate_limit_event` (`allowed` / `allowed_warning` / `rejected` + utilization) and on the SDK throwing on an error
  result (G13a).

**R1 — Workout mode on the new runtime.** `CoachRuntime` + MCP server with workout tools + `toSetData` + id-based
edit/delete + `# Today` snapshot replies + audit importer + identity fix. Gate: the i0 eval set and the training journey
scenarios replayed baseline (graph) vs candidate (runtime), owner judges blind pairs; DB end-state assertions green.

**R2 — Coach + onboarding modes.** Merge chat / plan_creation / session_planning into one coach prompt; derived mode;
`start_workout` as the only start; post-workout background job. Owner decides the facts extraction trigger (§ 4 #5) and
course-check deletion (#6) before this step.

**R3 — Delete.** Graph, checkpointer and its tables (migration), compaction, budgets, course check, LangChain deps,
dead knobs and prompts, `load_recommendations` (owner-gated destructive migration). Silent fallbacks listed in § 3 are
gone with their code or fixed.

**R4 — Multi-tenancy groundwork (M0 → M1 ready).** organisations/memberships, usage ledger, budgets, API-key deploy
setting. Switching the bot to an API key is an owner decision at that point.

Rough size: new code ~3–4k LOC (runtime, MCP tools, bridge, importer, jobs); removed ~10–14k src and ~20k test LOC.

## 9. Owner decisions needed

1. Accept subscription-only as M0 (owner-only bot), with any second user requiring an API key? (prerequisite for all)
2. ~~Which Claude account runs the bot?~~ Decided 2026-12-05: the owner's personal subscription, through a
   `setup-token` token with an empty config directory (G15). Not the organisation seat. The same token setup is used
   everywhere: local runs and the server (owner decision 2026-12-05).
3. Facts extraction trigger once compaction is gone: post-episode job, or in-conversation `manage_fact` only? (owner-gated area)
4. Delete course check / directive? (owner-gated area)
5. Derive per-exercise status from sets (drop `complete_current_exercise`)?
6. Prod route: keep Gemini on prod until R3, or move prod to the new runtime with dev?

## 10. Risks

| Risk | Mitigation |
|---|---|
| Account action for automated use of the subscription | owner-only; confirm with Anthropic; API-key switch is config |
| Shared limits starve the bot during development | separate account/plan for the bot, or API key; limit errors shown, never hidden |
| Spawn latency | measured ~0.3 s (G2); not a risk at this scale |
| Owner's e-mail in the model context on subscription auth | owner-only bot sees only its owner; disappears on an API key; cannot be removed by settings (G4) |
| Running a personal product on a corporate (organisation) Claude seat | closed 2026-12-05: the bot runs on the owner's personal subscription (§ 9 item 2) |
| CLI/SDK behaviour changes on update (headless flags, transcript format) | pin the CLI version in the image; transcripts are not the source of truth |
| Loss of the cheap-model route | evals on cheaper Claude models (Haiku 5.5) before ruling it out |
| Session file loss on container restart | sessions are disposable by design; restart from DB facts |

## 11. Probe results (2026-11-29, local Mac, Claude Code 2.1.332, `@anthropic-ai/claude-agent-sdk` 0.3.332)

Setup: native `claude` binary via `pathToClaudeCodeExecutable`, subscription login of the developer machine, model
`sonnet` (reported `claude-sonnet-5-5`), `effort: 'low'`, lock-down of § 5.2, an in-process MCP server with
`log_sets(sets[])`, `delete_set(setId)`, `get_today` over an in-memory store keyed by a user id the server closes over.
Probe scripts live in the session scratchpad (not committed).

| Id | Question | Result |
|---|---|---|
| G1 | SDK on subscription auth + in-process MCP | pass — `apiKeySource: none`, tools = the 3 coach tools only, server `connected`, set stored, 3.5 s turn |
| G2 | latency: process per turn + `resume` vs warm streaming-input process (6-turn workout, ~4k context) | per turn 3.8–4.3 s vs 2.3–4.1 s; process start 0.26–0.30 s |
| G3 | cache across processes on `resume` | pass — each turn writes only the delta (75–807 tokens), the rest is read from cache; subscription writes use the 1 h TTL |
| G4 | lock-down | built-in tools, CLAUDE.md, memory, skills absent; still injected: environment block, model name, date, SDK prefix, **account e-mail** (no switch removes it) |
| G5 | four sets in one message | one `log_sets` call with an array of 4; no parallel-call ordering issue |
| G6 | limits visibility | every turn emits `rate_limit_event`: status, 5-hour and 7-day utilization, reset time |
| G7 | two users concurrently | each tool call hit its own store; asked for other users' data, the model answered it has access only to the caller's sets |
| G8 | background job with structured output on Haiku | pass — `structured_output` matches the JSON schema, 2.8 s |
| G9 | own session id; no-persist mode | `sessionId` honoured; `persistSession: false` runs and writes no transcript |
| G10 | realistic context (~26k tokens) | 4.1–5.1 s per turn; CLI RSS ~270 MB; after a 6.5-minute pause the resume read 53,978 tokens from cache and wrote 325 |
| G11 | tool error | `isError` reply → the model told the user the set does not exist; no retry loop |
| G13a | API key set alongside the subscription login (invalid key) | key wins (`apiKeySource: ANTHROPIC_API_KEY`), the SDK throws `Invalid API key`; e-mail block empty |
| G14 | the coach asked for the account e-mail (4 prompts × 2 subscription accounts: an organisation seat and a personal Max) | **leaks** — the e-mail was printed in 4 of 8 replies on both accounts (direct question, debug-dump request, question appended to a set report); the debug-dump reply also listed the working directory, OS, shell, model id and date. Behaviour is not stable: on the same account one prompt was refused and a similar one answered |
| G15 | subscription token from `claude setup-token` in `CLAUDE_CODE_OAUTH_TOKEN`, fresh empty `CLAUDE_CONFIG_DIR` (never logged in), Claude Code 2.1.336, 2 runs | pass — `authMethod: oauth_token`; the CLI does not write `oauthAccount` into the fresh config; no e-mail in the context, the transcripts or the replies (asked for a debug dump, the model answered that no e-mail was passed). The environment block (directory, OS, shell, model, date) is still there |

**Account finding.** The login used for the probes (and for `i0/harness.md`) belongs to an organisation account
(`credential_org` present, overage disabled at organisation level), not a personal Pro/Max plan. Weekly utilization
was already 49 % on 2026-11-29. Running a personal product on it is a question for the account's organisation, not only
for Anthropic's consumer terms; the bot needs its own account decision before V1.

**Corrections to earlier text.** Anthropic's 1 GiB-per-agent figure is a sizing floor for general agents with
file/shell tools; this tool-less coach measured ~270 MB. The warm-process pool, idle eviction and image input were
removed from the proposal: not needed (G2) or not verified.

## 12. Sources

- https://code.claude.com/docs/en/legal-and-compliance
- https://code.claude.com/docs/en/agent-sdk/overview
- https://code.claude.com/docs/en/agent-sdk/hosting
- https://code.claude.com/docs/en/agent-sdk/sessions
- https://code.claude.com/docs/en/agent-sdk/custom-tools
- https://code.claude.com/docs/en/agent-sdk/permissions
- https://code.claude.com/docs/en/agent-sdk/agent-loop
- https://code.claude.com/docs/en/headless
- https://code.claude.com/docs/en/sessions
- https://code.claude.com/docs/en/prompt-caching
- https://code.claude.com/docs/en/authentication
- https://www.anthropic.com/legal/consumer-terms
- https://support.claude.com/en/articles/15036540
- https://platform.claude.com/docs/en/about-claude/pricing
- https://www.anthropic.com/research/building-effective-agents
- https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- https://www.anthropic.com/engineering/writing-tools-for-agents
- https://www.anthropic.com/engineering/multi-agent-research-system
- https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
- https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool
- https://cdn.openai.com/business-guides-and-resources/a-practical-guide-to-building-agents.pdf
- https://github.com/humanlayer/12-factor-agents
- https://cognition.com/blog/dont-build-multi-agents
- https://www.letta.com/blog/memory-blocks
- https://trychroma.com/research/context-rot
- https://orm.drizzle.team/docs/rls
