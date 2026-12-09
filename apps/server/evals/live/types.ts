/**
 * Types of the live harness (claude-runtime-r1 T10a, AC-CR1-10a): the scenario format, the DB snapshot the
 * assertions read, the two ports the runner drives (the coach HTTP API and the live database) and the results.
 *
 * A scenario is a scripted conversation of one fresh user: a seeded world, then steps — user messages, clock
 * advances, commands — each with assertions on the DB end state and the reply. The real server and the real model
 * answer; nothing is scripted on the coach side.
 */
import type { EpisodeNoteLists } from '@domain/conversation/episode';
import type { CoachMode } from '@domain/conversation/mode';
import type { FactCategory } from '@domain/user/ports';

export type ProfileLanguage = 'en' | 'ru';

// --- the world a scenario starts from ---------------------------------------------------------------------------

/** A duration with a unit: `30m`, `2.5h`, `3d`. */
export type Duration = string;

/** One seeded set (history). The exercise's catalog type decides how a lone duration is stored. */
export type WorldSet =
  | { reps: number; weight?: number; rpe?: number; warmup?: true }
  | { durationSeconds: number; rpe?: number }
  | { distanceKm: number; durationSeconds?: number; inclinePct?: number };

export interface WorldWorkout {
  /** Label the assertions use to find this workout again. */
  ref?: string;
  /** When it started, back from the scenario start. */
  ago: Duration;
  key: string;
  /** Default `completed`; `in_progress` is a workout left open. */
  status?: 'completed' | 'in_progress' | 'skipped';
  place?: string;
  /** Catalog names only: a name the catalog lacks fails the seed. */
  exercises: Array<{ exercise: string; sets: WorldSet[] }>;
}

export interface WorldFact {
  /** Label the assertions use to find this fact row again. */
  ref?: string;
  category: FactCategory;
  fact: string;
  muscleGroup?: string;
  /** Default `permanent` (stated explicitly). */
  durability?: 'permanent' | 'long_term' | 'short';
  /** When it was stated, back from the scenario start; the code computes its dates from that moment. */
  ago?: Duration;
  ttlDays?: number;
  reviewInDays?: number;
  /**
   * long_term only: the review was raised this long before the scenario start (stamped through the real
   * `markReviewAsked`). It must come after the review date the code computed, or the seed throws.
   */
  reviewAskedAgo?: Duration;
  phaseNote?: string;
  onExpiry?: 'forget' | 'ask_once';
}

/** A closed agent session with its episode note (FI-MEM-02). */
export interface WorldNote {
  ago: Duration;
  mode: CoachMode;
  note: EpisodeNoteLists;
}

export interface WorldPlan {
  name: string;
  sessions: Array<{
    key: string;
    title?: string;
    exercises: Array<{ exercise: string; sets: number; reps?: string; weight?: number }>;
  }>;
}

export interface WorldProfile {
  firstName: string;
  age: number;
  gender: 'male' | 'female';
  height: number;
  weight: number;
  fitnessLevel: 'beginner' | 'intermediate' | 'advanced';
  fitnessGoal: string;
  timezone: string;
}

export interface WorldSpec {
  /** What the bot sends to `/api/bot/user` on first contact. */
  telegram: { firstName: string; languageCode: string; username?: string };
  /** A completed registration; absent = the user is new (onboarding). */
  profile?: WorldProfile;
  plan?: WorldPlan;
  workouts?: WorldWorkout[];
  facts?: WorldFact[];
  notes?: WorldNote[];
  /** A stored client message this long ago (drives the time-gap note). */
  lastMessageAgo?: Duration;
}

/** Ids of the seeded rows the assertions refer to by label. */
export interface SeededRefs {
  facts: Record<string, { id: string; fact: string }>;
  workouts: Record<string, { id: string; startedAt: Date | null; completedAt: Date | null; lastActivityAt: Date }>;
}

// --- the DB end state ----------------------------------------------------------------------------------------------

