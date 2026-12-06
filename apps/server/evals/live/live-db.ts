/**
 * The live harness's database side (claude-runtime-r1 T10a): seeds a scenario's world for a registered user, reads
 * the user's rows back as a snapshot, reads the stored runs and moves the user's clock.
 *
 * The server's clock cannot be faked (it is a separate process on the real clock), so `advance` moves time the other
 * way: every timestamp column of every row that belongs to the user goes back by the amount. A table with a
 * `user_id` column that this module does not know how to scope fails the advance loudly — a new table must be added
 * here, never skipped silently.
 *
 * Imports the app's DB pool: load it only after `DB_*` point at the live test database.
 */
import { randomUUID } from 'node:crypto';

import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';

import type { ExerciseType, WorkoutPlanJson } from '@domain/training/types';
import type { RememberFactInput } from '@domain/user/ports';

import { db } from '@infra/db/drizzle';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import {
  agentSessions,
  conversationRuns,
  conversationTurns,
  exercises,
  llmCalls,
  sessionExercises,
  sessionSets,
  userAccounts,
  userFacts,
  users,
  workoutPlans,
  workoutSessions,
} from '@infra/db/schema';

import { durationMs } from './duration';
import type {
  AgentSessionView,
  FactView,
  JobCallView,
  LiveDb,
  PlanView,
  RunDetail,
  SeededRefs,
  SetView,
  WorkoutView,
  WorldSet,
  WorldSnapshot,
  WorldSpec,
  WorldWorkout,
} from './types';

/** A seeded workout lasts this long; its sets are stamped at its end. */
const SEEDED_WORKOUT_MS = 60 * 60_000;

/** How each user-owned table is scoped to one user (`$1` = the user id). */
const ADVANCE_SCOPES: Record<string, string> = {
  users: 'id = $1',
  user_accounts: 'user_id = $1',
  user_facts: 'user_id = $1',
  workout_plans: 'user_id = $1',
  workout_sessions: 'user_id = $1',
  session_exercises: 'session_id IN (SELECT id FROM workout_sessions WHERE user_id = $1)',
  session_sets:
    'session_exercise_id IN (SELECT se.id FROM session_exercises se JOIN workout_sessions ws ON ws.id = se.session_id WHERE ws.user_id = $1)',
  agent_sessions: 'user_id = $1',
  conversation_turns: 'user_id = $1',
  conversation_runs: 'user_id = $1',
  llm_calls: 'user_id = $1',
  exercises: 'user_id = $1',
};

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

interface CatalogEntry {
  id: string;
  exerciseType: ExerciseType;
}

