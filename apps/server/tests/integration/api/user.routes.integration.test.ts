import { buildServer } from '../../../src/app/server';
import { DrizzleUserRepository } from '../../../src/infra/db/repositories/user.repository';
import { getGlobalContainer, registerInfraServices } from '../../../src/main/register-infra-services';
import { createTestApiKey, createTestUserData } from '../../shared/test-factories';

describe('POST /api/bot/user – integration', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    const container = getGlobalContainer();
    await registerInfraServices(container);
    app = buildServer();

    // Decorate app with services for tests
    const { USER_SERVICE_TOKEN } = await import('../../../src/domain/user/ports');
    const { TRAINING_SERVICE_TOKEN } = await import('../../../src/domain/training/ports');
    const { CONVERSATION_RUN_PORT_TOKEN } = await import('../../../src/domain/conversation/ports');

    app.decorate('services', {
      userService: container.get(USER_SERVICE_TOKEN) as any,
      trainingService: container.get(TRAINING_SERVICE_TOKEN) as any,
      conversationRun: container.get(CONVERSATION_RUN_PORT_TOKEN) as any,
      speechTranscriber: { isEnabled: () => false, transcribe: async () => ({ text: '' }) } as never,
    });

    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  // Note: For API integration tests, we don't use transactions as they test the full stack
  // Data cleanup is handled by the test data factories with unique IDs

  /** The internal id stored for a provider account (the route no longer returns it, T8b). */
  async function storedUserId(provider: string, providerUserId: string): Promise<string> {
    const user = await new DrizzleUserRepository().findByProvider(provider, providerUserId);
    if (!user) {
      throw new Error(`no user stored for ${provider}:${providerUserId}`);
    }
    return user.id;
  }

  describe('successful user creation', () => {
    // claude-runtime-r1 T8b (D10, FI-API-01): the bot names users by Telegram id, so the response carries the
    // profile language only — no internal id.
    it('T8b: creates the user and answers { data: { languageCode } } only', async () => {
      const payload = createTestUserData({ languageCode: 'en' });

      const res = await app.inject({
        method: 'POST',
        url: '/api/bot/user',
        headers: { 'x-api-key': createTestApiKey() },
        payload,
      });

      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('application/json');
      expect(res.json()).toEqual({ data: { languageCode: 'en' } });
      // The user row exists under the provider account.
      expect(await storedUserId(payload.provider, payload.providerUserId)).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
    });

    // BUG-036 + owner language rule (R3): the bot reads the profile language from here, not from
    // msg.from.language_code.
    it('returns the stored profile language (BUG-036, R3), not the one sent on a later upsert', async () => {
      const payload = createTestUserData({ languageCode: 'ru' });
      const post = (body: unknown) =>
        app.inject({
          method: 'POST',
          url: '/api/bot/user',
          headers: { 'x-api-key': createTestApiKey() },
          payload: body as never,
        });

      const first = await post(payload);
      expect(first.statusCode).toBe(200);
      expect(first.json()).toEqual({ data: { languageCode: 'ru' } });

      // The same account comes back with another Telegram language: the stored profile language answers.
      const second = await post({ ...payload, languageCode: 'en' });
      expect(second.statusCode).toBe(200);
      expect(second.json()).toEqual({ data: { languageCode: 'ru' } });
    });

    it('T8b: a user without a language answers languageCode null', async () => {
      const { languageCode: _omitted, ...payload } = createTestUserData();

      const res = await app.inject({
        method: 'POST',
        url: '/api/bot/user',
        headers: { 'x-api-key': createTestApiKey() },
        payload,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ data: { languageCode: null } });
    });

    it('upsert: the same provider account maps to one stored user', async () => {
      const payload = createTestUserData();
      const post = () =>
        app.inject({
          method: 'POST',
          url: '/api/bot/user',
          headers: { 'x-api-key': createTestApiKey() },
          payload,
        });

      expect((await post()).statusCode).toBe(200);
      const id1 = await storedUserId(payload.provider, payload.providerUserId);
      expect((await post()).statusCode).toBe(200);
      const id2 = await storedUserId(payload.provider, payload.providerUserId);

      expect(id2).toBe(id1);
    });

    it('creates users of different providers independently', async () => {
      const providerUserId = `shared_${Date.now()}`;
      const payload1 = createTestUserData({ provider: 'telegram', providerUserId });
      const payload2 = createTestUserData({ provider: 'discord', providerUserId });
      const post = (payload: unknown) =>
        app.inject({
          method: 'POST',
          url: '/api/bot/user',
          headers: { 'x-api-key': createTestApiKey() },
          payload: payload as never,
        });

      expect((await post(payload1)).statusCode).toBe(200);
      expect((await post(payload2)).statusCode).toBe(200);
      expect(await storedUserId('telegram', providerUserId)).not.toBe(await storedUserId('discord', providerUserId));
    });
  });

  describe('error handling', () => {
    it('should handle missing required fields with proper validation error', async () => {
      const validKey = createTestApiKey();

      const res = await app.inject({
        method: 'POST',
        url: '/api/bot/user',
        headers: { 'x-api-key': validKey },
        payload: {}, // Missing required fields
      });

      // Should return 400 for validation errors
      expect(res.statusCode).toBe(400);
      expect(res.headers['content-type']).toContain('application/json');

      const json = res.json();
      expect(json).toHaveProperty('error');
      expect(json.error).toHaveProperty('message');
      expect(typeof json.error.message).toBe('string');
      // Should mention missing required fields
      expect(json.error.message.toLowerCase()).toMatch(/provider|provideruserid|required/);
    });
  });
});

