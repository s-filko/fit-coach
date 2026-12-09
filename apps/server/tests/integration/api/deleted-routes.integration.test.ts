/**
 * claude-runtime-r1 T13d (AC-CR1-13d, D20, D25): routes no client calls are deleted. The web app calls only
 * `useSession.ts` (`GET /session/active`, `POST /session/start`, `PATCH /session/:id/plan`, `POST /session/:id/begin`),
 * `useProfile.ts` (`GET /profile`) and `usePlan.ts` (`GET /plan`); the bot calls only `POST /api/bot/user`,
 * `/api/bot/chat`, `/chat/clear-context`, `/chat/compact` and `/voice/transcribe`. The caller evidence is the grep
 * guard `src/app/routes/__tests__/deleted-routes-callers.unit.test.ts`.
 *
 * Contract: an authenticated request to a deleted route gets Fastify's own 404 (`Route <METHOD>:<url> not found`),
 * never the route's answer — the session routes are called with a session the caller OWNS, so a 404 cannot come
 * from the ownership check. The dev-only endpoints of `test.plugin.ts` are gone in the test environment too. The
 * routes the web app and the bot use keep answering.
 */
import { buildServer } from '../../../src/app/server';
import { CONVERSATION_RUN_PORT_TOKEN } from '../../../src/domain/conversation/ports';
import { TRAINING_SERVICE_TOKEN } from '../../../src/domain/training/ports';
import { USER_SERVICE_TOKEN } from '../../../src/domain/user/ports';
import { getGlobalContainer, registerInfraServices } from '../../../src/main/register-infra-services';
import { buildSignedInitData } from '../../helpers/init-data';
import { createTestUserData } from '../../shared/test-factories';

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

type Method = 'GET' | 'POST';

describeIfDb('AC-CR1-13d — deleted routes (T13d)', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let initData: string;
  let sessionId: string;
  let userId: string;

  const appRequest = (method: Method | 'PATCH', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { 'x-init-data': initData }, payload: payload as never });

  const expectRouteNotFound = (res: { statusCode: number; json: () => unknown }, method: string, url: string) => {
    expect({ url, status: res.statusCode }).toEqual({ url, status: 404 });
    expect(res.json()).toMatchObject({ message: `Route ${method}:${url} not found` });
  };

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
    await app.ready();

    const telegramId = 700_000_000 + Math.floor(Math.random() * 99_999_999);
    initData = buildSignedInitData(process.env.TELEGRAM_TOKEN!, {
      user: { id: telegramId, first_name: 'Routes', username: `routes_${telegramId}` },
    });

    // The web app's own flow, through the kept routes: profile, start, plan edit, begin.
    const profile = await appRequest('GET', '/api/app/profile');
    expect(profile.statusCode).toBe(200);
    userId = profile.json().data.id;
    const started = await appRequest('POST', '/api/app/session/start');
    expect(started.statusCode).toBe(200);
    sessionId = started.json().data.id;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('the routes the web app uses keep answering', () => {
    it('GET /plan and GET /session/active answer 200', async () => {
      const plan = await appRequest('GET', '/api/app/plan');
      expect(plan.statusCode).toBe(200);
      expect(plan.json()).toEqual({ data: null });

      const active = await appRequest('GET', '/api/app/session/active');
      expect(active.statusCode).toBe(200);
      expect(active.json().data).toMatchObject({ id: sessionId, userId, status: 'planning' });
    });

    it('PATCH /session/:id/plan then POST /session/:id/begin move the owned session to in_progress', async () => {
      const patched = await appRequest('PATCH', `/api/app/session/${sessionId}/plan`, {
        exercises: [
          {
            exerciseId: 'c7b0899c-a0f9-47ca-a69d-4bcd531b0c95',
            exerciseName: 'Barbell Bench Press',
            targetSets: 3,
            targetReps: '8',
            restSeconds: 120,
          },
        ],
      });
      expect(patched.statusCode).toBe(200);

      const begun = await appRequest('POST', `/api/app/session/${sessionId}/begin`);
      expect(begun.statusCode).toBe(200);
      expect(begun.json().data).toMatchObject({ id: sessionId, status: 'in_progress' });
    });
  });

  describe('web-app routes no client calls are gone', () => {
    const cases: Array<{ method: Method; path: string; payload?: unknown }> = [
      { method: 'POST', path: '/api/app/session/:id/complete' },
      { method: 'POST', path: '/api/app/session/:id/skip' },
      { method: 'GET', path: '/api/app/session/:id' },
      { method: 'POST', path: '/api/app/session/:id/exercise', payload: { exerciseName: 'Barbell Bench Press' } },
      {
        method: 'POST',
        path: '/api/app/session/:id/set',
        payload: { exerciseName: 'Barbell Bench Press', setData: { type: 'strength', reps: 8, weight: 60 } },
      },
      { method: 'GET', path: '/api/app/session/history' },
      { method: 'POST', path: '/api/app/plan', payload: { goal: 'strength', daysPerWeek: 3 } },
      { method: 'POST', path: '/api/app/session/:id/recommend', payload: {} },
    ];

    it.each(cases.map(c => [`${c.method} ${c.path}`, c] as const))(
      '%s → 404, and the owned session is untouched',
      async (_name, c) => {
        const url = c.path.replace(':id', sessionId);
        const res = await appRequest(c.method, url, c.payload);
        expectRouteNotFound(res, c.method, url);

        const active = await appRequest('GET', '/api/app/session/active');
        expect(active.json().data).toMatchObject({ id: sessionId });
        expect(['completed', 'skipped']).not.toContain(active.json().data.status);
      },
    );
  });

  describe('bot routes no client calls are gone', () => {
    it('GET /api/bot/user/:id → 404 for a registered user', async () => {
      const created = await app.inject({
        method: 'POST',
        url: '/api/bot/user',
        headers: { 'x-api-key': process.env.BOT_API_KEY! },
        payload: createTestUserData(),
      });
      expect(created.statusCode).toBe(200);
      const url = `/api/bot/user/${userId}`;
      const res = await app.inject({ method: 'GET', url, headers: { 'x-api-key': process.env.BOT_API_KEY! } });
      expectRouteNotFound(res, 'GET', url);
    });
  });

  describe('test.plugin.ts endpoints are gone (also under NODE_ENV=test)', () => {
    it.each([
      ['GET', '/test'],
      ['GET', '/test-config'],
      ['GET', '/test-di'],
      ['POST', '/test-profile-save'],
    ] as Array<[Method, string]>)('%s %s → 404', async (method, url) => {
      const res = await app.inject({
        method,
        url,
        payload: method === 'POST' ? { userId, profileData: { firstName: 'Changed' } } : undefined,
      });
      expectRouteNotFound(res, method, url);
    });
  });
});
