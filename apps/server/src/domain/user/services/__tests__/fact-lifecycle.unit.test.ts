/**
 * fact-lifecycle (fact-lifecycle plan Task 1, AC-FL-1): the pure owner of the
 * durability classes — per-class bounds clamping, the `permanent` gate, and
 * the expiry/review predicates. Every function takes `now` as data; the module
 * must never read the clock itself.
 */
import {
  FACT_LIFECYCLE_BOUNDS,
  ASK_ONCE_WINDOW_MS,
  PermanentFactRefusal,
  closureMoment,
  dueForReview,
  expiryAction,
  isActiveForPrompt,
  isExpired,
  isReviewDue,
  permanentAllowed,
  resolveLifecycle,
  reviewAfterOnConfirm,
} from '../fact-lifecycle';

const NOW = new Date('2026-09-20T12:00:00Z');
const DAY_MS = 86_400_000;

function daysLater(days: number): Date {
  return new Date(NOW.getTime() + days * DAY_MS);
}

describe('FACT_LIFECYCLE_BOUNDS (the single source of the class numbers)', () => {
  it('pins the owner-approved bounds: short 1–14 days, long-term 2 weeks–6 months', () => {
    expect(FACT_LIFECYCLE_BOUNDS.short).toEqual({ minDays: 1, maxDays: 14 });
    expect(FACT_LIFECYCLE_BOUNDS.longTerm).toEqual({ minDays: 14, maxDays: 182 });
    expect(FACT_LIFECYCLE_BOUNDS.permanentMinConfirmations).toBeGreaterThanOrEqual(2);
  });
});

describe('resolveLifecycle — per-class bounds clamping', () => {
  it('short: a TTL inside 1–14 days is kept verbatim, expiry computed from the passed `now`', () => {
    const resolved = resolveLifecycle({ durability: 'short', ttlDays: 7 }, NOW, { confirmations: 1 });
    expect(resolved).toEqual({
      durability: 'short',
      expiresAt: daysLater(7),
      reviewAfter: null,
      onExpiry: 'forget',
    });
  });

  it('short: a TTL below the minimum is clamped up to 1 day', () => {
    const resolved = resolveLifecycle({ durability: 'short', ttlDays: 0 }, NOW, { confirmations: 1 });
    expect(resolved.expiresAt).toEqual(daysLater(1));
  });

  it('short: a TTL above the maximum is clamped down to 14 days', () => {
    const resolved = resolveLifecycle({ durability: 'short', ttlDays: 90 }, NOW, { confirmations: 1 });
    expect(resolved.expiresAt).toEqual(daysLater(14));
  });

  it('short: a missing TTL keeps the full bounded window (14 days) — never dropped early', () => {
    const resolved = resolveLifecycle({ durability: 'short' }, NOW, { confirmations: 1 });
    expect(resolved.expiresAt).toEqual(daysLater(14));
  });

  it('short: on_expiry=ask_once is carried through, forget is the default', () => {
    expect(resolveLifecycle({ durability: 'short', onExpiry: 'ask_once' }, NOW, { confirmations: 1 }).onExpiry).toBe(
      'ask_once',
    );
    expect(resolveLifecycle({ durability: 'short' }, NOW, { confirmations: 1 }).onExpiry).toBe('forget');
  });

  it('long_term: a review date inside 14–182 days is kept verbatim', () => {
    const resolved = resolveLifecycle({ durability: 'long_term', reviewInDays: 90 }, NOW, { confirmations: 1 });
    expect(resolved).toEqual({
      durability: 'long_term',
      expiresAt: null,
      reviewAfter: daysLater(90),
      onExpiry: null,
    });
  });

  it('long_term: a review date below 2 weeks is clamped up to 14 days', () => {
    const resolved = resolveLifecycle({ durability: 'long_term', reviewInDays: 3 }, NOW, { confirmations: 1 });
    expect(resolved.reviewAfter).toEqual(daysLater(14));
  });

  it('long_term: a review date beyond 6 months is clamped down to 182 days', () => {
    const resolved = resolveLifecycle({ durability: 'long_term', reviewInDays: 400 }, NOW, { confirmations: 1 });
    expect(resolved.reviewAfter).toEqual(daysLater(182));
  });

  it('permanent carries no dates of any kind', () => {
    const resolved = resolveLifecycle({ durability: 'permanent', ttlDays: 5, reviewInDays: 30 }, NOW, {
      explicit: true,
      confirmations: 1,
    });
    expect(resolved.expiresAt).toBeNull();
    expect(resolved.reviewAfter).toBeNull();
    expect(resolved.onExpiry).toBeNull();
  });
});

