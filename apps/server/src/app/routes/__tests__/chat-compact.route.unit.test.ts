/**
 * POST /chat/compact (manual compaction): the route talks to the run port
 * only, behind the same X-Api-Key guard and with the same typed error mapping
 * as /chat (INV-LLM-006 — the body carries only `code`). A stub port and no
 * database: the DB-backed route suite lives in tests/integration.
 *
 * claude-runtime-r1 T8b (D10): the body names the sender by `telegramId`; the route resolves the user through
 * `userService.findByProvider('telegram', String(telegramId))` and hands the port the internal id. An unknown
 * Telegram id → 404 `USER_NOT_FOUND` before the port is touched; a body still carrying `userId` → 400.
 */
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';

import { registerErrorHandler } from '@app/middlewares/error';
import botSecurityPlugin from '@app/plugins/bot-security.plugin';
import chatRoutesPlugin from '@app/plugins/chat-routes.plugin';

import {
  CoreError,
  LimitReachedError,
  LlmUnavailableError,
  ThreadBusyError,
  UserNotFoundError,
} from '@domain/conversation/ports';

import { loadConfig } from '@config/index';

const compact = jest.fn();

/** Users the fake user service knows, by Telegram id. */
const USERS_BY_TELEGRAM_ID: Record<string, { id: string }> = { '4242': { id: 'internal-user-1' } };
const lookups: [string, string][] = [];
const userService = {
  findByProvider: async (provider: string, providerUserId: string) => {
    lookups.push([provider, providerUserId]);
    return provider === 'telegram' ? (USERS_BY_TELEGRAM_ID[providerUserId] ?? null) : null;
  },
};

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);
  app.decorate('services', { conversationRun: { compact }, userService } as never);
  await app.register(
    async instance => {
      await instance.register(botSecurityPlugin);
      await instance.register(chatRoutesPlugin);
    },
    { prefix: '/api/bot' },
  );
  await app.ready();
  return app;
}

describe('POST /api/bot/chat/compact', () => {
  let app: FastifyInstance;
  const headers = () => ({ 'x-api-key': loadConfig().BOT_API_KEY as string });

  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    compact.mockReset();
    lookups.length = 0;
  });

  const call = (payload: unknown, h: Record<string, string> = headers()) =>
    app.inject({ method: 'POST', url: '/api/bot/chat/compact', headers: h, payload: payload as never });

  it.each(['compacted', 'nothing_to_compact'] as const)('returns the port outcome (%s)', async outcome => {
    compact.mockResolvedValue(outcome);

    const res = await call({ telegramId: 4242 });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ data: { outcome } });
    expect(lookups).toEqual([['telegram', '4242']]);
    expect(compact).toHaveBeenCalledWith('internal-user-1');
  });

  it('T8b: an unknown Telegram id → 404 USER_NOT_FOUND, the port is not touched', async () => {
    const res = await call({ telegramId: 999001 });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: { code: 'USER_NOT_FOUND' } });
    expect(compact).not.toHaveBeenCalled();
  });

  it.each([
    ['a body still carrying userId', { userId: 'internal-user-1' }],
    ['userId next to telegramId', { telegramId: 4242, userId: 'internal-user-1' }],
    ['a non-numeric telegramId', { telegramId: 'abc' }],
    ['a missing telegramId', {}],
  ])('T8b: rejects %s with 400 before any lookup', async (_name, payload) => {
    const res = await call(payload);

    expect(res.statusCode).toBe(400);
    expect(lookups).toEqual([]);
    expect(compact).not.toHaveBeenCalled();
  });

  it('rejects a missing key (401) and a wrong key (403) before the port is touched', async () => {
    expect((await call({ telegramId: 4242 }, {})).statusCode).toBe(401);
    expect((await call({ telegramId: 4242 }, { 'x-api-key': 'nope' })).statusCode).toBe(403);
    expect(lookups).toEqual([]);
    expect(compact).not.toHaveBeenCalled();
  });

  it.each([
    [new LlmUnavailableError('secret provider detail'), 503, 'LLM_UNAVAILABLE'],
    [new ThreadBusyError('secret detail'), 409, 'THREAD_BUSY'],
    [new UserNotFoundError('secret-user-id'), 404, 'USER_NOT_FOUND'],
    [new LimitReachedError('secret limit detail'), 429, 'LIMIT_REACHED'],
    [new CoreError('secret detail'), 500, 'CORE_ERROR'],
    [new Error('secret detail'), 500, 'CORE_ERROR'],
  ])('maps %p to %i with a code-only body', async (err, status, code) => {
    compact.mockRejectedValue(err);

    const res = await call({ telegramId: 4242 });

    expect(res.statusCode).toBe(status);
    expect(res.json()).toEqual({ error: { code } });
    expect(res.body).not.toContain('secret');
  });
});