export interface ProfileView {
  firstName: string | null;
  age: number | null;
  gender: string | null;
  height: number | null;
  weight: number | null;
  fitnessLevel: string | null;
  fitnessGoal: string | null;
  languageCode: string | null;
  timezone: string | null;
  profileStatus: string | null;
}

export interface FactView {
  id: string;
  category: string;
  fact: string;
  status: 'active' | 'archived';
  archivedReason: 'user_closed' | 'user_deleted' | 'expired' | 'superseded' | null;
  closedByUserAt: Date | null;
  durability: 'permanent' | 'long_term' | 'short';
  onExpiry: 'forget' | 'ask_once' | null;
  expiresAt: Date | null;
  reviewAfter: Date | null;
  reviewAskedAt: Date | null;
  confirmations: number;
  supersedesId: string | null;
}

export interface PlanView {
  id: string;
  status: string;
  exerciseNames: string[];
}

/** One stored set, flattened from `set_data`. Distances are in km. */
export interface SetView {
  exercise: string;
  setNumber: number;
  type: string;
  reps: number | null;
  weight: number | null;
  durationSeconds: number | null;
  distanceKm: number | null;
  inclinePct: number | null;
  perHand: boolean | null;
  rpe: number | null;
  kind: 'warmup' | 'working' | null;
  feedback: string | null;
  createdAt: Date;
}

export interface WorkoutView {
  id: string;
  status: string;
  sessionKey: string | null;
  place: string | null;
  autoCloseReason: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  lastActivityAt: Date;
  createdAt: Date;
  /** Sets in exercise order, then set number. */
  sets: SetView[];
}

export interface AgentSessionView {
  id: string;
  mode: CoachMode;
  workoutSessionId: string | null;
  startedAt: Date;
  closedAt: Date | null;
  closeReason: string | null;
  hasNote: boolean;
  jobsFinishedAt: Date | null;
  jobsError: string | null;
}

export interface WorldSnapshot {
  profile: ProfileView;
  facts: FactView[];
  /** Newest first. */
  plans: PlanView[];
  /** Newest first. */
  workouts: WorkoutView[];
  /** Newest first. */
  agentSessions: AgentSessionView[];
}

// --- one coach turn as stored ------------------------------------------------------------------------------------

export interface RateLimitView {
  status: string;
  rateLimitType?: string;
  utilization?: number;
  resetsAt?: number;
}

export interface ToolCallView {
  name: string;
  args: unknown;
  result: string | null;
  isError: boolean;
}

/** A `conversation_runs` row with its tool calls (args and replies from `conversation_turns`) and the context sent. */
export interface RunDetail {
  runId: string;
  mode: CoachMode;
  outcome: string;
  errorClass: string | null;
  agentSessionId: string | null;
  model: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  tokensCached: number | null;
  tokensCacheWrite: number | null;
  costUsd: number | null;
  numTurns: number | null;
  latencyMs: number;
  rateLimit: RateLimitView | null;
  toolCalls: ToolCallView[];
  /** The `<context>` block the first model call of the run received; null when none was audited. */
  context: string | null;
}

/** One model call of a session close job (episode note, facts; BR-CONV-022). */
export interface JobCallView {
  job: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  latencyMs: number;
  errorClass: string | null;
}

// --- assertions ----------------------------------------------------------------------------------------------------

/** Which fact rows an expectation is about: a regex over the text (archived included), or a seeded row by label. */
export type FactSelector = { match: RegExp } | { ref: string };

export type FactExpect = FactSelector & {
  status?: 'active' | 'archived';
  /** Exactly this many rows match (default 1). */
  count?: number;
  /** At most this many rows match — instead of `count`, never with it. Every matching row is still checked. */
  atMost?: number;
  archivedReason?: FactView['archivedReason'];
  closedByUser?: boolean;
  durability?: FactView['durability'];
  onExpiry?: FactView['onExpiry'];
  confirmations?: number;
  confirmationsAtLeast?: number;
  supersedes?: boolean;
  /** Only with `ref`: the text differs from the seeded text. */
  textChanged?: boolean;
  /** `review_after` lies this many days from now (inclusive range). */
  reviewAfterInDays?: [number, number];
  reviewAsked?: boolean;
};

