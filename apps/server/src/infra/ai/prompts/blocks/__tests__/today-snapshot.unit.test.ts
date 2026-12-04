import type {
  SessionExerciseWithDetails,
  SessionSet,
  SetData,
  SetKind,
  WorkoutSessionWithDetails,
} from '@domain/training/types';

import { renderTodaySnapshot } from '../today-snapshot';

const AT = new Date('2026-10-01T10:59:00.000Z');

function set(
  setNumber: number,
  setData: SetData,
  extra: { rpe?: number; kind?: SetKind; note?: string } = {},
): SessionSet {
  return {
    id: `set-${setNumber}`,
    sessionExerciseId: 'se',
    setNumber,
    rpe: extra.rpe ?? null,
    userFeedback: extra.note ?? null,
    createdAt: AT,
    completedAt: AT,
    setData,
    setKind: extra.kind ?? 'working',
  };
}

function ex(orderIndex: number, id: string, name: string, sets: SessionSet[]): SessionExerciseWithDetails {
  return {
    id: `se-${id}`,
    sessionId: 'sess',
    exerciseId: id,
    orderIndex,
    status: 'in_progress',
    targetSets: null,
    targetReps: null,
    targetWeight: null,
    actualRepsRange: null,
    userFeedback: null,
    createdAt: AT,
    exercise: { id, name } as never,
    sets,
  } as SessionExerciseWithDetails;
}

const session = (exercises: SessionExerciseWithDetails[]): WorkoutSessionWithDetails =>
  ({ id: 'sess', exercises }) as unknown as WorkoutSessionWithDetails;

describe('renderTodaySnapshot', () => {
  it('empty session', () => {
    expect(renderTodaySnapshot(session([]))).toBe('# Today\nNo sets logged yet.');
  });

  it('derives statuses: planned, done, in progress; orders by order_index', () => {
    const out = renderTodaySnapshot(
      session([
        ex(2, 'id-c', 'Leg Curl', []),
        ex(1, 'id-b', 'Leg Extension', [set(1, { type: 'strength', reps: 15, weight: 40, weightUnit: 'kg' })]),
        ex(0, 'id-a', 'Leg Press', [
          set(1, { type: 'strength', reps: 12, weight: 100, weightUnit: 'kg' }, { rpe: 7 }),
          set(2, { type: 'strength', reps: 10, weight: 110, weightUnit: 'kg' }),
        ]),
      ]),
    );
    expect(out).toBe(
      [
        '# Today',
        'Leg Press [exercise id: id-a] — done',
        '  Set 1: 12 reps @ 100 kg | RPE 7',
        '  Set 2: 10 reps @ 110 kg',
        'Leg Extension [exercise id: id-b] — in progress',
        '  Set 1: 15 reps @ 40 kg',
        'Leg Curl [exercise id: id-c] — planned',
      ].join('\n'),
    );
  });

  it('planned only: says no sets are logged yet', () => {
    expect(renderTodaySnapshot(session([ex(0, 'id-a', 'Leg Press', [])]))).toBe(
      '# Today\nNo sets logged yet.\nLeg Press [exercise id: id-a] — planned',
    );
  });

  it('warm-up and working sets keep stored set numbers', () => {
    const out = renderTodaySnapshot(
      session([
        ex(0, 'id-a', 'Bench Press', [
          set(1, { type: 'strength', reps: 10, weight: 40, weightUnit: 'kg' }, { kind: 'warmup' }),
          set(3, { type: 'strength', reps: 8, weight: 80, weightUnit: 'kg' }),
        ]),
      ]),
    );
    expect(out).toContain('  Set 1: 10 reps @ 40 kg (w/u)');
    expect(out).toContain('  Set 3: 8 reps @ 80 kg');
  });

  it('dumbbell per-hand, isometric and cardio', () => {
    const out = renderTodaySnapshot(
      session([
        ex(0, 'id-a', 'Dumbbell Curl', [
          set(1, { type: 'strength', reps: 10, weight: 14, weightUnit: 'kg', perHand: true }),
        ]),
        ex(1, 'id-b', 'Plank', [set(1, { type: 'isometric', duration: 45 })]),
        ex(2, 'id-c', 'Treadmill', [
          set(1, { type: 'cardio_distance', distance: 2, distanceUnit: 'km', duration: 600 }),
        ]),
      ]),
    );
    expect(out).toContain('  Set 1: 10 reps @ 14 kg per hand');
    expect(out).toContain('  Set 1: 45s hold');
    expect(out).toContain('  Set 1: 2km 10min');
    expect(out).toContain('Treadmill [exercise id: id-c] — in progress');
  });
});
