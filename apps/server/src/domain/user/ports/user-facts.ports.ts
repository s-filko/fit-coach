// User facts port — durable, cross-episode facts about a user.
//
// Facts are written by the session-close facts job (each operation quoting the
// user's words, BR-CONV-023) AND in conversation, through the `manage_fact` tool
// (fact-lifecycle plan Task 2, AC-FL-2). Every writer goes through the same
// lifecycle bounds (fact-lifecycle.ts).
//
// Table shape and FactCategory values are reused from ADR-0009; ADR-0009's per-turn
// passive-extraction *mechanism* is superseded (escalated to the owner in Task 13, not
// edited here).
//
// fact-lifecycle plan Task 1 (AC-FL-1): every fact carries a durability class with
// its dates and status (see `@domain/user/services/fact-lifecycle` for the bounds).
// Reads take the run's `now` as data — expired short facts and archived facts are
// never returned for the prompt or the constraint check; the caller passes the run
// clock (ctx.now), never the DB clock or a fresh `new Date()`.

/** ADR-0009's fact categories (ten since the load-plan amendment). */
export type FactCategory =
  | 'physical_constraint' // hard constraint — never override
  | 'exercise_preference' // soft preference — apply when choice exists
  | 'exercise_dislike' // motivational cue — acknowledge, do not avoid
  | 'physiological_pattern'
  | 'coaching_preference'
  | 'schedule_constraint'
  | 'equipment'
  | 'nutrition_preference'
  // load-plan plan D9 (ADR-0009 amendment): a pause in training — dates, reason class, the user's words.
  // Short (the 14-day cap); written only by the session-close facts job (BR-CONV-023), never by `manage_fact`.
  | 'break'
  // load-plan plan D8 (ADR-0009 amendment): the user's chosen progression scheme — a registry id validated in
  // code; the newest active fact is the choice. Written only by the session-close facts job, never by `manage_fact`.
  | 'progression_scheme';

/** `as const` tuple (not `readonly FactCategory[]`) so `z.enum(FACT_CATEGORIES)` infers the literal union. */
export const FACT_CATEGORIES = [
  'physical_constraint',
  'exercise_preference',
  'exercise_dislike',
  'physiological_pattern',
  'coaching_preference',
  'schedule_constraint',
  'equipment',
  'nutrition_preference',
  'break',
  'progression_scheme',
] as const satisfies readonly FactCategory[];

/** Written only by the session-close facts job (BR-CONV-023), never by `manage_fact`. */
const COMPACTION_ONLY_CATEGORIES = ['break', 'progression_scheme'] as const satisfies readonly FactCategory[];

export type ConversationFactCategory = Exclude<FactCategory, (typeof COMPACTION_ONLY_CATEGORIES)[number]>;

/**
 * The categories the model may write in conversation (`manage_fact`): every category but the compaction-only ones.
 * A non-empty tuple so `z.enum(...)` accepts it.
 */
export const CONVERSATION_FACT_CATEGORIES = FACT_CATEGORIES.filter(
  (c): c is ConversationFactCategory => !(COMPACTION_ONLY_CATEGORIES as readonly FactCategory[]).includes(c),
) as [ConversationFactCategory, ...ConversationFactCategory[]];

// Lifecycle types re-exported from their owner module (single source: the bounds).
export type {
  FactArchivedReason,
  FactDurability,
  FactOnExpiry,
  FactStatus,
} from '@domain/user/services/fact-lifecycle';
export { FACT_DURABILITIES, FACT_ON_EXPIRY } from '@domain/user/services/fact-lifecycle';
import type {
  FactArchivedReason,
  FactDurability,
  FactOnExpiry,
  FactStatus,
} from '@domain/user/services/fact-lifecycle';

