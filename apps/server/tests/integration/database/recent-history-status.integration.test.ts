/**
 * AC-CB-4 / BUG-031 regression test — needs the local fitcoach_test database.
 * Promoted from the reproduction test written before the fix.
 *
 * The recent workouts of the coach context come from findRecentByUserIdWithDetails (realWorkoutsOnly). Before the
 * fix the query filtered by user only, so skipped, planning and in_progress rows entered the history, and so did a
 * session that ended `completed` with zero logged sets (a finish with nothing logged ends completed).
 *
 * Real workout (owner, 2026-09-24): status `completed` AND at least one session_sets row. Only those may appear in
 * the coach context (`loadCoachContext`; the graph's chat and session_planning loaders left in claude-runtime-r1
 * T13a); getActiveSession must keep seeing planning / in_progress rows (control — its query is unchanged by design
 * D-1).
 *
 * Real builders and repositories over the real test DB; dates are explicit and "now" is pinned,
 * nothing is relative to the clock.
 */
import { loadCoachContext } from '@infra/agent/context/load-context';
import { WorkoutPlanRepository } from '@infra/db/repositories/workout-plan.repository';

import { REAL_TIMER_APIS } from '../../helpers/real-timers';
import { seedWorkout, strengthSet, type WorkoutSeedTiming } from '../../helpers/seed-training';
import { buildRealTrainingService } from '../../helpers/training-service';
import { createTestUserData } from '../../shared/test-factories';

/** Mid-morning UTC keeps the calendar date identical in every plausible user timezone. */
const NOW = new Date('2026-09-24T09:30:00.000Z');

interface SeedSession {
  key: string;
  /** Status, start and creation; a completed seed ends `SEEDED_WORKOUT_MINUTES` (1 h) after its start. */
  timing: WorkoutSeedTiming;
  lastActivityAt: string;
  /** One logged set on the seeded stand-in exercise — only the real workout has it. */
  withSet?: boolean;
}

const at = (iso: string): Date => new Date(iso);

/**
 * The six sessions of one user, oldest first. Both real workouts were imported into history
 * (`hist_…` key, as real imported sessions are), each with a createdAt that does NOT track its
 * completedAt — `hist_20260921_lower` was imported FIRST (earliest createdAt) even though it was
 * completed LATER than `hist_20260920_upper` (imported after it). This proves two things at once:
 * daysSinceLastWorkout reads completedAt, not createdAt (AC-CB-4), and ordering "recent" by
 * completedAt DESC — not createdAt DESC (review advisory 4) — is what puts the truly most
 * recently completed workout first when there is more than one. The in_progress session's
 * lastActivityAt is fresh so getActiveSession's 2-hour auto-close leaves it alone.
 */
const SEEDS: SeedSession[] = [
  {
    key: 'hist_20260920_upper',
    // completed 2026-09-20T05:00Z
    timing: {
      status: 'completed',
      createdAt: at('2026-09-22T10:00:00.000Z'),
      startedAt: at('2026-09-20T04:00:00.000Z'),
    },
    lastActivityAt: '2026-09-20T05:00:00.000Z',
    withSet: true,
  },
  {
    key: 'hist_20260921_lower',
    // completed 2026-09-21T06:00Z
    timing: {
      status: 'completed',
      createdAt: at('2026-09-18T10:00:00.000Z'),
      startedAt: at('2026-09-21T05:00:00.000Z'),
    },
    lastActivityAt: '2026-09-21T06:00:00.000Z',
    withSet: true,
  },
  {
    key: 'empty_done_20260921',
    // completed 2026-09-21T10:00Z
    timing: { status: 'completed', startedAt: at('2026-09-21T09:00:00.000Z') },
    lastActivityAt: '2026-09-21T10:00:00.000Z',
  },
  {
    key: 'skipped_20260922',
    timing: { status: 'skipped', startedAt: null, createdAt: at('2026-09-22T08:00:00.000Z') },
    lastActivityAt: '2026-09-22T08:00:00.000Z',
  },
  {
    key: 'plan_20260923',
    // A planning workout stores no start; `startedAt` is its creation moment.
    timing: { status: 'planning', startedAt: at('2026-09-23T08:00:00.000Z') },
    lastActivityAt: '2026-09-23T08:00:00.000Z',
  },
  {
    key: 'live_20260923',
    timing: { status: 'in_progress', startedAt: at('2026-09-23T12:00:00.000Z') },
    lastActivityAt: '2026-09-24T08:00:00.000Z',
  },
];
const [REAL, REAL_LATER_COMPLETED] = SEEDS;
const IN_PROGRESS = SEEDS[SEEDS.length - 1];

describe('recent history counts only real workouts (BUG-031)', () => {
  // One wiring for the whole file; the repositories are stateless, so building it at describe time is safe.
  const {
    service: trainingService,
    userRepo,
    exerciseRepo,
    sessionRepo,
  } = buildRealTrainingService({ now: () => NOW });
  let userId: string;
  let realId: string;
  let realLaterCompletedId: string;
  let inProgressId: string;

  beforeAll(async () => {
    jest.useFakeTimers({ doNotFake: REAL_TIMER_APIS });
    jest.setSystemTime(NOW);

    const squat = (await exerciseRepo.findAll()).find(e => e.name === 'Barbell Back Squat');
    if (!squat) {
      throw new Error(
        'Seed exercise "Barbell Back Squat" not found — run with RUN_DB_TESTS=1 against an initialised fitcoach_test',
      );
    }

    userId = (await userRepo.create(createTestUserData())).id;
    for (const seed of SEEDS) {
      // A completed seed lasts SEEDED_WORKOUT_MINUTES, so its completion and last activity are start + 1 h; its
      // set is stamped at its completion.
      const row = await seedWorkout(userId, {
        key: seed.key,
        ...seed.timing,
        lastActivityAt: new Date(seed.lastActivityAt),
        exercises: seed.withSet ? [{ exerciseId: squat.id, sets: [strengthSet(12, 80)] }] : [],
      });
      if (seed === REAL) {
        realId = row.id;
      }
      if (seed === REAL_LATER_COMPLETED) {
        realLaterCompletedId = row.id;
      }
      if (seed === IN_PROGRESS) {
        inProgressId = row.id;
      }
    }
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  it('coach context: recentWorkouts is both real workouts, most recently COMPLETED first (review advisory 4)', async () => {
    const data = await loadCoachContext(
      {
        userFacts: { getForPrompt: async () => [] } as never,
        workoutPlanRepo: new WorkoutPlanRepository(),
        workoutSessionRepo: sessionRepo,
        episodeNotes: { findRecentNotes: async () => [] },
      },
      { userId, now: NOW },
    );

    // hist_20260921_lower completed 09-21 (after hist_20260920_upper's 09-20) but was imported FIRST (createdAt
    // 09-18, before the other's 09-22) — ordering by createdAt would reverse this. The empty completed workout, the
    // skipped one, the planning one and the in-progress one are not recent workouts.
    expect(data.recentWorkouts.map(s => s.id)).toEqual([realLaterCompletedId, realId]);
  });

  it('control: getActiveSession still returns the in_progress session', async () => {
    const active = await trainingService.getActiveSession(userId);

    expect(active?.id).toBe(inProgressId);
    expect(active?.status).toBe('in_progress');
  });
});
