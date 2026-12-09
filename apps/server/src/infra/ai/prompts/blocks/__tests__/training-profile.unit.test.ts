/**
 * `renderTrainingProfile` (coach-simplification I1, AC-CS1-1): the stable `# Profile` — one line per fact,
 * deduplicated; no confirmation counts, no dates, no category headings; no registration goal or body metrics.
 */
import type { FactCategory, UserFact } from '@domain/user/ports';
import type { User } from '@domain/user/services/user.service';

import { renderTrainingProfile } from '../training-profile';

const USER: User = {
  id: 'u1',
  firstName: 'Alex',
  age: 34,
  gender: 'male',
  height: 180,
  weight: 80,
  fitnessLevel: 'intermediate',
  fitnessGoal: 'strength, 3 sessions a week',
};

let seq = 0;
function fact(category: FactCategory, text: string, over: Partial<UserFact> & { updated?: string } = {}): UserFact {
  seq += 1;
  const { updated, ...rest } = over;
  const at = new Date(updated ?? '2026-09-20T00:00:00.000Z');
  return {
    id: `f${seq}`,
    userId: 'u1',
    category,
    fact: text,
    factKey: `k${seq}`,
    muscleGroup: null,
    confirmations: 1,
    sourceTurnId: null,
    createdAt: at,
    updatedAt: at,
    durability: 'permanent',
    expiresAt: null,
    reviewAfter: null,
    phaseNote: null,
    phaseAt: null,
    onExpiry: null,
    status: 'active',
    archivedAt: null,
    archivedReason: null,
    closedByUserAt: null,
    supersedesId: null,
    context: null,
    evidence: null,
    ...rest,
  } as UserFact;
}

/** Eleven facts shaped like a real client's: three on the lower back, a break to drop and a progression scheme. */
const FACTS: UserFact[] = [
  fact('coaching_preference', 'Prefers machines and cables'),
  fact('physical_constraint', 'Lower back: dull heaviness, no acute pain', {
    muscleGroup: 'lower_back',
    updated: '2026-09-10T00:00:00.000Z',
  }),
  fact('physical_constraint', 'Lower back: avoid heavy axial loading', {
    muscleGroup: 'lower_back',
    updated: '2026-09-25T00:00:00.000Z',
    confirmations: 3,
  }),
  fact('physical_constraint', 'Lower back: stiff in the morning', {
    muscleGroup: 'lower_back',
    updated: '2026-09-18T00:00:00.000Z',
  }),
  fact('schedule_constraint', 'Trains about five times a week, no fixed days'),
  fact('exercise_preference', 'Short endurance holds for core', { muscleGroup: 'core' }),
  fact('equipment', 'Machine adds its own unknown weight', { muscleGroup: 'quads' }),
  fact('physiological_pattern', 'Reports effort as RPE himself'),
  fact('break', 'Pause after a trip, back on Sep 27'),
  fact('progression_scheme', 'progression_scheme id=double_progression — wants to progress by reps'),
  fact('coaching_preference', 'Speaks Russian'),
];

/** No fact is due for review: stated explicitly, the renderer has no default (orchestrator 2026-12-06). */
const NONE_DUE: ReadonlySet<string> = new Set();