describe('the permanent gate', () => {
  it('permanentAllowed: refused without the explicit flag below the confirmation threshold', () => {
    expect(permanentAllowed({ confirmations: FACT_LIFECYCLE_BOUNDS.permanentMinConfirmations - 1 })).toBe(false);
  });

  it('permanentAllowed: the explicit user statement allows it regardless of confirmations', () => {
    expect(permanentAllowed({ explicit: true, confirmations: 0 })).toBe(true);
  });

  it('permanentAllowed: enough confirmations allow it without an explicit statement', () => {
    expect(permanentAllowed({ confirmations: FACT_LIFECYCLE_BOUNDS.permanentMinConfirmations })).toBe(true);
  });

  it('resolveLifecycle refuses permanent without the gate (typed error, not a silent downgrade)', () => {
    expect(() => resolveLifecycle({ durability: 'permanent' }, NOW, { confirmations: 1 })).toThrow(
      PermanentFactRefusal,
    );
  });

  it('resolveLifecycle allows permanent with the gate and still emits no dates', () => {
    const resolved = resolveLifecycle({ durability: 'permanent' }, NOW, { explicit: true, confirmations: 1 });
    expect(resolved.durability).toBe('permanent');
    expect(resolved.expiresAt).toBeNull();
  });

  it('the gate never applies to short or long_term', () => {
    expect(() => resolveLifecycle({ durability: 'short' }, NOW, { confirmations: 0 })).not.toThrow();
    expect(() => resolveLifecycle({ durability: 'long_term' }, NOW, { confirmations: 0 })).not.toThrow();
  });
});

describe('isExpired / isReviewDue / isActiveForPrompt — predicates against a passed `now`', () => {
  it('isExpired: true at and after expiresAt (<=), false one millisecond before', () => {
    const expiresAt = new Date(NOW.getTime() + DAY_MS);
    const fact = { status: 'active', durability: 'short', expiresAt } as const;
    expect(isExpired(fact, new Date(NOW.getTime() + DAY_MS))).toBe(true);
    expect(isExpired(fact, new Date(NOW.getTime() + DAY_MS + 1))).toBe(true);
    expect(isExpired(fact, new Date(NOW.getTime() + DAY_MS - 1))).toBe(false);
  });

  it('isExpired: never for a null expiresAt or a non-short fact', () => {
    expect(isExpired({ status: 'active', durability: 'short', expiresAt: null }, NOW)).toBe(false);
    expect(
      isExpired({ status: 'active', durability: 'long_term', expiresAt: new Date(NOW.getTime() - DAY_MS) }, NOW),
    ).toBe(false);
  });

  it('isExpired: an archived fact is not "expired" — archive wins over the date', () => {
    const fact = { status: 'archived', durability: 'short', expiresAt: new Date(NOW.getTime() - DAY_MS) } as const;
    expect(isExpired(fact, NOW)).toBe(false);
  });

  it('isReviewDue: true at and after reviewAfter, false before; never for a null date or non-long_term', () => {
    const due = new Date(NOW.getTime() + DAY_MS);
    const fact = { status: 'active', durability: 'long_term', reviewAfter: due } as const;
    expect(isReviewDue(fact, new Date(NOW.getTime() + DAY_MS))).toBe(true);
    expect(isReviewDue(fact, new Date(NOW.getTime() + DAY_MS - 1))).toBe(false);
    expect(isReviewDue({ status: 'active', durability: 'long_term', reviewAfter: null }, NOW)).toBe(false);
    expect(
      isReviewDue({ status: 'active', durability: 'short', reviewAfter: new Date(NOW.getTime() - DAY_MS) }, NOW),
    ).toBe(false);
  });

  it('isReviewDue: never for an archived fact', () => {
    const fact = {
      status: 'archived',
      durability: 'long_term',
      reviewAfter: new Date(NOW.getTime() - DAY_MS),
    } as const;
    expect(isReviewDue(fact, NOW)).toBe(false);
  });

  it('isActiveForPrompt: active+unexpired only — archived or expired facts are out', () => {
    const live = { status: 'active', durability: 'short', expiresAt: new Date(NOW.getTime() + DAY_MS) } as const;
    const expired = { status: 'active', durability: 'short', expiresAt: new Date(NOW.getTime() - DAY_MS) } as const;
    const archived = { status: 'archived', durability: 'permanent', expiresAt: null } as const;
    expect(isActiveForPrompt(live, NOW)).toBe(true);
    expect(isActiveForPrompt(expired, NOW)).toBe(false);
    expect(isActiveForPrompt(archived, NOW)).toBe(false);
  });
});

