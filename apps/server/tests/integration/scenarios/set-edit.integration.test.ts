/**
 * claude-runtime-r1 T3 (AC-CR1-3): a set is edited or deleted by exercise id + set number inside one session,
 * and a call scoped to session A can never reach a set of session B (another user), even with B's exercise id
 * and set number.
 */
import { SetNotFoundError } from '@domain/training/errors';

import { buildRealTrainingService, wallClock } from '../../helpers/training-service';
import { createTestUserData } from '../../shared/test-factories';

describe('set edit by exercise id + set number (AC-CR1-3)', () => {
  const { service, userRepo, exerciseRepo } = buildRealTrainingService({ now: wallClock });
  let benchId: string;

  beforeAll(async () => {
    const bench = (await exerciseRepo.findAll()).find(e => e.name === 'Barbell Bench Press');
    if (!bench) {
      throw new Error('Seed exercise "Barbell Bench Press" not found');
    }
    benchId = bench.id;
  });

  const seed = async (label: string, weights: number[]) => {
    const user = await userRepo.create(createTestUserData({ username: `set_edit_${label}_${Date.now()}` }));
    const session = await service.startSession(user.id, {});
    for (const weight of weights) {
      await service.logSetWithContext(session.id, {
        exerciseId: benchId,
        setData: { type: 'strength', reps: 10, weight, weightUnit: 'kg' },
      });
    }
    return session.id;
  };

  const storedSets = async (sessionId: string) => {
    const details = await service.getSessionDetails(sessionId);
    return (details!.exercises.find(e => e.exerciseId === benchId)?.sets ?? [])
      .sort((a, b) => a.setNumber - b.setNumber)
      .map(s => ({ n: s.setNumber, weight: (s.setData as { weight?: number }).weight }));
  };
  const storedWeights = async (sessionId: string) => (await storedSets(sessionId)).map(s => s.weight);

  it('updates a middle set only', async () => {
    const sessionId = await seed('middle', [50, 60, 70]);

    const result = await service.updateSet(sessionId, benchId, 2, { weight: 65 });

    expect(result.setNumber).toBe(2);
    expect(await storedWeights(sessionId)).toEqual([50, 65, 70]);
  });

  it('deletes a middle set only; the other sets keep their numbers', async () => {
    const sessionId = await seed('delete_middle', [50, 60, 70]);

    const result = await service.deleteSet(sessionId, benchId, 2);

    expect(result.deletedSets.map(s => s.setNumber)).toEqual([2]);
    expect(await storedSets(sessionId)).toEqual([
      { n: 1, weight: 50 },
      { n: 3, weight: 70 },
    ]);
  });

  it('rejects an unknown set number', async () => {
    const sessionId = await seed('unknown', [50]);

    await expect(service.updateSet(sessionId, benchId, 5, { reps: 3 })).rejects.toBeInstanceOf(SetNotFoundError);
    await expect(service.deleteSet(sessionId, benchId, 5)).rejects.toBeInstanceOf(SetNotFoundError);
  });

  it("session A's id cannot update or delete a set of session B", async () => {
    const sessionA = await seed('owner_a', [50]);
    const sessionB = await seed('owner_b', [80, 90]);

    // Session A has no set 2 of this exercise; B's set 2 has the same exercise id and number.
    await expect(service.updateSet(sessionA, benchId, 2, { weight: 1 })).rejects.toBeInstanceOf(SetNotFoundError);
    await expect(service.deleteSet(sessionA, benchId, 2)).rejects.toBeInstanceOf(SetNotFoundError);
    // Set 1 exists in both: the call acts on A's own set, never B's.
    await service.updateSet(sessionA, benchId, 1, { weight: 55 });
    expect(await storedWeights(sessionA)).toEqual([55]);
    expect(await storedWeights(sessionB)).toEqual([80, 90]);
    await service.deleteSet(sessionA, benchId, 1);

    expect(await storedWeights(sessionA)).toEqual([]);
    expect(await storedWeights(sessionB)).toEqual([80, 90]);
  });
});