async function resolveCatalog(names: string[]): Promise<Map<string, CatalogEntry>> {
  if (names.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({ id: exercises.id, name: exercises.name, exerciseType: exercises.exerciseType })
    .from(exercises)
    .where(and(inArray(exercises.name, names), isNull(exercises.userId)));
  const found = new Map(rows.map(r => [r.name, { id: r.id, exerciseType: r.exerciseType }]));
  const missing = names.filter(n => !found.has(n));
  if (missing.length > 0) {
    throw new Error(`The world names exercises the catalog does not have: ${missing.join(', ')}`);
  }
  return found;
}

function setData(set: WorldSet, type: ExerciseType): Record<string, unknown> {
  if ('distanceKm' in set) {
    return {
      type: 'cardio_distance',
      distance: set.distanceKm,
      distanceUnit: 'km',
      duration: set.durationSeconds ?? 0,
      ...(set.inclinePct !== undefined ? { inclinePct: set.inclinePct } : {}),
    };
  }
  if ('durationSeconds' in set) {
    return { type: type === 'cardio_duration' ? 'cardio_duration' : 'isometric', duration: set.durationSeconds };
  }
  if (set.weight === undefined || set.weight === 0) {
    return { type: 'functional_reps', reps: set.reps };
  }
  return { type: 'strength', reps: set.reps, weight: set.weight, weightUnit: 'kg' };
}

function planJson(world: WorldSpec, catalog: Map<string, CatalogEntry>): WorkoutPlanJson {
  return {
    goal: world.profile?.fitnessGoal ?? 'General fitness',
    trainingStyle: 'balanced strength training',
    targetMuscleGroups: [],
    recoveryGuidelines: {
      majorMuscleGroups: { minRestDays: 2, maxRestDays: 3 },
      smallMuscleGroups: { minRestDays: 1, maxRestDays: 2 },
      highIntensity: { minRestDays: 3 },
      customRules: [],
    },
    progressionRules: [],
    sessionTemplates: (world.plan?.sessions ?? []).map(session => ({
      key: session.key,
      name: session.title ?? session.key,
      focus: session.title ?? session.key,
      energyCost: 'high',
      estimatedDuration: 60,
      exercises: session.exercises.map(ex => ({
        exerciseId: catalog.get(ex.exercise)!.id,
        exerciseName: ex.exercise,
        energyCost: 'high',
        targetSets: ex.sets,
        targetReps: ex.reps ?? '8-10',
        ...(ex.weight !== undefined ? { targetWeight: ex.weight } : {}),
        restSeconds: 120,
        estimatedDuration: 15,
      })),
    })),
  };
}

async function seedWorkout(
  userId: string,
  workout: WorldWorkout,
  planId: string | null,
  catalog: Map<string, CatalogEntry>,
  now: Date,
): Promise<{ id: string; startedAt: Date; completedAt: Date | null; lastActivityAt: Date }> {
  const status = workout.status ?? 'completed';
  const startedAt = new Date(now.getTime() - durationMs(workout.ago));
  const endedAt = new Date(startedAt.getTime() + SEEDED_WORKOUT_MS);
  const lastActivityAt = status === 'skipped' ? startedAt : endedAt;
  const completedAt = status === 'completed' ? endedAt : null;
  const [session] = await db
    .insert(workoutSessions)
    .values({
      userId,
      planId,
      sessionKey: workout.key,
      status,
      startedAt,
      completedAt,
      durationMinutes: status === 'completed' ? SEEDED_WORKOUT_MS / 60_000 : null,
      place: workout.place ?? null,
      createdAt: startedAt,
      updatedAt: lastActivityAt,
      lastActivityAt,
    })
    .returning({ id: workoutSessions.id });
  for (const [orderIndex, ex] of workout.exercises.entries()) {
    const entry = catalog.get(ex.exercise)!;
    const [row] = await db
      .insert(sessionExercises)
      .values({
        sessionId: session!.id,
        exerciseId: entry.id,
        orderIndex,
        status: status === 'in_progress' && orderIndex === workout.exercises.length - 1 ? 'in_progress' : 'completed',
        targetSets: ex.sets.length || null,
        createdAt: startedAt,
      })
      .returning({ id: sessionExercises.id });
    for (const [i, set] of ex.sets.entries()) {
      await db.insert(sessionSets).values({
        sessionExerciseId: row!.id,
        setNumber: i + 1,
        rpe: 'rpe' in set && set.rpe !== undefined ? set.rpe : null,
        setKind: 'warmup' in set && set.warmup === true ? 'warmup' : 'working',
        createdAt: lastActivityAt,
        completedAt: lastActivityAt,
        setData: setData(set, entry.exerciseType),
      });
    }
  }
  return { id: session!.id, startedAt, completedAt, lastActivityAt };
}

async function seedWorld(userId: string, world: WorldSpec, now: Date): Promise<SeededRefs> {
  const refs: SeededRefs = { facts: {}, workouts: {} };
  if (world.profile !== undefined) {
    const p = world.profile;
    await db
      .update(users)
      .set({
        firstName: p.firstName,
        age: p.age,
        gender: p.gender,
        height: String(p.height),
        weight: String(p.weight),
        fitnessLevel: p.fitnessLevel,
        fitnessGoal: p.fitnessGoal,
        timezone: p.timezone,
        profileStatus: 'complete',
        updatedAt: now,
      })
      .where(eq(users.id, userId));
  }

  const names = new Set<string>();
  world.plan?.sessions.forEach(s => s.exercises.forEach(e => names.add(e.exercise)));
  world.workouts?.forEach(w => w.exercises.forEach(e => names.add(e.exercise)));
  const catalog = await resolveCatalog([...names]);

  let planId: string | null = null;
  if (world.plan !== undefined) {
    const [plan] = await db
      .insert(workoutPlans)
      .values({
        userId,
        name: world.plan.name,
        planJson: planJson(world, catalog),
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: workoutPlans.id });
    planId = plan!.id;
  }

  for (const workout of world.workouts ?? []) {
    const seeded = await seedWorkout(userId, workout, planId, catalog, now);
    if (workout.ref !== undefined) {
      refs.workouts[workout.ref] = seeded;
    }
  }

  // Facts go through the real write path: the code computes expiry and review dates from the moment stated.
  const factsRepo = new UserFactsRepository();
  for (const f of world.facts ?? []) {
    const statedAt = f.ago !== undefined ? new Date(now.getTime() - durationMs(f.ago)) : now;
    const durability = f.durability ?? 'permanent';
    const input: RememberFactInput = {
      category: f.category,
      fact: f.fact,
      ...(f.muscleGroup !== undefined ? { muscleGroup: f.muscleGroup } : {}),
      durability,
      ...(durability === 'permanent' ? { explicitPermanent: true } : {}),
      ...(f.ttlDays !== undefined ? { ttlDays: f.ttlDays } : {}),
      ...(f.reviewInDays !== undefined ? { reviewInDays: f.reviewInDays } : {}),
      ...(f.phaseNote !== undefined ? { phaseNote: f.phaseNote } : {}),
      ...(f.onExpiry !== undefined ? { onExpiry: f.onExpiry } : {}),
    };
    const outcome = await factsRepo.rememberFact(userId, input, statedAt);
    if (outcome.outcome !== 'created') {
      throw new Error(`Seeding fact "${f.fact}" was not created (${outcome.outcome})`);
    }
    if (f.ref !== undefined) {
      refs.facts[f.ref] = { id: outcome.fact.id, fact: outcome.fact.fact };
    }
  }

  for (const n of world.notes ?? []) {
    const closedAt = new Date(now.getTime() - durationMs(n.ago));
    await db.insert(agentSessions).values({
      id: randomUUID(),
      userId,
      mode: n.mode,
      startedAt: new Date(closedAt.getTime() - 30 * 60_000),
      lastTurnAt: closedAt,
      closedAt,
      closeReason: 'gap',
      note: n.note,
      jobsFinishedAt: closedAt,
    });
  }

  if (world.lastMessageAgo !== undefined) {
    const at = new Date(now.getTime() - durationMs(world.lastMessageAgo));
    const runId = randomUUID();
    await db.insert(conversationTurns).values([
      {
        userId,
        mode: 'coach',
        role: 'user',
        kind: 'human',
        content: 'Thanks, talk later.',
        runId,
        seq: 1,
        createdAt: at,
      },
      {
        userId,
        mode: 'coach',
        role: 'assistant',
        kind: 'ai',
        content: 'Anytime. Rest well.',
        runId,
        seq: 2,
        createdAt: at,
      },
    ]);
  }
  return refs;
}

function setView(row: {
  exercise: string;
  setNumber: number;
  setData: unknown;
  rpe: number | null;
  setKind: 'warmup' | 'working' | null;
  userFeedback: string | null;
  createdAt: Date;
}): SetView {
  const d = row.setData as Record<string, unknown>;
  const distance = num(d['distance']);
  const unit = d['distanceUnit'];
  return {
    exercise: row.exercise,
    setNumber: row.setNumber,
    type: String(d['type']),
    reps: num(d['reps']),
    weight: num(d['weight']),
    durationSeconds: num(d['duration']),
    distanceKm:
      distance === null
        ? null
        : unit === 'meters'
          ? distance / 1000
          : unit === 'miles'
            ? distance * 1.609344
            : distance,
    inclinePct: num(d['inclinePct']),
    perHand: typeof d['perHand'] === 'boolean' ? d['perHand'] : null,
    rpe: row.rpe,
    kind: row.setKind,
    feedback: row.userFeedback,
    createdAt: row.createdAt,
  };
}

async function snapshot(userId: string): Promise<WorldSnapshot> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (user === undefined) {
    throw new Error(`snapshot: no user ${userId}`);
  }
  const facts = await db.select().from(userFacts).where(eq(userFacts.userId, userId)).orderBy(asc(userFacts.createdAt));
  const plans = await db
    .select()
    .from(workoutPlans)
    .where(eq(workoutPlans.userId, userId))
    .orderBy(desc(workoutPlans.createdAt));
  const sessions = await db
    .select()
    .from(workoutSessions)
    .where(eq(workoutSessions.userId, userId))
    .orderBy(desc(workoutSessions.createdAt));
  const sets =
    sessions.length === 0
      ? []
      : await db
          .select({
            sessionId: sessionExercises.sessionId,
            exercise: exercises.name,
            setNumber: sessionSets.setNumber,
            setData: sessionSets.setData,
            rpe: sessionSets.rpe,
            setKind: sessionSets.setKind,
            userFeedback: sessionSets.userFeedback,
            createdAt: sessionSets.createdAt,
          })
          .from(sessionSets)
          .innerJoin(sessionExercises, eq(sessionExercises.id, sessionSets.sessionExerciseId))
          .innerJoin(exercises, eq(exercises.id, sessionExercises.exerciseId))
          .where(
            inArray(
              sessionExercises.sessionId,
              sessions.map(s => s.id),
            ),
          )
          .orderBy(asc(sessionExercises.orderIndex), asc(sessionSets.setNumber));
  const agent = await db
    .select()
    .from(agentSessions)
    .where(eq(agentSessions.userId, userId))
    .orderBy(desc(agentSessions.startedAt));

  const workouts: WorkoutView[] = sessions.map(s => ({
    id: s.id,
    status: s.status,
    sessionKey: s.sessionKey,
    place: s.place,
    autoCloseReason: s.autoCloseReason,
    startedAt: s.startedAt,
    completedAt: s.completedAt,
    lastActivityAt: s.lastActivityAt,
    createdAt: s.createdAt,
    sets: sets.filter(r => r.sessionId === s.id).map(setView),
  }));
  const planViews: PlanView[] = plans.map(p => ({
    id: p.id,
    status: p.status,
    exerciseNames: ((p.planJson as WorkoutPlanJson).sessionTemplates ?? []).flatMap(t =>
      t.exercises.map(e => e.exerciseName),
    ),
  }));
  const factViews: FactView[] = facts.map(f => ({
    id: f.id,
    category: f.category,
    fact: f.fact,
    status: f.status,
    archivedReason: f.archivedReason,
    closedByUserAt: f.closedByUserAt,
    durability: f.durability,
    onExpiry: f.onExpiry,
    expiresAt: f.expiresAt,
    reviewAfter: f.reviewAfter,
    reviewAskedAt: f.reviewAskedAt,
    confirmations: f.confirmations,
    supersedesId: f.supersedesId,
  }));
  const agentViews: AgentSessionView[] = agent.map(a => ({
    id: a.id,
    mode: a.mode,
    workoutSessionId: a.workoutSessionId,
    startedAt: a.startedAt,
    closedAt: a.closedAt,
    closeReason: a.closeReason,
    hasNote: a.note !== null,
    jobsFinishedAt: a.jobsFinishedAt,
    jobsError: a.jobsError,
  }));
  return {
    profile: {
      firstName: user.firstName,
      age: user.age,
      gender: user.gender,
      height: num(user.height),
      weight: num(user.weight),
      fitnessLevel: user.fitnessLevel,
      fitnessGoal: user.fitnessGoal,
      languageCode: user.languageCode,
      timezone: user.timezone,
      profileStatus: user.profileStatus,
    },
    facts: factViews,
    plans: planViews,
    workouts,
    agentSessions: agentViews,
  };
}

