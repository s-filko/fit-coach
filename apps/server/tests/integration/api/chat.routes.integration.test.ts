/**
 * POST /api/bot/chat, /chat/clear-context and /chat/compact over the real database (claude-runtime-r1 T8b, D10;
 * FI-API-03, FI-API-09). The bot names the sender by `telegramId`; the route resolves the user by the Telegram
 * provider id (`findByProvider('telegram', String(telegramId))`) and hands the run port the internal id. An unknown
 * Telegram id → 404 `{ error: { code: USER_NOT_FOUND } }` before the port is touched; a body still carrying `userId`
 * is rejected (no backward compatibility). The run port is a stub: these cases are about the route, not the turn.
 */
import { buildServer } from '../../../src/app/server';
import { CONVERSATION_RUN_PORT_TOKEN } from '../../../src/domain/conversation/ports';
import { TRAINING_SERVICE_TOKEN } from '../../../src/domain/training/ports';
import { type IUserService, USER_SERVICE_TOKEN } from '../../../src/domain/user/ports';
import { getGlobalContainer, registerInfraServices } from '../../../src/main/register-infra-services';
import { createTestUserData, generateTelegramId } from '../../shared/test-factories';

const apiKey = () => process.env.BOT_API_KEY!;

// The route talks to ConversationRunPort (ADR-0013 §11, AC-1335).
const stubRun = {
  run: jest.fn().mockResolvedValue({ text: 'Stub AI response', mode: 'coach', runId: 'stub-run' }),
  clearContext: jest.fn().mockResolvedValue(undefined),
  compact: jest.fn().mockResolvedValue('nothing_to_compact'),
};