export interface UserFact {
  id: string;
  userId: string;
  category: FactCategory;
  fact: string;
  factKey: string;
  muscleGroup: string | null;
  confirmations: number;
  sourceTurnId: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** AC-FL-1: the lifecycle columns — see `services/fact-lifecycle` for the class bounds. */
  durability: FactDurability;
  /** short only: hidden from the prompt once it passes (checked against the passed `now`). */
  expiresAt: Date | null;
  /** long_term only: when the coach should re-ask about this fact. */
  reviewAfter: Date | null;
  /**
   * long_term only: the review interval in days (14–182) the review date was last set from — at creation, an explicit
   * `reviewInDays` or a change to long-term; every confirmation reapplies it from its moment (D40, BR-CONV-026).
   */
  reviewIntervalDays: number | null;
  /** long_term: the phase note ("in a cast three weeks ago"). */
  phaseNote: string | null;
  /** When the current phase note was recorded. */
  phaseAt: Date | null;
  /** short only: forget silently, or ask once on expiry. */
  onExpiry: FactOnExpiry | null;
  status: FactStatus;
  archivedAt: Date | null;
  archivedReason: FactArchivedReason | null;
  /** Set when the user closed the fact ("it's fine now") — never re-asked after this (AC-FL-3). */
  closedByUserAt: Date | null;
  /** The fact this one superseded (AC-FL-3's "genuinely new statement" link). */
  supersedesId: string | null;
  /** A short "how we learned this". */
  context: string | null;
  /**
   * The user's own words that support the fact: the verbatim quote a facts-job
   * operation carries (BR-CONV-023). NULL when none was captured — older rows,
   * retract/confirm, manage_fact today.
   */
  evidence: string | null;
  /** When the review of a long-term fact was last raised with the user (D14); null = never. */
  reviewAskedAt: Date | null;
}

/**
 * Input to a facts-job `update` operation (AC-FL-4): the new statement that
 * supersedes a known active fact — the old row is archived (reason
 * `superseded`) and a NEW row is created linked via supersedes_id.
 */
export interface SupersedeFactInput {
  /** The active fact being superseded, verbatim from the facts job's known-facts list. */
  factId: string;
  category: FactCategory;
  fact: string;
  muscleGroup?: string | null;
  durability: FactDurability;
  /** The user stated irreversibility explicitly — opens the permanent gate. */
  explicitPermanent?: boolean;
  ttlDays?: number;
  reviewInDays?: number;
  phaseNote?: string | null;
  onExpiry?: FactOnExpiry;
  context?: string | null;
  /** The user's supporting quote, stored with the new row (fact-verification Task 5, D19). */
  evidence?: string | null;
}

/**
 * Input to a conversational fact write (AC-FL-2): the model's judgement about
 * one fact's lifetime. The code-side bounds (clamping, the `permanent` gate)
 * are applied by `resolveLifecycle` — never restated here or in a tool.
 */
export interface RememberFactInput {
  category: FactCategory;
  fact: string;
  /**
   * When correcting a KNOWN fact: its id (from list_facts) — the row is updated
   * even though the corrected text normalises to a new key.
   */
  factId?: string;
  muscleGroup?: string | null;
  durability: FactDurability;
  /** short: days from `now` until expiry (clamped 1–14). */
  ttlDays?: number;
  /** long_term: days from `now` until the review date (clamped 14–182). */
  reviewInDays?: number;
  /** long_term: the phase note ("in a cast three weeks ago"). */
  phaseNote?: string | null;
  /** short: forget silently, or ask once on expiry. */
  onExpiry?: FactOnExpiry;
  /** A short "how we learned this". */
  context?: string | null;
  /** The user stated irreversibility explicitly — opens the permanent gate. */
  explicitPermanent?: boolean;
  /**
   * A genuinely new statement replacing a CLOSED fact of this user — linked via supersedes_id. Any other target
   * is refused before any write with `SupersedeTargetRefusal`: `active` when it names an active fact (a
   * correction of an active fact is `factId`), `not_found` when it names no fact of this user.
   */
  supersedesFactId?: string;
  /** The user's supporting quote, stored with the row (fact-verification Task 5, D17/D19). */
  evidence?: string | null;
  /**
   * When this evidence was actually stated — the AC-FL-3 clock. Defaults to `now`
   * (a live conversation is its own evidence); the compaction path (Task 3) passes
   * the summarised turn's time so an OLD restatement cannot re-open a closed fact.
   * Only the closure comparison reads it — every date written uses `now`.
   */
  evidenceAt?: Date;
}

