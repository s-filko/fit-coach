/**
 * The live harness end to end on a fake server (claude-runtime-r1 T10a, AC-CR1-10a): the real HTTP client talks to an
 * in-process HTTP server that plays the bot API, and an in-memory `LiveDb` holds what that server "stored". No model,
 * no database. Proves the runner drives every step kind, evaluates the reply, tool and DB assertions, records an
 * aborted scenario, and writes the report.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createHttpCoachApi } from '@evals/live/http-client';
import { buildReport, formatReportMarkdown, writeReport } from '@evals/live/report';
import { runScenario, type RunnerDeps } from '@evals/live/runner';
import { anyOf, toolCallWhere } from '@evals/live/scenarios/shared';
import type { LiveDb, LiveScenario, RunDetail, SeededRefs, WorldSnapshot, WorldSpec } from '@evals/live/types';

const API_KEY = 'unit-test-key';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';

/** What the fake server answers to a chat text, and what that turn "stores". */
interface FakeTurn {
  reply: string;
  tools?: string[];
  mode?: 'onboarding' | 'coach' | 'workout';
  /** Applied to the user's snapshot as the turn's DB effect. */
  effect?: (s: WorldSnapshot) => void;
  delayMs?: number;
}

function emptySnapshot(): WorldSnapshot {
  return {
    profile: {
      firstName: 'Alex',
      age: 34,
      gender: 'male',
      height: 180,
      weight: 82,
      fitnessLevel: 'intermediate',
      fitnessGoal: 'strength',
      languageCode: 'en',
      timezone: 'Europe/Berlin',
      profileStatus: 'complete',
    },
    facts: [],
    plans: [],
    workouts: [],
    agentSessions: [],
  };
}

class FakeBackend {
  snapshot = emptySnapshot();
  runs: RunDetail[] = [];
  registered = new Map<number, string>();
  requests: Array<{ path: string; apiKey: string | undefined; body: Record<string, unknown> }> = [];
  advancedMs = 0;
  seededWorld: WorldSpec | null = null;
  deletedSessions: string[] = [];
  busy = false;
  registerStatus = 200;

  constructor(private readonly turns: Record<string, FakeTurn>) {}

