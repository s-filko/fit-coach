/**
 * claude-runtime-r1 T6b (AC-CR1-6b): the context loaders over the real test database, rendered into the opening
 * message of a coach and a workout session. Dates are explicit; "now" is pinned.
 */
import type { EpisodeNote, IEpisodeNoteSource } from '@domain/conversation/episode-note';
import type { WorkoutPlanJson } from '@domain/training/types';

import { loadCoachContext, loadWorkoutContext } from '@infra/agent/context/load-context';
import { renderOpeningContext } from '@infra/ai/prompts/agent/context';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import { WorkoutPlanRepository } from '@infra/db/repositories/workout-plan.repository';

import { buildRealTrainingService } from '../../../helpers/training-service';
import { createTestUserData } from '../../../shared/test-factories';
import { createSessionSeeder } from '../session-seed';

const NOW = new Date('2026-12-06T10:00:00.000Z'); // Sunday

describe('agent context loaders (AC-CR1-6b)', () => {
  const { service, userRepo, exerciseRepo, sessionRepo, sessionExerciseRepo, sessionSetRepo } =
    buildRealTrainingService();
  const userFacts = new UserFactsRepository();
  const workoutPlanRepo = new WorkoutPlanRepository();
  const noteRows: EpisodeNote[] = [
    {
      mode: 'coach',
      closedAt: new Date('2026-12-05T18:00:00.000Z'),
      note: {
        topics: ['shoulder soreness'],
        decisions: [],
        userState: [],
        trainingFeedback: [],
        openItems: ['ask about the shoulder'],
      },
    },
  ];
  const episodeNotes: IEpisodeNoteSource = { findRecentNotes: async (_userId, limit) => noteRows.slice(-limit) };
  const exerciseIds = new Map<string, string>();

  beforeAll(async () => {
    const all = await exerciseRepo.findAll();
    for (const name of ['Barbell Back Squat', 'Barbell Bench Press']) {
      const found = all.find(e => e.name === name);
      if (!found) {
        throw new Error(`Seed exercise "${name}" not found`);
      }
      exerciseIds.set(name, found.id);
    }
  });

  const world = async (label: string) => {
    const user = await userRepo.create(
      createTestUserData({ username: `agent_ctx_${label}_${Date.now()}`, firstName: 'Alex', languageCode: 'ru' }),
    );
    await userRepo.updateProfileData(user.id, { timezone: 'UTC', age: 30, fitnessLevel: 'intermediate' });
    const seed = createSessionSeeder({ userId: user.id, exerciseIds, sessionExerciseRepo, sessionSetRepo });
    return { userId: user.id, seed };
  };

  const squats = (weight: number) => ({ name: 'Barbell Back Squat', sets: [{ reps: 8, weight }] });

  it('coach: facts, plan, the last real workouts with ids, notes; an empty workout is not a recent one', async () => {
    const w = await world('coach');
    const bench = exerciseIds.get('Barbell Bench Press')!;
    const planJson: WorkoutPlanJson = {
      goal: 'Strength',
      trainingStyle: 'Upper-Lower',
      targetMuscleGroups: ['chest'],
      recoveryGuidelines: {
        majorMuscleGroups: { minRestDays: 2, maxRestDays: 4 },
        smallMuscleGroups: { minRestDays: 1, maxRestDays: 3 },
        highIntensity: { minRestDays: 3 },
        customRules: [],
      },
      sessionTemplates: [
        {
          key: 'upper_a',
          name: 'Upper A',
          focus: 'chest',
          energyCost: 'medium',
          estimatedDuration: 60,
          exercises: [
            {
              exerciseId: bench,
              exerciseName: 'Barbell Bench Press',
              energyCost: 'medium',
              targetSets: 4,
              targetReps: '8-10',
              restSeconds: 120,
              estimatedDuration: 10,
            },
          ],
        },
      ],
      progressionRules: ['Add 2.5 kg when every set is at the top of the range'],
    };
    await workoutPlanRepo.createActiveReplacingOthers(w.userId, { name: 'Upper-Lower', planJson });
    await userFacts.rememberFact(
      w.userId,
      {
        category: 'physical_constraint',
        fact: 'Left knee pain on deep squats',
        muscleGroup: 'knee',
        durability: 'long_term',
        reviewInDays: 60,
      },
      NOW,
    );
    const older = await w.seed('completed', { key: 'lower_a', date: '2026-12-02', exercises: [squats(100)] });
    const newer = await w.seed('completed', { key: 'upper_a', date: '2026-12-04', exercises: [squats(105)] });
    await w.seed('completed', { key: 'empty', date: '2026-12-05' });

    const data = await loadCoachContext(
      { userFacts, workoutPlanRepo, workoutSessionRepo: sessionRepo, episodeNotes },
      { userId: w.userId, now: NOW },
    );
    expect(data.recentWorkouts.map(s => s.id)).toEqual([newer, older]);
    expect(data.notes).toEqual(noteRows);

    const user = (await userRepo.getById(w.userId))!;
    const out = renderOpeningContext({
      mode: 'coach',
      data,
      user,
      now: NOW,
      gapMs: null,
      dueForReview: [],
      userText: 'what today?',
    });
    expect(out).toContain('Language: ru');
    expect(out).toContain('Left knee pain on deep squats (knee)');
    expect(out).toContain(`[ID:${bench}] Barbell Bench Press: 4x8-10`);
    expect(out).toContain(`- 2 days ago, Friday Dec 4 — workout id ${newer} — upper_a`);
    expect(out).toContain('  Barbell Back Squat: 8×105');
    expect(out).toContain(`workout id ${older}`);
    expect(out).not.toContain('empty');
    expect(out).toContain('coach (yesterday): Topics: shoulder soreness. Open items: ask about the shoulder.');
    expect(out.endsWith('</context>\n\nwhat today?')).toBe(true);
  });

  it("coach: another user's workouts, plan and facts are not loaded", async () => {
    const mine = await world('mine');
    const other = await world('other');
    await other.seed('completed', { key: 'other_a', date: '2026-12-04', exercises: [squats(200)] });
    await userFacts.rememberFact(
      other.userId,
      { category: 'physical_constraint', fact: 'Other user back pain', muscleGroup: 'back', durability: 'long_term' },
      NOW,
    );

    const data = await loadCoachContext(
      { userFacts, workoutPlanRepo, workoutSessionRepo: sessionRepo, episodeNotes },
      { userId: mine.userId, now: NOW },
    );
    expect(data.recentWorkouts).toEqual([]);
    expect(data.facts).toEqual([]);
    expect(data.activePlan).toBeNull();
  });

  it('workout: today, history of the plan exercises and the facts, rendered in the opening message', async () => {
    const w = await world('workout');
    await userFacts.rememberFact(
      w.userId,
      {
        category: 'physical_constraint',
        fact: 'Left knee pain on deep squats',
        muscleGroup: 'knee',
        durability: 'long_term',
        reviewInDays: 60,
      },
      NOW,
    );
    await w.seed('completed', { key: 'lower_a', date: '2026-12-02', exercises: [squats(100)] });
    const todayId = await w.seed('in_progress', {
      key: 'lower_b',
      date: '2026-12-06',
      exercises: [squats(110)],
      plan: [{ name: 'Barbell Back Squat', targetSets: 3, targetReps: '8' }, { name: 'Barbell Bench Press' }],
    });
    const session = (await service.getSessionDetails(todayId))!;

    const data = await loadWorkoutContext(
      { exerciseRepository: exerciseRepo, workoutSessionRepo: sessionRepo, userFacts },
      { userId: w.userId, session, now: NOW, coachReplied: false },
    );
    expect(data.history.map(h => h.exerciseName)).toEqual(['Barbell Back Squat', 'Barbell Bench Press']);
    expect(data.lastWorkout?.exerciseNames).toEqual(['Barbell Back Squat']);

    const user = (await userRepo.getById(w.userId))!;
    const out = renderOpeningContext({
      mode: 'workout',
      data,
      user,
      now: NOW,
      gapMs: null,
      dueForReview: [],
      userText: 'ready',
    });
    expect(out).toContain('# Profile\n- Alex, intermediate\n- Left knee pain on deep squats');
    expect(out).toContain('# Today (sets as reps×kg)');
    expect(out).toContain('Previous workout: 4 days ago, Wednesday Dec 2 — Barbell Back Squat.');
    expect(out).toContain('Barbell Back Squat');
    expect(out).toContain('8×110');
    expect(out).toContain('# History (before today)');
    expect(out).toContain('8×100');
    expect(out).toContain('Check-in: ask how the knee is today');
    expect(out).toContain('NOW (');
  });

  it("workout: another user's history and facts are not loaded", async () => {
    const mine = await world('workout_mine');
    const other = await world('workout_other');
    await other.seed('completed', { key: 'lower_a', date: '2026-12-03', exercises: [squats(205)] });
    await userFacts.rememberFact(
      other.userId,
      { category: 'physical_constraint', fact: 'Other user hip pain', muscleGroup: 'hips', durability: 'long_term' },
      NOW,
    );
    const todayId = await mine.seed('in_progress', {
      key: 'lower_b',
      date: '2026-12-06',
      exercises: [],
      plan: [{ name: 'Barbell Back Squat', targetSets: 3, targetReps: '8' }],
    });
    const session = (await service.getSessionDetails(todayId))!;

    const data = await loadWorkoutContext(
      { exerciseRepository: exerciseRepo, workoutSessionRepo: sessionRepo, userFacts },
      { userId: mine.userId, session, now: NOW, coachReplied: false },
    );

    expect(data.lastWorkout).toBeNull();
    expect(data.profileFacts).toEqual([]);
    expect(JSON.stringify(data.history)).not.toContain('205');
  });
});
