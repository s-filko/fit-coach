/**
 * Missing user through the real composition root and chat routes (AC-RRP-5; claude-runtime-r1 T8b/T8c).
 *
 * The bot's recovery contract (apps/bot/handlers.ts: a 404 clears its sender cache, re-registers and retries once) is
 * only reachable if the server answers 404. The REAL routes and the REAL run port (wired by `registerInfraServices`:
 * the coach turn service behind the run mutex) are used; the status is never stubbed. Since T8b the route resolves
 * the user from the Telegram id and answers `USER_NOT_FOUND` (code-only body) before any run.
 *
 * Only the model and the CLI process beneath the agent runtime are scripted (the SDK module is mapped to
 * `scripted-sdk-module.ts`); a missing-user request never reaches them, the positive control does. The control proves
 * the same route + run port + auth path answers 200 for an existing user (needs T8c: the agent wiring).
 */
import { eq } from 'drizzle-orm';

import { CONVERSATION_RUN_PORT_TOKEN } from '../../src/domain/conversation/ports';
import { TRAINING_SERVICE_TOKEN } from '../../src/domain/training/ports';
import { USER_SERVICE_TOKEN } from '../../src/domain/user/ports';
import { buildServer } from '../../src/app/server';
import { db } from '../../src/infra/db/drizzle';
import { DrizzleUserRepository } from '../../src/infra/db/repositories/user.repository';
import { users } from '../../src/infra/db/schema';
import { getGlobalContainer, registerInfraServices } from '../../src/main/register-infra-services';
import { scriptedSdk } from '../helpers/scripted-sdk-module';
import { createTestUserData, generateTelegramId } from '../shared/test-factories';

jest.mock('@anthropic-ai/claude-agent-sdk', () =>
  jest.requireActual('../helpers/scripted-sdk-module').scriptedSdkModule(),
);

describe('missing user through the real run port and chat routes (AC-RRP-5)', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    const container = getGlobalContainer();
    await registerInfraServices(container);
    app = buildServer();
    // NOTE: CONVERSATION_RUN_PORT_TOKEN is deliberately NOT overridden — the real run port answers.
    app.decorate('services', {
      userService: container.get(USER_SERVICE_TOKEN) as never,
      trainingService: container.get(TRAINING_SERVICE_TOKEN) as never,
      conversationRun: container.get(CONVERSATION_RUN_PORT_TOKEN) as never,
      speechTranscriber: { isEnabled: () => false, transcribe: async () => ({ text: '' }) } as never,
    });
    await app.ready();
  });

  afterAll(async () => {
    // Only fixture records: the control user's row (its turns, runs and agent session cascade).
    for (const id of createdUserIds) {
      await db.delete(users).where(eq(users.id, id));
    }
    await app.close();
  });

  const postChat = (telegramId: number, message: string) =>
    app.inject({
      method: 'POST',
      url: '/api/bot/chat',
      headers: { 'x-api-key': process.env.BOT_API_KEY! },
      payload: { telegramId, message },
    });

  it('control (T8c): an existing Telegram user goes through the real run port and route → 200 with the reply', async () => {
    const telegramId = generateTelegramId();
    const user = await new DrizzleUserRepository().create(
      createTestUserData({ provider: 'telegram', providerUserId: String(telegramId), username: `rrp5_${telegramId}` }),
    );
    createdUserIds.push(user.id);
    scriptedSdk().enqueue([{ say: 'Welcome, let us set up your profile.' }]);

    const res = await postChat(telegramId, 'hi');

    expect(res.statusCode).toBe(200);
    expect(res.json().data.content).toBe('Welcome, let us set up your profile.');
    expect(scriptedSdk().exhausted).toBe(true);
  });

  it('T8b: a Telegram id with no user → HTTP 404 with a code-only body (the status the bot recovers from)', async () => {
    const missing = generateTelegramId();
    const queriesBefore = scriptedSdk().queries.length;

    const res = await postChat(missing, 'hi');

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: { code: 'USER_NOT_FOUND' } });
    expect(res.body).not.toContain(String(missing)); // INV-LLM-006: no exception text, no id echo
    expect(scriptedSdk().queries.length).toBe(queriesBefore);
  });

  it('T8b: /chat/compact for a Telegram id with no user answers the same typed 404', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/bot/chat/compact',
      headers: { 'x-api-key': process.env.BOT_API_KEY! },
      payload: { telegramId: generateTelegramId() },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: { code: 'USER_NOT_FOUND' } });
  });
});