describe('POST /api/bot/chat – integration', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let userService: IUserService;

  /** A user registered under a fresh Telegram id; returns both ids. */
  async function telegramUser(): Promise<{ telegramId: number; userId: string }> {
    const telegramId = generateTelegramId();
    const user = await userService.upsertUser(
      createTestUserData({ provider: 'telegram', providerUserId: String(telegramId) }),
    );
    return { telegramId, userId: user.id };
  }

  beforeAll(async () => {
    const container = getGlobalContainer();
    await registerInfraServices(container);
    userService = container.get(USER_SERVICE_TOKEN);
    app = buildServer();
    container.register(CONVERSATION_RUN_PORT_TOKEN, stubRun);

    app.decorate('services', {
      userService: container.get(USER_SERVICE_TOKEN) as never,
      trainingService: container.get(TRAINING_SERVICE_TOKEN) as never,
      conversationRun: container.get(CONVERSATION_RUN_PORT_TOKEN) as never,
      speechTranscriber: { isEnabled: () => false, transcribe: async () => ({ text: '' }) } as never,
    });

    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    stubRun.run.mockClear();
    stubRun.clearContext.mockClear();
    stubRun.compact.mockClear();
  });

  const postChat = (payload: unknown, headers: Record<string, string> = { 'x-api-key': apiKey() }) =>
    app.inject({ method: 'POST', url: '/api/bot/chat', headers, payload: payload as never });

  describe('successful message processing', () => {
    it('answers 200 with the run result text as content and a timestamp', async () => {
      const { telegramId } = await telegramUser();
      stubRun.run.mockResolvedValueOnce({ text: 'Custom stub response', mode: 'coach', runId: 'r2' });

      const res = await postChat({ telegramId, message: 'hi' });

      expect(res.statusCode).toBe(200);
      const json = res.json();
      expect(json.data.content).toBe('Custom stub response');
      expect(typeof json.data.timestamp).toBe('string');
    });

    it('T8b: resolves the Telegram id to the internal user id and passes it with the text to the run port', async () => {
      const { telegramId, userId } = await telegramUser();

      await postChat({ telegramId, message: 'Hello coach!' });

      expect(stubRun.run).toHaveBeenCalledTimes(1);
      expect(stubRun.run).toHaveBeenCalledWith({ userId, text: 'Hello coach!' });
    });

    it('T8b: a user registered under another provider with the same id is not the Telegram user', async () => {
      const telegramId = generateTelegramId();
      await userService.upsertUser(createTestUserData({ provider: 'discord', providerUserId: String(telegramId) }));

      const res = await postChat({ telegramId, message: 'hi' });

      expect(res.statusCode).toBe(404);
      expect(stubRun.run).not.toHaveBeenCalled();
    });
  });

  describe('error handling', () => {
    it('T8b: an unknown Telegram id → 404 { error: { code: USER_NOT_FOUND } }, the run port is not called', async () => {
      const res = await postChat({ telegramId: generateTelegramId(), message: 'hi' });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: { code: 'USER_NOT_FOUND' } });
      expect(stubRun.run).not.toHaveBeenCalled();
    });

    it.each([
      ['an empty body', {}],
      ['a body still carrying userId (D10: no backward compatibility)', { userId: 'some-user', message: 'hi' }],
      ['userId next to telegramId', { telegramId: 4242, userId: 'some-user', message: 'hi' }],
      ['a non-numeric telegramId', { telegramId: 'abc', message: 'hi' }],
      ['a missing message', { telegramId: 4242 }],
    ])('rejects %s with 400 and an error body', async (_name, payload) => {
      const res = await postChat(payload);

      expect(res.statusCode).toBe(400);
      expect(res.json()).toHaveProperty('error');
      expect(stubRun.run).not.toHaveBeenCalled();
    });

    it('rejects an empty message with 400', async () => {
      const { telegramId } = await telegramUser();

      const res = await postChat({ telegramId, message: '' });

      expect(res.statusCode).toBe(400);
      expect(stubRun.run).not.toHaveBeenCalled();
    });

    it('INV-LLM-006: returns 500 { error: { code: CORE_ERROR } } when the run throws — no exception message in the body', async () => {
      const { telegramId } = await telegramUser();
      const sentinel = 'SENTINEL_RUN_FAILURE_9f3c1a';
      stubRun.run.mockRejectedValueOnce(new Error(sentinel));

      const res = await postChat({ telegramId, message: 'hi' });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: { code: 'CORE_ERROR' } });
      expect(res.body).not.toContain(sentinel);
      expect(res.body).not.toContain('at ');
    });

    it('FI-API-09: a missing key (401) and a wrong key (403) are refused before the run port is called', async () => {
      const { telegramId } = await telegramUser();

      expect((await postChat({ telegramId, message: 'hi' }, {})).statusCode).toBe(401);
      expect((await postChat({ telegramId, message: 'hi' }, { 'x-api-key': 'nope' })).statusCode).toBe(403);
      expect(stubRun.run).not.toHaveBeenCalled();
    });
  });

  describe('POST /chat/clear-context (D15)', () => {
    const postClear = (payload: unknown) =>
      app.inject({
        method: 'POST',
        url: '/api/bot/chat/clear-context',
        headers: { 'x-api-key': apiKey() },
        payload: payload as never,
      });

    it('T8b: calls the run port with the internal id of the Telegram user', async () => {
      const { telegramId, userId } = await telegramUser();

      const res = await postClear({ telegramId });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ data: { ok: true } });
      expect(stubRun.clearContext).toHaveBeenCalledWith(userId);
      expect(stubRun.run).not.toHaveBeenCalled();
    });

    it('T8b: an unknown Telegram id → 404 { error: { code: USER_NOT_FOUND } }, nothing is cleared', async () => {
      const res = await postClear({ telegramId: generateTelegramId() });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: { code: 'USER_NOT_FOUND' } });
      expect(stubRun.clearContext).not.toHaveBeenCalled();
    });

    it('T8b: a body still carrying userId → 400, nothing is cleared', async () => {
      const { userId } = await telegramUser();

      const res = await postClear({ userId });

      expect(res.statusCode).toBe(400);
      expect(stubRun.clearContext).not.toHaveBeenCalled();
    });
  });

  describe('POST /chat/compact (D15)', () => {
    it('T8b: resolves the Telegram id; an unknown one → 404 USER_NOT_FOUND', async () => {
      const { telegramId, userId } = await telegramUser();
      const post = (payload: unknown) =>
        app.inject({
          method: 'POST',
          url: '/api/bot/chat/compact',
          headers: { 'x-api-key': apiKey() },
          payload: payload as never,
        });

      const ok = await post({ telegramId });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual({ data: { outcome: 'nothing_to_compact' } });
      expect(stubRun.compact).toHaveBeenCalledWith(userId);

      stubRun.compact.mockClear();
      const missing = await post({ telegramId: generateTelegramId() });
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toEqual({ error: { code: 'USER_NOT_FOUND' } });
      expect(stubRun.compact).not.toHaveBeenCalled();
    });
  });
});