describe('GET /api/bot/user/{id} – integration', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    const container = getGlobalContainer();
    await registerInfraServices(container);
    app = buildServer();

    // Decorate app with services for tests
    const { USER_SERVICE_TOKEN } = await import('../../../src/domain/user/ports');
    const { TRAINING_SERVICE_TOKEN } = await import('../../../src/domain/training/ports');
    const { CONVERSATION_RUN_PORT_TOKEN } = await import('../../../src/domain/conversation/ports');

    app.decorate('services', {
      userService: container.get(USER_SERVICE_TOKEN) as any,
      trainingService: container.get(TRAINING_SERVICE_TOKEN) as any,
      conversationRun: container.get(CONVERSATION_RUN_PORT_TOKEN) as any,
      speechTranscriber: { isEnabled: () => false, transcribe: async () => ({ text: '' }) } as never,
    });

    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  // Note: For API integration tests, we don't use transactions as they test the full stack
  // Data cleanup is handled by the test data factories with unique IDs

  it('should return user data when user exists', async () => {
    // First create a user
    const createPayload = createTestUserData();
    const validKey = createTestApiKey();

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/bot/user',
      headers: { 'x-api-key': validKey },
      payload: createPayload,
    });
    expect(createRes.statusCode).toBe(200);
    const stored = await new DrizzleUserRepository().findByProvider(
      createPayload.provider,
      createPayload.providerUserId,
    );
    const userId = stored!.id;

    // Then get the user
    const getRes = await app.inject({
      method: 'GET',
      url: `/api/bot/user/${userId}`,
      headers: { 'x-api-key': validKey },
    });

    expect(getRes.statusCode).toBe(200);
    expect(getRes.headers['content-type']).toContain('application/json');

    const json = getRes.json();
    expect(json).toEqual({
      data: {
        id: userId,
      },
    });
  });

  it('should return 404 when user does not exist', async () => {
    const validKey = createTestApiKey();
    const nonExistentId = '00000000-0000-0000-0000-000000000000';

    const res = await app.inject({
      method: 'GET',
      url: `/api/bot/user/${nonExistentId}`,
      headers: { 'x-api-key': validKey },
    });

    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toContain('application/json');

    const json = res.json();
    expect(json).toEqual({
      error: {
        message: 'User not found',
      },
    });
  });
});