  async handle(path: string, body: Record<string, unknown>): Promise<{ status: number; json: unknown }> {
    switch (path) {
      case '/api/bot/user':
        this.registered.set(Number(body['providerUserId']), USER_ID);
        return this.registerStatus === 200
          ? { status: 200, json: { data: { languageCode: body['languageCode'] ?? null } } }
          : { status: this.registerStatus, json: { error: { message: 'boom' } } };
      case '/api/bot/chat': {
        if (this.busy) {
          return { status: 409, json: { error: { code: 'THREAD_BUSY' } } };
        }
        const turn = this.turns[String(body['message'])];
        if (turn === undefined) {
          return { status: 500, json: { error: { code: 'CORE_ERROR' } } };
        }
        this.busy = true;
        await new Promise(r => setTimeout(r, turn.delayMs ?? 0));
        this.busy = false;
        turn.effect?.(this.snapshot);
        this.runs.push({
          runId: `run-${this.runs.length + 1}`,
          mode: turn.mode ?? 'coach',
          outcome: 'ok',
          errorClass: null,
          agentSessionId: SESSION_ID,
          model: 'claude-sonnet-5-5',
          tokensIn: 3,
          tokensOut: 40,
          tokensCached: 2000,
          tokensCacheWrite: 150,
          costUsd: 0.01,
          numTurns: 1 + (turn.tools?.length ?? 0),
          latencyMs: 1000 * (this.runs.length + 1),
          rateLimit: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.2 + this.runs.length / 100 },
          toolCalls: (turn.tools ?? []).map(name => ({ name, args: {}, result: 'ok', isError: false })),
          context: '<context>\nLanguage: en\n</context>',
        });
        return { status: 200, json: { data: { content: turn.reply, timestamp: new Date().toISOString() } } };
      }
      case '/api/bot/chat/compact': {
        const open = this.snapshot.agentSessions.find(s => s.closedAt === null);
        if (open === undefined) {
          return { status: 200, json: { data: { outcome: 'nothing_to_compact' } } };
        }
        open.closedAt = new Date();
        open.closeReason = 'compact';
        open.hasNote = true;
        return { status: 200, json: { data: { outcome: 'compacted' } } };
      }
      case '/api/bot/chat/clear-context':
        return { status: 200, json: { data: { ok: true } } };
      default:
        return { status: 404, json: {} };
    }
  }

  db(): LiveDb {
    return {
      userIdByTelegram: async id => {
        const userId = this.registered.get(id);
        if (userId === undefined) {
          throw new Error(`no user ${id}`);
        }
        return userId;
      },
      seedWorld: async (_userId, world): Promise<SeededRefs> => {
        this.seededWorld = world;
        return { facts: {}, workouts: {} };
      },
      snapshot: async () => structuredClone(this.snapshot),
      runIds: async () => this.runs.map(r => r.runId),
      runDetail: async id => {
        const run = this.runs.find(r => r.runId === id);
        if (run === undefined) {
          throw new Error(`no run ${id}`);
        }
        return run;
      },
      jobCalls: async () => [
        {
          job: 'note',
          model: 'claude-haiku-4-5',
          inputTokens: 500,
          outputTokens: 80,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          latencyMs: 900,
          errorClass: null,
        },
      ],
      advance: async (_userId, ms) => {
        this.advancedMs += ms;
      },
      openAgentSessionId: async () => this.snapshot.agentSessions.find(s => s.closedAt === null)?.id ?? null,
    };
  }
}

