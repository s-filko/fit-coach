// Database schema definitions
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

import { COACH_MODES } from '@domain/conversation/mode';

// Enums for conversation_turns
// MVP phases: 'registration' | 'chat'
// Training phases: 'plan_creation' | 'session_planning' | 'training'
export const conversationPhaseEnum = pgEnum('conversation_phase', [
  'registration',
  'chat',
  'plan_creation',
  'session_planning',
  'training',
]);
export const conversationRoleEnum = pgEnum('conversation_role', ['user', 'assistant', 'system', 'summary']);
export const conversationTurnKindEnum = pgEnum('conversation_turn_kind', [
  'human',
  'ai',
  'tool_call',
  'tool_result',
  'system_note',
  'summary',
]);
export const conversationRunOutcomeEnum = pgEnum('conversation_run_outcome', [
  'ok',
  'llm_unavailable',
  'core_error',
  'budget_exhausted',
  'limit_reached',
]);
// claude-runtime-r1 T7a (D22): the coach modes of the Agent SDK runtime and why an agent session closed.
export const coachModeEnum = pgEnum('coach_mode', COACH_MODES);
export const agentSessionCloseReasonEnum = pgEnum('agent_session_close_reason', [
  'gap',
  'mode_change',
  'workout_changed',
  'compact',
  'cleared',
  'missing',
]);

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  username: text('username'),
  firstName: text('first_name'),
  lastName: text('last_name'),
  languageCode: text('language_code'),
  timezone: text('timezone'),
  // Profile data
  gender: text('gender'),
  age: integer('age'), // Stored as integer, rounded from user input
  height: numeric('height', { precision: 5, scale: 1 }), // e.g., 180.5 cm
  weight: numeric('weight', { precision: 5, scale: 1 }), // e.g., 72.5 kg
  fitnessGoal: text('fitness_goal'),
  fitnessLevel: text('fitness_level'), // 'beginner', 'intermediate', 'advanced'
  // Registration-related fields
  // MVP uses simplified status model: 'incomplete' | 'complete'
  // Future: 'registration' | 'onboarding' | 'planning' | 'active' (see ADR-0004, user.spec.md)
  profileStatus: text('profile_status').default('registration'), // 'registration' | 'complete'
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const userAccounts = pgTable(
  'user_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    provider: text('provider').notNull(),
    providerUserId: text('provider_user_id').notNull(),
    createdAt: timestamp('created_at').defaultNow(),
    updatedAt: timestamp('updated_at').defaultNow(),
  },
  table => {
    return {
      uniqueProviderAccount: unique().on(table.provider, table.providerUserId),
    };
  },
);

// One Claude Agent SDK session (claude-runtime-r1 D22): `id` is the SDK session id. At most one is open per user; it
// closes by rule (gap, mode or workout change, /compact, /clear_context, lost session file) and leaves a note.
export const agentSessions = pgTable(
  'agent_sessions',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    mode: coachModeEnum('mode').notNull(),
    workoutSessionId: uuid('workout_session_id').references(() => workoutSessions.id, { onDelete: 'set null' }),
    startedAt: timestamp('started_at').notNull(),
    lastTurnAt: timestamp('last_turn_at').notNull(),
    closedAt: timestamp('closed_at'),
    closeReason: agentSessionCloseReasonEnum('close_reason'),
    // The episode note (the five lists of EpisodeNoteLists); null until the note job ran and for `cleared` sessions.
    note: jsonb('note'),
    jobsFinishedAt: timestamp('jobs_finished_at'),
    jobsError: text('jobs_error'),
  },
  table => ({
    oneOpenPerUser: uniqueIndex('uq_agent_sessions_open_user')
      .on(table.userId)
      .where(sql`closed_at IS NULL`),
    userClosedIdx: index('idx_agent_sessions_user_closed').on(table.userId, table.closedAt),
  }),
);

