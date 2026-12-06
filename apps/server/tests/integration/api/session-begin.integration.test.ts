/**
 * POST /api/app/session/:id/begin refusals (API_SPEC § 4.4, INV-TRAINING-002): a session that is not in `planning`,
 * or a begin while another workout of the user is `in_progress`, is a 409 with a typed error code, never a 500.
 *
 * Contract fixed here (test guardian 2026-12-06): the 409 body is `{ error: { message: string, code } }` (API_SPEC
 * § Notes: `{ error: { message, code? } }`) with
 * - `SESSION_NOT_PLANNING` — the session's status is not `planning` (already begun, or finished);
 * - `ACTIVE_SESSION_EXISTS` — another session of the user is `in_progress` (the domain's `ActiveSessionExistsError`).
 * The code names follow the API's SCREAMING_SNAKE codes (`THREAD_BUSY`, `USER_NOT_FOUND`, `STT_UNAVAILABLE`).
 * Nothing changes on a refusal: the refused session keeps its status.
 *
 * POST /api/app/session/start (API_SPEC § 4.3) is pinned as it answers today: it creates a `planning` session, and
 * `TrainingService.startSession` checks for an active workout only when the status is not `planning`, so a start
 * while a workout is `in_progress` is 200 with a new planning session. The route's 409 branch (message match on
 * "already have an active session") is unreachable through this route today; this pin keeps a switch to typed
 * error mapping from changing the answer.
 */
import { buildServer } from '../../../src/app/server';
import { CONVERSATION_RUN_PORT_TOKEN } from '../../../src/domain/conversation/ports';
import { TRAINING_SERVICE_TOKEN } from '../../../src/domain/training/ports';
import { USER_SERVICE_TOKEN } from '../../../src/domain/user/ports';
import { getGlobalContainer, registerInfraServices } from '../../../src/main/register-infra-services';
import { buildSignedInitData } from '../../helpers/init-data';

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

describeIfDb('AC-CR1-13e — POST /api/app/session/:id/begin — refusals are 409 with a code (API_SPEC § 4.4)', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;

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
  });

  afterAll(async () => {
    await app.close();
  });

  /** A fresh web app user: requests signed with their own initData. */
  async function newWebUser() {
    const telegramId = 700_000_000 + Math.floor(Math.random() * 99_999_999);
    const initData = buildSignedInitData(process.env.TELEGRAM_TOKEN!, {
      user: { id: telegramId, first_name: 'Begin', username: `begin_${telegramId}` },
    });
    const request = (method: 'GET' | 'POST', url: string) =>
      app.inject({ method, url, headers: { 'x-init-data': initData } });
    const profile = await request('GET', '/api/app/profile');
    expect(profile.statusCode).toBe(200);
    return { request };
  }

  async function startPlanning(request: Awaited<ReturnType<typeof newWebUser>>['request']): Promise<string> {
    const started = await request('POST', '/api/app/session/start');
    expect(started.statusCode).toBe(200);
    return started.json().data.id as string;
  }

  async function statusOf(request: Awaited<ReturnType<typeof newWebUser>>['request']): Promise<unknown> {
    const active = await request('GET', '/api/app/session/active');
    return active.json().data;
  }

  it('POST /session/start while a workout is in_progress → 200 with a new planning session (today, § 4.3)', async () => {
    const { request } = await newWebUser();
    const first = await startPlanning(request);
    expect((await request('POST', `/api/app/session/${first}/begin`)).statusCode).toBe(200);

    const res = await request('POST', '/api/app/session/start');

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ status: 'planning' });
    expect(res.json().data.id).not.toBe(first);
    expect(await statusOf(request)).toMatchObject({ id: first, status: 'in_progress' });
  });

  it('a session already in_progress → 409 SESSION_NOT_PLANNING', async () => {
    const { request } = await newWebUser();
    const sessionId = await startPlanning(request);
    expect((await request('POST', `/api/app/session/${sessionId}/begin`)).statusCode).toBe(200);

    const again = await request('POST', `/api/app/session/${sessionId}/begin`);

    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: { message: expect.any(String), code: 'SESSION_NOT_PLANNING' } });
    expect(await statusOf(request)).toMatchObject({ id: sessionId, status: 'in_progress' });
  });

  it('another workout of the user in_progress → 409 ACTIVE_SESSION_EXISTS, the planning session stays planning', async () => {
    const { request } = await newWebUser();
    const first = await startPlanning(request);
    expect((await request('POST', `/api/app/session/${first}/begin`)).statusCode).toBe(200);
    // A planning session can be created while a workout is in progress (startSession checks only non-planning).
    const second = await startPlanning(request);

    const res = await request('POST', `/api/app/session/${second}/begin`);

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: { message: expect.any(String), code: 'ACTIVE_SESSION_EXISTS' } });
    const training = getGlobalContainer().get<{ getSessionDetails(id: string): Promise<{ status: string } | null> }>(
      TRAINING_SERVICE_TOKEN,
    );
    expect(await training.getSessionDetails(second)).toMatchObject({ status: 'planning' });
    expect(await training.getSessionDetails(first)).toMatchObject({ status: 'in_progress' });
  });
});
