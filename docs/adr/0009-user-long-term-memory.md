# ADR 0009: User Long-Term Memory (Persistent Facts)

> **Partly superseded by ADR-0014 (2026-12-06).** Automatic extraction through compaction with a summariser and a verifier model call (amendments 2026-09-27/28 and 2026-10-04, and the LangGraph integration sections) is replaced by the session-close facts job whose operations must quote the user's words verbatim, checked in code (BR-CONV-023). The fact model, categories, durability and lifecycle stay; `remember_fact` is now `manage_fact`, available in every coach mode; expiry and review dates work through BR-CONV-026.

**Status**: PROPOSED; partly superseded by ADR-0014 (2026-12-06)  
**Date**: 2026-02-24  
**Deciders**: Product + Engineering

---

## Context

The AI coach accumulates valuable user-specific knowledge during conversations that is currently lost between sessions. Users naturally share permanent facts about themselves at any point in the conversation:

- Physical constraints: *"I can't do barbell squats — my back can't handle it"*
- Preferences: *"I like alternating exercises for the same muscle group — pull-ups one time, lat pulldown another"*
- Physiological patterns: *"My DOMS always peaks the day after a workout, not immediately"*
- Coaching preferences: *"I like when you remind me what I did last time on this exercise before starting a new session"*

These facts are:
1. **Permanent** — they don't change session to session (unlike current workout state)
2. **Cross-phase** — relevant in registration, chat, plan creation, and training phases
3. **High-signal** — knowing them upfront makes coaching significantly more personalized
4. **Currently lost** — conversation history is capped (maxTurns), so old facts disappear

Without persistent memory, the coach repeats questions, ignores stated constraints, and fails to adapt the coaching style the user explicitly asked for.

---

## Decision

Implement a **passive always-on memory extraction layer** that listens to every conversation turn, extracts persistent user facts, stores them in a dedicated `user_facts` table, and injects the relevant facts into every phase prompt.

### Core Principles

- **Passive extraction** — no explicit user action required. Memory is extracted automatically from natural conversation.
- **LLM-driven extraction** — a small dedicated LLM call classifies whether a turn contains a storable fact.
- **Atomic facts** — each memory is a single, short, rephrased fact in third-person coach notation. No raw quotes.
- **Deduplication** — before storing, check for semantic overlap with existing facts and skip or replace.
- **Always injected** — all stored facts are prepended to every phase system prompt in a `## User Facts` section.
- **No UI required** — fully transparent to the user. Facts are extracted and used silently.

---

## Amendment 2026-09-21 — fact lifecycle (supersedes parts of the Decision above)

> **Decided without the owner (2026-09-21).** The owner was away and authorised deciding on his
> behalf and marking what was decided. This amendment records what the `fact-lifecycle` plan
> (wave A) shipped; it is reversible — the plan's decision table lists it.

The **passive per-turn extraction layer** and the `remember_fact`-in-every-subgraph mechanism
described above were superseded twice, both times by the owner:

- **2026-09-17** — extraction moved to summarisation only: facts come from the summariser's
  structured output at compaction, `remember_fact` was dropped, `user_facts` stayed.
- **2026-09-20** — the conversational half was deliberately restored: the case the 09-17 decision
  did not cover is "the user says something important now and it must stick now". Facts are now
  written **both** at compaction and in conversation, through one tool.

### Durability: the model judges, the code bounds

Every fact carries a durability class, and the class decides whether it ages:

| Class | Dates | Meaning |
|---|---|---|
| `permanent` | none | Irreversible condition (missing limb, irreversible diagnosis). Never re-asked. |
| `long_term` | `review_after` + `phase_note` / `phase_at` | Fracture, surgery, a months-long recovery. The coach re-asks when the date arrives, with a specific question. |
| `short` | `expires_at` + `on_expiry` | A state that resolves in days (soreness, bad sleep, a tweak). On expiry it is either forgotten silently (`forget`) or asked about once (`ask_once`). |

The **model** picks the class, the TTL / review distance and `on_expiry`; the **code** clamps them
(short 1–14 days, long-term 14–182 days) and refuses `permanent` unless the user stated the
irreversibility explicitly or the fact already carries ≥ 3 confirmations. Those numbers live in
exactly one module, `domain/user/services/fact-lifecycle.ts`, and nothing else restates them.