describe('renderTrainingProfile', () => {
  it('starts with the user line, omitting unknown parts', () => {
    expect(
      renderTrainingProfile(USER, [fact('equipment', 'Home gym')], NONE_DUE)
        .split('\n')
        .slice(0, 2),
    ).toEqual(['# Profile', '- Alex, intermediate']);
    expect(renderTrainingProfile({ id: 'u2', firstName: 'Sam', weight: 70 }, [], NONE_DUE).split('\n')[1]).toBe(
      '- Sam',
    );
  });

  it('collapses facts on one (category, muscleGroup) to the latest one; ties go to more confirmations', () => {
    const text = renderTrainingProfile(USER, FACTS, NONE_DUE);
    const lowerBack = text.split('\n').filter(l => l.includes('Lower back'));
    expect(lowerBack).toEqual(['- Lower back: avoid heavy axial loading']);

    const tie = [
      fact('physical_constraint', 'Knee: old wording', { muscleGroup: 'quads', confirmations: 1 }),
      fact('physical_constraint', 'Knee: confirmed wording', { muscleGroup: 'quads', confirmations: 4 }),
    ];
    expect(renderTrainingProfile(USER, tie, NONE_DUE)).toContain('- Knee: confirmed wording');
    expect(renderTrainingProfile(USER, tie, NONE_DUE)).not.toContain('old wording');
  });

  it('drops break facts', () => {
    expect(renderTrainingProfile(USER, FACTS, NONE_DUE)).not.toContain('Pause after a trip');
  });

  it("shows a progression scheme as the client's words (the description when none), never its machine shape", () => {
    const text = renderTrainingProfile(USER, FACTS, NONE_DUE);
    expect(text).toContain('- Progression preference: wants to progress by reps');
    expect(text).not.toContain('double_progression');
    const bare = renderTrainingProfile(
      USER,
      [fact('progression_scheme', 'progression_scheme id=linear_progression')],
      NONE_DUE,
    );
    expect(bare).toContain('- Progression preference: Fixed sets and reps every workout.');
    const malformed = renderTrainingProfile(
      USER,
      [fact('progression_scheme', 'progression_scheme id=unknown_one')],
      NONE_DUE,
    );
    expect(malformed).not.toContain('unknown_one');
  });

  it('puts physical constraints first, then keeps the incoming order', () => {
    const lines = renderTrainingProfile(USER, FACTS, NONE_DUE).split('\n').slice(2);
    expect(lines).toEqual([
      '- Lower back: avoid heavy axial loading',
      '- Prefers machines and cables',
      '- Trains about five times a week, no fixed days',
      '- Short endurance holds for core',
      '- Machine adds its own unknown weight',
      '- Reports effort as RPE himself',
      '- Progression preference: wants to progress by reps',
      '- Speaks Russian',
    ]);
  });

  it('prints no confirmation counts, dates or category headings', () => {
    const text = renderTrainingProfile(USER, FACTS, NONE_DUE);
    expect(text).not.toMatch(/confirmed|×|\d{4}-\d{2}-\d{2}|updated|physical_constraint|coaching_preference/i);
  });

  it('adds the phase note of a long-term fact', () => {
    const f = fact('physical_constraint', 'Wrist injury', {
      durability: 'long_term',
      phaseNote: 'in a cast three weeks ago',
    });
    expect(renderTrainingProfile(USER, [f], NONE_DUE)).toContain('- Wrist injury (in a cast three weeks ago)');
  });

  it('shows neither the registration goal nor body metrics (i0 replay profile)', () => {
    for (const facts of [[], FACTS]) {
      const text = renderTrainingProfile(USER, facts, NONE_DUE);
      expect(text).not.toContain('Goal at registration');
      expect(text).not.toContain('3 sessions a week');
      expect(text).not.toMatch(/180 cm|80 kg|34/);
    }
  });

  it('says so when nothing is known', () => {
    expect(renderTrainingProfile(null, [], NONE_DUE)).toBe('# Profile\n- No profile data yet.');
  });
});

/**
 * BR-CONV-026 (prompt fix 2026-12-06): in the workout `# Profile` a fact due for review carries, inside its
 * parentheses after the phase note, when the client stated it and that it may no longer apply. `dueIds` is required.
 */
describe('BR-CONV-026 — renderTrainingProfile marks a fact due for review as unconfirmed', () => {
  const STATUS = 'stated 2026-09-20, not confirmed since; it may no longer apply';

  it('after the phase note of a due long-term fact, in the same parentheses', () => {
    const knee = fact('physical_constraint', 'Left knee pain', {
      durability: 'long_term',
      phaseNote: 'brace on for squats',
    });
    expect(renderTrainingProfile(USER, [knee], new Set([knee.id]))).toContain(
      `- Left knee pain (brace on for squats; ${STATUS})`,
    );
  });

  it('a due fact without a phase note gets the status alone in parentheses; a fact not due is unchanged', () => {
    const calf = fact('physical_constraint', 'Left calf tight after running');
    const gym = fact('equipment', 'Home gym');
    const lines = renderTrainingProfile(USER, [calf, gym], new Set([calf.id])).split('\n');
    expect(lines).toContain(`- Left calf tight after running (${STATUS})`);
    expect(lines).toContain('- Home gym');
    expect(lines.filter(l => l.includes('not confirmed since'))).toHaveLength(1);
  });

  it('dueIds is required: a call without it does not compile', () => {
    // @ts-expect-error -- the caller states which facts are due; there is no "none due" default.
    const render = (): string => renderTrainingProfile(USER, []);
    expect(typeof render).toBe('function');
  });
});
