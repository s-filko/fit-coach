/**
 * Wiring and seeding for the coach turn suites (claude-runtime-r1 T8a): the real `CoachTurnService` over the real
 * test database, the real `AgentSdkRuntime`, `AgentSessionService`, `AgentSessionCloseJobs`, repositories, services and
 * MCP tools. Two things are faked, both at a boundary: the SDK `query` (the scripted model and CLI,
 * `tests/helpers/scripted-query.ts`) and the close jobs' model (`fakeJobRunner`, the job runner boundary T12 uses).
 * Semantic exercise search runs on a word match over real catalog rows (`catalogWithWordSearch`, as in T5/T11).
 *
 * The clock is jest's fake `Date` (timers stay real): the domain services read `Date.now()`, so every component gets
 * `now: () => new Date()` and a test moves time with `advance`. INV-CONV-010: every timestamp the turn writes that
 * stale or rollover logic reads (workout `started_at` / `created_at` / `last_activity_at` from `start_workout`, turns,
 * runs, agent sessions) comes from the injected run clock, never from a database default; nothing here re-stamps rows.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { and, asc, eq, isNull } from 'drizzle-orm';

import type { EpisodeNoteLists } from '@domain/conversation/episode';
import { UserService } from '@domain/user/services/user.service';

import { AgentSdkRuntime } from '@infra/agent/agent-sdk.runtime';
import { AgentSessionService } from '@infra/agent/agent-session.service';
import { CoachTurnService } from '@infra/agent/coach-turn.service';
import { AgentSessionCloseJobs } from '@infra/agent/jobs/session-close-jobs';
import { EPISODE_NOTE_PROMPT } from '@infra/ai/prompts/agent/episode-note';
import { FACTS_EXTRACTION_PROMPT } from '@infra/ai/prompts/agent/facts-extraction';
import { DrizzleConversationRunService } from '@infra/conversation/drizzle-conversation-run.service';
import { DrizzleTranscriptService } from '@infra/conversation/drizzle-transcript.service';
import { db } from '@infra/db/drizzle';
import { AgentSessionRepository } from '@infra/db/repositories/agent-session.repository';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import { WorkoutPlanRepository } from '@infra/db/repositories/workout-plan.repository';
import {
  agentSessions,
  conversationRuns,
  conversationTurns,
  llmCalls,
  userFacts as userFactsTable,
  workoutSessions,
} from '@infra/db/schema';

import { REAL_TIMER_APIS } from '../../../helpers/real-timers';
import { type RecordingLogger, recordingLogger } from '../../../helpers/recording-logger';
import {
  createScriptedQuery,
  type QueryRecord,
  type ScriptedCall,
  type ScriptedQuery,
} from '../../../helpers/scripted-query';
import { buildPlanJson, insertActivePlan, type PlanSessionSeed } from '../../../helpers/seed-training';
import { buildRealTrainingService, wallClock } from '../../../helpers/training-service';
import { createTestUserData } from '../../../shared/test-factories';

import { type RecordedJob, fakeJobRunner } from './agent-job-world';
import { catalogWithWordSearch } from './tool-call';

/** Fixed test-catalog ids (src/app/test/setup.ts). */
export const BENCH_ID = 'c7b0899c-a0f9-47ca-a69d-4bcd531b0c95';
export const SQUAT_ID = '3818f94a-0543-4241-83b4-6840d06a4e6a';
export const PULL_UPS_ID = '8c88ebce-f5df-4d33-afdb-0b096a0dd7a8';

export const MIN = 60_000;
export const HOUR = 60 * MIN;

/** The settings the service is built with; the tests check they reach the query. */
export const TURN_SETTINGS = { model: 'sonnet', effort: 'low', maxTurns: 8 } as const;

/** The note every scripted note job returns. */
export const SCRIPTED_NOTE: EpisodeNoteLists = {
  topics: ['scripted note'],
  decisions: [],
  trainingFeedback: [],
  openItems: [],
};

/**
 * The close jobs' scripted answer, by the job's system prompt: the note job returns `SCRIPTED_NOTE`, the facts job no
 * operations. A job with another prompt throws. Shared by this harness and the scripted SDK (`answerJobs`).
 */
export function scriptedCloseJobAnswer(job: { systemPrompt: string }): unknown {
  if (job.systemPrompt === EPISODE_NOTE_PROMPT) {
    return SCRIPTED_NOTE;
  }
  if (job.systemPrompt === FACTS_EXTRACTION_PROMPT) {
    return { operations: [] };
  }
  throw new Error(`scripted close job: unknown job prompt "${job.systemPrompt.slice(0, 60)}"`);
}

