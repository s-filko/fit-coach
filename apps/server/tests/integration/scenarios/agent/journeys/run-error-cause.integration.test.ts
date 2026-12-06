/**
 * INV-LLM-009 on the agent runtime (claude-runtime-r1 T8a; ported from scenarios/run-error-cause): a non-ok run row
 * carries its cause — the thrown value's class and message — for every failure kind; an ok run leaves both null. The
 * provider outage of the old graph (an HTTP status on the model error) is now the runtime's typed errors (T7c):
 * `AgentUnavailableError` → `llm_unavailable`, `AgentLimitError` → `limit_reached`. FI: AUD-02.
 */
import { buildCoachTurnHarness, type CoachTurnHarness, newUser, runsOfUser, useClock } from '../coach-turn-harness';

const T0 = new Date('2026-12-06T09:00:00.000Z');

describe('AC-CR1-8a — a non-ok run carries its cause (INV-LLM-009)', () => {
  let h: CoachTurnHarness;

  beforeAll(() => {
    useClock(T0);
    h = buildCoachTurnHarness();
  });

  afterAll(() => {
    jest.useRealTimers();
    h.dispose();
  });

  const latestRun = async (userId: string) => {
    const runs = await runsOfUser(userId);
    return runs[runs.length - 1] ?? null;
  };

  it('control: an ok run leaves errorClass and errorMessage null', async () => {
    const userId = await newUser(h, 'ok');
    h.fake.enqueue([{ say: 'Good.' }]);
    await h.service.run({ userId, text: 'starting my workout' });
    expect(await latestRun(userId)).toMatchObject({ outcome: 'ok', errorClass: null, errorMessage: null });
  });

  // A failure inside the runtime is `AgentRunError` carrying the completed events (INV-LLM-008);
  // the cause's message stays.
  it('a failure inside the runtime: outcome core_error with the runtime error class and the cause', async () => {
    const userId = await newUser(h, 'core');
    h.fake.enqueue([{ crash: new TypeError('simulated core bug') }]);
    await expect(h.service.run({ userId, text: 'did a set' })).rejects.toMatchObject({ code: 'CORE_ERROR' });
    const run = await latestRun(userId);
    expect(run).toMatchObject({ outcome: 'core_error', errorClass: 'AgentRunError' });
    // The message starts with the cause's class and message.
    expect(run!.errorMessage).toMatch(/^TypeError: simulated core bug/);
  });

  it('an outage: outcome llm_unavailable with the runtime error class and its message', async () => {
    const userId = await newUser(h, 'outage');
    h.fake.enqueue([{ apiError: 'server_error' }]);
    await expect(h.service.run({ userId, text: 'one more set' })).rejects.toMatchObject({ code: 'LLM_UNAVAILABLE' });
    const run = await latestRun(userId);
    expect(run).toMatchObject({ outcome: 'llm_unavailable', errorClass: 'AgentUnavailableError' });
    expect(run!.errorMessage).toContain('scripted server_error');
  });

  it('a usage limit: outcome limit_reached with the runtime error class and its message', async () => {
    const userId = await newUser(h, 'limit');
    h.fake.enqueue([{ apiError: 'rate_limit', rateLimit: { status: 'rejected', rateLimitType: 'seven_day' } }]);
    await expect(h.service.run({ userId, text: 'and another' })).rejects.toMatchObject({ code: 'LIMIT_REACHED' });
    const run = await latestRun(userId);
    expect(run).toMatchObject({ outcome: 'limit_reached', errorClass: 'AgentLimitError' });
    expect(run!.errorMessage).toContain('scripted rate_limit');
  });

  it('an invalid request is neither a limit nor an outage: core_error', async () => {
    const userId = await newUser(h, 'invalid');
    h.fake.enqueue([{ apiError: 'invalid_request' }]);
    await expect(h.service.run({ userId, text: 'hello' })).rejects.toMatchObject({ code: 'CORE_ERROR' });
    expect(await latestRun(userId)).toMatchObject({ outcome: 'core_error', errorClass: 'AgentRunError' });
  });
});
