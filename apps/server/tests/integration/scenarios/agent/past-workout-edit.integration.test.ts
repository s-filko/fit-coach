/**
 * claude-runtime-r1 T11d (AC-CR1-11d): the set tools take a `WorkoutScope`.
 * - Workout mode (`{kind: 'active', userId, workoutId}`): the active workout is closed over; no schema carries a
 *   workout id (the T5 suite pins the rest of that behaviour through `buildWorkoutTools`).
 * - Coach mode (`{kind: 'byId', userId}`): `log_sets`, `edit_set` and `delete_set` take a required `workoutId`,
 *   resolved only among THIS user's `in_progress` or `completed` workouts; anything else is "not found" and changes
 *   nothing. A completed workout stays completed (its completion time, duration and activity clock untouched); a set
 *   added to it is dated by BR-TRAINING-049 (last activity + `RETRO_SET_OFFSET_MS`); an exercise not in it is added
 *   as a completed row. Every write replies with that workout's snapshot. `get_history` works in coach mode too.
 * Behaviour carried over from `edit_last_workout`, now for any of the user's past workouts.
 * FI: EDIT-05/06/07, SPL-06, EX-03.
 */
import { randomUUID } from 'crypto';

import { eq } from 'drizzle-orm';

import { RETRO_SET_OFFSET_MS } from '@domain/training/session-timing';

import { buildSetTools, type WorkoutScope } from '@infra/agent/tools/set-tools';
import { buildStartWorkoutTools } from '@infra/agent/tools/start-workout-tools';
import type { WorkoutToolDeps } from '@infra/agent/workout-tools';
import { db } from '@infra/db/drizzle';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import { WorkoutPlanRepository } from '@infra/db/repositories/workout-plan.repository';
import { workoutSessions } from '@infra/db/schema';

import { buildRealTrainingService } from '../../../helpers/training-service';
import { createTestUserData } from '../../../shared/test-factories';
import { createSessionSeeder } from '../session-seed';

import { callTool, catalogWithWordSearch, schemaText } from './tool-call';

/** Reply text with every uuid removed, so a number check cannot match inside an id. */
const noIds = (text: string): string =>
  text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>');

const NOW = new Date('2026-12-06T10:00:00.000Z');
const YESTERDAY = '2026-12-05';
const TWO_DAYS_AGO = '2026-12-04';

const SET_TOOL_NAMES = ['delete_set', 'edit_set', 'get_history', 'log_sets'];