### Closure: the user's word wins, and the archive is kept

- `status` is `active | archived`; `archived_reason` is `user_closed | expired | superseded`.
- **Retract and delete are two operations and are never silently swapped.** Retract archives (the
  row, its history and its confirmation counter survive); delete removes the row entirely. The
  coach asks which is meant when the request is ambiguous.
  > **Superseded 2026-09-21 by the owner** (recorded by the orchestrator on his instruction, the same
  > authorisation as the amendments around it). Nothing is ever removed. `delete` archives too, with
  > its own reason `user_deleted`, and the user is TOLD the fact was deleted — from where he stands it
  > is: never used, never asked about, and not listed even when he asks what used to be remembered
  > (`user_closed` rows still appear in that listing). Because both roads now end in the same place for
  > the user, the confirmation gate and the ask-which-you-mean rule are gone: making him choose between
  > outcomes he cannot tell apart is friction, not consent. The internal distinction survives for the
  > archive's own sake — a future recurrence count reads it. In the owner's words: «Я не хочу, чтобы
  > что-то удалялось, но для пользователя это должно звучать, как удалил, и оно не всплывает больше.»
  > A real erasure (a legal demand, someone else's data) is a separate, unbuilt capability.
- A closed fact is **never re-opened in place**. Newer evidence creates a **new** row linked to the
  closed one through `supersedes_id`, and the closed row keeps its archive — that record is what a
  later recurrence promotion (a short state that keeps coming back becomes a
  `physiological_pattern`) will count.
- A closed fact key is re-created **only from evidence newer than the closure**. The comparison
  uses the evidence clock, not the run clock — see ADR-0013 §3.3's 2026-09-21 amendment.

### User-controlled memory

`list_facts` answers "what do you remember about me": active facts grouped by category, each with
its date, confirmation count and durability class, and the archived ones with their closure reason
when asked. The `## User Facts` prompt block cannot serve this — it is capped and ordered for
steering, not for review. `manage_fact` (`save | retract | delete`) is how a correction, a closure
or an erasure is carried out during a conversation.

### Storage

One table, extended — no new table and no rewrite. `user_facts` gained `durability`, `expires_at`,
`review_after`, `phase_note`, `phase_at`, `on_expiry`, `status`, `archived_at`, `archived_reason`,
`closed_by_user_at`, `supersedes_id` and `context` (migration `0006`, additive: existing rows
became `permanent` / `active` with no dates, which changes nothing behaviourally). Uniqueness of
`(user_id, category, fact_key)` now holds **among active rows only** — a partial unique index
(migration `0007`), because a Postgres UNIQUE constraint cannot be partial and closed history must
be able to keep its key. Amended 2026-12-09: `review_interval_days` (the long-term review interval in days,
BR-CONV-026) was added by migration `0029_review_interval`.

Reads (`getForPrompt`, `getConstraints`) take the run clock as data and exclude archived and
expired rows; the prompt block (`USER_FACTS_V2`) renders each fact with its date and confirmation
count, so the model can tell yesterday from six months ago.

### Amendment 2026-09-21 (wave B) — the hard block is only for `permanent`

> Decided without the owner (2026-09-21), same authorisation as the amendment above; reversible.

Wave A's note below said the hard rejection still applied to every active constraint fact. Wave B
narrowed it, for the reason the plan measured against the real catalog: a muscle label expresses
neither movement nor load, so a `lower_back` constraint **blocked** Conventional Deadlift and
Hyperextension (the rehab exercise) while **allowing** Romanian Deadlift, Barbell Back Squat and
Barbell Row, where `lower_back` is only secondary. A hard gate on a soft, model-assigned label is
honest for exactly one class.

- A `permanent` constraint still rejects `save_workout_plan` / `start_training_session`, and nothing
  is persisted on rejection. In a mixed set only the permanent facts are quoted.
- A `long_term` or `short` constraint no longer rejects: the write succeeds and the tool result
  carries an **advisory** naming each fact (with its durability and phase note) and **every**
  conflicting exercise, which the coach must address in its reply.
- The user's word still decides, as always.

The code keeps the two halves apart: `findFactConflicts` reports every conflict, `blockingConflicts`
keeps only the permanent ones (`domain/user/services/fact-conflicts.ts`, where the catalog evidence
above is recorded so the narrowing is not "fixed" back by someone reading only the code).

### What this amendment does NOT change

The hard rejection of an exercise whose primary muscles hit a `physical_constraint` fact (P6, D-G)
still applies to **every** active constraint fact. Narrowing that block to `permanent` and turning
the rest into advisory guidance is wave B (`course-check-and-constraints`), measured separately.

### Amendment 2026-09-27/28 — provenance: a compaction fact must come from the user (BUG-040)

> 2026-09-27: decided without the owner under the autonomy order (plan `fact-provenance`, a string
> check). **2026-09-28: replaced by the owner's decision** (plan `fact-verification`): «код с
> недетерминированными строками максимально не надежная вещь … надо проверять через модель как это
> делает индустрия, если факт найден».

On 2026-09-27 the summariser promoted the coach's own improvised figure ("~70% of the platform
mass") into an active user fact. Compaction-sourced fact operations are now **verified by a model**
before they are applied (`infra/ai/graph/nodes/verify-fact-operations.ts`, prompt
`fact-verifier` v1, called from `compact.node.ts`):

- When the summariser returns at least one `add` / `update` / `retract`, one extra structured call
  (profile `summarizer`) gets the episode transcript with speaker labels and the numbered
  operations, and returns per operation whether the **user** stated it or explicitly confirmed it.
  Anything only the assistant said is unsupported; numbers must match what the user said by
  meaning — digits or words, any language («пять дней» = "5 days").
- Only supported operations are applied. A missing, duplicated or out-of-range verdict counts as
  unsupported. The verifier failing (error, unparsable answer) skips every mutating operation of
  that compaction (fail closed); the summary and `confirm`s still apply.
- `confirm` is never verified: it does not change text. No mutating operation → no extra call.
- A skipped operation is logged with op, fact id and the verifier's reason — never the fact text.
- The summariser (`summarizer` v6) still returns an `evidence` quote per operation, as a hint for
  the verifier only; no code compares strings.

- **Scope: this episode only.** The verifier sees the same compacted part the summariser saw — not
  the kept verbatim tail and not earlier episodes (an `update` also shows the old fact's text, a
  `retract` the text of the fact it closes). A figure the user gave in an earlier episode, or a «да»
  that lands after the cut, is judged unsupported; the fact is restated later.
- **Cost on the reply path.** Compaction runs inline, inside the reply the user is waiting for; when
  a mutating operation exists, the verifier is a second sequential model call there (≈2.5 s on the
  dev route, 2026-09-28 probe). No mutating operation → no call. Accepted by the owner («это не
  происходит постоянно»).
- **The user's quote is stored with the fact.** `user_facts.evidence` (migration `0019`, nullable):
  for a verified `add`/`update` the verifier's `userQuote` — the user's own words that support it —
  or, if empty, the summariser's hint. Not rendered into the prompt every turn; `list_facts` shows
  it as `said: «…»` so the coach quotes real words when asked where a fact came from and never
  reconstructs one. The live `manage_fact` path writes NULL for now (its run context does not carry
  the current message).

The string check of 2026-09-27 (verbatim quote + digits-only number match) was removed: it dropped
real facts dictated with number words and could not catch a non-numeric coach claim.

The conversational path (`manage_fact` in a live turn) is unchanged: there the user's statement is
the current message itself.

---

## Fact Categories

| Category | Description | Example (stored form) |
|---|---|---|
| `physical_constraint` | Body limitations, injuries, medical restrictions — **always respected, never overridden** | "Cannot do barbell squats — lower back injury" |
| `exercise_preference` | Preferred exercises, styles, variations, personal names for equipment | "Prefers alternating exercises per muscle group across sessions (e.g. pull-ups / lat pulldown)"; "Calls the calf raise machine 'the blue machine'" |
| `exercise_dislike` | Exercises or muscle groups the user dislikes — **use as motivation anchor, not avoidance** | "Dislikes leg day"; "Does not enjoy isolation exercises" |
| `physiological_pattern` | Personal recovery, response patterns | "DOMS peaks day 2 after training, not day 1" |
| `coaching_preference` | How the user wants to be coached | "Wants previous set history shown before starting each exercise in a session" |
| `schedule_constraint` | Availability, training days, timing | "Can only train Mon/Wed/Fri, works late on Tuesdays" |
| `equipment` | Available equipment, gym access | "Has access to full gym, no home equipment" |
| `nutrition_preference` | Dietary notes relevant to coaching | "Does not eat meat, high-protein plant-based diet" |
| `progression_scheme` | The user's chosen progression scheme — **code-read typed value** (amendment 2026-10-01) | "progression_scheme id=double_progression — «хочу прогрессию по повторам»" |
| `break` | A pause in training with dates and a reason class — **code-read, `short`** (amendment 2026-10-01) | "break reason=illness from=2026-09-01 to=2026-09-20 — «болел две недели»" |

### Amendment 2026-10-01 — two code-read categories (plan `load-plan`, roadmap U9b)

Approved by the owner 2026-09-30 (plan `load-plan` gate 2):

- `progression_scheme` — the user's chosen progression scheme; value is a registry id validated in code; written
  only from the user's verbatim words through the summariser and the model verifier; the newest active fact is the
  choice.
- `break` — a pause in training with dates, a reason class (illness, injury, holiday/work/no time, deliberate
  deload, stress/poor sleep, unknown) and the user's words; `durability = short`, expiring at the end of the return
  ladder.

### Amendment 2026-10-04 — unconditional extraction, constraints never cut (coach-simplification I1, owner-approved D14)

- `break` and `progression_scheme` extraction no longer depends on a flag: summariser v7 and fact verifier v2 are the
  live versions (v6 and verifier v1 retired), and `LOAD_PLAN_BREAKS` / `LOAD_PLAN_SUGGESTION` are gone with the load
  engine. The apply step still checks each text's shape and forces the lifetimes; `break` is `short` at the 14-day
  cap (the return ladder no longer exists).
- The load engine that read both categories is deleted. Training's `# Profile` shows a `progression_scheme` fact as
  the user's words and hides `break` (ADR-0013 §3.4, amendment 2026-10-04); the other phases keep `## User Facts`.
- `getForPrompt` never cuts `physical_constraint` rows: they are read without the 50-row cap and the other
  categories fill the rest; below the cap the result is unchanged.

---

## Architecture

### Extraction: `remember_fact` tool in every subgraph

Memory extraction is built into the main LLM call — no separate LLM invocation needed.
Each phase subgraph exposes a `remember_fact` tool alongside its phase-specific tools.
The LLM decides autonomously whether a fact is worth storing and calls the tool only when needed.

```
[Any phase subgraph — agentNode]
  │
  ├── model.bindTools([...phaseTools, remember_fact])
  │
  ├── LLM sees conversation + user message
  │   → decides: is there a permanent fact here?
  │   → if yes: calls remember_fact({ fact, category })
  │   → if no: responds with text, no tool call
  │
  └── ToolNode executes remember_fact
        → dedup check against existing user_facts
        → INSERT into user_facts if new
        → returns confirmation string to LLM
```

**Why this approach:**
- Zero additional LLM calls — memory is free (uses the main call's context)
- LLM already has full conversation context — better judgment than a separate classifier
- Same pattern as all other tools — no new infrastructure needed
- When scale requires it, extraction can be moved to a background job queue without changing the interface (`IUserFactsService` stays the same)

### Injection Flow

```
[Any phase subgraph — agentNode]
  │
  ├── contextService.getMessagesForPrompt() — existing conversation history
  │
  ├── userFactsService.getFactsForPrompt(userId) — NEW
  │   Returns: string[] of fact strings, formatted for prompt
  │
  └── System prompt = [phase system prompt] + [## User Facts section] + [history]
```

### DB Schema

```sql
CREATE TABLE user_facts (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category    TEXT NOT NULL,   -- FactCategory enum value
  fact        TEXT NOT NULL,   -- rephrased, concise, coach-notation fact
  source_turn_id UUID,         -- optional: which conversation_turn triggered this
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ON user_facts(user_id);
```

### Interfaces

```typescript
// domain/user/ports/user-facts.ports.ts

export type FactCategory =
  | 'physical_constraint'   // hard constraint — never override
  | 'exercise_preference'   // soft preference — apply when choice exists
  | 'exercise_dislike'      // motivational cue — acknowledge, do not avoid
  | 'physiological_pattern'
  | 'coaching_preference'
  | 'schedule_constraint'
  | 'equipment'
  | 'nutrition_preference';

export interface UserFact {
  id: string;
  userId: string;
  category: FactCategory;
  fact: string;
  createdAt: Date;
}

export interface IUserFactsService {
  store(userId: string, fact: string, category: FactCategory): Promise<void>;
  update(factId: string, fact: string): Promise<void>;
  getAll(userId: string): Promise<UserFact[]>;
  getFactsForPrompt(userId: string): Promise<string[]>;
}
```

### `remember_fact` Tool

Zod schema:
```typescript
z.object({
  fact: z.string().describe(
    'Concise fact in third-person coach notation. E.g. "Cannot do barbell squats — lower back injury"'
  ),
  category: z.enum([...FactCategory values...]),
  replaces_fact_id: z.string().uuid().optional().describe(
    'If this fact contradicts or updates an existing one, provide its ID to replace it.'
  ),
})
```

The tool:
1. If `replaces_fact_id` provided — updates the existing fact in `user_facts`
2. Otherwise — inserts new fact
3. Returns `"Noted: [fact]"` or `"Updated: [old] → [new]"` as ToolMessage

**Deduplication is handled by the LLM, not by code.**
The `## User Facts` section is always present in the system prompt — the LLM already sees all existing facts before deciding to call `remember_fact`. The prompt instructs it:

```
## Memory
If the user shares a permanent fact about themselves (physical constraint, preference,
physiological pattern, coaching preference) — call remember_fact ONLY if:
- This fact is NOT already covered in the User Facts section above, OR
- It CONTRADICTS an existing fact — in that case provide replaces_fact_id to update it.

Do NOT store: temporary state (today's weight, today's workout progress, one-time events).
```

No vector search needed — a user accumulates at most ~50 facts total, and the LLM reading
the full list has far better semantic understanding than any similarity metric.

### Prompt Injection Format

```
## User Facts (permanent — always apply)
- [physical_constraint] Cannot do barbell squats — lower back injury
- [exercise_dislike] Dislikes leg day
- [exercise_preference] Calls the calf raise machine "the blue machine"
- [coaching_preference] Wants previous set history shown before each exercise
- [physiological_pattern] DOMS peaks day 2, not day 1
```

Injected after the phase-specific system prompt instructions, before conversation history.

### Fact Category Behavior Rules (injected into all phase prompts)

```
## User Facts — How to apply them

[physical_constraint] — HARD RULE. Never suggest, never include in plan, never override.
  Always substitute with a safe alternative. No exceptions.

[exercise_dislike] — MOTIVATIONAL CUE. Do NOT avoid the session or exercise.
  Instead, acknowledge the dislike and use it to engage and motivate.
  Example: "I know you're not a fan of leg day — but this is exactly what drives
  the hormonal response that grows your shoulders too. Let's make it count."
  Never silently skip a planned session because of a dislike fact.

[exercise_preference] — SOFT PREFERENCE. Apply when there is a choice between
  equal alternatives. Do not over-index — vary exercises for stimulus diversity
  while respecting the preference.
  If the user has given personal names to equipment — always use those names.

[coaching_preference] — Apply to coaching style in all interactions.

[physiological_pattern] — Apply to recovery estimates and session timing advice.
```

### Temporary Session Context

Some user statements are time-bound and must NOT be stored as permanent facts:
- *"today I'm not in the mood for heavy exercises"*
- *"severe DOMS from yesterday"*
- *"I'm a bit tired today"*

These are handled by the existing conversation history mechanism — they live in `conversation_turns` and are visible to the LLM via `getMessagesForPrompt()` for as long as they remain within the sliding window. No separate storage needed.

**However, the LLM must be explicitly instructed to act on them.** Each phase prompt (especially `session_planning` and `training`) must include:

```
CONTEXT AWARENESS:
Always read the recent conversation history before responding.
If the user mentions temporary state (fatigue, soreness, mood, minor injury today)
— adapt your response immediately: suggest lighter alternatives, reduce volume,
acknowledge the state before proceeding.
Do NOT call remember_fact for temporary states.
```

This is a **prompt engineering requirement**, not an architectural one. It must be verified during testing of Steps 6 and 7 (session_planning and training subgraphs): the LLM should demonstrably adapt session recommendations when the user mentions soreness or fatigue earlier in the conversation.

---

## Integration with LangGraph (ADR-0007)

- **No new graph node needed** — `remember_fact` is just another tool in each subgraph's `bindTools([...phaseTools, remember_fact])`.
- **`agentNode` in each subgraph**: calls `userFactsService.getFactsForPrompt(userId)` and prepends result to system prompt.
- **`IUserFactsService`** registered in DI container, injected into each subgraph's deps alongside existing deps.
- **Plan Creation constraint enforcement**: plan creation prompt explicitly instructs the LLM to never include exercises that conflict with stored `physical_constraint` facts.
- **Scalability path**: if extraction volume grows, `remember_fact` tool can enqueue a background job instead of writing synchronously — `IUserFactsService` interface stays the same, only the implementation changes.

---

## Implementation Plan (within ADR-0007 migration)

This feature is implemented **after Step 7 (Training subgraph)**, as it touches all phases:

- **Step 9.5** (between cleanup and done):
  1. DB migration: `user_facts` table
  2. `IUserFactsService` interface + `UserFactsService` implementation (`store`, `getFactsForPrompt`)
  3. `remember_fact` tool implementation (dedup + insert)
  4. Add `remember_fact` to `bindTools([...])` in all 5 subgraph `agentNode`s
  5. Add `## Memory` instruction to all 5 phase system prompts
  6. Inject `getFactsForPrompt` result into all 5 `agentNode` system prompts
  7. Unit tests: `remember_fact` tool (mock service, dedup logic), `getFactsForPrompt`, prompt injection
  8. Integration test: say constraint → next invocation prompt contains it

---

## Consequences

**Positive:**
- Coaching quality improves significantly over time — the coach "remembers" the user
- Physical constraints are automatically respected in plan generation
- No repeated questions about already-stated preferences
- Coaching style adapts to stated preferences without manual configuration

**Negative / Risks:**
- False positives (storing temporary state as facts) — mitigated by explicit "do NOT store" prompt instructions
- Contradicting facts (user changes their mind) — handled via `replaces_fact_id` in the tool schema; LLM identifies the conflict and replaces the old fact
- Prompt injection: user tries to inject instructions as "facts" — mitigated by category enum constraint and fixed prompt structure; `remember_fact` only stores the `fact` string field, not executable instructions

---

## Alternatives Considered

| Alternative | Why Rejected |
|---|---|
| Separate LLM call after every turn | Extra cost per turn (~95% wasted on turns with no facts) |
| Batch job (cron) | Load spikes when many users; latency between fact mention and storage |
| Background job queue (PostgreSQL SKIP LOCKED) | Good for scale, but adds infrastructure complexity; premature for current user count. Scalability path documented above. |
| Store raw conversation quotes | Too verbose, hard to use in prompts, no dedup |
| User-editable fact list (UI) | Requires explicit user action, friction, out of scope |
| Vector DB (embeddings) for semantic search | Overkill; user has <50 facts total. LLM reading the full list has better semantic understanding than cosine similarity. |
| Code-level string dedup (ILIKE, Levenshtein) | Language-agnostic matching fails across synonyms and languages. LLM dedup is more accurate. |
| Store facts in `users` table as JSONB | Schema pollution, no per-fact metadata |

---

## References

- ADR-0007: LangGraph Migration (graph topology this integrates into)
- ADR-0005: Conversation Context Session (conversation_turns table)
- FEAT-0009: Conversation Context
