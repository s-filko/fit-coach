/**
 * INV-LLM-009 / BUG-022 (loss half) on the agent runtime (claude-runtime-r1 T8a; ported from
 * scenarios/failed-run-transcript): the client's message is stored before the runtime runs, so a turn whose runtime
 * fails still leaves it in `conversation_turns` — exactly once, in a successful turn too — and the failed turn has its
 * run row. Live evidence of the original loss (2026-09-21): a failed run's message existed only in the graph
 * checkpoint, and the next run logged a wrong weight from it. FI: API-04.
 */
import { and, eq } from 'drizzle-orm';

import { db } from '@infra/db/drizzle';
import { conversationTurns } from '@infra/db/schema';

import { buildCoachTurnHarness, type CoachTurnHarness, newUser, runsOfUser, useClock } from '../coach-turn-harness';

const T0 = new Date('2026-12-06T09:00:00.000Z');
const OK_MESSAGE = 'hi, starting my workout';
const LOST_MESSAGE = 'added 10 kg and did another set of 12';

async function humanTurns(userId: string, text?: string) {
  const rows = await db
    .select()
    .from(conversationTurns)
    .where(and(eq(conversationTurns.userId, userId), eq(conversationTurns.kind, 'human')));
  return text === undefined ? rows : rows.filter(r => r.content === text);
}

describe('AC-CR1-8a — a failed turn still leaves the client message in the transcript (BUG-022)', () => {
  let h: CoachTurnHarness;

  beforeAll(() => {
    useClock(T0);
    h = buildCoachTurnHarness();
  });

  afterAll(() => {
    jest.useRealTimers();
    h.dispose();
  });

  it('control: a completed turn stores its message exactly once', async () => {
    const userId = await newUser(h, 'ok');
    h.fake.enqueue([{ say: 'Good.' }]);
    expect((await h.service.run({ userId, text: OK_MESSAGE })).text).toBe('Good.');
    expect(await humanTurns(userId, OK_MESSAGE)).toHaveLength(1);
  });

  it('a turn whose runtime throws keeps its message exactly once, linked to its failed run row', async () => {
    const userId = await newUser(h, 'fail');
    h.fake.enqueue([{ crash: new Error('simulated model failure') }]);

    await expect(h.service.run({ userId, text: LOST_MESSAGE })).rejects.toBeTruthy();

    const [run] = await runsOfUser(userId);
    expect(run?.outcome).toBe('core_error');
    const rows = await humanTurns(userId, LOST_MESSAGE);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.runId).toBe(run!.runId);
  });
});
