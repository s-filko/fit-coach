/**
 * Isometric holds and cardio duration through workout turns (claude-runtime-r1 T8a; ported from
 * scenarios/isometric-hold, AC-LPF-2): a plank reported in seconds is stored as an `isometric` set with its duration,
 * not as cardio or reps; a bike duration stays `cardio_duration`. Both are logged by catalog name.
 * FI: WRK-06, WRK-07.
 */
import { workoutIdIn } from '../../../../helpers/scripted-query';
import {
  advance,
  buildCoachTurnHarness,
  type CoachTurnHarness,
  exercisesOf,
  MIN,
  useClock,
} from '../coach-turn-harness';

import { ensureCatalogRows, seedSharedPast, START_UPPER_A, turn } from './journey-world';

const T0 = new Date('2026-09-20T10:00:00.000Z');

describe('AC-CR1-8a — isometric hold — plank and bike durations on the agent runtime', () => {
  let h: CoachTurnHarness;
  let workoutId: string;

  beforeAll(async () => {
    useClock(T0);
    h = buildCoachTurnHarness();
    await ensureCatalogRows([
      { name: 'Plank', exerciseType: 'isometric', category: 'functional', muscle: 'core' },
      { name: 'Stationary Bike', exerciseType: 'cardio_duration', category: 'cardio', muscle: 'cardio_system' },
    ]);
    const { userId } = await seedSharedPast(h, 'isometric', T0);
    const start = await turn(h, userId, 'start upper', [
      { use: { tool: 'start_workout', input: START_UPPER_A } },
      { say: 'Started.' },
    ]);
    workoutId = workoutIdIn(start.query.toolCalls[0]!.text);
    for (const [text, name, durationSeconds] of [
      ['plank 45 seconds', 'Plank', 45],
      ['plank another 50 seconds', 'Plank', 50],
      ['bike 600 seconds', 'Stationary Bike', 600],
    ] as const) {
      advance(2 * MIN);
      await turn(h, userId, text, [
        { say: 'Logged.', use: { tool: 'log_sets', input: { sets: [{ exerciseName: name, durationSeconds }] } } },
        { say: 'Ok.' },
      ]);
    }
  });

  afterAll(() => {
    jest.useRealTimers();
    h.dispose();
  });

  const setsOf = async (name: string) =>
    (await exercisesOf(h, workoutId)).find(e => e.name === name)!.sets.map(s => s.setData);

  it('stores both plank holds as isometric sets with their duration', async () => {
    expect(await setsOf('Plank')).toEqual([
      { type: 'isometric', duration: 45 },
      { type: 'isometric', duration: 50 },
    ]);
  });

  it('keeps a bike duration as cardio_duration', async () => {
    expect(await setsOf('Stationary Bike')).toEqual([{ type: 'cardio_duration', duration: 600 }]);
  });

  it('consumed the whole script', () => {
    expect(h.fake.exhausted).toBe(true);
  });
});
