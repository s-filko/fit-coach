/**
 * `## Recent workouts` (claude-runtime-r1 T6b, AC-CR1-6b): dated, with the workout id, how it ended and every
 * exercise's sets. FI: CHAT-01, CHAT-04.
 */
import type { SessionExerciseWithDetails, SessionSet, WorkoutSessionWithDetails } from '@domain/training/types';

import { renderRecentWorkouts } from '../recent-workouts';
import type { ContextBlockCtx } from '../types';

const NOW = new Date('2026-12-06T10:00:00.000Z'); // Sunday
const CTX: ContextBlockCtx = { now: NOW, timezone: 'UTC', user: null };

const set = (n: number, reps: number, weight: number, extra: Partial<SessionSet> = {}): SessionSet =>
  ({
    id: `s${n}`,
    setNumber: n,
    rpe: null,
    userFeedback: null,
    setKind: 'working',
    setData: { type: 'strength', reps, weight, weightUnit: 'kg' },
    ...extra,
  }) as SessionSet;

const ex = (orderIndex: number, name: string, sets: SessionSet[]): SessionExerciseWithDetails =>
  ({ orderIndex, exercise: { name }, sets }) as unknown as SessionExerciseWithDetails;

const workout = (over: Partial<WorkoutSessionWithDetails>): WorkoutSessionWithDetails =>
  ({
    id: 'w-1',
    sessionKey: 'upper_a',
    status: 'completed',
    startedAt: new Date('2026-12-05T09:00:00.000Z'),
    completedAt: new Date('2026-12-05T10:00:00.000Z'),
    createdAt: new Date('2026-12-05T09:00:00.000Z'),
    durationMinutes: 60,
    autoCloseReason: null,
    exercises: [],
    ...over,
  }) as WorkoutSessionWithDetails;

describe('AC-CR1-6b — renderRecentWorkouts', () => {
  it('says so when there are no workouts', () => {
    expect(renderRecentWorkouts([], CTX)).toBe('## Recent workouts (newest first)\nNo recent workouts.');
  });

  it('prints the relative date, workout id, key, duration and the sets of each exercise in order', () => {
    const out = renderRecentWorkouts(
      [
        workout({
          exercises: [
            ex(1, 'Barbell Row', [set(1, 10, 60)]),
            ex(0, 'Barbell Bench Press', [
              set(1, 8, 40, { setKind: 'warmup' }),
              set(2, 8, 80, { rpe: 8 }),
              set(3, 6, 85, { userFeedback: 'heavy' }),
            ]),
          ],
        }),
      ],
      CTX,
    );
    expect(out).toBe(
      [
        '## Recent workouts (newest first)',
        '- yesterday, Saturday Dec 5 — workout id w-1 — upper_a, 60 min',
        '  Barbell Bench Press: 8×40 (warm-up), 8×80 (RPE 8), 6×85 — his note: "heavy"',
        '  Barbell Row: 10×60',
      ].join('\n'),
    );
  });

  it('marks a workout closed after inactivity and one that is not completed', () => {
    const out = renderRecentWorkouts(
      [
        workout({ id: 'w-2', autoCloseReason: 'timeout', exercises: [ex(0, 'Plank', [])] }),
        workout({ id: 'w-3', status: 'in_progress', durationMinutes: null, sessionKey: null }),
      ],
      CTX,
    );
    expect(out).toContain('workout id w-2 — upper_a, 60 min, closed automatically after inactivity');
    expect(out).toContain('  Plank: no sets logged');
    expect(out).toContain('workout id w-3 — in progress');
  });

  it('uses the user timezone for the calendar day', () => {
    const out = renderRecentWorkouts([workout({ completedAt: new Date('2026-12-05T20:00:00.000Z') })], {
      ...CTX,
      timezone: 'Pacific/Auckland',
    });
    expect(out).toContain('- today — workout id w-1');
  });
});