function contextOf(request: unknown): string | null {
  const input = (request as { input?: Array<{ type?: string; text?: string }> } | null)?.input ?? [];
  const block = input.find(b => b.type === 'text' && typeof b.text === 'string' && b.text.includes('<context>'));
  return block?.text ?? null;
}

async function runDetail(runId: string): Promise<RunDetail> {
  const [run] = await db.select().from(conversationRuns).where(eq(conversationRuns.runId, runId));
  if (run === undefined) {
    throw new Error(`runDetail: no conversation_runs row ${runId}`);
  }
  const turns = await db
    .select()
    .from(conversationTurns)
    .where(eq(conversationTurns.runId, runId))
    .orderBy(asc(conversationTurns.seq));
  const results = new Map(
    turns
      .filter(t => t.kind === 'tool_result')
      .map(t => [String((t.payload as { tool_call_id?: unknown } | null)?.tool_call_id), t]),
  );
  const callTurns = turns.filter(t => t.kind === 'tool_call');
  const names = ((run.toolCalls as Array<{ name: string; isError: boolean }> | null) ?? []).map(c => c);
  const [first] = await db
    .select({ request: llmCalls.request })
    .from(llmCalls)
    .where(and(eq(llmCalls.runId, runId), isNull(llmCalls.job)))
    .orderBy(asc(llmCalls.callIndex))
    .limit(1);
  const rate = run.rateLimit as RunDetail['rateLimit'];
  return {
    runId,
    mode: run.mode,
    outcome: run.outcome,
    errorClass: run.errorClass,
    agentSessionId: run.agentSessionId,
    model: run.model,
    tokensIn: run.tokensIn,
    tokensOut: run.tokensOut,
    tokensCached: run.tokensCached,
    tokensCacheWrite: run.tokensCacheWrite,
    costUsd: num(run.costUsd),
    numTurns: run.numTurns,
    latencyMs: run.latencyMs,
    rateLimit: rate,
    // Names (and errors) as the run row stores them; arguments and replies from the run's transcript rows.
    toolCalls: names.map((c, i) => {
      const call = callTurns[i];
      const payload = (call?.payload ?? null) as { tool_call_id?: unknown; args?: unknown } | null;
      const result = payload !== null ? results.get(String(payload.tool_call_id)) : undefined;
      return {
        name: c.name,
        args: call !== undefined && call.content === c.name ? (payload?.args ?? null) : null,
        result: result?.content ?? null,
        isError: c.isError,
      };
    }),
    context: first === undefined ? null : contextOf(first.request),
  };
}