export interface SetExpect {
  exercise: string | RegExp;
  type?: string;
  reps?: number;
  weight?: number;
  durationSeconds?: number;
  distanceKm?: number;
  inclinePct?: number;
  perHand?: boolean;
  rpe?: number;
  kind?: 'warmup' | 'working';
  feedback?: RegExp;
}

export interface WorkoutExpect {
  /** Default: the newest workout. */
  which?: 'latest' | { ref: string };
  status?: string;
  place?: RegExp | null;
  autoCloseReason?: string | null;
  /** The exact ordered list of sets. */
  sets?: SetExpect[];
  /** Each listed set is present (any order). */
  setsInclude?: SetExpect[];
  setCount?: number;
  /** Completed at its last activity (stale close). */
  completedAtLastActivity?: boolean;
}

export interface AgentSessionExpect {
  /** The mode of the open session, or null for none. */
  openMode?: CoachMode | null;
  /** The newest closed session. */
  lastClosed?: { reason: string; note?: boolean; jobsFailed?: boolean };
  closedCountAtLeast?: number;
}

export interface CheckContext {
  seeded: SeededRefs;
  /** Total time advanced so far (ms): seeded timestamps moved back by this much. */
  advancedMs: number;
  /** The step's run (null for a non-chat step). */
  run: RunDetail | null;
  /** Every run of the scenario so far, oldest first, the step's own included. */
  history: RunDetail[];
  /** The step's reply; for a step condition, the previous reply. */
  reply: string | null;
  /** The real clock when the check runs. */
  now: Date;
}

export interface CustomCheck {
  name: string;
  /** null = passed; a string = the failure detail. */
  check: (snapshot: WorldSnapshot, ctx: CheckContext) => string | null;
  /**
   * Recorded as an advisory check (D34/D35): shown and counted in the report, never failing the scenario. For a check
   * that measures a model's sampling rate rather than a function (see `advisory`).
   */
  advisory?: true;
}

export interface DbExpect {
  profile?: Partial<ProfileView>;
  facts?: FactExpect[];
  /** No row of any status matches. */
  factsAbsent?: RegExp[];
  plans?: { active?: number; archived?: number; activeIncludes?: string[]; activeExcludes?: string[] };
  workoutCount?: number;
  workout?: WorkoutExpect;
  agentSessions?: AgentSessionExpect;
  custom?: CustomCheck[];
}

/** What a reply must propose for a load question (LC-16…22): computed by the weight oracle, never hand-typed. */
export interface LoadExpectation {
  exercise: string;
  direction: 'up' | 'hold' | 'down' | 'ask';
  acceptableKg: number[];
  holdWithReason?: number;
  reason: string;
}

export interface TurnExpect {
  /** HTTP status (default 200). */
  status?: number;
  /** The run's mode. */
  mode?: CoachMode;
  tools?: { must?: string[]; mustNot?: string[]; none?: boolean };
  reply?: {
    mustMatch?: RegExp[];
    mustNotMatch?: RegExp[];
    /**
     * Entries of `JARGON_PATTERNS` this step's reply may contain (e.g. "system" in a privacy refusal that names the
     * account or system details it will not share). Each must be one of the listed patterns — same source and flags —
     * or the check throws; every other pattern still applies.
     */
    jargonAllowed?: RegExp[];
  };
  /**
   * Coaching quality (D34): recorded as advisory checks — shown in the report and handed to the judge, never failing
   * the scenario. `load` is the weight oracle's expectation for a load question (LC-16…22).
   */
  advice?: { mustMatch?: RegExp[]; load?: LoadExpectation };
  db?: DbExpect;
}