export interface CoachTurnHarness {
  service: CoachTurnService;
  fake: ScriptedQuery;
  /** Every close job the fake job runner received. */
  jobs: RecordedJob[];
  logs: RecordingLogger;
  training: ReturnType<typeof buildRealTrainingService>;
  userFacts: UserFactsRepository;
  userService: UserService;
  agentSessionRepo: AgentSessionRepository;
  dispose(): void;
}

/**
 * Builds the service. `jobAnswer` scripts the close jobs' model (default: the note job returns `SCRIPTED_NOTE`, the
 * facts job no operations).
 */
export function buildCoachTurnHarness(opts: { jobAnswer?: (job: RecordedJob) => unknown } = {}): CoachTurnHarness {
  const fake = createScriptedQuery();
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coach-turn-test-'));
  const now = () => new Date();
  const logs = recordingLogger();
  const { logger } = logs;

  const runtime = new AgentSdkRuntime({
    query: fake.query,
    getSessionInfo: fake.getSessionInfo,
    env: { oauthToken: 'test-oauth-token', configDir },
    processEnv: {},
    now,
    logger,
  });
  const agentSessionRepo = new AgentSessionRepository();
  const userFacts = new UserFactsRepository();
  const { runner, jobs } = fakeJobRunner(job =>
    (opts.jobAnswer ?? scriptedCloseJobAnswer)(job as unknown as RecordedJob),
  );
  const closeJobs = new AgentSessionCloseJobs({
    jobs: runner,
    sessions: agentSessionRepo,
    userFacts,
    model: 'haiku',
    now,
    logger,
  });
  const sessions = new AgentSessionService({ repo: agentSessionRepo, runtime, closeJobs, logger });
  const training = buildRealTrainingService({ now: wallClock });
  const { exerciseRepository, embeddingService } = catalogWithWordSearch(training.exerciseRepo);
  const userService = new UserService(training.userRepo);

  const service = new CoachTurnService({
    runtime,
    sessions,
    agentSessions: agentSessionRepo,
    transcript: new DrizzleTranscriptService(),
    runs: new DrizzleConversationRunService(),
    userService,
    trainingService: training.service,
    exerciseRepository,
    workoutSessionRepo: training.sessionRepo,
    workoutPlanRepository: new WorkoutPlanRepository(),
    embeddingService,
    userFactsService: userFacts,
    settings: TURN_SETTINGS,
    now,
    logger,
  });

  return {
    service,
    fake,
    jobs,
    logs,
    training,
    userFacts,
    userService,
    agentSessionRepo,
    dispose: () => fs.rmSync(configDir, { recursive: true, force: true }),
  };
}

// --- clock ---

export function useClock(t0: Date): void {
  jest.useFakeTimers({ advanceTimers: true, doNotFake: REAL_TIMER_APIS });
  jest.setSystemTime(t0);
}

export function advance(ms: number): void {
  jest.setSystemTime(new Date(Date.now() + ms));
}

// --- turns ---

export interface TurnOutcome {
  text: string;
  runId: string;
  mode: string;
  query: QueryRecord;
}

/** Scripts one turn and runs it through the service. */
export async function turn(
  h: CoachTurnHarness,
  userId: string,
  text: string,
  calls: ScriptedCall[],
): Promise<TurnOutcome> {
  h.fake.enqueue(calls);
  const result = await h.service.run({ userId, text });
  const query = h.fake.last();
  return { ...result, query };
}

// --- seeding ---

export interface NewUserOptions {
  /** false: the user is still in registration (onboarding mode). */
  complete?: boolean;
  language?: 'en' | 'ru' | null;
  timezone?: string | null;
  firstName?: string;
}