async function advance(userId: string, ms: number): Promise<void> {
  if (!(ms > 0)) {
    throw new Error(`advance: the amount must be positive (got ${ms})`);
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
    throw new Error(`advance: "${userId}" is not a user id`);
  }
  const columns = await db.execute<{ table_name: string; column_name: string }>(sql`
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND data_type LIKE 'timestamp%'`);
  const owned = await db.execute<{ table_name: string }>(sql`
    SELECT DISTINCT table_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'user_id'`);
  const unknown = owned.rows.map(r => r.table_name).filter(t => !(t in ADVANCE_SCOPES));
  if (unknown.length > 0) {
    throw new Error(`advance does not know how to scope user-owned table(s): ${unknown.join(', ')}`);
  }
  const byTable = new Map<string, string[]>();
  for (const r of columns.rows) {
    if (r.table_name in ADVANCE_SCOPES) {
      byTable.set(r.table_name, [...(byTable.get(r.table_name) ?? []), r.column_name]);
    }
  }
  const seconds = ms / 1000;
  await db.transaction(async tx => {
    for (const [table, cols] of byTable) {
      const set = cols.map(c => `"${c}" = "${c}" - make_interval(secs => ${seconds})`).join(', ');
      const where = ADVANCE_SCOPES[table]!.replace(/\$1/g, `'${userId}'::uuid`);
      await tx.execute(sql.raw(`UPDATE "${table}" SET ${set} WHERE ${where}`));
    }
  });
}