/** What a conversational write did — the tool reports each differently (AC-FL-2/AC-FL-3). */
export type RememberFactOutcome =
  | { outcome: 'created'; fact: UserFact }
  /**
   * An active fact with the same key, corrected in place: text rewritten, confirmations bumped. It counts as a
   * confirmation: a long-term result gets its review schedule from `reviewScheduleOnConfirm` (D40) — the stored
   * interval from now unless `reviewInDays` was stated.
   */
  | { outcome: 'updated'; fact: UserFact }
  /**
   * Evidence older than the user's closure — nothing written (AC-FL-3). The closed
   * row is returned so the caller can see why; a NEWER statement never lands here —
   * it creates a new row linked via supersedes_id (`created`).
   */
  | { outcome: 'skipped_stale_evidence'; fact: UserFact };

/** The listing shape AC-FL-8 reviews from: active grouped by the caller, archived only when asked. */
export interface FactsListing {
  active: UserFact[];
  /** Empty unless the caller asked for the archived set. */
  archived: UserFact[];
}

// --- DI Token ---

export const USER_FACTS_SERVICE_TOKEN = Symbol('UserFactsService');

// --- Service interface ---

export interface IUserFactsService {
  /**
   * Facts for prompt rendering (block 2), ordered by category then recency, capped.
   * AC-FL-1: archived and expired facts are excluded — `now` is the run clock
   * (ctx.now), passed by the caller, never read from the DB or a fresh clock.
   */
  getForPrompt(userId: string, now: Date, cap?: number): Promise<UserFact[]>;

  /**
   * The `physical_constraint` subset with a non-null `muscleGroup` — hard-validation
   * input (D-G). AC-FL-1: archived and expired facts are excluded (`now` = run clock).
   */
  getConstraints(userId: string, now: Date): Promise<UserFact[]>;

  // --- Conversational memory operations (fact-lifecycle Task 2, AC-FL-2/AC-FL-3/AC-FL-8) ---
  // All of these take the run clock (`now`) as data — never the DB clock.

  /**
   * Writes one fact from conversation: creates, corrects an active fact in place, or
   * re-opens a closed key from evidence NEWER than the closure — as a NEW row linked
   * via supersedes_id; the closed row is never un-archived (AC-FL-3, and wave B's
   * recurrence promotion counts exactly that archive). Older evidence (input.evidenceAt,
   * defaulting to `now`) is skipped. Bounds and the `permanent` gate are applied here
   * via `resolveLifecycle`; throws `PermanentFactRefusal` when the gate does not open, and
   * `SupersedeTargetRefusal` (nothing written) when `supersedesFactId` does not name a closed fact of this user.
   */
  rememberFact(
    userId: string,
    input: RememberFactInput,
    now: Date,
    /** Provenance: the summary turn the extraction came from (fact-lifecycle Task 1). */
    sourceTurnId?: string,
  ): Promise<RememberFactOutcome>;

  /**
   * A facts-job `confirm` (AC-FL-4): bumps `confirmations` and `updatedAt` on the
   * ACTIVE row — the stored text is never rewritten (D-C) — and, for a long-term fact,
   * sets the review date from `reviewScheduleOnConfirm` (D40: now + the stored interval).
   * False when the id matches no active fact of this user (already closed, deleted or
   * invented — skip silently). Throws, writing nothing, on a long-term row without a
   * stored interval.
   */
  confirmFact(userId: string, factId: string, now: Date): Promise<boolean>;