// Conversation context: append-only table, one row per message (ADR-0005)
export const conversationTurns = pgTable(
  'conversation_turns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    // Nullable since claude-runtime-r1 T7a: the graph still writes `phase`, the agent runtime writes `mode`; the old
    // column goes in T13b.
    phase: conversationPhaseEnum('phase'),
    mode: coachModeEnum('mode'),
    role: conversationRoleEnum('role').notNull(),
    content: text('content').notNull(),
    runId: uuid('run_id'),
    kind: conversationTurnKindEnum('kind').notNull().default('human'),
    payload: jsonb('payload'),
    // INV-LLM-010: per-run monotonic order (closes BUG-029). Nullable — rows written
    // before this column existed, and system notes (no run_id), have none; no
    // backfill, since a run is one-shot and never receives more rows after a
    // deploy, so no pre-migration run is ever mixed with post-migration seq'd rows.
    seq: integer('seq'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  table => {
    return {
      userPhaseCreatedIdx: index('idx_conversation_turns_user_phase_created').on(
        table.userId,
        table.phase,
        table.createdAt,
      ),
      // As-users-grow hardening: DrizzleTranscriptService.appendRunMessages runs a
      // human-row dedup SELECT and a MAX(seq) SELECT per call, both filtered by
      // run_id alone — unindexed, this table (append-only, never deleted) scans in
      // full twice per run. seq semantics (per-run 1..n) are untouched — index only.
      runIdIdx: index('idx_conversation_turns_run_id').on(table.runId),
    };
  },
);

// One row per conversation run — the measurement base for the LLM core refactor (ADR-0013 §8)
export const conversationRuns = pgTable(
  'conversation_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    runId: uuid('run_id').notNull().unique(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    phaseIn: conversationPhaseEnum('phase_in'),
    phaseOut: conversationPhaseEnum('phase_out'),
    trigger: text('trigger').notNull().default('user_message'),
    client: text('client').notNull().default('telegram'),
    // Nullable since 2026-09-18: failed runs before any model call record null (D-F remainder)
    model: text('model'),
    promptVersions: jsonb('prompt_versions'),
    tokensIn: integer('tokens_in'),
    tokensOut: integer('tokens_out'),
    // cache-accounting plan Task 1 (AC-CA-2): sums of the run's own calls' cache_read_tokens /
    // reasoning_tokens — null when no call of the run reported them, never 0 (0 means reported,
    // none hit/reasoned).
    tokensCached: integer('tokens_cached'),
    tokensReasoning: integer('tokens_reasoning'),
    // prompt-caching plan D7: sum of the run's calls' cache_write_tokens; null when none reported it, never 0.
    tokensCacheWrite: integer('tokens_cache_write'),
    latencyMs: integer('latency_ms').notNull(),
    toolCalls: jsonb('tool_calls'),
    transition: jsonb('transition'),
    outcome: conversationRunOutcomeEnum('outcome').notNull(),
    budgetReport: jsonb('budget_report'),
    // INV-LLM-009: the cause of a non-'ok' run — null for 'ok' (D-F remainder)
    errorClass: text('error_class'),
    errorMessage: text('error_message'),
    // claude-runtime-r1 T7a: the agent runtime's run facts (the graph leaves them null).
    mode: coachModeEnum('mode'),
    agentSessionId: uuid('agent_session_id').references(() => agentSessions.id),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6 }),
    numTurns: integer('num_turns'),
    rateLimit: jsonb('rate_limit'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  table => {
    return {
      userCreatedIdx: index('idx_conversation_runs_user_created').on(table.userId, table.createdAt),
    };
  },
);

// One independent structured episode summary — compaction output, mirrored to a
// summary turn row (ADR-0013 §3.3/§8; refactor-p4-episode-memory Task 3)
export const conversationSummaries = pgTable(
  'conversation_summaries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    runId: uuid('run_id'),
    episodeId: uuid('episode_id').notNull(),
    phaseAtEnd: conversationPhaseEnum('phase_at_end').notNull(),
    structured: jsonb('structured').notNull(),
    rendered: text('rendered').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  table => {
    return {
      userCreatedIdx: index('idx_conversation_summaries_user_created').on(table.userId, table.createdAt),
    };
  },
);

