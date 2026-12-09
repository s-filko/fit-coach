import { SetNotFoundError } from '@domain/training/errors';
import type { SessionSet } from '@domain/training/types';

import { createMocks, makeExerciseWithDetails, makeSession, makeSessionSet } from './training-service-test-support';

// claude-runtime-r1 T3 (AC-CR1-3): a set is addressed by exercise id + set number.

const EX_ID = 'd8794819-ffc6-4d08-8336-d9bedc4e554a';

const setup = (weightMode: 'required' | 'none' = 'required') => {
  const { trainingService, mockSessionRepo, mockSessionSetRepo, mockExerciseRepo } = createMocks();
  const sets = [
    makeSessionSet({
      id: 'set-1',
      setNumber: 1,
      setData: { type: 'strength', reps: 10, weight: 50, weightUnit: 'kg' },
    }),
    makeSessionSet({ id: 'set-2', setNumber: 2, setData: { type: 'functional_reps', reps: 12 } }),
    makeSessionSet({
      id: 'set-3',
      setNumber: 3,
      setData: { type: 'strength', reps: 8, weight: 60, weightUnit: 'kg' },
    }),
  ];
  const row = makeExerciseWithDetails({ exerciseId: EX_ID, sets });
  row.exercise.weightMode = weightMode;
  mockSessionRepo.findByIdWithDetails.mockResolvedValue(makeSession([row]));
  mockSessionSetRepo.update.mockImplementation(
    async (id, patch) => ({ ...sets.find(s => s.id === id)!, ...patch }) as SessionSet,
  );
  return { trainingService, mockSessionSetRepo, mockExerciseRepo, mockSessionRepo };
};

describe('AC-CR1-3 — TrainingService.updateSet', () => {
  it('updates a middle set and leaves the others alone', async () => {
    const { trainingService, mockSessionSetRepo } = setup();

    const result = await trainingService.updateSet('session-1', EX_ID, 2, { reps: 15, rpe: 8 });

    expect(mockSessionSetRepo.update).toHaveBeenCalledTimes(1);
    expect(mockSessionSetRepo.update).toHaveBeenCalledWith(
      'set-2',
      expect.objectContaining({ setData: { type: 'functional_reps', reps: 15 }, rpe: 8 }),
    );
    expect(result.setNumber).toBe(2);
    expect(result.before.setData).toEqual({ type: 'functional_reps', reps: 12 });
  });

  it('keeps the weight-mode contract: a weight on a reps-only set makes it a strength set', async () => {
    const { trainingService, mockSessionSetRepo } = setup();

    await trainingService.updateSet('session-1', EX_ID, 2, { weight: 20 });

    expect(mockSessionSetRepo.update).toHaveBeenCalledWith(
      'set-2',
      expect.objectContaining({ setData: { type: 'strength', reps: 12, weight: 20, weightUnit: 'kg' } }),
    );
  });

  it('turns a strength set into functional_reps on weight 0', async () => {
    const { trainingService, mockSessionSetRepo } = setup();

    await trainingService.updateSet('session-1', EX_ID, 1, { weight: 0 });

    expect(mockSessionSetRepo.update).toHaveBeenCalledWith(
      'set-1',
      expect.objectContaining({ setData: { type: 'functional_reps', reps: 10 } }),
    );
  });

  it('rejects an unknown set number with SetNotFoundError and writes nothing', async () => {
    const { trainingService, mockSessionSetRepo } = setup();

    await expect(trainingService.updateSet('session-1', EX_ID, 9, { reps: 5 })).rejects.toBeInstanceOf(
      SetNotFoundError,
    );
    expect(mockSessionSetRepo.update).not.toHaveBeenCalled();
  });

  it('keeps the weight-mode contract: a weight on an exercise without load is not stored', async () => {
    const { trainingService, mockSessionSetRepo } = setup('none');

    await trainingService.updateSet('session-1', EX_ID, 2, { weight: 20, reps: 14 });

    expect(mockSessionSetRepo.update).toHaveBeenCalledWith(
      'set-2',
      expect.objectContaining({ setData: { type: 'functional_reps', reps: 14 } }),
    );
  });

  it('rejects an exercise that is not in the session and writes nothing', async () => {
    const { trainingService, mockSessionSetRepo } = setup();

    await expect(
      trainingService.updateSet('session-1', '0b6c7c43-6a2e-4c1e-9d55-3f1a2b9e8c10', 1, { reps: 5 }),
    ).rejects.toThrow(/not found in session/);
    expect(mockSessionSetRepo.update).not.toHaveBeenCalled();
  });
});

// updateSet and deleteSet share one session / exercise / set lookup: both refuse the same three ways, with the same
// texts, and write nothing.
describe('AC-CR1-3 — updateSet and deleteSet refuse alike (session, exercise, set)', () => {
  const OTHER_EX = '0b6c7c43-6a2e-4c1e-9d55-3f1a2b9e8c10';
  const methods = [
    [
      'updateSet',
      (s: ReturnType<typeof setup>['trainingService'], ex: string, n: number) =>
        s.updateSet('session-1', ex, n, { reps: 5 }),
    ],
    [
      'deleteSet',
      (s: ReturnType<typeof setup>['trainingService'], ex: string, n: number) => s.deleteSet('session-1', ex, n),
    ],
  ] as const;
  const nothingWritten = (repo: ReturnType<typeof setup>['mockSessionSetRepo']): void => {
    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.deleteById).not.toHaveBeenCalled();
  };

  it.each(methods)('%s: an unknown session is "Session not found"', async (_name, call) => {
    const { trainingService, mockSessionSetRepo, mockSessionRepo } = setup();
    mockSessionRepo.findByIdWithDetails.mockResolvedValue(null);

    await expect(call(trainingService, EX_ID, 1)).rejects.toThrow(new Error('Session not found'));
    nothingWritten(mockSessionSetRepo);
  });

  it.each(methods)('%s: an exercise not in the session names the exercise and the session', async (_name, call) => {
    const { trainingService, mockSessionSetRepo } = setup();

    await expect(call(trainingService, OTHER_EX, 1)).rejects.toThrow(
      new Error(`Exercise ${OTHER_EX} not found in session session-1`),
    );
    nothingWritten(mockSessionSetRepo);
  });

  it.each(methods)('%s: an unknown set number is SetNotFoundError', async (_name, call) => {
    const { trainingService, mockSessionSetRepo } = setup();

    const err = await call(trainingService, EX_ID, 9).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SetNotFoundError);
    expect((err as Error).message).toBe(`Set 9 not found for exercise ${EX_ID} in session session-1`);
    nothingWritten(mockSessionSetRepo);
  });
});