describe('set tools with a WorkoutScope: editing a past workout from coach mode (AC-CR1-11d)', () => {
  const { service, userRepo, exerciseRepo, sessionRepo, sessionExerciseRepo, sessionSetRepo } =
    buildRealTrainingService();
  const { exerciseRepository, embeddingService } = catalogWithWordSearch(exerciseRepo);
  const deps: WorkoutToolDeps = {
    trainingService: service,
    exerciseRepository,
    workoutSessionRepo: sessionRepo,
    embeddingService,
    userFactsService: new UserFactsRepository(),
    now: () => NOW,
    timezone: 'UTC',
  };
  const exerciseIds = new Map<string, string>();
  let benchId: string;
  let squatId: string;

  beforeAll(async () => {
    const all = await exerciseRepo.findAll();
    for (const name of ['Barbell Bench Press', 'Barbell Back Squat']) {
      const found = all.find(e => e.name === name);
      if (!found) {
        throw new Error(`Seed exercise "${name}" not found`);
      }
      exerciseIds.set(name, found.id);
    }
    benchId = exerciseIds.get('Barbell Bench Press')!;
    squatId = exerciseIds.get('Barbell Back Squat')!;
  });

  const newUser = async (label: string) => {
    const user = await userRepo.create(createTestUserData({ username: `past_edit_${label}_${Date.now()}` }));
    const seed = createSessionSeeder({ userId: user.id, exerciseIds, sessionExerciseRepo, sessionSetRepo });
    const coachTools = buildSetTools({ scope: { kind: 'byId', userId: user.id }, deps });
    return {
      userId: user.id,
      seed,
      call: (name: string, args: Record<string, unknown>) => callTool(coachTools, name, args),
    };
  };

  /** A completed bench workout on `date` (12:00Z-13:00Z, last activity 12:00Z) with the given weights × 8 reps. */
  const completedBench = (u: Awaited<ReturnType<typeof newUser>>, date: string, weights: number[]) =>
    u.seed('completed', {
      key: `bench_${date}`,
      date,
      exercises: [{ name: 'Barbell Bench Press', sets: weights.map(weight => ({ reps: 8, weight })) }],
    });

  const workoutRow = async (id: string) => {
    const [row] = await db.select().from(workoutSessions).where(eq(workoutSessions.id, id));
    return row!;
  };

  const setsOf = async (workoutId: string, exerciseId: string) => {
    const details = await service.getSessionDetails(workoutId);
    return (details?.exercises.find(e => e.exerciseId === exerciseId)?.sets ?? [])
      .sort((a, b) => a.setNumber - b.setNumber)
      .map(s => ({ n: s.setNumber, weight: (s.setData as { weight?: number }).weight }));
  };

  /** Everything a write could disturb on a workout: its row and every set. */
  const fingerprint = async (workoutId: string) => {
    const details = await service.getSessionDetails(workoutId);
    return JSON.stringify({
      row: await workoutRow(workoutId),
      exercises: details?.exercises
        .map(e => ({
          exerciseId: e.exerciseId,
          status: e.status,
          sets: e.sets
            .map(s => ({ n: s.setNumber, data: s.setData, rpe: s.rpe, at: s.createdAt }))
            .sort((a, b) => a.n - b.n),
        }))
        .sort((a, b) => a.exerciseId.localeCompare(b.exerciseId)),
    });
  };

  describe('tool surface', () => {
    it('coach scope: the set tools, each write takes a required workoutId, no schema takes a user or session id', async () => {
      const tools = buildSetTools({ scope: { kind: 'byId', userId: 'u' }, deps });
      expect(tools.map(t => t.name).sort()).toEqual(SET_TOOL_NAMES);
      for (const name of ['log_sets', 'edit_set', 'delete_set']) {
        expect(schemaText(tools, name)).toContain('"workoutId"');
      }
      for (const name of SET_TOOL_NAMES) {
        expect(schemaText(tools, name)).not.toMatch(/"(userId|user_id|sessionId|session_id)"/);
      }

      const withoutId = await callTool(tools, 'log_sets', {
        sets: [{ exerciseId: randomUUID(), reps: 8, weight: 50 }],
      });
      expect(withoutId.rejectedBySchema).toBe(true);
      const editWithoutId = await callTool(tools, 'edit_set', { exerciseId: randomUUID(), setNumber: 1, reps: 5 });
      expect(editWithoutId.rejectedBySchema).toBe(true);
    });

    it('workout scope: the same tools, and no schema carries a workout, user or session id', () => {
      const scope: WorkoutScope = { kind: 'active', userId: 'u', workoutId: randomUUID() };
      const tools = buildSetTools({ scope, deps });
      expect(tools.map(t => t.name).sort()).toEqual(SET_TOOL_NAMES);
      for (const name of SET_TOOL_NAMES) {
        expect(schemaText(tools, name)).not.toMatch(/"(workoutId|userId|user_id|sessionId|session_id)"/);
      }
    });
  });

  describe("yesterday's completed workout (EDIT-05)", () => {
    it('log_sets appends a retro-dated set; the workout stays completed; the reply is that workout', async () => {
      const u = await newUser('log');
      const yesterday = await completedBench(u, YESTERDAY, [60, 70]);
      const today = await service.startSession(u.userId, {}); // an active workout must not receive the set
      const before = await workoutRow(yesterday);

      const result = await u.call('log_sets', {
        workoutId: yesterday,
        sets: [{ exerciseId: benchId, reps: 6, weight: 72.5 }],
      });

      expect(result.isError).toBe(false);
      expect(await setsOf(yesterday, benchId)).toEqual([
        { n: 1, weight: 60 },
        { n: 2, weight: 70 },
        { n: 3, weight: 72.5 },
      ]);
      const after = await workoutRow(yesterday);
      expect(after.status).toBe('completed');
      expect(after.completedAt).toEqual(before.completedAt);
      expect(after.durationMinutes).toEqual(before.durationMinutes);
      expect(after.lastActivityAt).toEqual(before.lastActivityAt);

      // BR-TRAINING-049: dated to the workout, not to now — last activity + the retro offset, inside the workout.
      const details = (await service.getSessionDetails(yesterday))!;
      const added = details.exercises[0]!.sets.find(s => s.setNumber === 3)!;
      expect(added.createdAt.getTime()).toBe(before.lastActivityAt!.getTime() + RETRO_SET_OFFSET_MS);
      expect(added.createdAt.getTime()).toBeGreaterThanOrEqual(before.startedAt!.getTime());
      expect(added.createdAt.getTime()).toBeLessThanOrEqual(before.completedAt!.getTime());
      expect(details.exercises[0]!.status).toBe('completed');

      expect(result.text).toContain(`[exercise id: ${benchId}]`);
      expect(result.text).toContain('6 reps @ 72.5 kg');
      expect(result.text).toContain('8 reps @ 70 kg');

      expect((await service.getSessionDetails(today.id))!.exercises).toEqual([]);
      expect((await workoutRow(today.id)).status).toBe('in_progress');
    });

    it('an exercise not in the workout is added to it as a completed row; the workout stays completed', async () => {
      const u = await newUser('add_exercise');
      const yesterday = await completedBench(u, YESTERDAY, [60]);
      const benchStatusBefore = (await service.getSessionDetails(yesterday))!.exercises[0]!.status;

      const result = await u.call('log_sets', {
        workoutId: yesterday,
        sets: [
          { exerciseId: squatId, reps: 5, weight: 100 },
          { exerciseId: squatId, reps: 5, weight: 105 },
        ],
      });

      expect(result.isError).toBe(false);
      expect(await setsOf(yesterday, squatId)).toEqual([
        { n: 1, weight: 100 },
        { n: 2, weight: 105 },
      ]);
      const details = (await service.getSessionDetails(yesterday))!;
      expect(details.status).toBe('completed');
      // The new row ends completed (a finished workout has no current exercise); the existing row is left as it was.
      expect(details.exercises.map(e => ({ id: e.exerciseId, status: e.status }))).toEqual([
        { id: benchId, status: benchStatusBefore },
        { id: squatId, status: 'completed' },
      ]);
      expect(result.text).toContain(`Barbell Back Squat [exercise id: ${squatId}]`);
      expect(result.text).toContain(`[exercise id: ${benchId}]`);
    });

    it('edit_set changes a numbered set in place (RPE rounded) and the workout stays completed', async () => {
      const u = await newUser('edit');
      const yesterday = await completedBench(u, YESTERDAY, [60, 70, 80]);
      const before = await workoutRow(yesterday);

      const result = await u.call('edit_set', {
        workoutId: yesterday,
        exerciseId: benchId,
        setNumber: 2,
        weight: 75,
        rpe: 7.8,
      });

      expect(result.isError).toBe(false);
      expect(await setsOf(yesterday, benchId)).toEqual([
        { n: 1, weight: 60 },
        { n: 2, weight: 75 },
        { n: 3, weight: 80 },
      ]);
      const set2 = (await service.getSessionDetails(yesterday))!.exercises[0]!.sets.find(s => s.setNumber === 2)!;
      expect(set2.rpe).toBe(8);
      const after = await workoutRow(yesterday);
      expect(after.status).toBe('completed');
      expect(after.completedAt).toEqual(before.completedAt);
      expect(result.text).toMatch(/set 2/i);
      expect(result.text).toContain(`[exercise id: ${benchId}]`);
      expect(result.text).toContain('8 reps @ 75 kg');
    });

    it('delete_set removes a numbered set; the workout stays completed', async () => {
      const u = await newUser('delete');
      const yesterday = await completedBench(u, YESTERDAY, [60, 70]);

      const result = await u.call('delete_set', { workoutId: yesterday, exerciseId: benchId, setNumber: 1 });

      expect(result.isError).toBe(false);
      expect(await setsOf(yesterday, benchId)).toEqual([{ n: 2, weight: 70 }]);
      expect((await workoutRow(yesterday)).status).toBe('completed');
      expect(result.text).toContain(`[exercise id: ${benchId}]`);
      expect(result.text).toContain('8 reps @ 70 kg');
    });

    it('an older workout is addressed by its own id; the reply shows that workout, not the latest one', async () => {
      const u = await newUser('older');
      const older = await completedBench(u, TWO_DAYS_AGO, [55]);
      const latest = await completedBench(u, YESTERDAY, [88]);
      const latestBefore = await fingerprint(latest);

      const result = await u.call('log_sets', {
        workoutId: older,
        sets: [{ exerciseId: benchId, reps: 8, weight: 57.5 }],
      });

      expect(result.isError).toBe(false);
      expect(await setsOf(older, benchId)).toEqual([
        { n: 1, weight: 55 },
        { n: 2, weight: 57.5 },
      ]);
      expect(await fingerprint(latest)).toBe(latestBefore);
      expect(result.text).toContain('8 reps @ 57.5 kg');
      expect(noIds(result.text)).not.toContain('88');
    });

    it('a failing item stores nothing after it and the workout stays completed', async () => {
      const u = await newUser('failing_item');
      const yesterday = await completedBench(u, YESTERDAY, [60]);

      const result = await u.call('log_sets', {
        workoutId: yesterday,
        sets: [
          { exerciseId: benchId, reps: 8, weight: 62.5 },
          { exerciseId: benchId, reps: 8 }, // a barbell set without a weight is refused by the weight mode
        ],
      });

      expect(result.isError).toBe(true);
      expect(result.text).toContain('Item 2 failed');
      expect(await setsOf(yesterday, benchId)).toEqual([
        { n: 1, weight: 60 },
        { n: 2, weight: 62.5 },
      ]);
      expect((await workoutRow(yesterday)).status).toBe('completed');
    });
  });

  describe('workout ids outside the scope are not found and change nothing (EDIT-07, CHAT-10)', () => {
    it("another user's completed workout id", async () => {
      const owner = await newUser('owner');
      const intruder = await newUser('intruder');
      const theirs = await completedBench(owner, YESTERDAY, [101, 103]);
      const before = await fingerprint(theirs);

      const log = await intruder.call('log_sets', {
        workoutId: theirs,
        sets: [{ exerciseId: benchId, reps: 1, weight: 1 }],
      });
      const edit = await intruder.call('edit_set', { workoutId: theirs, exerciseId: benchId, setNumber: 1, weight: 1 });
      const del = await intruder.call('delete_set', { workoutId: theirs, exerciseId: benchId, setNumber: 2 });

      for (const r of [log, edit, del]) {
        expect(r.rejectedBySchema).toBe(false);
        expect(r.isError).toBe(true);
        expect(r.text).toMatch(/not found/i);
        expect(noIds(r.text)).not.toContain('101');
        expect(noIds(r.text)).not.toContain('103');
      }
      expect(await fingerprint(theirs)).toBe(before);
    });

    it("another user's in-progress workout id", async () => {
      const owner = await newUser('owner_live');
      const intruder = await newUser('intruder_live');
      const theirs = (await service.startSession(owner.userId, {})).id;
      await service.logSetWithContext(theirs, {
        exerciseId: benchId,
        setData: { type: 'strength', reps: 5, weight: 97, weightUnit: 'kg' },
      });
      const before = await fingerprint(theirs);

      const log = await intruder.call('log_sets', {
        workoutId: theirs,
        sets: [{ exerciseId: squatId, reps: 1, weight: 1 }],
      });

      expect(log.isError).toBe(true);
      expect(log.text).toMatch(/not found/i);
      expect(noIds(log.text)).not.toContain('97');
      expect(await fingerprint(theirs)).toBe(before);
    });

    it('an id that is no workout at all', async () => {
      const u = await newUser('unknown_id');
      const mine = await completedBench(u, YESTERDAY, [60]);
      const before = await fingerprint(mine);

      const result = await u.call('log_sets', {
        workoutId: randomUUID(),
        sets: [{ exerciseId: benchId, reps: 8, weight: 60 }],
      });

      expect(result.isError).toBe(true);
      expect(result.text).toMatch(/not found/i);
      expect(await fingerprint(mine)).toBe(before);
    });

    it("the user's own planning and skipped workouts", async () => {
      const u = await newUser('not_editable');
      const [planning] = await db
        .insert(workoutSessions)
        .values({ userId: u.userId, sessionKey: 'prepared_in_app', status: 'planning' })
        .returning();
      const [skipped] = await db
        .insert(workoutSessions)
        .values({
          userId: u.userId,
          sessionKey: 'skipped_day',
          status: 'skipped',
          startedAt: new Date(`${YESTERDAY}T12:00:00.000Z`),
        })
        .returning();

      for (const id of [planning!.id, skipped!.id]) {
        const before = await fingerprint(id);
        const result = await u.call('log_sets', {
          workoutId: id,
          sets: [{ exerciseId: benchId, reps: 8, weight: 60 }],
        });
        expect(result.isError).toBe(true);
        expect(result.text).toMatch(/not found/i);
        expect(await fingerprint(id)).toBe(before);
      }
      expect((await workoutRow(planning!.id)).status).toBe('planning');
      expect((await workoutRow(skipped!.id)).status).toBe('skipped');
    });
  });

  it('workout scope ignores a workoutId argument: the set lands in the active workout only', async () => {
    const u = await newUser('active_scope');
    const yesterday = await completedBench(u, YESTERDAY, [60]);
    const active = await service.startSession(u.userId, {});
    const yesterdayBefore = await fingerprint(yesterday);
    const tools = buildSetTools({ scope: { kind: 'active', userId: u.userId, workoutId: active.id }, deps });

    const result = await callTool(tools, 'log_sets', {
      workoutId: yesterday,
      sets: [{ exerciseId: benchId, reps: 8, weight: 64 }],
    });
    const edit = await callTool(tools, 'edit_set', {
      workoutId: yesterday,
      exerciseId: squatId,
      setNumber: 1,
      reps: 3,
    });

    expect(result.isError).toBe(false);
    expect(await setsOf(active.id, benchId)).toEqual([{ n: 1, weight: 64 }]);
    expect(edit.isError).toBe(true);
    expect(await fingerprint(yesterday)).toBe(yesterdayBefore);
    expect((await workoutRow(active.id)).status).toBe('in_progress');
  });

  it('start_workout then log_sets on the new workout id, in one turn (SPL-06)', async () => {
    const u = await newUser('start_and_log');
    const start = buildStartWorkoutTools({
      userId: u.userId,
      deps: { ...deps, workoutPlanRepository: new WorkoutPlanRepository() },
    });

    const started = await callTool(start, 'start_workout', {
      sessionKey: 'legs_now',
      sessionName: 'Legs now',
      reasoning: 'The user is already at the squat rack.',
      exercises: [
        { exerciseId: squatId, exerciseName: 'Barbell Back Squat', targetSets: 3, targetReps: '5', restSeconds: 180 },
      ],
      estimatedDuration: 30,
    });
    expect(started.isError).toBe(false);
    const [workout, ...others] = await db.select().from(workoutSessions).where(eq(workoutSessions.userId, u.userId));
    expect(others).toEqual([]);
    expect(started.text).toContain(workout!.id);

    const logged = await u.call('log_sets', {
      workoutId: workout!.id,
      sets: [
        { exerciseId: squatId, reps: 5, weight: 80 },
        { exerciseId: squatId, reps: 5, weight: 85 },
      ],
    });

    expect(logged.isError).toBe(false);
    expect(await setsOf(workout!.id, squatId)).toEqual([
      { n: 1, weight: 80 },
      { n: 2, weight: 85 },
    ]);
    expect((await workoutRow(workout!.id)).status).toBe('in_progress');
    expect(logged.text).toContain(`Barbell Back Squat [exercise id: ${squatId}]`);
    expect(logged.text).not.toContain('retro');
  });

  it('get_history in coach mode: completed performances newest first, only the caller’s (EX-03)', async () => {
    const u = await newUser('history');
    const other = await newUser('history_other');
    await completedBench(u, TWO_DAYS_AGO, [70]);
    await completedBench(u, YESTERDAY, [77]);
    await completedBench(other, YESTERDAY, [99]);
    const live = await service.startSession(u.userId, {});
    await service.logSetWithContext(live.id, {
      exerciseId: benchId,
      setData: { type: 'strength', reps: 8, weight: 95, weightUnit: 'kg' },
    });

    const result = await u.call('get_history', { exerciseId: benchId });

    expect(result.isError).toBe(false);
    expect(result.text).toContain('last 2 performance(s)');
    expect(result.text.indexOf('77 kg')).toBeGreaterThan(-1);
    expect(result.text.indexOf('77 kg')).toBeLessThan(result.text.indexOf('70 kg'));
    expect(noIds(result.text)).not.toContain('99');
    expect(noIds(result.text)).not.toContain('95');

    const none = await u.call('get_history', { exerciseId: squatId });
    expect(none.isError).toBe(false);
    expect(none.text).toContain('no completed record');
  });

  it('a set of an exercise id that is not in the catalog is refused and the completed workout is untouched', async () => {
    const u = await newUser('bad_exercise');
    const yesterday = await completedBench(u, YESTERDAY, [60]);
    const before = await fingerprint(yesterday);

    const result = await u.call('log_sets', {
      workoutId: yesterday,
      sets: [{ exerciseId: randomUUID(), reps: 8, weight: 60 }],
    });

    expect(result.isError).toBe(true);
    expect(await fingerprint(yesterday)).toBe(before);
  });
});
