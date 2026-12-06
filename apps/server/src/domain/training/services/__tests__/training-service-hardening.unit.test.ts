/**
 * RED tests for ADR-0011: TrainingService hardening.
 *
 * Phase 1: ensureCurrentExercise auto-complete on exercise switch.
 * Phase 2: deleteLastSets, updateLastSet methods.
 *
 * WHY RED:
 *   1.3 — ensureCurrentExercise does NOT close the previous exercise → assertions fail
 *   2.1 — deleteLastSets method does not exist → toHaveProperty fails
 *   2.2 — updateLastSet method does not exist → toHaveProperty fails
 */

import type { SessionExercise, WorkoutSessionWithDetails } from '@domain/training/types';

import { createMocks, makeExerciseWithDetails, makeSession, makeSessionSet } from './training-service-test-support';

// ---------------------------------------------------------------------------
// Phase 1.3: ensureCurrentExercise auto-complete on switch
// ---------------------------------------------------------------------------

describe('TrainingService.ensureCurrentExercise — auto-complete on switch (ADR-0011 Fix 1.3)', () => {
  it('should auto-complete current exercise (with sets) when switching to a different exerciseId', async () => {
    const { trainingService, mockSessionRepo, mockSessionExerciseRepo } = createMocks();

    const exerciseA = makeExerciseWithDetails({
      id: 'se-A',
      exerciseId: 'd8794819-ffc6-4d08-8336-d9bedc4e554a',
      status: 'in_progress',
      sets: [makeSessionSet({ sessionExerciseId: 'se-A', setNumber: 1 })],
      exercise: {
        id: 'd8794819-ffc6-4d08-8336-d9bedc4e554a',
        name: 'Bench Press',
        category: 'compound',
        equipment: 'barbell',
        weightMode: 'required',
        exerciseType: 'strength',
        description: null,
        energyCost: 'high',
        complexity: 'intermediate',
        typicalDurationMinutes: 15,
        requiresSpotter: true,
        imageUrl: null,
        videoUrl: null,
        createdAt: new Date(),
        muscleGroups: [],
      },
    });

    const exerciseB = makeExerciseWithDetails({
      id: 'se-B',
      exerciseId: '9b39b2e2-6a32-4756-acbd-223d6c7e564b',
      status: 'pending',
      exercise: {
        id: '9b39b2e2-6a32-4756-acbd-223d6c7e564b',
        name: 'Bicep Curl',
        category: 'isolation',
        equipment: 'dumbbell',
        weightMode: 'required',
        exerciseType: 'strength',
        description: null,
        energyCost: 'medium',
        complexity: 'beginner',
        typicalDurationMinutes: 10,
        requiresSpotter: false,
        imageUrl: null,
        videoUrl: null,
        createdAt: new Date(),
        muscleGroups: [],
      },
    });

    mockSessionRepo.findByIdWithDetails.mockResolvedValue(makeSession([exerciseA, exerciseB]));
    mockSessionExerciseRepo.update.mockImplementation(
      async (id, updates) =>
        ({
          ...(id === 'se-A' ? exerciseA : exerciseB),
          ...updates,
        }) as unknown as SessionExercise,
    );

    await trainingService.ensureCurrentExercise('session-1', { exerciseId: '9b39b2e2-6a32-4756-acbd-223d6c7e564b' });

    // Exercise A must be closed as 'completed' (it has 1 set)
    expect(mockSessionExerciseRepo.update).toHaveBeenCalledWith('se-A', { status: 'completed' });
  });

  it('should auto-skip current exercise (with 0 sets) when switching', async () => {
    const { trainingService, mockSessionRepo, mockSessionExerciseRepo } = createMocks();

    const exerciseA = makeExerciseWithDetails({
      id: 'se-A',
      exerciseId: 'd8794819-ffc6-4d08-8336-d9bedc4e554a',
      status: 'in_progress',
      sets: [], // 0 sets → should be skipped
    });

    const exerciseB = makeExerciseWithDetails({
      id: 'se-B',
      exerciseId: '9b39b2e2-6a32-4756-acbd-223d6c7e564b',
      status: 'pending',
    });

    mockSessionRepo.findByIdWithDetails.mockResolvedValue(makeSession([exerciseA, exerciseB]));
    mockSessionExerciseRepo.update.mockImplementation(
      async (id, updates) =>
        ({
          ...(id === 'se-A' ? exerciseA : exerciseB),
          ...updates,
        }) as unknown as SessionExercise,
    );

    await trainingService.ensureCurrentExercise('session-1', { exerciseId: '9b39b2e2-6a32-4756-acbd-223d6c7e564b' });

    // Exercise A must be closed as 'skipped' (0 sets)
    expect(mockSessionExerciseRepo.update).toHaveBeenCalledWith('se-A', { status: 'skipped' });
  });

  it('should return autoCompleted metadata when switching exercises', async () => {
    const { trainingService, mockSessionRepo, mockSessionExerciseRepo } = createMocks();

    const exerciseA = makeExerciseWithDetails({
      id: 'se-A',
      exerciseId: 'd8794819-ffc6-4d08-8336-d9bedc4e554a',
      status: 'in_progress',
      sets: [
        makeSessionSet({ sessionExerciseId: 'se-A', setNumber: 1 }),
        makeSessionSet({ sessionExerciseId: 'se-A', setNumber: 2 }),
        makeSessionSet({ sessionExerciseId: 'se-A', setNumber: 3 }),
      ],
    });

    const exerciseB = makeExerciseWithDetails({
      id: 'se-B',
      exerciseId: '9b39b2e2-6a32-4756-acbd-223d6c7e564b',
      status: 'pending',
    });

    mockSessionRepo.findByIdWithDetails.mockResolvedValue(makeSession([exerciseA, exerciseB]));
    mockSessionExerciseRepo.update.mockImplementation(
      async (id, updates) =>
        ({
          ...(id === 'se-A' ? exerciseA : exerciseB),
          ...updates,
        }) as unknown as SessionExercise,
    );

    const result = await trainingService.ensureCurrentExercise('session-1', {
      exerciseId: '9b39b2e2-6a32-4756-acbd-223d6c7e564b',
    });

    expect(result).toHaveProperty('autoCompleted');
    const ac = (result as { autoCompleted?: Record<string, unknown> }).autoCompleted!;
    expect(ac.exerciseId).toBe('d8794819-ffc6-4d08-8336-d9bedc4e554a');
    expect(ac.exerciseName).toBe('Bench Press');
    expect(ac.setsLogged).toBe(3);
    expect(ac.targetSets).toBe(4);
    expect(ac.targetReps).toBe('8-10');
    expect(Array.isArray(ac.sets)).toBe(true);
    expect((ac.sets as unknown[]).length).toBe(3);
  });

  it('should NOT auto-complete when exerciseId matches current in_progress exercise', async () => {
    const { trainingService, mockSessionRepo, mockSessionExerciseRepo } = createMocks();

    const exerciseA = makeExerciseWithDetails({
      id: 'se-A',
      exerciseId: 'd8794819-ffc6-4d08-8336-d9bedc4e554a',
      status: 'in_progress',
      sets: [makeSessionSet()],
    });

    mockSessionRepo.findByIdWithDetails.mockResolvedValue(makeSession([exerciseA]));

    await trainingService.ensureCurrentExercise('session-1', { exerciseId: 'd8794819-ffc6-4d08-8336-d9bedc4e554a' });

    // Should NOT have called update with 'completed' or 'skipped'
    const completeCalls = mockSessionExerciseRepo.update.mock.calls.filter(
      ([, updates]) =>
        (updates as Partial<SessionExercise>).status === 'completed' ||
        (updates as Partial<SessionExercise>).status === 'skipped',
    );
    expect(completeCalls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// BUG-012: completeSession should close in_progress exercises
// ---------------------------------------------------------------------------

describe('TrainingService.completeSession — closes in_progress exercises (BUG-012)', () => {
  // set-kind plan Task 2 (D7): completeSession loads the session WITH details (sets) now —
  // the mocks below moved from findById/findBySessionId to findByIdWithDetails accordingly.
  it('should complete all in_progress exercises before closing the session', async () => {
    const { trainingService, mockSessionRepo, mockSessionExerciseRepo } = createMocks();

    const session = {
      id: 'session-1',
      userId: 'user-1',
      status: 'in_progress' as const,
      startedAt: new Date(Date.now() - 30 * 60_000),
      completedAt: null,
      durationMinutes: null,
      exercises: [
        { id: 'se-1', status: 'completed', sets: [{}] },
        { id: 'se-2', status: 'in_progress', sets: [{}] },
      ],
    };
    mockSessionRepo.findByIdWithDetails.mockResolvedValue(session as never);
    mockSessionRepo.complete.mockResolvedValue({ ...session, status: 'completed' } as never);

    await trainingService.completeSession('session-1');

    expect(mockSessionExerciseRepo.update).toHaveBeenCalledWith('se-2', { status: 'completed' });
    expect(mockSessionExerciseRepo.update).not.toHaveBeenCalledWith('se-1', expect.anything());
    expect(mockSessionRepo.complete).toHaveBeenCalled();
  });

  it('should not call update when no exercises are in_progress', async () => {
    const { trainingService, mockSessionRepo, mockSessionExerciseRepo } = createMocks();

    const session = {
      id: 'session-1',
      userId: 'user-1',
      status: 'in_progress' as const,
      startedAt: new Date(Date.now() - 30 * 60_000),
      completedAt: null,
      durationMinutes: null,
      exercises: [
        { id: 'se-1', status: 'completed', sets: [{}] },
        { id: 'se-2', status: 'completed', sets: [{}] },
      ],
    };
    mockSessionRepo.findByIdWithDetails.mockResolvedValue(session as never);
    mockSessionRepo.complete.mockResolvedValue({ ...session, status: 'completed' } as never);

    await trainingService.completeSession('session-1');

    expect(mockSessionExerciseRepo.update).not.toHaveBeenCalled();
    expect(mockSessionRepo.complete).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Phase 2.1: deleteLastSets
// ---------------------------------------------------------------------------

describe('TrainingService.deleteLastSets (ADR-0011 Fix 2.1)', () => {
  it('should have deleteLastSets method', () => {
    const { trainingService } = createMocks();

    expect(trainingService).toHaveProperty('deleteLastSets');
  });

  it('should have deleteLastSets as a function', () => {
    const { trainingService } = createMocks();

    expect(typeof (trainingService as unknown as Record<string, unknown>)['deleteLastSets']).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// Phase 2.2: updateLastSet
// ---------------------------------------------------------------------------

describe('TrainingService.updateLastSet (ADR-0011 Fix 2.2)', () => {
  it('should have updateLastSet method', () => {
    const { trainingService } = createMocks();

    expect(trainingService).toHaveProperty('updateLastSet');
  });

  it('should have updateLastSet as a function', () => {
    const { trainingService } = createMocks();

    expect(typeof (trainingService as unknown as Record<string, unknown>)['updateLastSet']).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// Unknown exerciseId guard (2026-09-20: model invented a UUID for an off-plan treadmill warm-up)
// ---------------------------------------------------------------------------

describe('TrainingService.ensureCurrentExercise — exerciseId must exist in the catalog', () => {
  const CATALOG_ID = 'a8658a5d-d2eb-4aeb-a179-92ed8cc2c27e';
  const INVENTED_ID = '780d096a-e1e2-42f2-8d78-2d54ea3d3d0e';

  const createdRow = (exerciseId: string): SessionExercise => ({
    id: 'se-new',
    sessionId: 'session-1',
    exerciseId,
    orderIndex: 0,
    status: 'pending',
    targetSets: null,
    targetReps: null,
    targetWeight: null,
    actualRepsRange: null,
    userFeedback: null,
    createdAt: new Date(),
  });

  it('rejects an id that is not in the session, the plan or the catalog — and changes nothing', async () => {
    const { trainingService, mockSessionRepo, mockSessionExerciseRepo, mockExerciseRepo } = createMocks();
    const current = makeExerciseWithDetails({ id: 'se-A', status: 'in_progress', sets: [makeSessionSet()] });
    mockSessionRepo.findByIdWithDetails.mockResolvedValue(makeSession([current]));
    mockExerciseRepo.findById.mockResolvedValue(null);

    // A plain fact (claude-runtime-r1 T13a, rule 3): which id, and where it was looked for — no instruction.
    await expect(trainingService.ensureCurrentExercise('session-1', { exerciseId: INVENTED_ID })).rejects.toThrow(
      new Error(`Unknown exerciseId ${INVENTED_ID}: not in the exercise catalog, the workout or its plan.`),
    );

    expect(mockExerciseRepo.findById).toHaveBeenCalledWith(INVENTED_ID);
    // The in-progress exercise must NOT be auto-completed by a call that then fails
    expect(mockSessionExerciseRepo.update).not.toHaveBeenCalled();
    expect(mockSessionExerciseRepo.create).not.toHaveBeenCalled();
  });

  it('a set with neither an exercise id nor a name is refused with the plain fact, and changes nothing', async () => {
    const { trainingService, mockSessionRepo, mockSessionExerciseRepo } = createMocks();
    const current = makeExerciseWithDetails({ id: 'se-A', status: 'in_progress', sets: [makeSessionSet()] });
    mockSessionRepo.findByIdWithDetails.mockResolvedValue(makeSession([current]));

    await expect(trainingService.ensureCurrentExercise('session-1', {})).rejects.toThrow(
      new Error('A set needs an exerciseId or an exerciseName; neither was given.'),
    );

    expect(mockSessionExerciseRepo.update).not.toHaveBeenCalled();
    expect(mockSessionExerciseRepo.create).not.toHaveBeenCalled();
  });

  it('creates an ad-hoc session exercise when the id exists in the catalog', async () => {
    const { trainingService, mockSessionRepo, mockSessionExerciseRepo, mockExerciseRepo } = createMocks();
    mockSessionRepo.findByIdWithDetails.mockResolvedValue(makeSession([]));
    mockExerciseRepo.findById.mockResolvedValue({ id: CATALOG_ID } as never);
    mockSessionExerciseRepo.create.mockResolvedValue(createdRow(CATALOG_ID));
    mockSessionExerciseRepo.update.mockResolvedValue(createdRow(CATALOG_ID));

    const result = await trainingService.ensureCurrentExercise('session-1', { exerciseId: CATALOG_ID });

    expect(mockSessionExerciseRepo.create).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ exerciseId: CATALOG_ID }),
    );
    expect(result.exercise.status).toBe('in_progress');
  });

  it('does not query the catalog for an id that comes from the session plan', async () => {
    const { trainingService, mockSessionRepo, mockSessionExerciseRepo, mockExerciseRepo } = createMocks();
    const withPlan = {
      ...makeSession([]),
      sessionPlanJson: { exercises: [{ exerciseId: CATALOG_ID, targetSets: 3, targetReps: '8' }] },
    } as unknown as WorkoutSessionWithDetails;
    mockSessionRepo.findByIdWithDetails.mockResolvedValue(withPlan);
    mockSessionExerciseRepo.create.mockResolvedValue(createdRow(CATALOG_ID));
    mockSessionExerciseRepo.update.mockResolvedValue(createdRow(CATALOG_ID));

    await trainingService.ensureCurrentExercise('session-1', { exerciseId: CATALOG_ID });

    expect(mockExerciseRepo.findById).not.toHaveBeenCalled();
    expect(mockSessionExerciseRepo.create).toHaveBeenCalled();
  });

  it('does not query the catalog for an exercise already in the session', async () => {
    const { trainingService, mockSessionRepo, mockSessionExerciseRepo, mockExerciseRepo } = createMocks();
    const existing = makeExerciseWithDetails({ id: 'se-A', exerciseId: CATALOG_ID, status: 'pending' });
    mockSessionRepo.findByIdWithDetails.mockResolvedValue(makeSession([existing]));
    mockSessionExerciseRepo.update.mockResolvedValue({ ...existing } as unknown as SessionExercise);

    await trainingService.ensureCurrentExercise('session-1', { exerciseId: CATALOG_ID });

    expect(mockExerciseRepo.findById).not.toHaveBeenCalled();
  });
});