describe('expiryAction — what performing an expiry means', () => {
  const expired = { status: 'active', durability: 'short', expiresAt: daysLater(-1) } as const;

  it('an expired ask_once fact is asked, then archived', () => {
    expect(expiryAction({ ...expired, onExpiry: 'ask_once' }, NOW)).toBe('ask');
  });

  it('an expired forget fact — or one with no flag — is archived silently', () => {
    expect(expiryAction({ ...expired, onExpiry: 'forget' }, NOW)).toBe('forget');
    expect(expiryAction({ ...expired, onExpiry: null }, NOW)).toBe('forget');
  });

  it('uses isExpired’s edge: at expiresAt exactly it is due, one millisecond before it is not', () => {
    const fact = { status: 'active', durability: 'short', onExpiry: 'ask_once', expiresAt: NOW } as const;
    expect(expiryAction(fact, NOW)).toBe('ask');
    expect(expiryAction(fact, new Date(NOW.getTime() - 1))).toBeNull();
  });

  describe('the staleness bound (askWindowMs, passed as data)', () => {
    const WEEK = 7 * DAY_MS;
    const askOnly = (expiredAgoMs: number) =>
      ({
        status: 'active',
        durability: 'short',
        onExpiry: 'ask_once',
        expiresAt: new Date(NOW.getTime() - expiredAgoMs),
      }) as const;

    it('within the window an ask_once fact is still asked, exactly AT it too', () => {
      expect(expiryAction(askOnly(WEEK - 1), NOW, WEEK)).toBe('ask');
      expect(expiryAction(askOnly(WEEK), NOW, WEEK)).toBe('ask');
    });

    it('strictly beyond the window it is archived silently, like forget — never a question', () => {
      expect(expiryAction(askOnly(WEEK + 1), NOW, WEEK)).toBe('forget');
      expect(expiryAction(askOnly(90 * DAY_MS), NOW, WEEK)).toBe('forget');
    });

    it('forget stays forget, an unexpired fact stays null, and no window means no bound', () => {
      expect(expiryAction({ ...askOnly(DAY_MS), onExpiry: 'forget' }, NOW, WEEK)).toBe('forget');
      expect(expiryAction({ ...askOnly(DAY_MS), expiresAt: daysLater(1) }, NOW, WEEK)).toBeNull();
      expect(expiryAction(askOnly(400 * DAY_MS), NOW)).toBe('ask');
    });
  });

  it('nothing to perform for an unexpired, archived or non-short fact', () => {
    expect(expiryAction({ ...expired, onExpiry: 'ask_once', expiresAt: daysLater(1) }, NOW)).toBeNull();
    expect(expiryAction({ ...expired, onExpiry: 'ask_once', status: 'archived' }, NOW)).toBeNull();
    expect(
      expiryAction({ status: 'active', durability: 'long_term', onExpiry: 'ask_once', expiresAt: daysLater(-1) }, NOW),
    ).toBeNull();
  });
});

describe('closureMoment — when an archived fact’s subject ended (the AC-FL-3 stale-evidence guard reads it)', () => {
  const base = { archivedAt: daysLater(-1), archivedReason: null, closedByUserAt: null, expiresAt: null } as const;

  it('the user’s word wins: closed_by_user_at', () => {
    expect(closureMoment({ ...base, archivedReason: 'user_closed', closedByUserAt: daysLater(-3) })).toEqual(
      daysLater(-3),
    );
  });

  it('an EXPIRED archive counts from the expiry date, not from when the archive happened to run', () => {
    expect(closureMoment({ ...base, archivedReason: 'expired', expiresAt: daysLater(-4) })).toEqual(daysLater(-4));
  });

  it('a superseded archive counts from archived_at', () => {
    expect(closureMoment({ ...base, archivedReason: 'superseded' })).toEqual(daysLater(-1));
  });
});

