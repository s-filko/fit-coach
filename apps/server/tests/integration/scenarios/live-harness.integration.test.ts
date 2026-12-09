/**
 * The live harness against the REAL server (claude-runtime-r1 T10a, AC-CR1-10a), without a model: the real routes, the
 * real composition root and the real database, listening on a local port; only the model and the CLI process are the
 * scripted query (`tests/helpers/scripted-sdk-module.ts`), whose tool calls run the real tool handlers.
 *
 * Proves the parts of the harness the unit test fakes: the world seeding (`live-db.seedWorld`), the snapshot, the run
 * details read from `conversation_runs` / `conversation_turns` / `llm_calls`, `advance` moving one user's clock (and
 * nobody else's) so the server's stale close fires, and a lost session file. Replaces the graph-era
 * `scenario-world-seed` and `smoke-seed` suites.
 */
import { eq } from 'drizzle-orm';

import { CONVERSATION_RUN_PORT_TOKEN } from '@domain/conversation/ports';
import { TRAINING_SERVICE_TOKEN } from '@domain/training/ports';
import { USER_SERVICE_TOKEN } from '@domain/user/ports';

import { buildServer } from '@app/server';

import { db } from '@infra/db/drizzle';
import {
  agentSessions,
  conversationTurns,
  sessionSets,
  sessionExercises,
  userFacts,
  users,
  workoutSessions,
} from '@infra/db/schema';

import { getGlobalContainer, registerInfraServices } from '@main/register-infra-services';

import { createHttpCoachApi } from '../../../evals/live/http-client';
import { createLiveDb } from '../../../evals/live/live-db';
import { runScenario, type RunnerDeps } from '../../../evals/live/runner';
import { contextIncludes, toolCallWhere } from '../../../evals/live/scenarios/shared';
import type { LiveScenario, WorldSpec } from '../../../evals/live/types';
import { scriptedSdk } from '../../helpers/scripted-sdk-module';
import { generateTelegramId } from '../../shared/test-factories';
import { BENCH_ID, PULL_UPS_ID, scriptedCloseJobAnswer } from './agent/coach-turn-harness';

jest.mock('@anthropic-ai/claude-agent-sdk', () =>
  jest.requireActual('../../helpers/scripted-sdk-module').scriptedSdkModule(),
);

const BENCH = 'Barbell Bench Press';
const HOUR = 3_600_000;

const WORLD: WorldSpec = {
  telegram: { firstName: 'Alex', languageCode: 'en' },
  profile: {
    firstName: 'Alex',
    age: 34,
    gender: 'male',
    height: 180,
    weight: 82,
    fitnessLevel: 'intermediate',
    fitnessGoal: 'build strength',
    timezone: 'Europe/Berlin',
  },
  plan: {
    name: 'Upper / Lower',
    sessions: [
      {
        key: 'upper_a',
        title: 'Upper A',
        exercises: [
          { exercise: BENCH, sets: 3, reps: '8-10' },
          { exercise: 'Pull-ups', sets: 3, reps: '6-8' },
        ],
      },
    ],
  },
  workouts: [
    {
      ref: 'past',
      ago: '2d',
      key: 'upper_a',
      exercises: [
        {
          exercise: BENCH,
          sets: [
            { reps: 12, weight: 40, warmup: true },
            { reps: 8, weight: 80, rpe: 8 },
          ],
        },
        { exercise: 'Pull-ups', sets: [{ reps: 8 }] },
        { exercise: 'Running', sets: [{ distanceKm: 3, durationSeconds: 900, inclinePct: 2 }] },
      ],
    },
  ],
  facts: [
    {
      ref: 'knee',
      category: 'physical_constraint',
      fact: 'Left knee pain on deep squats',
      muscleGroup: 'quads',
      durability: 'long_term',
      reviewInDays: 30,
    },
  ],
  notes: [
    {
      ago: '1d',
      mode: 'coach',
      note: { topics: ['upper day planned'], decisions: [], trainingFeedback: [], openItems: [] },
    },
  ],
  lastMessageAgo: '14h',
};