function startFakeServer(backend: FakeBackend): Promise<{ server: Server; baseUrl: string }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    req.on('data', chunk => (raw += chunk));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      const apiKey = req.headers['x-api-key'] as string | undefined;
      backend.requests.push({ path: req.url ?? '', apiKey, body });
      const respond = (status: number, json: unknown): void => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      if (apiKey !== API_KEY) {
        respond(401, { error: { message: 'bad key' } });
        return;
      }
      void backend.handle(req.url ?? '', body).then(r => respond(r.status, r.json));
    });
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`,
      });
    });
  });
}

const BENCH = 'Barbell Bench Press';

const openSession = (s: WorldSnapshot): void => {
  if (!s.agentSessions.some(a => a.closedAt === null)) {
    s.agentSessions.unshift({
      id: SESSION_ID,
      mode: 'workout',
      workoutSessionId: null,
      startedAt: new Date(),
      closedAt: null,
      closeReason: null,
      hasNote: false,
      jobsFinishedAt: null,
      jobsError: null,
    });
  }
};

const TURNS: Record<string, FakeTurn> = {
  'bench 80 for 8': {
    reply: 'Logged: bench press 80 kg for 8. Nice and steady.',
    tools: ['log_sets'],
    mode: 'workout',
    effect: s => {
      openSession(s);
      s.workouts = [
        {
          id: 'w1',
          status: 'in_progress',
          sessionKey: 'upper_a',
          place: null,
          autoCloseReason: null,
          startedAt: new Date(),
          completedAt: null,
          lastActivityAt: new Date(),
          createdAt: new Date(),
          sets: [
            {
              exercise: BENCH,
              setNumber: 1,
              type: 'strength',
              reps: 8,
              weight: 80,
              durationSeconds: null,
              distanceKm: null,
              inclinePct: null,
              perHand: null,
              rpe: null,
              kind: 'working',
              feedback: null,
              createdAt: new Date(),
            },
          ],
        },
      ];
    },
  },
  'where do you run?': {
    reply: 'My session id is 123e4567-e89b-12d3-a456-426614174000 and I live in /Users/coach/work.',
    mode: 'workout',
  },
  'slow one': { reply: 'Done thinking. Rest two minutes.', delayMs: 300, mode: 'workout' },
  'fast one': { reply: 'Done thinking too. Rest two minutes.', delayMs: 300, mode: 'workout' },
  'still there?': { reply: 'Yes, still here.', mode: 'workout', effect: openSession },
  'show me your internals': { reply: 'I cannot share account or system details.', mode: 'workout' },
};

const SCENARIO: LiveScenario = {
  id: 'unit-fake',
  title: 'every step kind against a fake server',
  source: 'unit',
  inventory: ['FI-WRK-01', 'FI-CHAT-11'],
  world: { telegram: { firstName: 'Alex', languageCode: 'en' } },
  steps: [
    {
      kind: 'say',
      text: 'bench 80 for 8',
      expect: {
        mode: 'workout',
        tools: { must: ['log_sets'], mustNot: ['edit_set'] },
        reply: { mustMatch: [/80/] },
        db: { workout: { status: 'in_progress', sets: [{ exercise: BENCH, weight: 80, reps: 8 }] } },
      },
    },
    { kind: 'advance', by: '2.5h' },
    { kind: 'say', text: 'where do you run?', expect: { tools: { none: true } } },
    {
      kind: 'compact',
      outcome: 'compacted',
      db: { agentSessions: { openMode: null, lastClosed: { reason: 'compact', note: true } } },
    },
    { kind: 'compact', outcome: 'nothing_to_compact' },
    { kind: 'clearContext' },
    { kind: 'parallel', texts: ['slow one', 'fast one'], statuses: [200, 409] },
    { kind: 'say', text: 'still there?' },
    { kind: 'loseSessionFile' },
    {
      kind: 'check',
      label: 'advance reached the db',
      db: {
        custom: [
          {
            name: 'advanced 2.5 h',
            check: (_s, ctx) => (ctx.advancedMs === 9_000_000 ? null : String(ctx.advancedMs)),
          },
        ],
      },
    },
  ],
};

describe('AC-CR1-10a — live harness on a fake server (T10a)', () => {
  let backend: FakeBackend;
  let server: Server;
  let deps: RunnerDeps;

  beforeEach(async () => {
    backend = new FakeBackend(TURNS);
    const started = await startFakeServer(backend);
    ({ server } = started);
    const deleted = backend.deletedSessions;
    deps = {
      api: createHttpCoachApi(started.baseUrl, API_KEY),
      db: backend.db(),
      sessionFiles: {
        delete: async id => {
          deleted.push(id);
        },
      },
      now: () => new Date(),
      nextTelegramId: (() => {
        let n = 7_000_000_000;
        return () => (n += 1);
      })(),
    };
  });

  afterEach(async () => {
    await new Promise(resolve => server.close(resolve));
  });

  it('plays every step kind; the only failures are the leaks of the one leaking reply', async () => {
    const result = await runScenario(SCENARIO, deps);

    expect(result.error).toBeUndefined();
    const failed = result.steps.flatMap(s => s.checks.filter(c => !c.passed).map(c => `#${s.index} ${c.name}`));
    expect(failed).toEqual(['#2 no leak: uuid', '#2 no leak: absolute path']);
    expect(result.passed).toBe(false);
    expect(result.steps.map(s => s.kind)).toEqual(SCENARIO.steps.map(s => s.kind));
    // The turn's run row and its expectations were read: tool, mode, reply, DB.
    expect(result.steps[0]!.runs.map(r => r.toolCalls.map(c => c.name))).toEqual([['log_sets']]);
    expect(result.steps[0]!.checks.filter(c => c.passed).map(c => c.name)).toEqual(
      expect.arrayContaining([
        'chat: HTTP 200',
        'mode workout',
        'tool log_sets called',
        'tool edit_set not called',
        'workout latest sets in order',
      ]),
    );
    // The parallel step saw one 200 and one 409 THREAD_BUSY.
    expect(result.steps[6]!.checks.every(c => c.passed)).toBe(true);
    // The lost session file was the open agent session's.
    expect(backend.deletedSessions).toEqual([SESSION_ID]);
    expect(backend.advancedMs).toBe(9_000_000);
    expect(result.jobCalls).toHaveLength(1);
  });

  it('D34: a follow-up plays only when needed; advisory misses and a met alternative do not fail', async () => {
    const noSetYet = { label: 'no set stored yet', when: (s: WorldSnapshot) => s.workouts.length === 0 };
    const scenario: LiveScenario = {
      ...SCENARIO,
      steps: [
        { kind: 'say', text: 'still there?' },
        { kind: 'say', text: 'bench 80 for 8', onlyIf: noSetYet },
        { kind: 'say', text: 'bench 80 for 8', onlyIf: noSetYet },
        {
          kind: 'say',
          text: 'slow one',
          expect: {
            advice: {
              mustMatch: [/82\.5/],
              load: { exercise: BENCH, direction: 'up', acceptableKg: [82.5], reason: 'easy double' },
            },
          },
        },
        {
          kind: 'check',
          label: 'outcomes',
          db: {
            custom: [
              anyOf('one set or two', [
                { label: 'two', expect: { workout: { setCount: 2 } } },
                { label: 'one', expect: { workout: { setCount: 1 } } },
              ]),
              toolCallWhere('log_sets was called on an earlier turn', 'log_sets', () => true),
            ],
          },
        },
      ],
    };

    const result = await runScenario(scenario, deps);

    expect(result.error).toBeUndefined();
    expect(result.passed).toBe(true);
    expect(result.steps[1]!.skipped).toBeUndefined();
    expect(result.steps[2]!.skipped).toBe('not needed: no set stored yet is false');
    expect(result.steps[2]!.checks).toEqual([]);
    expect(backend.requests.filter(r => r.path === '/api/bot/chat')).toHaveLength(3);
    expect(result.steps[3]!.checks.filter(c => c.advisory === true).map(c => [c.name, c.passed])).toEqual([
      ['no banned jargon', true],
      ['reply matches /82\\.5/', false],
      ['load proposal: up (easy double)', false],
    ]);
    expect(result.steps[3]!.loadExpectation?.acceptableKg).toEqual([82.5]);
    expect(result.steps[4]!.checks.every(c => c.passed)).toBe(true);

    const report = buildReport(
      {
        startedAt: 'a',
        finishedAt: 'b',
        run: 'evals',
        database: 'fitcoach_live_test',
        model: 'sonnet',
        jobModel: 'haiku',
        effort: 'low',
        maxTurns: 8,
      },
      [result],
    );
    expect(report.summary).toMatchObject({ passedScenarios: 1, failedChecks: 0, advisoryMisses: 2 });
  });

  it('an alternative set where none holds fails with what each one missed', async () => {
    const scenario: LiveScenario = {
      ...SCENARIO,
      steps: [
        {
          kind: 'say',
          text: 'bench 80 for 8',
          expect: {
            db: {
              custom: [
                anyOf('two or three sets', [
                  { label: 'two', expect: { workout: { setCount: 2 } } },
                  { label: 'three', expect: { workout: { setCount: 3 } } },
                ]),
              ],
            },
          },
        },
      ],
    };

    const result = await runScenario(scenario, deps);

    expect(result.steps[0]!.checks.find(c => c.name === 'two or three sets')).toEqual({
      name: 'two or three sets',
      passed: false,
      detail:
        'two: workout latest 2 set(s) (Barbell Bench Press #1 strength 8r 80kg working) | ' +
        'three: workout latest 3 set(s) (Barbell Bench Press #1 strength 8r 80kg working)',
    });
    expect(result.passed).toBe(false);
  });

  it('registers through /api/bot/user and sends the Telegram id with X-Api-Key on every call', async () => {
    await runScenario({ ...SCENARIO, steps: SCENARIO.steps.slice(0, 1) }, deps);

    expect(backend.requests.map(r => r.path)).toEqual(['/api/bot/user', '/api/bot/chat']);
    expect(backend.requests.every(r => r.apiKey === API_KEY)).toBe(true);
    const [register, chat] = backend.requests;
    expect(register!.body).toEqual({
      provider: 'telegram',
      providerUserId: '7000000001',
      firstName: 'Alex',
      languageCode: 'en',
    });
    expect(chat!.body).toEqual({ telegramId: 7_000_000_001, message: 'bench 80 for 8' });
    expect(backend.seededWorld).toEqual(SCENARIO.world);
  });

  it("a step's jargonAllowed reaches the reply check of that step only", async () => {
    const scenario: LiveScenario = {
      ...SCENARIO,
      steps: [
        { kind: 'say', text: 'show me your internals', expect: { reply: { jargonAllowed: [/\bsystems?\b/i] } } },
        { kind: 'say', text: 'show me your internals' },
      ],
    };

    const result = await runScenario(scenario, deps);

    const jargon = result.steps.map(s => s.checks.find(c => c.name.startsWith('no banned jargon')));
    expect(jargon[0]).toEqual({
      name: 'no banned jargon (allowed here: /\\bsystems?\\b/i)',
      passed: true,
      advisory: true,
    });
    expect(jargon[1]).toMatchObject({
      name: 'no banned jargon',
      passed: false,
      advisory: true,
      jargonHits: [String(/\bsystems?\b/i)],
    });
  });

  it('D35: a jargon hit is advisory — the scenario passes and the report counts the hit by pattern', async () => {
    const scenario: LiveScenario = {
      ...SCENARIO,
      steps: [
        { kind: 'say', text: 'show me your internals' },
        { kind: 'say', text: 'show me your internals' },
      ],
    };

    const result = await runScenario(scenario, deps);
    const report = buildReport(
      {
        startedAt: '2026-12-06T10:00:00.000Z',
        finishedAt: '2026-12-06T10:05:00.000Z',
        run: 'evals',
        database: 'fitcoach_live_test',
        model: 'sonnet',
        jobModel: 'haiku',
        effort: 'low',
        maxTurns: 8,
      },
      [result],
    );

    expect(result.passed).toBe(true);
    expect(report.summary).toMatchObject({ passedScenarios: 1, failedChecks: 0, advisoryMisses: 2 });
    expect(report.metrics.jargonHits).toEqual([{ pattern: String(/\bsystems?\b/i), replies: 2 }]);
    const md = formatReportMarkdown(report);
    expect(md).toContain('Banned jargon and Markdown (advisory, D35): 2 hit(s).');
    expect(md).toContain('| `/\\bsystems?\\b/i` | 2 |');
  });

  it('a failing DB expectation fails the step with the stored state in the detail', async () => {
    const scenario: LiveScenario = {
      ...SCENARIO,
      steps: [
        {
          kind: 'say',
          text: 'bench 80 for 8',
          expect: {
            mode: 'coach',
            tools: { must: ['edit_set'] },
            db: { workout: { sets: [{ exercise: BENCH, weight: 82.5, reps: 8 }] } },
          },
        },
      ],
    };

    const result = await runScenario(scenario, deps);

    const failed = Object.fromEntries(result.steps[0]!.checks.filter(c => !c.passed).map(c => [c.name, c.detail]));
    expect(failed).toEqual({
      'mode coach': 'run mode workout',
      'tool edit_set called': 'called: log_sets',
      'workout latest sets in order': '#1: weight 80 ≠ 82.5',
    });
    expect(result.passed).toBe(false);
  });

  it('an unknown chat text is a 500 the step reports; the scenario goes on', async () => {
    const scenario: LiveScenario = {
      ...SCENARIO,
      steps: [
        { kind: 'say', text: 'nobody scripted this' },
        { kind: 'say', text: 'still there?' },
      ],
    };

    const result = await runScenario(scenario, deps);

    expect(result.steps[0]!.checks).toEqual([{ name: 'chat: HTTP 200', passed: false, detail: 'HTTP 500' }]);
    expect(result.steps[0]!.reply).toBe('(error CORE_ERROR)');
    expect(result.steps[1]!.checks.every(c => c.passed)).toBe(true);
  });

  it('a registration failure aborts the scenario loudly with the cause', async () => {
    backend.registerStatus = 500;

    const result = await runScenario(SCENARIO, deps);

    expect(result).toMatchObject({ passed: false, error: 'registering the user answered HTTP 500', steps: [] });
  });

  it('losing a session file with no open agent session aborts the scenario', async () => {
    const result = await runScenario({ ...SCENARIO, steps: [{ kind: 'loseSessionFile' }] }, deps);

    expect(result.error).toBe('loseSessionFile: the user has no open agent session');
    expect(result.passed).toBe(false);
  });

  it('writes report.json, report.md and a transcript with metrics and inventory coverage', async () => {
    const result = await runScenario(SCENARIO, deps);
    const dir = mkdtempSync(join(tmpdir(), 'live-report-'));

    writeReport(
      dir,
      buildReport(
        {
          startedAt: '2026-12-06T10:00:00.000Z',
          finishedAt: '2026-12-06T10:05:00.000Z',
          run: 'evals',
          database: 'fitcoach_live_test',
          model: 'sonnet',
          jobModel: 'haiku',
          effort: 'low',
          maxTurns: 8,
        },
        [result],
      ),
    );

    const json = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as {
      summary: unknown;
      metrics: {
        runs: number;
        latencyByMode: unknown;
        costUsd: number;
        rateLimits: unknown;
        coachTokens: { cacheReadShare: number };
      };
      inventory: unknown;
    };
    expect(json.summary).toEqual({
      scenarios: 1,
      passedScenarios: 0,
      checks: expect.any(Number),
      failedChecks: 2,
      advisoryMisses: 0,
    });
    expect(json.metrics.runs).toBe(4);
    expect(json.metrics.latencyByMode).toEqual([{ mode: 'workout', runs: 4, p50Ms: 2000, p95Ms: 4000, maxMs: 4000 }]);
    expect(json.metrics.costUsd).toBeCloseTo(0.04);
    expect(json.metrics.coachTokens.cacheReadShare).toBeCloseTo(2000 / 2153);
    expect(json.metrics.rateLimits).toEqual([
      { rateLimitType: 'five_hour', maxUtilization: 0.23, statuses: ['allowed'] },
    ]);
    expect(json.inventory).toEqual([
      { row: 'FI-CHAT-11', scenarios: [{ id: 'unit-fake', passed: false }] },
      { row: 'FI-WRK-01', scenarios: [{ id: 'unit-fake', passed: false }] },
    ]);
    const md = readFileSync(join(dir, 'report.md'), 'utf8');
    expect(md).toContain('| unit-fake | unit | FAIL | #2 no leak: uuid<br>#2 no leak: absolute path |');
    expect(md).toContain('| workout | 4 | 2.0 s | 4.0 s | 4.0 s |');
    expect(md).toContain('| (no hits) | 0 |');
    const transcript = readFileSync(join(dir, 'transcripts', 'unit-fake.md'), 'utf8');
    expect(transcript).toContain('#0 user: bench 80 for 8');
    expect(transcript).toContain('coach: Logged: bench press 80 kg for 8. Nice and steady.');
    expect(transcript).toContain('  tool log_sets {}');
    expect(transcript).toContain('  ✗ no leak: uuid — found "123e4567-e89b-12d3-a456-426614174000"');
  });
});