describe('dueForReview (AC-CR1-6c, FI-FACT-07/08)', () => {
  const base = { status: 'active' as const, durability: 'short' as const, onExpiry: 'ask_once' as const };

  it('the ask window is 7 days', () => {
    expect(ASK_ONCE_WINDOW_MS).toBe(7 * DAY_MS);
  });

  it('an expired ask_once fact is due; a forget fact, a live one and one past the window are not', () => {
    const askOnce = { ...base, id: 'a', expiresAt: daysLater(-1) };
    const forget = { ...base, id: 'b', onExpiry: 'forget' as const, expiresAt: daysLater(-1) };
    const live = { ...base, id: 'c', expiresAt: daysLater(1) };
    const stale = { ...base, id: 'd', expiresAt: daysLater(-8) };
    expect(dueForReview([askOnce, forget, live, stale], NOW).map(f => f.id)).toEqual(['a']);
  });

  it('a long-term fact is due once its review date has arrived and it was not asked since', () => {
    const lt = { status: 'active' as const, durability: 'long_term' as const, reviewAfter: daysLater(-2) };
    const notYet = { ...lt, id: 'n', reviewAfter: daysLater(2) };
    const never = { ...lt, id: 'x', reviewAskedAt: null };
    const askedBefore = { ...lt, id: 'y', reviewAskedAt: daysLater(-5) };
    const askedAfter = { ...lt, id: 'z', reviewAskedAt: daysLater(-1) };
    expect(dueForReview([notYet, never, askedBefore, askedAfter], NOW).map(f => f.id)).toEqual(['x', 'y']);
  });

  it('the ask window and the review date are inclusive boundaries', () => {
    const atWindowEdge = { ...base, id: 'edge', expiresAt: new Date(NOW.getTime() - ASK_ONCE_WINDOW_MS) };
    const pastWindow = { ...base, id: 'past', expiresAt: new Date(NOW.getTime() - ASK_ONCE_WINDOW_MS - 1) };
    const reviewToday = {
      id: 'today',
      status: 'active' as const,
      durability: 'long_term' as const,
      reviewAfter: NOW,
      reviewAskedAt: null,
    };
    expect(dueForReview([atWindowEdge, pastWindow, reviewToday], NOW).map(f => f.id)).toEqual(['edge', 'today']);
  });

  it('a permanent fact is never due', () => {
    const permanent = {
      id: 'p',
      status: 'active' as const,
      durability: 'permanent' as const,
      reviewAfter: daysLater(-3),
    };
    expect(dueForReview([permanent], NOW)).toEqual([]);
  });

  it('an archived fact is never due', () => {
    const archived = { ...base, id: 'a', status: 'archived' as const, expiresAt: daysLater(-1) };
    expect(dueForReview([archived], NOW)).toEqual([]);
  });
});

/**
 * D39 (owner direction 2026-12-06) with BR-CONV-026: a long-term fact past its review date is raised once (stamped
 * `reviewAskedAt`); when it is not confirmed within the ask window (`ASK_ONCE_WINDOW_MS`, 7 days) after that ask, the
 * expiry pass archives it as expired ('forget'), so it is never listed again. A confirmation (`rememberFact` outcome
 * `updated`) re-resolves the lifecycle: the review date moves past the ask, and the fact stays active. Permanent facts
 * never expire. The window is the same constant the ask_once rule uses, passed as data; at the edge the fact is still
 * within it (strictly beyond expires), as for ask_once.
 */
describe('D39 — expiryAction archives a long-term fact whose review was asked and not confirmed (BR-CONV-026)', () => {
  const asked = (askedAgoMs: number, over: Record<string, unknown> = {}) =>
    ({
      status: 'active',
      durability: 'long_term',
      reviewAfter: daysLater(-10),
      reviewAskedAt: new Date(NOW.getTime() - askedAgoMs),
      ...over,
    }) as const;

  it('asked 8 days ago and not confirmed since: archived as expired', () => {
    expect(expiryAction(asked(8 * DAY_MS), NOW, ASK_ONCE_WINDOW_MS)).toBe('forget');
  });

  it('the window edge: exactly 7 days after the ask it is still waiting, one millisecond later it expires', () => {
    expect(expiryAction(asked(ASK_ONCE_WINDOW_MS), NOW, ASK_ONCE_WINDOW_MS)).toBeNull();
    expect(expiryAction(asked(ASK_ONCE_WINDOW_MS + 1), NOW, ASK_ONCE_WINDOW_MS)).toBe('forget');
  });

  it('asked 6 days ago: still inside the window, nothing to perform', () => {
    expect(expiryAction(asked(6 * DAY_MS), NOW, ASK_ONCE_WINDOW_MS)).toBeNull();
  });

  it('confirmed after the ask (the review date moved past it): not expired', () => {
    const confirmed = asked(8 * DAY_MS, { reviewAfter: daysLater(14) });
    expect(expiryAction(confirmed, NOW, ASK_ONCE_WINDOW_MS)).toBeNull();
  });

  it('a review date long past but never asked: raised first, not expired', () => {
    const neverAsked = asked(0, { reviewAfter: daysLater(-60), reviewAskedAt: null });
    expect(expiryAction(neverAsked, NOW, ASK_ONCE_WINDOW_MS)).toBeNull();
    expect(dueForReview([{ ...neverAsked, id: 'n' }], NOW).map(f => f.id)).toEqual(['n']);
  });

  it('a permanent or an archived fact never expires this way', () => {
    expect(
      expiryAction(asked(30 * DAY_MS, { durability: 'permanent', reviewAfter: null }), NOW, ASK_ONCE_WINDOW_MS),
    ).toBeNull();
    expect(expiryAction(asked(30 * DAY_MS, { status: 'archived' }), NOW, ASK_ONCE_WINDOW_MS)).toBeNull();
  });

  it('the expired fact is not due for review again', () => {
    expect(dueForReview([{ ...asked(8 * DAY_MS), id: 'e' }], NOW)).toEqual([]);
  });
});