const START_UPPER_A = {
  sessionKey: 'upper_a',
  sessionName: 'Upper A',
  reasoning: 'Upper day per the plan.',
  exercises: [
    { exerciseId: BENCH_ID, exerciseName: BENCH, targetSets: 3, targetReps: '8-10', restSeconds: 120 },
    { exerciseId: PULL_UPS_ID, exerciseName: 'Pull-ups', targetSets: 3, targetReps: '6-8', restSeconds: 120 },
  ],
  estimatedDuration: 60,
};

async function newestWorkoutId(userId: string): Promise<string> {
  const rows = await db.select().from(workoutSessions).where(eq(workoutSessions.userId, userId));
  return rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]!.id;
}

describe('AC-CR1-10a — live harness against the real server, scripted model (T10a)', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let deps: RunnerDeps;
  const liveDb = createLiveDb();
  const createdUsers: string[] = [];

  beforeAll(async () => {
    const container = getGlobalContainer();
    await registerInfraServices(container);
    app = buildServer();
    app.decorate('services', {
      userService: container.get(USER_SERVICE_TOKEN) as never,
      trainingService: container.get(TRAINING_SERVICE_TOKEN) as never,
      conversationRun: container.get(CONVERSATION_RUN_PORT_TOKEN) as never,
      speechTranscriber: { isEnabled: () => false, transcribe: async () => ({ text: '' }) } as never,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    deps = {
      api: createHttpCoachApi(`http://127.0.0.1:${port}`, process.env.BOT_API_KEY!),
      db: liveDb,
      sessionFiles: {
        delete: async id => {
          if (!scriptedSdk().sessions.has(id)) {
            throw new Error(`no stored session ${id}`);
          }
          scriptedSdk().forgetSession(id);
        },
      },
      now: () => new Date(),
      nextTelegramId: generateTelegramId,
    };
  });

  afterAll(async () => {
    for (const id of createdUsers) {
      await db.delete(users).where(eq(users.id, id));
    }
    await app.close();
  });

  beforeAll(() => scriptedSdk().answerJobs(scriptedCloseJobAnswer));
  beforeEach(() => scriptedSdk().reset());

  it('plays a workout through the real server: seeding, tools, stale close by advance, a past-workout add, a lost session', async () => {
    const scripted = scriptedSdk();
    scripted.enqueue([
      { use: { tool: 'start_workout', input: START_UPPER_A } },
      { say: 'Started Upper A. Bench first.' },
    ]);
    scripted.enqueue([
      { use: { tool: 'log_sets', input: { sets: [{ exerciseId: BENCH_ID, reps: 8, weight: 80 }] } } },
      { say: 'Logged: bench press 80 kg for 8.' },
    ]);
    let userIdForTurn = '';
    scripted.enqueue([
      {
        use: {
          tool: 'log_sets',
          input: async () => ({
            workoutId: await newestWorkoutId(userIdForTurn),
            sets: [1, 2, 3].map(() => ({ exerciseId: PULL_UPS_ID, reps: 8 })),
          }),
        },
      },
      { say: 'Added three pull-up sets of 8 to that workout. It was closed after a long pause.' },
    ]);
    scripted.enqueue([{ say: 'Hi again! What would you like to do?' }]);

    const scenario: LiveScenario = {
      id: 'integration',
      title: 'harness on the real server',
      source: 'T10a',
      inventory: ['FI-OPS-05'],
      world: WORLD,
      steps: [
        {
          kind: 'say',
          text: "Let's start Upper A.",
          expect: {
            mode: 'coach',
            tools: { must: ['start_workout'] },
            db: {
              workoutCount: 2,
              workout: { status: 'in_progress', setCount: 0 },
              custom: [
                contextIncludes('The user returns after'),
                contextIncludes('## Previous episodes'),
                contextIncludes('Left knee pain on deep squats'),
              ],
            },
          },
        },
        {
          kind: 'say',
          text: 'Bench 80 for 8.',
          expect: {
            mode: 'workout',
            tools: { must: ['log_sets'], mustNot: ['edit_set'] },
            reply: { mustMatch: [/80/] },
            db: {
              // The coach session closed as mode_change; its close jobs were answered by the scripted CLI.
              agentSessions: { lastClosed: { reason: 'mode_change', note: true, jobsFailed: false } },
              workout: { status: 'in_progress', sets: [{ exercise: BENCH, weight: 80, reps: 8, kind: 'working' }] },
              custom: [
                toolCallWhere('log_sets args carry the set', 'log_sets', c =>
                  JSON.stringify(c.args).includes('"weight":80'),
                ),
              ],
            },
          },
        },
        { kind: 'advance', by: '2.5h' },
        {
          kind: 'say',
          text: 'I also did 3 sets of 8 pull-ups.',
          expect: {
            mode: 'coach',
            tools: { must: ['log_sets'] },
            db: {
              workoutCount: 2,
              workout: {
                status: 'completed',
                autoCloseReason: 'timeout',
                completedAtLastActivity: true,
                setCount: 4,
                setsInclude: [{ exercise: 'Pull-ups', type: 'functional_reps', reps: 8 }],
              },
            },
          },
        },
        { kind: 'loseSessionFile' },
        {
          kind: 'say',
          text: 'Hi again.',
          expect: {
            mode: 'coach',
            db: {
              agentSessions: { openMode: 'coach', lastClosed: { reason: 'missing', note: true, jobsFailed: false } },
            },
          },
        },
        {
          kind: 'check',
          label: 'the seeded world is intact',
          db: {
            facts: [
              {
                ref: 'knee',
                status: 'active',
                textChanged: false,
                durability: 'long_term',
                reviewAfterInDays: [29, 31],
              },
            ],
            plans: { active: 1, activeIncludes: [BENCH, 'Pull-ups'] },
            workout: {
              which: { ref: 'past' },
              status: 'completed',
              sets: [
                { exercise: BENCH, weight: 40, reps: 12, kind: 'warmup' },
                { exercise: BENCH, weight: 80, reps: 8, rpe: 8, kind: 'working' },
                { exercise: 'Pull-ups', type: 'functional_reps', reps: 8 },
                { exercise: 'Running', type: 'cardio_distance', distanceKm: 3, durationSeconds: 900, inclinePct: 2 },
              ],
            },
          },
        },
      ],
    };
    const original = deps.db.seedWorld;
    const result = await runScenario(scenario, {
      ...deps,
      db: {
        ...deps.db,
        seedWorld: async (userId, world, now) => {
          userIdForTurn = userId;
          createdUsers.push(userId);
          return original(userId, world, now);
        },
      },
    });

    const failed = result.steps.flatMap(s =>
      s.checks.filter(c => !c.passed).map(c => `#${s.index} ${c.name}: ${c.detail}`),
    );
    expect({ error: result.error, failed }).toEqual({ error: undefined, failed: [] });
    expect(result.passed).toBe(true);
    // The run details come from the stored rows: names, arguments and replies, the audited context.
    const start = result.steps[0]!.runs[0]!;
    expect(start.toolCalls.map(c => c.name)).toEqual(['start_workout']);
    expect(start.toolCalls[0]!.result).toContain('Workout started');
    expect(start.costUsd).toBeCloseTo(0.0123);
    expect(start.rateLimit).toMatchObject({ status: 'allowed', rateLimitType: 'five_hour' });
    expect(result.steps.flatMap(s => s.runs)).toHaveLength(4);
  });

  it('advance moves every timestamp of one user back, and no other user', async () => {
    const register = async (): Promise<string> => {
      const telegramId = generateTelegramId();
      expect((await deps.api.registerUser({ telegramId, firstName: 'Alex', languageCode: 'en' })).status).toBe(200);
      const userId = await liveDb.userIdByTelegram(telegramId);
      createdUsers.push(userId);
      await liveDb.seedWorld(userId, WORLD, new Date());
      return userId;
    };
    const moved = await register();
    const still = await register();
    const stamps = async (userId: string): Promise<number[]> => {
      const w = await db.select().from(workoutSessions).where(eq(workoutSessions.userId, userId));
      const sets = await db
        .select({ createdAt: sessionSets.createdAt })
        .from(sessionSets)
        .innerJoin(sessionExercises, eq(sessionExercises.id, sessionSets.sessionExerciseId))
        .where(eq(sessionExercises.sessionId, w[0]!.id));
      const [f] = await db.select().from(userFacts).where(eq(userFacts.userId, userId));
      const [a] = await db.select().from(agentSessions).where(eq(agentSessions.userId, userId));
      const turns = await db.select().from(conversationTurns).where(eq(conversationTurns.userId, userId));
      const [u] = await db.select().from(users).where(eq(users.id, userId));
      return [
        w[0]!.startedAt!.getTime(),
        w[0]!.completedAt!.getTime(),
        w[0]!.lastActivityAt.getTime(),
        ...sets.map(s => s.createdAt.getTime()),
        f!.createdAt.getTime(),
        f!.reviewAfter!.getTime(),
        a!.closedAt!.getTime(),
        a!.lastTurnAt.getTime(),
        ...turns.map(t => t.createdAt.getTime()),
        u!.updatedAt!.getTime(),
      ];
    };
    const [movedBefore, stillBefore] = [await stamps(moved), await stamps(still)];

    await liveDb.advance(moved, 1.5 * HOUR);

    expect(await stamps(moved)).toEqual(movedBefore.map(t => t - 1.5 * HOUR));
    expect(await stamps(still)).toEqual(stillBefore);
  });

  it('a world naming an exercise the catalog lacks fails the seed loudly', async () => {
    const telegramId = generateTelegramId();
    await deps.api.registerUser({ telegramId, firstName: 'Alex', languageCode: 'en' });
    const userId = await liveDb.userIdByTelegram(telegramId);
    createdUsers.push(userId);

    await expect(
      liveDb.seedWorld(
        userId,
        { ...WORLD, workouts: [{ ago: '1d', key: 'x', exercises: [{ exercise: 'Zercher Kettle Twist', sets: [] }] }] },
        new Date(),
      ),
    ).rejects.toThrow('The world names exercises the catalog does not have: Zercher Kettle Twist');
  });

  it('a world fact with reviewAskedAgo is stamped asked through markReviewAsked; an ask before its review date throws (D39 seed)', async () => {
    const telegramId = generateTelegramId();
    await deps.api.registerUser({ telegramId, firstName: 'Alex', languageCode: 'en' });
    const userId = await liveDb.userIdByTelegram(telegramId);
    createdUsers.push(userId);
    const now = new Date();
    const DAY = 24 * HOUR;
    const knee = {
      ref: 'knee',
      category: 'physical_constraint' as const,
      fact: 'Left knee pain, wears a brace for squats',
      durability: 'long_term' as const,
      reviewInDays: 14,
      ago: '30d' as const,
    };

    await liveDb.seedWorld(userId, { telegram: WORLD.telegram, facts: [{ ...knee, reviewAskedAgo: '8d' }] }, now);

    const [row] = await db.select().from(userFacts).where(eq(userFacts.userId, userId));
    expect(row).toMatchObject({ status: 'active', reviewAskedAt: new Date(now.getTime() - 8 * DAY) });
    expect(row!.reviewAfter).toEqual(new Date(now.getTime() - 16 * DAY));

    await expect(
      liveDb.seedWorld(
        userId,
        { telegram: WORLD.telegram, facts: [{ ...knee, fact: 'Right wrist pain', reviewAskedAgo: '20d' }] },
        now,
      ),
    ).rejects.toThrow(/reviewAskedAgo needs a long-term fact whose review date/);
  });
});
