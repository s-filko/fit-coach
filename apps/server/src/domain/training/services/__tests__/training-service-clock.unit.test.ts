/**
 * INV-TRAINING-007 (claude-runtime-r1: the run clock extended to the training domain): `TrainingService` takes its
 * clock as the last constructor argument (`now: () => Date`), and every domain timestamp it decides comes from it — the
 * session start, the begin moment, the default completion, the late-start re-anchor (BUG-043), the activity touch of a
 * logged set and the timeout cutoff of the auto-close (INV-TRAINING-005). The repository stores the times it is given
 * (`create(userId, dto, at)`, `updateActivity(sessionId, at)`).
 *
 * The run clock here is years before the wall clock, so any reading of the wall clock shows up as a wrong time.
 */
import type { EnsureExerciseResult } from '@domain/training/ports';
import { SESSION_TIMEOUT_MS } from '@domain/training/session-timing';
import type { WorkoutSession } from '@domain/training/types';

import {
  createMocks,
  makeExerciseWithDetails,
  makeSession,
  makeSessionExercise,
  makeSessionSet,
} from './training-service-test-support';

const NOW = new Date('2020-01-01T10:00:00.000Z');
const MIN = 60_000;
const at = (offsetMs: number): Date => new Date(NOW.getTime() + offsetMs);

const build = () => {
  const mocks = createMocks({ now: () => NOW });
  mocks.mockSessionRepo.findTimedOut.mockResolvedValue([]);
  mocks.mockSessionRepo.findActiveByUserId.mockResolvedValue(null);
  mocks.mockSessionRepo.update.mockImplementation(
    async (id, patch) => ({ ...makeSession(), id, ...patch }) as WorkoutSession,
  );
  return mocks;
};

describe('INV-TRAINING-007, AC-CR1-8a — TrainingService runs on its injected clock', () => {
  it('startSession creates the row at the clock and starts it then', async () => {
    const { trainingService, mockSessionRepo } = build();
    mockSessionRepo.create.mockImplementation(
      async () => ({ ...makeSession(), id: 'session-new', createdAt: NOW, lastActivityAt: NOW }) as WorkoutSession,
    );

    await trainingService.startSession('user-1', { status: 'in_progress' } as never);

    expect(mockSessionRepo.create).toHaveBeenCalledWith('user-1', expect.anything(), NOW);
    expect(mockSessionRepo.update).toHaveBeenCalledWith(
      'session-new',
      expect.objectContaining({ status: 'in_progress', startedAt: NOW }),
    );
  });

  it('beginSession stamps the start and the activity at the clock (BR-TRAINING-008)', async () => {
    const { trainingService, mockSessionRepo } = build();
    mockSessionRepo.findById.mockResolvedValue({
      ...makeSession(),
      status: 'planning',
      startedAt: null,
      createdAt: at(-5 * 60 * MIN),
    } as WorkoutSession);

    await trainingService.beginSession('session-1');

    expect(mockSessionRepo.update).toHaveBeenCalledWith('session-1', {
      status: 'in_progress',
      startedAt: NOW,
      lastActivityAt: NOW,
    });
  });

  it('the auto-close cutoff of getActiveSession is the clock minus the timeout', async () => {
    const { trainingService, mockSessionRepo } = build();
    mockSessionRepo.findRecentByUserIdWithDetails.mockResolvedValue([]);
    const cutoff = at(-SESSION_TIMEOUT_MS);

    await trainingService.getActiveSession('user-1');

    expect(mockSessionRepo.findTimedOut).toHaveBeenCalledWith('user-1', cutoff);
    expect(mockSessionRepo.autoCloseTimedOut).toHaveBeenCalledWith('user-1', cutoff);
  });

  it('the auto-close cutoff before a new planning session is the clock minus the timeout', async () => {
    const { trainingService, mockSessionRepo } = build();
    mockSessionRepo.create.mockResolvedValue({ ...makeSession(), status: 'planning' } as WorkoutSession);

    await trainingService.startSession('user-1', { status: 'planning' } as never);

    expect(mockSessionRepo.autoCloseTimedOut).toHaveBeenCalledWith('user-1', at(-SESSION_TIMEOUT_MS));
  });

  it('a logged set touches the activity at the clock', async () => {
    const { trainingService, mockSessionRepo, mockSessionExerciseRepo, mockSessionSetRepo } = build();
    mockSessionExerciseRepo.findById.mockResolvedValue(makeSessionExercise({ id: 'se-1', sessionId: 'session-1' }));
    mockSessionSetRepo.create.mockResolvedValue(makeSessionSet({ setNumber: 2 }));

    await trainingService.logSet('se-1', { setData: { type: 'strength', reps: 8, weight: 60, weightUnit: 'kg' } });

    expect(mockSessionRepo.updateActivity).toHaveBeenCalledWith('session-1', NOW);
  });

  it('completeSession without a completion time completes at the clock', async () => {
    const { trainingService, mockSessionRepo } = build();
    mockSessionRepo.findByIdWithDetails.mockResolvedValue({ ...makeSession([]), startedAt: at(-30 * MIN) });

    await trainingService.completeSession('session-1');

    expect(mockSessionRepo.complete).toHaveBeenCalledWith('session-1', NOW, 30);
  });

  describe('BUG-043 late start: the first live set of an idle empty workout re-anchors its start', () => {
    const lateStartWorld = (lastActivityAt: Date) => {
      const mocks = build();
      mocks.mockSessionRepo.findByIdWithDetails.mockResolvedValue({
        ...makeSession([makeExerciseWithDetails({ id: 'se-1', sets: [] })]),
        startedAt: lastActivityAt,
        lastActivityAt,
        updatedAt: lastActivityAt,
        createdAt: lastActivityAt,
      });
      mocks.mockExerciseRepo.findById.mockResolvedValue(null);
      const ensured: EnsureExerciseResult = { exercise: makeSessionExercise({ id: 'se-1', status: 'in_progress' }) };
      jest.spyOn(mocks.trainingService, 'ensureCurrentExercise').mockResolvedValue(ensured);
      jest.spyOn(mocks.trainingService, 'logSet').mockResolvedValue(makeSessionSet({ setNumber: 1 }));
      return mocks;
    };
    const logFirstSet = (service: ReturnType<typeof build>['trainingService']) =>
      service.logSetWithContext('session-1', {
        exerciseId: 'd8794819-ffc6-4d08-8336-d9bedc4e554a',
        setData: { type: 'strength', reps: 8, weight: 60, weightUnit: 'kg' },
      });

    it('idle past the timeout at the clock: the start moves to the clock', async () => {
      const { trainingService, mockSessionRepo } = lateStartWorld(at(-3 * 60 * MIN));

      await logFirstSet(trainingService);

      expect(mockSessionRepo.update).toHaveBeenCalledWith('session-1', { startedAt: NOW });
    });

    it('idle 30 min at the clock: not a late start, the start stays (the wall clock is years later)', async () => {
      const { trainingService, mockSessionRepo } = lateStartWorld(at(-30 * MIN));

      await logFirstSet(trainingService);

      expect(mockSessionRepo.update).not.toHaveBeenCalledWith(
        'session-1',
        expect.objectContaining({ startedAt: expect.anything() }),
      );
    });
  });
});
