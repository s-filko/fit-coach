/**
 * The composition root (claude-runtime-r1 T8c, AC-CR1-8c, D12): `registerInfraServices` puts the coach turn service,
 * behind the per-user run mutex, at the run port, builds the agent runtime from the config, sets
 * `process.env.CLAUDE_CONFIG_DIR` from `COACH_AGENT_CONFIG_DIR` (the SDK's `getSessionInfo` reads it in this process,
 * T7c).
 *
 * Everything is real (container, runtime, session service, close jobs, repositories, test database) except the model
 * and the CLI process: the SDK module is mapped to `scripted-sdk-module.ts`. The settings are given unusual values in
 * the environment so the test sees them reach the query, and the mutex wait is short so a busy user is seen quickly.
 *
 * RV-01: the transcript and the run store are registered once (`TRANSCRIPT_PORT_TOKEN`,
 * `CONVERSATION_RUN_SERVICE_TOKEN`) and the coach turn service writes through those very instances, not its own.
 *
 * That no graph or LangChain module is named by the composition is
 * `src/main/__tests__/composition-imports.unit.test.ts` (the T8c sentinels on the graph modules went with those
 * modules in T13a).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { desc, eq } from 'drizzle-orm';

import {
  CONVERSATION_RUN_PORT_TOKEN,
  CONVERSATION_RUN_SERVICE_TOKEN,
  TRANSCRIPT_PORT_TOKEN,
  type ConversationRunPort,
  type IConversationRunService,
  type TranscriptPort,
} from '@domain/conversation/ports';
import { USER_SERVICE_TOKEN, type IUserService } from '@domain/user/ports';

import { db } from '@infra/db/drizzle';
import { agentSessions, conversationRuns } from '@infra/db/schema';
import { Container } from '@infra/di/container';

import { registerInfraServices } from '../../../../src/main/register-infra-services';
import { scriptedSdk } from '../../../helpers/scripted-sdk-module';
import { createTestUserData, generateTelegramId } from '../../../shared/test-factories';

jest.mock('@anthropic-ai/claude-agent-sdk', () =>
  jest.requireActual('../../../helpers/scripted-sdk-module').scriptedSdkModule(),
);

const SETTINGS_ENV = {
  COACH_AGENT_MODEL: 'composition-root-test-model',
  COACH_AGENT_EFFORT: 'medium',
  COACH_AGENT_MAX_TURNS: '5',
  CLAUDE_CODE_OAUTH_TOKEN: 'composition-root-test-token',
  LLM_RUN_MUTEX_WAIT_MS: '150',
} as const;

describe('AC-CR1-8c — composition root: the coach turn service at the run port (T8c)', () => {
  const savedEnv: Record<string, string | undefined> = {};
  let configDir: string;
  let container: Container;
  let port: ConversationRunPort;
  let userService: IUserService;

  beforeAll(async () => {
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'composition-root-'));
    for (const key of [...Object.keys(SETTINGS_ENV), 'COACH_AGENT_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) {
      savedEnv[key] = process.env[key];
    }
    Object.assign(process.env, SETTINGS_ENV, { COACH_AGENT_CONFIG_DIR: configDir });
    delete process.env.CLAUDE_CONFIG_DIR;

    container = new Container();
    await registerInfraServices(container);
    port = container.get(CONVERSATION_RUN_PORT_TOKEN);
    userService = container.get(USER_SERVICE_TOKEN);
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    scriptedSdk().reset();
  });

  /** A registered user with a complete profile (coach mode). */
  async function coachUser(): Promise<string> {
    const user = await userService.upsertUser(
      createTestUserData({ provider: 'telegram', providerUserId: String(generateTelegramId()) }),
    );
    await userService.updateProfileData(user.id, {
      timezone: 'Europe/Berlin',
      gender: 'male',
      age: 32,
      height: '180',
      weight: '80',
      fitnessLevel: 'intermediate',
      fitnessGoal: 'build strength',
      profileStatus: 'complete',
    } as never);
    return user.id;
  }

  async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
    const start = Date.now();
    while (!condition()) {
      if (Date.now() - start > timeoutMs) {
        throw new Error('condition not reached in time');
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }

  it('sets process.env.CLAUDE_CONFIG_DIR from COACH_AGENT_CONFIG_DIR (T7c note)', () => {
    expect(process.env.CLAUDE_CONFIG_DIR).toBe(configDir);
  });

  it('a turn through the run port is an agent turn with the configured settings, stored as a coach run', async () => {
    const userId = await coachUser();
    scriptedSdk().enqueue([{ say: 'Ready when you are.' }]);

    const result = await port.run({ userId, text: 'What is the plan for today?' });

    expect(result.text).toBe('Ready when you are.');
    expect(result.mode).toBe('coach');
    expect(scriptedSdk().exhausted).toBe(true);

    const [query] = scriptedSdk().queries;
    expect(query.options).toMatchObject({
      model: SETTINGS_ENV.COACH_AGENT_MODEL,
      effort: SETTINGS_ENV.COACH_AGENT_EFFORT,
      maxTurns: Number(SETTINGS_ENV.COACH_AGENT_MAX_TURNS),
      cwd: path.join(configDir, 'workdir'),
      persistSession: true,
    });
    const env = query.options.env as Record<string, string>;
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(SETTINGS_ENV.CLAUDE_CODE_OAUTH_TOKEN);
    expect(env.CLAUDE_CONFIG_DIR).toBe(configDir);

    const [run] = await db
      .select()
      .from(conversationRuns)
      .where(eq(conversationRuns.userId, userId))
      .orderBy(desc(conversationRuns.createdAt));
    expect(run.runId).toBe(result.runId);
    expect(run.mode).toBe('coach');
    expect(run.outcome).toBe('ok');
    const [session] = await db.select().from(agentSessions).where(eq(agentSessions.userId, userId));
    expect(run.agentSessionId).toBe(session.id);
    expect(session.id).toBe(query.sessionId);
    expect(session.closedAt).toBeNull();
  });

  it('RV-01: the transcript port is registered and the coach turn writes through the container instances', async () => {
    const transcript = container.get<TranscriptPort>(TRANSCRIPT_PORT_TOKEN);
    const runs = container.get<IConversationRunService>(CONVERSATION_RUN_SERVICE_TOKEN);
    expect(transcript).toBeDefined();
    expect(typeof transcript.appendRunMessages).toBe('function');

    const appendSpy = jest.spyOn(transcript, 'appendRunMessages');
    const recordSpy = jest.spyOn(runs, 'recordAgentRun');
    try {
      const userId = await coachUser();
      scriptedSdk().enqueue([{ say: 'Through the shared stores.' }]);

      const result = await port.run({ userId, text: 'hello' });

      expect(appendSpy).toHaveBeenCalledWith(expect.objectContaining({ userId, runId: result.runId }));
      expect(recordSpy).toHaveBeenCalledWith(expect.objectContaining({ userId, runId: result.runId }));
    } finally {
      appendSpy.mockRestore();
      recordSpy.mockRestore();
    }
  });

  it('the run port is serialised per user: a second call while a turn is running → THREAD_BUSY, no query', async () => {
    const userId = await coachUser();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    scriptedSdk().enqueue([{ hold: gate }, { say: 'First answer.' }]);

    const first = port.run({ userId, text: 'first' });
    await waitFor(() => scriptedSdk().queries.length === 1);

    await expect(port.run({ userId, text: 'second' })).rejects.toMatchObject({ code: 'THREAD_BUSY' });
    expect(scriptedSdk().queries).toHaveLength(1);

    release();
    await expect(first).resolves.toMatchObject({ text: 'First answer.' });
    const runs = await db.select().from(conversationRuns).where(eq(conversationRuns.userId, userId));
    expect(runs).toHaveLength(1);
  });

  it('another user is not blocked by a running turn', async () => {
    const [userA, userB] = [await coachUser(), await coachUser()];
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    scriptedSdk().enqueue([{ hold: gate }, { say: 'Answer for A.' }]);
    scriptedSdk().enqueue([{ say: 'Answer for B.' }]);

    const first = port.run({ userId: userA, text: 'from A' });
    await waitFor(() => scriptedSdk().queries.length === 1);

    await expect(port.run({ userId: userB, text: 'from B' })).resolves.toMatchObject({ text: 'Answer for B.' });

    release();
    await expect(first).resolves.toMatchObject({ text: 'Answer for A.' });
  });

  it('clearContext and compact go through the same port: compact of a fresh user has nothing to compact', async () => {
    const userId = await coachUser();

    await expect(port.compact(userId)).resolves.toBe('nothing_to_compact');
    await expect(port.clearContext(userId)).resolves.toBeUndefined();
    expect(scriptedSdk().queries).toHaveLength(0);
  });
});