/**
 * D39 confirmation rule (orchestrator 2026-12-06): confirming a LONG-TERM fact — by any path, the facts job's `confirm`
 * (`confirmFact`) or `rememberFact` outcome `updated` — sets a new review date: `now` + the fact's own review interval
 * (current review date − creation time), clamped to the long-term bounds (`FACT_LIFECYCLE_BOUNDS.longTerm`, 14–182
 * days). The fact is then neither due nor expired. Short and permanent facts keep what they have. One definition
 * (`reviewAfterOnConfirm`), used by both write paths.
 */
describe('D39 — reviewAfterOnConfirm: a confirmed long-term fact gets a new review date (BR-CONV-026)', () => {
  const longTerm = (intervalDays: number) => ({
    durability: 'long_term' as const,
    createdAt: daysLater(-30),
    reviewAfter: daysLater(-30 + intervalDays),
  });

  it('now + the fact’s own interval (review date − creation)', () => {
    expect(reviewAfterOnConfirm(longTerm(28), NOW)).toEqual(daysLater(28));
    expect(reviewAfterOnConfirm(longTerm(90), NOW)).toEqual(daysLater(90));
  });

  it('the interval is clamped to the long-term bounds, the edges kept as they are', () => {
    const { minDays, maxDays } = FACT_LIFECYCLE_BOUNDS.longTerm;
    expect(reviewAfterOnConfirm(longTerm(10), NOW)).toEqual(daysLater(minDays));
    expect(reviewAfterOnConfirm(longTerm(minDays), NOW)).toEqual(daysLater(minDays));
    expect(reviewAfterOnConfirm(longTerm(maxDays), NOW)).toEqual(daysLater(maxDays));
    expect(reviewAfterOnConfirm(longTerm(200), NOW)).toEqual(daysLater(maxDays));
  });

  it('after the confirmation a raised, unconfirmed-looking fact is neither due nor expired', () => {
    // Created 40 days ago with a 28-day interval: due since day −12, raised on day −8 (after the due date), so without
    // a confirmation the ask window has run out.
    const raised = {
      id: 'k',
      status: 'active' as const,
      durability: 'long_term' as const,
      createdAt: daysLater(-40),
      reviewAfter: daysLater(-12),
      reviewAskedAt: daysLater(-8),
    };
    expect(expiryAction(raised, NOW, ASK_ONCE_WINDOW_MS)).toBe('forget'); // control: without the confirmation
    const confirmed = { ...raised, reviewAfter: reviewAfterOnConfirm(raised, NOW) };
    expect(expiryAction(confirmed, NOW, ASK_ONCE_WINDOW_MS)).toBeNull();
    expect(dueForReview([confirmed], NOW)).toEqual([]);
  });

  it('short and permanent facts keep what they have (no review date)', () => {
    expect(reviewAfterOnConfirm({ durability: 'short', createdAt: daysLater(-3), reviewAfter: null }, NOW)).toBeNull();
    expect(
      reviewAfterOnConfirm({ durability: 'permanent', createdAt: daysLater(-300), reviewAfter: null }, NOW),
    ).toBeNull();
  });

  it('a long-term fact without a review date is a loud error, not a guessed interval', () => {
    expect(() =>
      reviewAfterOnConfirm({ durability: 'long_term', createdAt: daysLater(-3), reviewAfter: null }, NOW),
    ).toThrow(/review date/);
  });
});
