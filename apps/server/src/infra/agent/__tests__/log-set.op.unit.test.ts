/**
 * `logSetOp`:
 * - the database-failure reply (claude-runtime-r1 T13a, rule 3): it states what happened — the set was not saved
 *   because of a database error — and, like `edit_set` and `delete_set`, carries no instruction to retry;
 * - the run clock (INV-CONV-010, AC-CR1-8a): `ctx.now` is the moment the retro-log decision (BR-TRAINING-049, BUG-043)
 *   is taken against, never the wall clock.
 */
import type { ITrainingService } from '@domain/training/ports';
import {
  makeExerciseWithDetails,
  makeSession,
  makeSessionSet,
} from '@domain/training/services/__tests__/training-service-test-support';
import { RETRO_SET_OFFSET_MS } from '@domain/training/session-timing';

import { logSetOp } from '@infra/agent/ops/log-set.op';

/** A fixed run clock, unrelated to the wall clock. */
const NOW = new Date('2026-12-06T10:00:00.000Z');

describe('AC-CR1-13a — logSetOp — a database failure is reported as a plain fact', () => {
  it('a Postgres-coded failure is a system error that says the set was not saved, and nothing more', async () => {
    const connectionLost = Object.assign(new Error('terminating connection due to administrator command'), {
      code: '57P01',
    });
    const trainingService = {
      getSessionDetails: async () => {
        throw connectionLost;
      },
    } as unknown as ITrainingService;

    const outcome = await logSetOp(
      { trainingService },
      { userId: 'user-1', sessionId: 'session-1', now: NOW },
      { exerciseId: '9b39b2e2-6a32-4756-acbd-223d6c7e564b', reps: 5, weight: 100 },
    );

    expect(outcome).toEqual({
      ok: false,
      kind: 'system_error',
      message: 'Could not save the set — a database error occurred.',
    });
  });
});

describe('AC-CR1-8a — logSetOp — the retro-log decision is taken at the run clock (INV-CONV-010)', () => {
  const EX_ID = 'd8794819-ffc6-4d08-8336-d9bedc4e554a';

  /** An in-progress session holding one set, last active at `lastActivityAt`; the service records the log call. */
  const world = (lastActivityAt: Date) => {
    const session = {
      ...makeSession([makeExerciseWithDetails({ exerciseId: EX_ID, sets: [makeSessionSet({ setNumber: 1 })] })]),
      lastActivityAt,
      updatedAt: lastActivityAt,
      createdAt: new Date(lastActivityAt.getTime() - 30 * 60_000),
    };
    const logSetWithContext = jest.fn(async () => ({
      set: makeSessionSet({ setNumber: 2, sessionExerciseId: 'se-default' }),
      setNumber: 2,
      autoCompleted: undefined,
    }));
    const trainingService = {
      getSessionDetails: async () => session,
      logSetWithContext,
    } as unknown as ITrainingService;
    return { trainingService, logSetWithContext };
  };
  const logAt = (trainingService: ITrainingService, now: Date) =>
    logSetOp(
      { trainingService },
      { userId: 'user-1', sessionId: 'session-1', now },
      { exerciseId: EX_ID, reps: 5, weight: 100 },
    );

  it('a session idle 30 min at the run clock is live, though the wall clock is years later', async () => {
    const now = new Date('2020-01-01T10:30:00.000Z');
    const { trainingService, logSetWithContext } = world(new Date('2020-01-01T10:00:00.000Z'));

    const outcome = await logAt(trainingService, now);

    expect(outcome.ok).toBe(true);
    expect(logSetWithContext).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ createdAt: undefined, skipActivityUpdate: false }),
    );
    expect((outcome as { summary: string }).summary).not.toContain('retro-logged');
  });

  it('a session idle 3 h at the run clock is retro-logged, though the wall clock is long before it', async () => {
    const lastActivityAt = new Date('2099-01-01T10:00:00.000Z');
    const { trainingService, logSetWithContext } = world(lastActivityAt);

    const outcome = await logAt(trainingService, new Date('2099-01-01T13:00:00.000Z'));

    expect(outcome.ok).toBe(true);
    expect(logSetWithContext).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        createdAt: new Date(lastActivityAt.getTime() + RETRO_SET_OFFSET_MS),
        skipActivityUpdate: true,
      }),
    );
    expect((outcome as { summary: string }).summary).toContain('retro-logged');
  });
});