export function createLiveDb(): LiveDb {
  return {
    async userIdByTelegram(telegramId) {
      const [row] = await db
        .select({ userId: userAccounts.userId })
        .from(userAccounts)
        .where(and(eq(userAccounts.provider, 'telegram'), eq(userAccounts.providerUserId, String(telegramId))));
      if (row === undefined) {
        throw new Error(`No user is registered under Telegram id ${telegramId}`);
      }
      return row.userId;
    },
    seedWorld,
    snapshot,
    async runIds(userId) {
      const rows = await db
        .select({ runId: conversationRuns.runId })
        .from(conversationRuns)
        .where(eq(conversationRuns.userId, userId))
        .orderBy(asc(conversationRuns.createdAt));
      return rows.map(r => r.runId);
    },
    runDetail,
    async jobCalls(userId): Promise<JobCallView[]> {
      const rows = await db
        .select()
        .from(llmCalls)
        .where(and(eq(llmCalls.userId, userId), isNotNull(llmCalls.job)))
        .orderBy(asc(llmCalls.createdAt));
      return rows.map(r => ({
        job: r.job!,
        model: r.model,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        cacheReadTokens: r.cacheReadTokens,
        cacheWriteTokens: r.cacheWriteTokens,
        latencyMs: r.latencyMs,
        errorClass: r.errorClass,
      }));
    },
    advance,
    async openAgentSessionId(userId) {
      const [row] = await db
        .select({ id: agentSessions.id })
        .from(agentSessions)
        .where(and(eq(agentSessions.userId, userId), isNull(agentSessions.closedAt)));
      return row?.id ?? null;
    },
  };
}
