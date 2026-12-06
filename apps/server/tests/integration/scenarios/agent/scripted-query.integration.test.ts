/**
 * Self-check of the scripted SDK `query` (tests/helpers/scripted-query.ts, claude-runtime-r1 T8a) against the REAL
 * `AgentSdkRuntime` and the real workout MCP tools over the test database: the stream it plays is one the runtime
 * accepts (init tool list = the server's tools, usage per call adding up to the result, events per API call), a
 * scripted tool call runs the real handler and its real reply comes back as the tool result, a schema violation
 * never reaches the handler, sessions behave like the CLI's (resume of an unknown id fails), and a scripted API
 * failure arrives as the runtime's typed error. The coach turn suites rely on all of it.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { randomUUID } from 'node:crypto';

import { AgentLimitError, AgentUnavailableError } from '@domain/conversation/ports';

import { AgentSdkRuntime, type AgentTurn } from '@infra/agent/agent-sdk.runtime';
import { buildCoachMcpServer } from '@infra/agent/coach-mcp-server';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import { WorkoutPlanRepository } from '@infra/db/repositories/workout-plan.repository';
import { UserService } from '@domain/user/services/user.service';

import { recordingLogger } from '../../../helpers/recording-logger';
import { createScriptedQuery, SCRIPTED_MODEL } from '../../../helpers/scripted-query';
import { buildRealTrainingService, wallClock } from '../../../helpers/training-service';
import { createTestUserData } from '../../../shared/test-factories';

import { catalogWithWordSearch } from './tool-call';

/** Barbell Bench Press, a fixed test-catalog id (src/app/test/setup.ts). */
const BENCH_ID = 'c7b0899c-a0f9-47ca-a69d-4bcd531b0c95';