// INV-LLM-008: a distinct-content-hash-addressed system prompt, stored once and referenced from
// llm_calls — assemble-context.ts pushes up to six SystemMessages per call (the static rules text,
// but also the per-profile, per-episode and per-workout blocks, which change on nearly every call),
// so most blobs are NOT the reusable static one. `content` is nullable since BR-LLM-011's blob-prune:
// once no unpruned llm_calls row still references a hash (via prompt_hashes below), the CONTENT is
// dropped — never the row (`hash`/`createdAt` survive, so which prompt versions ever existed is
// still answerable, matching the "keep the metadata" rule this plan already applies to llm_calls
// itself). A hash whose content was dropped and is later produced again (identical text → identical
// sha256) gets its content restored by the recorder's upsert — see llm-call-recorder.ts.
export const promptBlobs = pgTable('prompt_blobs', {
  hash: text('hash').primaryKey(),
  content: text('content'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// INV-LLM-008: one row per model invocation, independent of LOG_LEVEL — run_id is a plain uuid, not a
// FK, for the same reason as conversation_turns.run_id: the row is written mid-run, before (or
// without) a conversation_runs row ever existing (D-F: a run that never reaches commit has none).
export const llmCalls = pgTable(
  'llm_calls',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    runId: uuid('run_id').notNull(),
    // cache-accounting plan Task 1 (D1): nullable, no FK — same reason as run_id (a call is
    // recorded mid-run; the value comes from callback metadata, see conversation-run.adapter.ts).
    userId: uuid('user_id'),
    callIndex: integer('call_index').notNull(),
    model: text('model').notNull(),
    // The request actually sent (messages, tools, temperature, reasoning effort) — every system
    // message's `content` is replaced with `{ contentHash }` pointing at prompt_blobs. Nullable since
    // BR-LLM-011: the prune drops the payload after LLM_CALLS_RETENTION_DAYS, keeping every other column
    // (this row's metadata) forever — it is never absent for a fresh, unpruned call.
    request: jsonb('request'),
    // Null until the call succeeds, or once the prune has dropped it — a failed-but-unpruned call still
    // has `request` (D-F-style: the cause, not the reply, is missing).
    response: jsonb('response'),
    // BR-LLM-011: every prompt_blobs hash this call's request referenced, written once at record time —
    // NEVER nulled by the prune (it is metadata: a few short hashes, not the bulky text they point at)
    // so a blob's liveness stays answerable by a join even after `request` itself is gone.
    promptHashes: text('prompt_hashes').array(),
    // cache-accounting plan Task 1 (D1/D2): the provider's own usage report — nullable ints, null
    // meaning "not reported" (never 0; 0 is itself meaningful, see usage.ts). Duplicates
    // response.usage's JSON fields as top-level columns so AC-CA-5's aggregate queries need no
    // JSON extraction.
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    cacheReadTokens: integer('cache_read_tokens'),
    // prompt-caching plan D7: tokens written to the provider cache this call (1.25x/2x list price); null = unreported.
    cacheWriteTokens: integer('cache_write_tokens'),
    reasoningTokens: integer('reasoning_tokens'),
    // D3-D6: this call's cache attribution against the same user+model's previous call —
    // `cache-attribution.ts`'s attributeCache output, computed once at record time. Null when
    // there is no userId to compare by, or D7's attribution failure (never fails the call).
    cacheExpected: text('cache_expected'),
    cacheDivergedAt: text('cache_diverged_at'),
    cacheSharedPrefixTokens: integer('cache_shared_prefix_tokens'),
    cacheGapMs: integer('cache_gap_ms'),
    // prompt-caching plan D8.3: none | planned:<reason> | unplanned:<where> | unexplained_miss (cache-attribution.ts);
    // null when attribution did not run. `cache_break_lost_tokens`: what the break cost (null for none).
    cacheBreak: text('cache_break'),
    cacheBreakLostTokens: integer('cache_break_lost_tokens'),
    latencyMs: integer('latency_ms').notNull(),
    errorClass: text('error_class'),
    errorMessage: text('error_message'),
    // claude-runtime-r1 D27: the background job a call belongs to ('note' | 'facts'); null for a coach turn.
    job: text('job'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  table => {
    return {
      // As-users-grow hardening: llm-call-recorder.ts's next-call_index lookup
      // (`max(call_index) WHERE run_id = $1`) is on the synchronous path of every
      // model call. Composite so the max is an index-only lookup, never a scan of
      // this forever-growing table. No unique constraint on (run_id, call_index) —
      // see the recorder's own comment: a violation would mean a lost audit row.
      runIdCallIndexIdx: index('idx_llm_calls_run_id_call_index').on(table.runId, table.callIndex),
      // As-users-grow hardening: prune-llm-calls.ts's blob-liveness NOT EXISTS
      // correlates over `unnest(prompt_hashes)` per prompt_blobs row — the product
      // of two forever-growing tables. A GIN index is the ordinary answer for array
      // containment; the predicate is rephrased to `@>` in blobsStatement so the
      // planner can actually pick it (see prune-llm-calls.ts's EXPLAIN-verified note).
      promptHashesGinIdx: index('idx_llm_calls_prompt_hashes_gin').using('gin', table.promptHashes),
      // cache-accounting plan Task 1 (D1): the recorder's own previous-call lookup
      // (same user + model, latest created_at) and AC-CA-5's per-user/day rollup both filter by
      // user_id and order/window by created_at.
      userCreatedIdx: index('idx_llm_calls_user_created').on(table.userId, table.createdAt),
    };
  },
);

// Enums for user_facts lifecycle (fact-lifecycle plan Task 1, AC-FL-1) — the
// owner's durability model (2026-09-20). The class bounds themselves live in
// code: @domain/user/services/fact-lifecycle (FACT_LIFECYCLE_BOUNDS).
export const factDurabilityEnum = pgEnum('fact_durability', ['permanent', 'long_term', 'short']);
export const factOnExpiryEnum = pgEnum('fact_on_expiry', ['forget', 'ask_once']);
export const factStatusEnum = pgEnum('fact_status', ['active', 'archived']);
export const factArchivedReasonEnum = pgEnum('fact_archived_reason', [
  'user_closed',
  'user_deleted',
  'expired',
  'superseded',
]);

// Durable user facts (ADR-0009 table shape and FactCategory values). Writes are
// select-then-branch in the repository (fact-lifecycle Tasks 2-3): a new active
// row, an in-place correction, a superseding row, or an archival — never a blind
// upsert. Uniqueness of (user_id, category, fact_key) holds among ACTIVE rows
// only (the partial index), so closed history keeps its key.
// Lifecycle columns (AC-FL-1): existing rows migrate with defaults that change
// nothing today — durability=permanent (no dates, never expires), status=active,
// every date/closure column null.
export const userFacts = pgTable(
  'user_facts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    category: text('category').notNull(),
    fact: text('fact').notNull(),
    factKey: text('fact_key').notNull(),
    muscleGroup: text('muscle_group'),
    confirmations: integer('confirmations').notNull().default(1),
    sourceTurnId: uuid('source_turn_id').references(() => conversationTurns.id),
    durability: factDurabilityEnum('durability').notNull().default('permanent'),
    expiresAt: timestamp('expires_at'),
    reviewAfter: timestamp('review_after'),
    phaseNote: text('phase_note'),
    phaseAt: timestamp('phase_at'),
    onExpiry: factOnExpiryEnum('on_expiry'),
    status: factStatusEnum('status').notNull().default('active'),
    archivedAt: timestamp('archived_at'),
    archivedReason: factArchivedReasonEnum('archived_reason'),
    closedByUserAt: timestamp('closed_by_user_at'),
    // The history link is optional by nature (close-out finding 3): erasing the
    // superseded row must succeed — AC-FL-8's "removed entirely, no trace" — so
    // the link nulls instead of raising an FK violation.
    supersedesId: uuid('supersedes_id').references((): AnyPgColumn => userFacts.id, {
      onDelete: 'set null',
    }),
    context: text('context'),
    // fact-verification plan Task 5 (D17): the user's own words that support the
    // fact — the verifier's userQuote, else the summariser's evidence hint. NULL
    // on existing rows and whenever none was captured (manage_fact today).
    evidence: text('evidence'),
    // claude-runtime-r1 T6c (D14): when a long-term fact's review was last raised with the user.
    reviewAskedAt: timestamp('review_asked_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  table => ({
    userIdx: index('idx_user_facts_user').on(table.userId),
    // fact-lifecycle Task 2 fix (AC-FL-3): the uniqueness of (user_id, category,
    // fact_key) holds among ACTIVE rows only — a closed row keeps its key and
    // its history, and newer evidence creates a NEW row linked via supersedes_id.
    // A Postgres UNIQUE constraint cannot be partial, hence a partial unique index.
    activeUserCategoryFactKeyUnique: uniqueIndex('uq_user_facts_active_user_category_fact_key')
      .on(table.userId, table.category, table.factKey)
      .where(sql`status = 'active'`),
  }),
);

// --- Training domain enums (see plan: training_session_management_mvp) ---

export const exerciseTypeEnum = pgEnum('exercise_type', [
  'strength',
  'cardio_distance',
  'cardio_duration',
  'functional_reps',
  'isometric',
  'interval',
]);

export const muscleGroupEnum = pgEnum('muscle_group', [
  'chest',
  'back_lats',
  'back_traps',
  'shoulders_front',
  'shoulders_side',
  'shoulders_rear',
  'quads',
  'hamstrings',
  'glutes',
  'calves',
  'biceps',
  'triceps',
  'forearms',
  'abs',
  'lower_back',
  'core',
  'cardio_system',
  'full_body',
  'lower_body_endurance',
  'core_stability',
]);

export const workoutPlanStatusEnum = pgEnum('workout_plan_status', ['draft', 'active', 'archived']);

export const sessionStatusEnum = pgEnum('session_status', [
  'planning', // Session created, LLM is generating/user is modifying plan
  'in_progress', // Training started
  'completed', // Training finished
  'skipped', // User cancelled/skipped
]);

export const sessionExerciseStatusEnum = pgEnum('session_exercise_status', [
  'pending',
  'in_progress',
  'completed',
  'skipped',
]);

// set-kind plan Task 1 (D2): warm-up vs working set. Nullable, no default — NULL means "recorded
// before this plan, unknown"; the load advisor treats it with its own heuristic, never as a
// certain working set. Every new write sets it explicitly (app-layer default, not backfilled).
export const setKindEnum = pgEnum('set_kind', ['warmup', 'working']);

// --- Training domain tables ---

export const workoutPlans = pgTable(
  'workout_plans',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    planJson: jsonb('plan_json').notNull(),
    status: workoutPlanStatusEnum('status').notNull().default('active'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  table => ({
    userStatusIdx: index('idx_workout_plans_user_status').on(table.userId, table.status),
  }),
);

export const exercises = pgTable(
  'exercises',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull().unique(),
    category: text('category').notNull(),
    equipment: text('equipment').notNull(),
    exerciseType: exerciseTypeEnum('exercise_type').notNull(),
    // plan-and-tool-fixes T7 (AC-PTF-7): the weight contract per exercise — required / optional
    // (bodyweight: omitted = a bodyweight set, a number = added load) / none (never stores a
    // weight). The T7 migration backfills existing rows; the seed derives it for fresh ones.
    weightMode: text('weight_mode').notNull().default('required'),
    description: text('description'),
    energyCost: text('energy_cost').notNull(),
    complexity: text('complexity').notNull(),
    typicalDurationMinutes: integer('typical_duration_minutes').notNull(),
    requiresSpotter: boolean('requires_spotter').default(false),
    imageUrl: text('image_url'),
    videoUrl: text('video_url'),
    // ADR-0012: semantic embedding for vector search (all-MiniLM-L6-v2, 384 dims)
    // Composite text: name + category + equipment + muscles + complexity + description
    // Nullable: populated by seed; new exercises populated on insert
    embedding: vector('embedding', { dimensions: 384 }),
    // ADR-0012: nullable userId for future personal exercises (user-specific exercises)
    // NULL = global exercise visible to all users
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  table => ({
    categoryIdx: index('idx_exercises_category').on(table.category),
    energyCostIdx: index('idx_exercises_energy_cost').on(table.energyCost),
    typeIdx: index('idx_exercises_type').on(table.exerciseType),
    weightModeCheck: check('exercises_weight_mode_check', sql`${table.weightMode} in ('required', 'optional', 'none')`),
    // HNSW index for fast approximate nearest neighbor search (cosine similarity)
    embeddingIdx: index('idx_exercises_embedding').using('hnsw', table.embedding.op('vector_cosine_ops')),
  }),
);

export const exerciseMuscleGroups = pgTable(
  'exercise_muscle_groups',
  {
    exerciseId: uuid('exercise_id')
      .references(() => exercises.id, { onDelete: 'cascade' })
      .notNull(),
    muscleGroup: muscleGroupEnum('muscle_group').notNull(),
    involvement: text('involvement').notNull(),
  },
  table => ({
    pk: primaryKey({ columns: [table.exerciseId, table.muscleGroup] }),
    muscleIdx: index('idx_exercise_muscle_groups_muscle').on(table.muscleGroup),
  }),
);

export const workoutSessions = pgTable(
  'workout_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    planId: uuid('plan_id').references(() => workoutPlans.id, {
      onDelete: 'set null',
    }),
    sessionKey: text('session_key'),
    status: sessionStatusEnum('status').notNull().default('planning'),
    startedAt: timestamp('started_at'),
    completedAt: timestamp('completed_at'),
    durationMinutes: integer('duration_minutes'),
    userContextJson: jsonb('user_context_json'),
    // Session plan (LLM recommendation) stored as structured JSON
    // Contains: exercises list, reasoning, estimated duration, warnings
    // Updated during session_planning phase, read-only during training
    sessionPlanJson: jsonb('session_plan_json'),
    // set-kind plan Task 1 (D6): free text in the user's words ("Fitness House на Ленина",
    // "дома"). Nullable — NULL means not stated. Written by Task 2 (start_training_session's
    // `place` argument, `set_session_place`); this migration only adds the column.
    place: text('place'),
    lastActivityAt: timestamp('last_activity_at').defaultNow().notNull(),
    autoCloseReason: text('auto_close_reason'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  table => ({
    userCompletedIdx: index('idx_workout_sessions_user_completed').on(table.userId, table.completedAt),
    userStatusIdx: index('idx_workout_sessions_user_status').on(table.userId, table.status),
    activityIdx: index('idx_workout_sessions_activity').on(table.userId, table.status, table.lastActivityAt),
    abandonedIdx: index('idx_workout_sessions_abandoned').on(table.status, table.lastActivityAt),
    // INV-TRAINING-002: at most one in_progress session per user, enforced by the database.
    oneInProgressPerUser: uniqueIndex('uq_workout_sessions_one_in_progress_per_user')
      .on(table.userId)
      .where(sql`${table.status} = 'in_progress'`),
  }),
);

export const sessionExercises = pgTable(
  'session_exercises',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id')
      .references(() => workoutSessions.id, { onDelete: 'cascade' })
      .notNull(),
    exerciseId: uuid('exercise_id')
      .references(() => exercises.id)
      .notNull(),
    orderIndex: integer('order_index').notNull(),
    status: sessionExerciseStatusEnum('status').notNull().default('pending'),
    targetSets: integer('target_sets'),
    targetReps: text('target_reps'),
    targetWeight: numeric('target_weight', { precision: 6, scale: 2 }),
    actualRepsRange: text('actual_reps_range'),
    userFeedback: text('user_feedback'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  table => ({
    sessionOrderIdx: index('idx_session_exercises_session').on(table.sessionId, table.orderIndex),
  }),
);

export const sessionSets = pgTable(
  'session_sets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionExerciseId: uuid('session_exercise_id')
      .references(() => sessionExercises.id, { onDelete: 'cascade' })
      .notNull(),
    setNumber: integer('set_number').notNull(),
    rpe: numeric('rpe', { precision: 3, scale: 1, mode: 'number' }),
    userFeedback: text('user_feedback'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    completedAt: timestamp('completed_at'),
    setData: jsonb('set_data').notNull(),
    // set-kind plan Task 1 (D2): warm-up vs working. Nullable, no default — see setKindEnum.
    setKind: setKindEnum('set_kind'),
  },
  table => ({
    exerciseSetIdx: index('idx_session_sets_exercise').on(table.sessionExerciseId, table.setNumber),
    // GIN index on set_data for jsonb queries - add manually in migration if needed
    validSetDataCheck: check(
      'valid_set_data',
      sql`jsonb_typeof(${table.setData}) = 'object' AND ${table.setData} ? 'type'`,
    ),
  }),
);

// load-plan plan Task 3 (D7, A3): calibration log — one row per session exercise, written on its first working
// set with the LOAD PLAN entry as rendered for the run and the decision behind it. Decision columns are nullable
// for an exercise the schemes do not cover (non-strength) and for a row written with no decision (A3). Never read
// back into a prompt. `outcome` + `completed_at` are filled when the exercise completes.
export const loadRecommendations = pgTable(
  'load_recommendations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    sessionId: uuid('session_id')
      .references(() => workoutSessions.id, { onDelete: 'cascade' })
      .notNull(),
    sessionExerciseId: uuid('session_exercise_id')
      .references(() => sessionExercises.id, { onDelete: 'cascade' })
      .notNull(),
    exerciseId: uuid('exercise_id')
      .references(() => exercises.id)
      .notNull(),
    runId: uuid('run_id'),
    schemeId: text('scheme_id'),
    schemeVersion: text('scheme_version'),
    stage: text('stage'),
    row: text('row'),
    candidate: jsonb('candidate'),
    conservative: jsonb('conservative'),
    confidence: text('confidence'),
    fatigue: jsonb('fatigue'),
    gapTier: text('gap_tier'),
    rendered: text('rendered').notNull(),
    // O1: what the model actually told the user (load, reps, reason when it departs from the suggestion).
    advised: jsonb('advised'),
    outcome: jsonb('outcome'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  table => ({
    sessionExerciseUq: uniqueIndex('uq_load_recommendations_session_exercise').on(table.sessionExerciseId),
    userCreatedIdx: index('idx_load_recommendations_user_created').on(table.userId, table.createdAt),
  }),
);
