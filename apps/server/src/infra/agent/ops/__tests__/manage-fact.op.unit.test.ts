/**
 * manageFactOp — `save` with `supersedesFactId` (claude-runtime-r1 live finding, 2026-12-06). The port (the
 * repository) decides whether the link names a closed fact of this user and throws `SupersedeTargetRefusal`
 * otherwise; the op turns it into a model-fixable llm_error that states the fact, like `PermanentFactRefusal`.
 * The port is mocked: the unit under test is the op's translation, the DB side is pinned in
 * tests/integration/database/user-facts.repository.integration.test.ts.
 */
import type { IUserFactsService, UserFact } from '@domain/user/ports';
import { PermanentFactRefusal, SupersedeTargetRefusal } from '@domain/user/services/fact-lifecycle';

import { manageFactOp, type ManageFactInput } from '../manage-fact.op';

const NOW = new Date('2026-12-06T10:00:00Z');
const USER_ID = 'user-1';
const ACTIVE_ID = '9b2f7c1e-4a51-4d0e-8f3a-2c6d5e7f8a90';
const UNKNOWN_ID = '0d3e9a7b-6c52-4f1e-9a8b-7c6d5e4f3a21';

/** The same refusal policy as the T13a tool refusals: state what is true, never tell the model what to call. */
const INSTRUCTION = /\b(call|retry|try again|ask the user|use the exact|copy the id|never invent|pass )/i;

const SAVE: ManageFactInput = {
  operation: 'save',
  category: 'physical_constraint',
  fact: 'Right knee pain, wears a brace for squats',
  durability: 'long_term',
  reviewInDays: 30,
};

const fact = (overrides: Partial<UserFact>): UserFact => ({
  id: 'new-row',
  userId: USER_ID,
  category: 'physical_constraint',
  fact: SAVE.fact!,
  factKey: 'right knee pain wears a brace for squats',
  muscleGroup: null,
  confirmations: 1,
  sourceTurnId: null,
  createdAt: NOW,
  updatedAt: NOW,
  durability: 'long_term',
  expiresAt: null,
  reviewAfter: new Date('2027-01-05T10:00:00Z'),
  reviewIntervalDays: 30,
  phaseNote: null,
  phaseAt: null,
  onExpiry: null,
  status: 'active',
  archivedAt: null,
  archivedReason: null,
  closedByUserAt: null,
  reviewAskedAt: null,
  supersedesId: null,
  context: null,
  evidence: null,
  ...overrides,
});

function portWith(rememberFact: jest.Mock): IUserFactsService {
  return { rememberFact } as unknown as IUserFactsService;
}

describe('AC-CR1-10c — manageFactOp — save with supersedesFactId', () => {
  it('an ACTIVE target: llm_error saying the fact is still active and that a correction is a save with its factId', async () => {
    const rememberFact = jest.fn().mockRejectedValue(new SupersedeTargetRefusal('active', ACTIVE_ID));

    const outcome = await manageFactOp(
      { userFactsService: portWith(rememberFact) },
      { userId: USER_ID, now: NOW },
      { ...SAVE, supersedesFactId: ACTIVE_ID },
    );

    expect(outcome).toEqual({
      ok: false,
      kind: 'llm_error',
      message:
        `Not saved: fact "${ACTIVE_ID}" is still active; supersedesFactId names a closed fact only. ` +
        `A correction of an active fact is a save with factId "${ACTIVE_ID}": it rewrites that fact in place.`,
    });
    expect(outcome.ok === false && outcome.message).not.toMatch(INSTRUCTION);
    expect(rememberFact).toHaveBeenCalledWith(USER_ID, expect.objectContaining({ supersedesFactId: ACTIVE_ID }), NOW);
  });

  it('a target that is no fact of this user: llm_error saying there is no such fact', async () => {
    const rememberFact = jest.fn().mockRejectedValue(new SupersedeTargetRefusal('not_found', UNKNOWN_ID));

    const outcome = await manageFactOp(
      { userFactsService: portWith(rememberFact) },
      { userId: USER_ID, now: NOW },
      { ...SAVE, supersedesFactId: UNKNOWN_ID },
    );

    expect(outcome).toEqual({
      ok: false,
      kind: 'llm_error',
      message: `Not saved: no fact with id "${UNKNOWN_ID}" for this user.`,
    });
  });

  it('the refusal is a typed domain error with its discriminator and target id', () => {
    const active = new SupersedeTargetRefusal('active', ACTIVE_ID);
    const missing = new SupersedeTargetRefusal('not_found', UNKNOWN_ID);

    expect(active).toBeInstanceOf(Error);
    expect(active).toMatchObject({ name: 'SupersedeTargetRefusal', reason: 'active', factId: ACTIVE_ID });
    expect(missing).toMatchObject({ name: 'SupersedeTargetRefusal', reason: 'not_found', factId: UNKNOWN_ID });
  });

  it('a created row linked to a CLOSED fact keeps the re-opening summary', async () => {
    const closedId = '5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d';
    const rememberFact = jest.fn().mockResolvedValue({ outcome: 'created', fact: fact({ supersedesId: closedId }) });

    const outcome = await manageFactOp(
      { userFactsService: portWith(rememberFact) },
      { userId: USER_ID, now: NOW },
      { ...SAVE, supersedesFactId: closedId },
    );

    expect(outcome).toEqual({
      ok: true,
      summary:
        'Fact saved: "Right knee pain, wears a brace for squats" (long_term) — a new statement re-opening a fact the ' +
        'user had closed.',
    });
  });

  it('the permanent refusal is unchanged, and any other port error propagates', async () => {
    const permanent = await manageFactOp(
      { userFactsService: portWith(jest.fn().mockRejectedValue(new PermanentFactRefusal())) },
      { userId: USER_ID, now: NOW },
      { ...SAVE, durability: 'permanent' },
    );
    expect(permanent).toMatchObject({ ok: false, kind: 'llm_error' });
    expect(permanent.ok === false && permanent.message).toMatch(/^Not saved: "permanent" needs/);

    const boom = new Error('connection terminated');
    await expect(
      manageFactOp(
        { userFactsService: portWith(jest.fn().mockRejectedValue(boom)) },
        { userId: USER_ID, now: NOW },
        SAVE,
      ),
    ).rejects.toBe(boom);
  });
});
