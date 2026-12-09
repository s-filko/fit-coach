/**
 * USER_FACTS_V2 (fact-lifecycle plan Task 1, AC-FL-1): v1's shape plus the
 * lifecycle metadata the coach needs to tell yesterday from six months ago —
 * each fact carries its absolute date and confirmation count, and a long-term
 * fact shows its phase note. Still pure: the input rows are already-loaded
 * data; expired/archived facts never reach the block (the repository filters
 * them — the block never sees them, and the tests pin that it renders what
 * it is given, nothing more).
 */
import type { UserFact } from '@domain/user/ports';

import { renderBlock } from '../index';
import { USER_FACTS_V2 } from '../user-facts.v2';

function fact(overrides: Partial<UserFact> = {}): UserFact {
  return {
    id: 'f1',
    userId: 'u1',
    category: 'equipment',
    fact: 'Trains at home with dumbbells only',
    factKey: 'trains at home with dumbbells only',
    muscleGroup: null,
    confirmations: 1,
    sourceTurnId: null,
    createdAt: new Date('2026-09-01T00:00:00Z'),
    updatedAt: new Date('2026-09-01T00:00:00Z'),
    durability: 'permanent',
    expiresAt: null,
    reviewAfter: null,
    reviewIntervalDays: null,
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
  };
}

/** No fact is due for review: stated explicitly, the renderer has no default (orchestrator 2026-12-06). */
const NONE_DUE: ReadonlySet<string> = new Set();

describe('USER_FACTS_V2 (AC-FL-1: date + confirmations + phase note per fact)', () => {
  it('renders nothing — not an empty heading — for zero facts', () => {
    expect(renderBlock(USER_FACTS_V2, { facts: [], dueIds: NONE_DUE })).toBe('');
  });

  it('shows each fact with its absolute updated date and confirmation count', () => {
    const text = renderBlock(USER_FACTS_V2, {
      dueIds: NONE_DUE,
      facts: [fact({ updatedAt: new Date('2026-09-18T09:30:00Z'), confirmations: 3 })],
    });
    expect(text).toContain('## User Facts');
    expect(text).toContain('3× confirmed');
    expect(text).toContain('updated 2026-09-18');
  });

  it('dates are absolute UTC calendar days — no relative "yesterday", no clock', () => {
    const text = renderBlock(USER_FACTS_V2, {
      dueIds: NONE_DUE,
      facts: [fact({ fact: 'Sore legs after squats', updatedAt: new Date('2026-03-02T23:30:00Z') })],
    });
    expect(text).toContain('updated 2026-03-02');
  });

  it('a long_term fact carries its phase note', () => {
    const text = renderBlock(USER_FACTS_V2, {
      dueIds: NONE_DUE,
      facts: [
        fact({
          category: 'physical_constraint',
          fact: 'Broken wrist',
          durability: 'long_term',
          phaseNote: 'in a cast since 2026-09-10',
          updatedAt: new Date('2026-09-15T10:00:00Z'),
        }),
      ],
    });
    expect(text).toContain('in a cast since 2026-09-10');
    expect(text).toContain('updated 2026-09-15');
  });

  it('a phase note on a non-long_term fact is not rendered', () => {
    const text = renderBlock(USER_FACTS_V2, {
      dueIds: NONE_DUE,
      facts: [fact({ durability: 'short', phaseNote: 'should not appear' })],
    });
    expect(text).not.toContain('should not appear');
  });

  it('keeps v1 grouping and the muscle group in parens', () => {
    const facts: UserFact[] = [
      fact({ id: 'f1', category: 'equipment', fact: 'Has a barbell' }),
      fact({ id: 'f2', category: 'equipment', fact: 'Has dumbbells' }),
      fact({
        id: 'f3',
        category: 'physical_constraint',
        fact: 'Bad shoulder',
        muscleGroup: 'shoulders_front',
        durability: 'short',
        expiresAt: new Date('2026-09-25T00:00:00Z'),
      }),
    ];
    const text = renderBlock(USER_FACTS_V2, { facts, dueIds: NONE_DUE });
    expect(text.split('equipment:').length - 1).toBe(1);
    expect(text).toContain('physical_constraint:');
    expect(text).toContain('(shoulders_front)');
  });

  it('is pure: same input twice renders byte-identically', () => {
    const facts = [fact()];
    expect(renderBlock(USER_FACTS_V2, { facts, dueIds: NONE_DUE })).toBe(
      renderBlock(USER_FACTS_V2, { facts, dueIds: NONE_DUE }),
    );
  });
});

/**
 * BR-CONV-026 (prompt fix 2026-12-06, data/prompt-fixes/2026-12-06-due-review-not-raised.md): a fact due for
 * review (its id is in `dueIds`, from the already-computed `dueForReview`) says when the client stated it and that it
 * may no longer apply, instead of `updated <date>`. `dueIds` is required: no default stands for "none due".
 */
describe('BR-CONV-026 — USER_FACTS_V2 marks a fact due for review as unconfirmed', () => {
  const knee = fact({
    id: 'knee',
    category: 'physical_constraint',
    fact: 'Left knee pain, wears a brace for squats',
    durability: 'long_term',
    phaseNote: 'brace on for squats',
    confirmations: 2,
    updatedAt: new Date('2026-11-16T08:00:00Z'),
  });
  const home = fact({
    id: 'home',
    fact: 'Trains at home with dumbbells only',
    updatedAt: new Date('2026-11-30T08:00:00Z'),
  });

  it('the due fact carries the stated date and the unconfirmed status, not "updated"; the other keeps "updated"', () => {
    const lines = renderBlock(USER_FACTS_V2, { facts: [knee, home], dueIds: new Set(['knee']) }).split('\n');
    const kneeLine = lines.find(l => l.includes('Left knee pain'));
    const homeLine = lines.find(l => l.includes('Trains at home'));

    expect(kneeLine).toBe(
      '- Left knee pain, wears a brace for squats — brace on for squats · 2× confirmed · ' +
        'stated 2026-11-16, not confirmed since; it may no longer apply',
    );
    expect(homeLine).toContain('updated 2026-11-30');
    expect(homeLine).not.toContain('not confirmed since');
  });

  it('with no id due, every fact keeps "updated <date>"', () => {
    const text = renderBlock(USER_FACTS_V2, { facts: [knee, home], dueIds: NONE_DUE });
    expect(text).toContain('updated 2026-11-16');
    expect(text).not.toContain('not confirmed since');
  });

  it('dueIds is required: a call without it does not compile', () => {
    // @ts-expect-error -- the caller states which facts are due; there is no "none due" default.
    const render = (): string => renderBlock(USER_FACTS_V2, { facts: [home] });
    expect(typeof render).toBe('function');
  });
});
