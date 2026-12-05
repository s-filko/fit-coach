/**
 * Wiring and seeding for the coach turn suites (claude-runtime-r1 T8a): the real `CoachTurnService` over the real
 * test database, the real `AgentSdkRuntime`, `AgentSessionService`, `AgentSessionCloseJobs`, repositories, services and
 * MCP tools. Two things are faked, both at a boundary: the SDK `query` (the scripted model and CLI,
 * `tests/helpers/scripted-query.ts`) and the close jobs' model (`fakeJobRunner`, the job runner boundary T12 uses).
 * Semantic exercise search runs on a word match over real catalog rows (`catalogWithWordSearch`, as in T5/T11).
 *
 * The clock is jest's fake `Date` (timers stay real): the domain services read `Date.now()`, so every component gets
 * `now: () => new Date()` and a test moves time with `advance`. D29: every timestamp the turn writes that stale or
 * rollover logic reads (workout `started_at` / `created_at` / `last_activity_at` from `start_workout`, turns, runs,
 * agent sessions) comes from the injected run clock, never from a database default; nothing here re-stamps rows.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { and, asc, eq, isNull } from 'drizzle-orm';

import type { EpisodeNoteLists } from '@domain/conversation/episode';
import type { WorkoutPlanJson } from '@domain/training/types';
import { UserService } from '@domain/user/services/user.service';

import { AgentSdkRuntime } from '@infra/agent/agent-sdk.runtime';
import { AgentSessionService } from '@infra/agent/agent-session.service';
import { CoachTurnService } from '@infra/agent/coach-turn.service';
import { AgentSessionCloseJobs } from '@infra/agent/jobs/session-close-jobs';
import { EPISODE_NOTE_PROMPT } from '@infra/ai/prompts/agent/episode-note';
import { db } from '@infra/db/drizzle';
import { AgentSessionRepository } from '@infra/db/repositories/agent-session.repository';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import { WorkoutPlanRepository } from '@infra/db/repositories/workout-plan.repository';
import {
  agentSessions,
  conversationRuns,
  conversationTurns,
  llmCalls,
  sessionExercises,
  sessionSets,
  userFacts as userFactsTable,
  workoutPlans,
  workoutSessions,
} from '@infra/db/schema';

import { REAL_TIMER_APIS } from '../../../helpers/real-timers';
import {
  createScriptedQuery,
  type QueryRecord,
  type ScriptedCall,
  type ScriptedQuery,
} from '../../../helpers/scripted-query';
import { buildRealTrainingService } from '../../../helpers/training-service';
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
  userState: [],
  trainingFeedback: [],
  openItems: [],
};

export interface LogLine {
  obj: Record<string, unknown>;
  msg: string;
}

export interface CoachTurnHarness {
  service: CoachTurnService;
  fake: ScriptedQuery;
  /** Every close job the fake job runner received. */
  jobs: RecordedJob[];
  logs: { info: LogLine[]; warn: LogLine[]; error: LogLine[] };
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
  const logs = { info: [] as LogLine[], warn: [] as LogLine[], error: [] as LogLine[] };
  const logger = {
    info: (obj: Record<string, unknown>, msg: string) => logs.info.push({ obj, msg }),
    warn: (obj: Record<string, unknown>, msg: string) => logs.warn.push({ obj, msg }),
    error: (obj: Record<string, unknown>, msg: string) => logs.error.push({ obj, msg }),
  };

  const runtime = new AgentSdkRuntime({
    query: fake.query,
    getSessionInfo: fake.getSessionInfo,
    env: { oauthToken: 'test-oauth-token', configDir },
    processEnv: {},
    now,
  });
  const agentSessionRepo = new AgentSessionRepository();
  const userFacts = new UserFactsRepository();
  const defaultAnswer = (job: RecordedJob): unknown =>
    job.systemPrompt === EPISODE_NOTE_PROMPT ? SCRIPTED_NOTE : { operations: [] };
  const { runner, jobs } = fakeJobRunner(job => (opts.jobAnswer ?? defaultAnswer)(job as unknown as RecordedJob));
  const closeJobs = new AgentSessionCloseJobs({
    jobs: runner,
    sessions: agentSessionRepo,
    userFacts,
    model: 'haiku',
    now,
    logger,
  });
  const sessions = new AgentSessionService({ repo: agentSessionRepo, runtime, closeJobs, logger });
  const training = buildRealTrainingService();
  const { exerciseRepository, embeddingService } = catalogWithWordSearch(training.exerciseRepo);
  const userService = new UserService(training.userRepo);

  const service = new CoachTurnService({
    runtime,
    sessions,
    episodeNotes: agentSessionRepo,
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

export interface PlanSessionSeed {
  key: string;
  title: string;
  exercises: { id: string; name: string; sets: number; reps: string }[];
}

/** An active plan with the given session templates (the shape `save_plan` stores). */
export async function seedPlan(userId: string, name: string, sessions: PlanSessionSeed[]): Promise<string> {
  const planJson: WorkoutPlanJson = {
    goal: 'Build strength',
    trainingStyle: 'Upper-Lower Split',
    targetMuscleGroups: [],
    recoveryGuidelines: {
      majorMuscleGroups: { minRestDays: 2, maxRestDays: 3 },
      smallMuscleGroups: { minRestDays: 1, maxRestDays: 2 },
      highIntensity: { minRestDays: 3 },
      customRules: [],
    },
    progressionRules: ['Add 2.5 kg when every set reaches the top of the range'],
    sessionTemplates: sessions.map(s => ({
      key: s.key,
      name: s.title,
      focus: s.title,
      energyCost: 'high',
      estimatedDuration: 60,
      exercises: s.exercises.map(e => ({
        exerciseId: e.id,
        exerciseName: e.name,
        energyCost: 'high',
        targetSets: e.sets,
        targetReps: e.reps,
        restSeconds: 120,
        estimatedDuration: 15,
      })),
    })),
  } as WorkoutPlanJson;
  const [row] = await db
    .insert(workoutPlans)
    .values({ userId, name, status: 'active', planJson } as typeof workoutPlans.$inferInsert)
    .returning({ id: workoutPlans.id });
  return row!.id;
}

export interface WorkoutSeed {
  key: string;
  status: 'completed' | 'in_progress' | 'planning';
  startedAt: Date;
  /** Completed workouts: minutes from start to completion (default 60). */
  minutes?: number;
  /** Activity moment of an in-progress workout (default: startedAt). */
  lastActivityAt?: Date;
  exercises?: { id: string; sets: { reps: number; weight: number }[] }[];
  /** `session_plan_json.exercises` of the workout. */
  plan?: { id: string; name: string; sets: number; reps: string }[];
}

/** One workout row with its exercises and sets, every timestamp explicit. */
export async function seedWorkout(userId: string, w: WorkoutSeed): Promise<string> {
  const minutes = w.minutes ?? 60;
  const completedAt = w.status === 'completed' ? new Date(w.startedAt.getTime() + minutes * MIN) : null;
  const activity = completedAt ?? w.lastActivityAt ?? w.startedAt;
  const [row] = await db
    .insert(workoutSessions)
    .values({
      userId,
      sessionKey: w.key,
      status: w.status,
      startedAt: w.status === 'planning' ? null : w.startedAt,
      completedAt,
      durationMinutes: completedAt ? minutes : null,
      lastActivityAt: activity,
      createdAt: w.startedAt,
      updatedAt: activity,
      sessionPlanJson: w.plan
        ? {
            sessionKey: w.key,
            sessionName: w.key,
            reasoning: 'seed',
            estimatedDuration: 45,
            exercises: w.plan.map(p => ({
              exerciseId: p.id,
              exerciseName: p.name,
              targetSets: p.sets,
              targetReps: p.reps,
              restSeconds: 90,
            })),
          }
        : null,
    } as typeof workoutSessions.$inferInsert)
    .returning({ id: workoutSessions.id });
  for (const [orderIndex, ex] of (w.exercises ?? []).entries()) {
    const [se] = await db
      .insert(sessionExercises)
      .values({
        sessionId: row!.id,
        exerciseId: ex.id,
        orderIndex,
        status: w.status === 'completed' ? 'completed' : 'in_progress',
      } as typeof sessionExercises.$inferInsert)
      .returning({ id: sessionExercises.id });
    for (const [i, set] of ex.sets.entries()) {
      await db.insert(sessionSets).values({
        sessionExerciseId: se!.id,
        setNumber: i + 1,
        createdAt: activity,
        completedAt: activity,
        setData: { type: 'strength', reps: set.reps, weight: set.weight, weightUnit: 'kg' },
      } as typeof sessionSets.$inferInsert);
    }
  }
  return row!.id;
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