describe('AC-CR1-8a — scripted query (test helper) against the real runtime', () => {
  const training = buildRealTrainingService({ now: wallClock });
  const { exerciseRepository, embeddingService } = catalogWithWordSearch(training.exerciseRepo);
  const deps = {
    trainingService: training.service,
    exerciseRepository,
    workoutSessionRepo: training.sessionRepo,
    embeddingService,
    userFactsService: new UserFactsRepository(),
    userService: new UserService(training.userRepo),
    workoutPlanRepository: new WorkoutPlanRepository(),
    now: () => new Date(),
    timezone: 'Europe/Berlin',
  };
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scripted-query-test-'));
  afterAll(() => fs.rmSync(configDir, { recursive: true, force: true }));

  const setup = async () => {
    const fake = createScriptedQuery();
    const runtime = new AgentSdkRuntime({
      query: fake.query,
      getSessionInfo: fake.getSessionInfo,
      env: { oauthToken: 'tok', configDir },
      processEnv: {},
      now: () => new Date(),
      logger: recordingLogger().logger,
    });
    const user = await training.userRepo.create(createTestUserData({ username: `sq_${randomUUID()}` }));
    const workout = await training.service.startSession(user.id, { status: 'in_progress' } as never);
    const { server, allowedTools } = buildCoachMcpServer(
      'workout',
      { kind: 'active', userId: user.id, workoutId: workout.id },
      deps,
    );
    const turn = (over: Partial<AgentTurn> = {}): AgentTurn => ({
      sessionId: randomUUID(),
      resume: false,
      systemPrompt: 'SYS',
      context: '<context>\nNOW\n</context>',
      userText: 'bench 80 for 8',
      mcpServer: server,
      allowedTools,
      model: 'sonnet',
      effort: 'low',
      maxTurns: 8,
      ...over,
    });
    return { fake, runtime, workoutId: workout.id, turn };
  };

  it('plays text + tool call + text: the real handler stores the set and its reply is the tool result', async () => {
    const { fake, runtime, workoutId, turn } = await setup();
    fake.enqueue([
      { say: 'Logging.', use: { tool: 'log_sets', input: { sets: [{ exerciseId: BENCH_ID, reps: 8, weight: 80 }] } } },
      { say: 'Done.' },
    ]);

    const result = await runtime.run(turn());

    const sets = (await training.service.getSessionDetails(workoutId))!.exercises.flatMap(e => e.sets);
    expect(sets.map(s => s.setData)).toEqual([expect.objectContaining({ type: 'strength', reps: 8, weight: 80 })]);
    const record = fake.last();
    expect(record.toolCalls).toHaveLength(1);
    expect(record.toolCalls[0]).toMatchObject({ tool: 'log_sets', isError: false, rejectedBySchema: false });
    expect(record.toolCalls[0]!.text).toContain('# Today');
    expect(result.events.map(e => e.kind)).toEqual(['assistant', 'tool_result', 'assistant']);
    expect(result.events[0]).toMatchObject({ kind: 'assistant', text: 'Logging.', model: SCRIPTED_MODEL });
    expect(result.events[1]).toMatchObject({
      kind: 'tool_result',
      toolName: 'mcp__coach__log_sets',
      result: record.toolCalls[0]!.text,
      isError: false,
    });
    expect(result.events[2]).toMatchObject({ kind: 'assistant', text: 'Done.' });
    expect(result.numTurns).toBe(2);
    expect(result.totalUsage.outputTokens).toBe(record.streamed!.usage.outputTokens);
    expect(result.rateLimit).toEqual(record.streamed!.rateLimit);
    expect(fake.exhausted).toBe(true);
  });

  it('a call that breaks the tool schema is an error result and never reaches the handler', async () => {
    const { fake, runtime, workoutId, turn } = await setup();
    fake.enqueue([{ use: { tool: 'log_sets', input: { sets: [] } } }, { say: 'Could not log.' }]);

    const result = await runtime.run(turn());

    expect(fake.last().toolCalls[0]).toMatchObject({ isError: true, rejectedBySchema: true });
    expect(result.events.find(e => e.kind === 'tool_result')).toMatchObject({ isError: true });
    expect((await training.service.getSessionDetails(workoutId))!.exercises).toEqual([]);
  });

  it('a new session can be resumed; an unknown one cannot; a forgotten one is gone for getSessionInfo', async () => {
    const { fake, runtime, turn } = await setup();
    const id = randomUUID();
    fake.enqueue([{ say: 'one' }]);
    fake.enqueue([{ say: 'two' }]);
    fake.enqueue([{ say: 'three' }]);

    await runtime.run(turn({ sessionId: id }));
    expect(await runtime.hasSession(id)).toBe(true);
    await expect(runtime.run(turn({ sessionId: id, resume: true }))).resolves.toMatchObject({
      events: [expect.objectContaining({ kind: 'assistant', text: 'two' })],
    });
    expect(fake.last().options).toMatchObject({ resume: id });

    fake.forgetSession(id);
    expect(await runtime.hasSession(id)).toBe(false);
    await expect(runtime.run(turn({ sessionId: id, resume: true }))).rejects.toThrow(/No conversation found/);
  });

  it('a scripted rate limit and a scripted outage arrive as the runtime typed errors', async () => {
    const { fake, runtime, turn } = await setup();
    fake.enqueue([
      { say: 'x', use: { tool: 'get_today', input: {} } },
      { apiError: 'rate_limit', rateLimit: { status: 'rejected', rateLimitType: 'five_hour', utilization: 1 } },
    ]);
    fake.enqueue([{ apiError: 'overloaded' }]);

    await expect(runtime.run(turn())).rejects.toBeInstanceOf(AgentLimitError);
    await expect(runtime.run(turn())).rejects.toBeInstanceOf(AgentUnavailableError);
  });

  it('no scripted turn left is a loud failure, not an invented answer', async () => {
    const { runtime, turn } = await setup();
    await expect(runtime.run(turn())).rejects.toThrow(/no scripted turn left/);
  });
});