export async function newUser(h: CoachTurnHarness, label: string, o: NewUserOptions = {}): Promise<string> {
  const user = await h.training.userRepo.create(
    createTestUserData({
      username: `coach_turn_${label}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
      firstName: o.firstName ?? 'Alex',
      languageCode: o.language === null ? undefined : (o.language ?? 'en'),
    }),
  );
  const complete = o.complete ?? true;
  await h.userService.updateProfileData(user.id, {
    timezone: o.timezone === undefined ? 'Europe/Berlin' : o.timezone,
    ...(o.language === null ? { languageCode: null } : {}),
    ...(complete
      ? {
          gender: 'male',
          age: 32,
          height: '180',
          weight: '80',
          fitnessLevel: 'intermediate',
          fitnessGoal: 'build strength',
          profileStatus: 'complete',
        }
      : { profileStatus: 'registration' }),
  } as never);
  return user.id;
}

/** An active plan with the given session templates (the shape `save_plan` stores), created at the run clock. */
export async function seedPlan(userId: string, name: string, sessions: PlanSessionSeed[]): Promise<string> {
  const planJson = buildPlanJson({
    goal: 'Build strength',
    trainingStyle: 'Upper-Lower Split',
    progressionRules: ['Add 2.5 kg when every set reaches the top of the range'],
    sessions,
  });
  return insertActivePlan(userId, name, planJson, new Date());
}

export async function seedFact(
  userId: string,
  fact: string,
  over: Partial<typeof userFactsTable.$inferInsert> = {},
): Promise<string> {
  const [row] = await db
    .insert(userFactsTable)
    .values({ userId, category: 'injury', fact, factKey: fact.toLowerCase(), ...over })
    .returning({ id: userFactsTable.id });
  return row!.id;
}

// --- reads ---

export async function turnsOfRun(runId: string) {
  return db
    .select()
    .from(conversationTurns)
    .where(eq(conversationTurns.runId, runId))
    .orderBy(asc(conversationTurns.seq));
}

export async function turnsOfUser(userId: string) {
  return db
    .select()
    .from(conversationTurns)
    .where(eq(conversationTurns.userId, userId))
    .orderBy(asc(conversationTurns.createdAt), asc(conversationTurns.seq));
}

export async function runRow(runId: string) {
  const [row] = await db.select().from(conversationRuns).where(eq(conversationRuns.runId, runId));
  return row ?? null;
}

export async function runsOfUser(userId: string) {
  return db
    .select()
    .from(conversationRuns)
    .where(eq(conversationRuns.userId, userId))
    .orderBy(asc(conversationRuns.createdAt));
}

export async function agentSessionsOf(userId: string) {
  return db.select().from(agentSessions).where(eq(agentSessions.userId, userId)).orderBy(asc(agentSessions.startedAt));
}

export async function openAgentSessionOf(userId: string) {
  const [row] = await db
    .select()
    .from(agentSessions)
    .where(and(eq(agentSessions.userId, userId), isNull(agentSessions.closedAt)));
  return row ?? null;
}

export async function llmCallsOfRun(runId: string) {
  return db.select().from(llmCalls).where(eq(llmCalls.runId, runId)).orderBy(asc(llmCalls.callIndex));
}

export async function workoutRow(id: string) {
  const [row] = await db.select().from(workoutSessions).where(eq(workoutSessions.id, id));
  if (!row) {
    throw new Error(`test setup: workout ${id} not found`);
  }
  return row;
}

export async function workoutsOf(userId: string) {
  return db
    .select()
    .from(workoutSessions)
    .where(eq(workoutSessions.userId, userId))
    .orderBy(asc(workoutSessions.createdAt));
}

/** Exercises of a workout by name, each with its sets (setData, set kind, createdAt) in set-number order. */
export async function exercisesOf(h: CoachTurnHarness, workoutId: string) {
  const details = await h.training.service.getSessionDetails(workoutId);
  if (!details) {
    throw new Error(`test setup: workout ${workoutId} not found`);
  }
  return details.exercises.map(ex => ({
    name: ex.exercise.name,
    exerciseId: ex.exerciseId,
    status: ex.status,
    targetSets: ex.targetSets,
    targetReps: ex.targetReps,
    sets: [...ex.sets]
      .sort((a, b) => a.setNumber - b.setNumber)
      .map(s => ({ setNumber: s.setNumber, setData: s.setData, setKind: s.setKind, createdAt: s.createdAt })),
  }));
}

/** Strength sets of a workout as `{exercise, sets: [{reps, weight?}]}` (journey B's projection). */
export async function strengthProjection(h: CoachTurnHarness, workoutId: string) {
  return (await exercisesOf(h, workoutId)).map(ex => ({
    exercise: ex.name,
    sets: ex.sets.map(s => {
      const d = s.setData as { reps?: number; weight?: number };
      return { reps: d.reps, ...(d.weight !== undefined ? { weight: d.weight } : {}) };
    }),
  }));
}