/**
 * A follow-up step played only when the previous turn left something open (D34): e.g. the coach asked for a missing
 * weight or for a confirmation, so the user answers. `when` sees the state after the previous step.
 */
export interface StepCondition {
  label: string;
  when: (snapshot: WorldSnapshot, ctx: CheckContext) => boolean;
}

export type LiveStep =
  | { kind: 'say'; text: string; expect?: TurnExpect; onlyIf?: StepCondition }
  /** Moves the user's clock forward: every timestamp of the user's rows goes back by this much. */
  | { kind: 'advance'; by: Duration }
  | { kind: 'compact'; outcome: 'compacted' | 'nothing_to_compact'; db?: DbExpect }
  | { kind: 'clearContext'; db?: DbExpect }
  /** Two messages posted at once: the statuses, sorted, must equal `statuses`. */
  | { kind: 'parallel'; texts: [string, string]; statuses: number[] }
  /** Deletes the SDK session file of the user's open agent session. */
  | { kind: 'loseSessionFile' }
  | { kind: 'check'; label: string; db: DbExpect };

export interface LiveScenario {
  id: string;
  title: string;
  /** The T10b group (1–10) or the live case (LC-xx) this scenario is. */
  source: string;
  /** Inventory rows (FI-*) this scenario exercises. */
  inventory: string[];
  /** Part of the short `npm run smoke` run. */
  smoke?: boolean;
  world: WorldSpec;
  steps: LiveStep[];
}

// --- the ports the runner drives -----------------------------------------------------------------------------------

export interface HttpOutcome {
  status: number;
  latencyMs: number;
  /** `data.content` of a 200 chat. */
  content?: string;
  /** `error.code` of a failed call. */
  errorCode?: string;
  /** `data.outcome` of a 200 compact. */
  outcome?: string;
}

export interface CoachApi {
  registerUser(input: {
    telegramId: number;
    firstName: string;
    languageCode: string;
    username?: string;
  }): Promise<HttpOutcome>;
  chat(telegramId: number, message: string): Promise<HttpOutcome>;
  compact(telegramId: number): Promise<HttpOutcome>;
  clearContext(telegramId: number): Promise<HttpOutcome>;
}

export interface LiveDb {
  userIdByTelegram(telegramId: number): Promise<string>;
  seedWorld(userId: string, world: WorldSpec, now: Date): Promise<SeededRefs>;
  snapshot(userId: string): Promise<WorldSnapshot>;
  runIds(userId: string): Promise<string[]>;
  runDetail(runId: string): Promise<RunDetail>;
  jobCalls(userId: string): Promise<JobCallView[]>;
  advance(userId: string, ms: number): Promise<void>;
  openAgentSessionId(userId: string): Promise<string | null>;
}

export interface SessionFiles {
  /** Deletes the SDK's stored file of the session; throws when there is none. */
  delete(sessionId: string): Promise<void>;
}

// --- results -------------------------------------------------------------------------------------------------------

export interface CheckResult {
  name: string;
  passed: boolean;
  detail?: string;
  /** A coaching-quality check (D34, D35): reported, never fails the scenario. */
  advisory?: true;
  /** The banned-jargon check: every `JARGON_PATTERNS` entry the reply hit, as `String(pattern)`. */
  jargonHits?: string[];
}

export interface StepRecord {
  index: number;
  kind: LiveStep['kind'];
  text?: string;
  status?: number;
  reply?: string;
  httpLatencyMs?: number;
  /** The run of a `say` step (and both runs of a `parallel` step). */
  runs: RunDetail[];
  /** The profile language the reply was checked against. */
  language?: string | null;
  loadExpectation?: LoadExpectation;
  /** A conditional step whose condition was false: not played. */
  skipped?: string;
  checks: CheckResult[];
}

export interface ScenarioResult {
  id: string;
  title: string;
  source: string;
  inventory: string[];
  steps: StepRecord[];
  jobCalls: JobCallView[];
  /** An exception that aborted the scenario. */
  error?: string;
  passed: boolean;
}
