/**
 * The database-failure reply of `logSetOp` (claude-runtime-r1 T13a, rule 3): it states what happened — the set was
 * not saved because of a database error — and, like `edit_set` and `delete_set`, carries no instruction to retry.
 */
import type { ITrainingService } from '@domain/training/ports';

import { logSetOp } from '@infra/agent/ops/log-set.op';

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
      { userId: 'user-1', sessionId: 'session-1' },
      { exerciseId: '9b39b2e2-6a32-4756-acbd-223d6c7e564b', reps: 5, weight: 100 },
    );

    expect(outcome).toEqual({
      ok: false,
      kind: 'system_error',
      message: 'Could not save the set — a database error occurred.',
    });
  });
});