  /**
   * A facts-job `update` (AC-FL-4): archives the target row (reason `superseded`,
   * `archived_at` = `now`) and creates a NEW active row linked via supersedes_id —
   * the lifecycle bounds apply as in {@link rememberFact}; the rewrite counts as a
   * confirmation of the old fact, so a long-term result takes its review schedule from
   * `reviewScheduleOnConfirm` (D40). Null when the target is
   * missing; `skipped_stale_evidence` when the target is user-closed and the
   * evidence is not newer than that closure (a closed fact is never re-added, AC-FL-3).
   */
  supersedeFact(
    userId: string,
    input: SupersedeFactInput,
    evidenceAt: Date,
    now: Date,
    sourceTurnId?: string,
  ): Promise<RememberFactOutcome | null>;

  /**
   * Archives one fact — the user's "that's not true / it's fine now" (AC-FL-2, or the
   * facts job's `retract` op, AC-FL-4): the row, its history and its confirmation
   * counter stay; `closed_by_user_at` is set; it never renders and is never re-asked
   * (AC-FL-3). `evidenceAt` (default `now`) is WHEN the retraction was stated — the
   * facts-job path passes the quoted user line's time so the stale-evidence guard holds;
   * a short `reason` (the operation's rationale) lands in `context`. Idempotent: an
   * already-archived fact returns unchanged. Null when the id matches no fact.
   */
  retractFact(
    userId: string,
    input: { factId: string; evidenceAt?: Date; reason?: string },
    now: Date,
  ): Promise<UserFact | null>;

  /**
   * The user's "I don't want you storing that" (owner decision 2026-09-21,
   * reversing AC-FL-8's erase): NOTHING is ever removed, but for the user the
   * fact is gone. The row is archived with `archived_reason: 'user_deleted'` (its
   * own reason, so history still tells "no longer true" from "do not store") and
   * `closed_by_user_at`; it never renders, never blocks, is never asked about and
   * — unlike a `user_closed` row — is not shown even in the archived listing.
   * History stays for any future recurrence count; a genuinely NEWER statement
   * still creates a new fact the normal way. An already-archived fact (retracted,
   * expired, superseded) is upgraded to `user_deleted` — the user now wants it
   * gone from the listing too. Idempotent; null when the id matches no fact.
   */
  forgetFact(userId: string, input: { factId: string; evidenceAt?: Date }, now: Date): Promise<UserFact | null>;

  /**
   * Expiry, performed: every ACTIVE fact expired at `now` by `expiryAction` (fact-lifecycle.ts, with
   * `ASK_ONCE_WINDOW_MS`) — a short fact whose TTL is up (both `on_expiry` kinds), and a long-term fact whose review
   * was raised and not confirmed within the window after the ask (D39, 2026-12-06). `getForPrompt` / `getConstraints`
   * keep excluding expired short rows. What each one gets is `expiryAction`: a question then the archive, or the
   * silent archive.
   */
  getExpiredActive(userId: string, now: Date): Promise<UserFact[]>;

  /**
   * Archives one EXPIRED fact (`archived_reason: 'expired'`, `archived_at` =
   * `now`; `closed_by_user_at` stays null — the user did not say it). Guarded
   * in the write itself: only a fact expired at `now` by the same rule as
   * `getExpiredActive` is touched, so a fact re-stated (TTL renewed, review
   * confirmed) or already archived is left alone. Idempotent; false when
   * nothing was archived.
   */
  archiveExpired(userId: string, factId: string, now: Date): Promise<boolean>;

  /**
   * The facts were raised with the user (D14): an active `ask_once` fact is archived (`expired`), a long-term fact gets
   * `review_asked_at = now`. Only this user's active facts are touched; other ids are ignored.
   */
  markReviewAsked(userId: string, factIds: string[], now: Date): Promise<void>;

  /**
   * The review listing (AC-FL-8): every active fact (expired excluded) plus the
   * archived set with its closure reasons, only when `includeArchived` — and even
   * then NEVER a `user_deleted` row: what the user asked to be forgotten must not
   * surface in "what do you remember about me".
   */
  listFacts(userId: string, includeArchived: boolean, now: Date): Promise<FactsListing>;
}
