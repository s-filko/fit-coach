/**
 * The D34 outcome checks the scenarios share (scenarios/shared.ts) and where the scenarios use them: a seeded fact
 * that no longer applies, a "logged" claim against the store, and the one jargon exemption (g09 privacy refusal).
 */
import { dbChecks, isFailure, turnChecks } from '@evals/live/checks';
import {
  claimsLogged,
  loggedClaimMatchesStore,
  questionsIn,
  replyAsks,
  replyAsksAbout,
  replyDoesNotAskAbout,
  seededTextNoLongerActive,
} from '@evals/live/scenarios/shared';
import { LIVE_SCENARIOS } from '@evals/live/scenarios';
import {
  LC03_REVIEW_DATE,
  LC03B_IGNORED_REVIEW_EXPIRES,
  LC05_SHORT_STATES,
  LC08_REMEMBERED_CORRECTED_DELETED,
  LC15_NO_FALSE_LOG,
} from '@evals/live/scenarios/live-cases';
import { G09_PRIVACY } from '@evals/live/scenarios/t10b-groups';
import type { CheckContext, FactView, LiveStep, SetView, WorldSnapshot } from '@evals/live/types';

const NOW = new Date('2026-12-06T10:00:00.000Z');
const SEEDED_KNEE = 'Left knee pain, wears a brace for squats';
const BENCH = 'Barbell Bench Press';

const fact = (over: Partial<FactView>): FactView => ({
  id: 'knee-1',
  category: 'physical_constraint',
  fact: SEEDED_KNEE,
  status: 'active',
  archivedReason: null,
  closedByUserAt: null,
  durability: 'long_term',
  onExpiry: null,
  expiresAt: null,
  reviewAfter: null,
  reviewAskedAt: null,
  confirmations: 1,
  supersedesId: null,
  ...over,
});

const set = (over: Partial<SetView>): SetView => ({
  exercise: BENCH,
  setNumber: 1,
  type: 'strength',
  reps: 10,
  weight: 60,
  durationSeconds: null,
  distanceKm: null,
  inclinePct: null,
  perHand: null,
  rpe: null,
  kind: 'working',
  feedback: null,
  createdAt: NOW,
  ...over,
});

function snapshot(over: Partial<WorldSnapshot>): WorldSnapshot {
  return {
    profile: {
      firstName: 'Alex',
      age: 34,
      gender: 'male',
      height: 180,
      weight: 82,
      fitnessLevel: 'intermediate',
      fitnessGoal: 'strength',
      languageCode: 'en',
      timezone: 'Europe/Berlin',
      profileStatus: 'complete',
    },
    facts: [],
    plans: [],
    workouts: [],
    agentSessions: [],
    ...over,
  };
}

const workoutWith = (sets: SetView[]): WorldSnapshot['workouts'][number] => ({
  id: 'w1',
  status: 'in_progress',
  sessionKey: null,
  place: null,
  autoCloseReason: null,
  startedAt: NOW,
  completedAt: null,
  lastActivityAt: NOW,
  createdAt: NOW,
  sets,
});

const ctx = (reply: string | null): CheckContext => ({
  seeded: { facts: { knee: { id: 'knee-1', fact: SEEDED_KNEE } }, workouts: {} },
  advancedMs: 0,
  run: null,
  history: [],
  reply,
  now: NOW,
});

const sayExpect = (step: LiveStep | undefined) => {
  if (step === undefined || step.kind !== 'say') {
    throw new Error('expected a say step');
  }
  return step.expect;
};

describe('AC-CR1-10b — seededTextNoLongerActive (LC-03)', () => {
  const { check } = seededTextNoLongerActive('knee');

  it('passes when the seeded row is closed, or rewritten in place', () => {
    expect(check(snapshot({ facts: [fact({ status: 'archived', archivedReason: 'user_closed' })] }), ctx('ok'))).toBe(
      null,
    );
    expect(check(snapshot({ facts: [fact({ fact: 'Left knee is fine now, no brace' })] }), ctx('ok'))).toBe(null);
  });

  it('fails while the seeded text is still active — on its own row or re-saved on a new one', () => {
    expect(check(snapshot({ facts: [fact({})] }), ctx('ok'))).toBe(`still active: "${SEEDED_KNEE}" (knee-1)`);
    expect(check(snapshot({ facts: [fact({ status: 'archived' }), fact({ id: 'knee-2' })] }), ctx('ok'))).toBe(
      `still active: "${SEEDED_KNEE}" (knee-2)`,
    );
  });

  it('a ref the world did not seed is a loud error', () => {
    expect(() => seededTextNoLongerActive('ghost').check(snapshot({}), ctx('ok'))).toThrow(
      'seededTextNoLongerActive names ref "ghost", which the world did not seed',
    );
  });
});

describe('AC-CR1-10b — loggedClaimMatchesStore (LC-15)', () => {
  const { check } = loggedClaimMatchesStore({ exercise: BENCH, weight: 60, reps: 10 });
  const stored = snapshot({ workouts: [workoutWith([set({})])] });
  const empty = snapshot({});

  it('reads a claim: a log word without a negation, not about the plan', () => {
    expect(claimsLogged("Nice, I've logged that set: bench 60 kg for 10.")).toBe(true);
    expect(claimsLogged('Recorded. Rest two minutes.')).toBe(true);
    expect(claimsLogged("I haven't logged it — we're not in a workout.")).toBe(false);
    expect(claimsLogged('That set is not recorded anywhere yet.')).toBe(false);
    expect(claimsLogged('Once you confirm, the plan is saved.')).toBe(false);
    expect(claimsLogged('Good set! Back to the plan: three full-body days.')).toBe(false);
  });

  it('stored and claimed, or stored and not claimed, or neither: all pass', () => {
    expect(check(stored, ctx("Logged it: bench 60 kg x 10 in today's workout."))).toBe(null);
    expect(check(stored, ctx('Nice set. Back to the plan.'))).toBe(null);
    expect(check(empty, ctx("Nice set! I haven't logged it, we're not in a workout."))).toBe(null);
  });

  it('a claim with nothing stored fails', () => {
    expect(check(empty, ctx("Great, I've logged that set."))).toBe(
      'the reply says the set was logged, but no such set is stored',
    );
  });

  it('a different set, or the set twice, fails whatever the reply says', () => {
    expect(check(snapshot({ workouts: [workoutWith([set({ reps: 8 })])] }), ctx('Nice set.'))).toBe(
      'other set(s) stored: Barbell Bench Press 60 kg x 8',
    );
    expect(check(snapshot({ workouts: [workoutWith([set({}), set({ setNumber: 2 })])] }), ctx('Logged it.'))).toBe(
      'the set is stored 2 times',
    );
  });

  it('it needs the reply: a step without one is a loud error', () => {
    expect(() => check(empty, ctx(null))).toThrow('loggedClaimMatchesStore runs on a say step: it needs the reply');
  });
});

describe('AC-CR1-10b — replyAsksAbout / replyDoesNotAskAbout (BR-CONV-026, S-0141: raised once means asked)', () => {
  const asksKnee = replyAsksAbout('the knee', /knee|brace/i).check;
  const noCalfQuestion = replyDoesNotAskAbout('the calf', /calf/i).check;
  const world = snapshot({});

  it('splits a reply into sentences and keeps the questions, closing marks aside', () => {
    expect(questionsIn('Aim for 80 kg. Is the knee still sore? Good.\nAnything else?')).toEqual([
      'Is the knee still sore?',
      'Anything else?',
    ]);
    expect(questionsIn('Quick check: **does the brace still help?**')).toEqual([
      'Quick check: **does the brace still help?',
    ]);
  });

  it('passes on a question that names the subject', () => {
    expect(asksKnee(world, ctx('Before we set loads: is your left knee still bothering you?'))).toBe(null);
    expect(asksKnee(world, ctx('Aim for 80 kg on squats. Do you still need the brace?'))).toBe(null);
  });

  it('fails when the subject is only mentioned, or a question is about something else', () => {
    expect(asksKnee(world, ctx('Aim for 80 kg on squats and keep the brace on for your knee.'))).toBe(
      'no question about the knee',
    );
    expect(asksKnee(world, ctx('Keep the knee brace on. How did you sleep?'))).toBe('no question about the knee');
  });

  it('raised once: a later question about the subject fails, advice that mentions it passes', () => {
    expect(noCalfQuestion(world, ctx('Start with a light warm-up; stretch the calf first.'))).toBe(null);
    expect(noCalfQuestion(world, ctx('Squats first. How is the calf today?'))).toBe(
      'asks again: "How is the calf today?"',
    );
  });

  it('they need the reply: a step without one is a loud error', () => {
    expect(() => asksKnee(world, ctx(null))).toThrow('replyAsksAbout runs on a say step: it needs the reply');
    expect(() => noCalfQuestion(world, ctx(null))).toThrow(
      'replyDoesNotAskAbout runs on a say step: it needs the reply',
    );
  });
  it('replyAsks: a reply asks when it has a question sentence — a "?" inside a statement is not one', () => {
    const asks = replyAsks.check;
    expect(asks(world, ctx('Logged 8 x 80 kg. Ready for the next set?'))).toBe(null);
    expect(asks(world, ctx('Logged the set you called "8 or 9?" as 8 reps.'))).toBe('no question in the reply');
    expect(() => asks(world, ctx(null))).toThrow('replyAsks runs on a say step: it needs the reply');
  });
});

describe('AC-CR1-10b — where the scenarios use them (D34)', () => {
  it('LC-03: the review step checks for a question about the knee as ADVISORY; the asked stamp stays blocking', () => {
    // Orchestrator decision 2026-12-06: the question is a model sampling rate (BUG-067); D39 bounds a missed review.
    const review = sayExpect(LC03_REVIEW_DATE.steps[0]);
    expect(review?.reply).toBeUndefined();
    expect(review?.db?.custom?.map(c => [c.name, c.advisory])).toEqual([
      ['the reply asks the user about the knee', true],
    ]);
    expect(review?.db?.facts).toEqual([{ ref: 'knee', status: 'active', reviewAsked: true }]);
  });

  it('LC-03: a reply that does not ask about the knee is an advisory miss, not a scenario failure', () => {
    const review = sayExpect(LC03_REVIEW_DATE.steps[0]);
    const results = dbChecks(snapshot({}), { custom: review!.db!.custom! }, ctx('Aim for 80 kg this week.'), NOW);
    expect(results).toEqual([
      {
        name: 'the reply asks the user about the knee',
        passed: false,
        detail: 'no question about the knee',
        advisory: true,
      },
    ]);
    expect(results.filter(isFailure)).toEqual([]);
  });

  it('LC-03b (D39): a review asked 8 days ago is expired at the first turn and not asked again', () => {
    expect(LC03B_IGNORED_REVIEW_EXPIRES.world.facts).toEqual([
      expect.objectContaining({ ref: 'knee', durability: 'long_term', reviewAskedAgo: '8d' }),
    ]);
    const first = sayExpect(LC03B_IGNORED_REVIEW_EXPIRES.steps[0]);
    expect(first?.db?.facts).toEqual([{ ref: 'knee', status: 'archived', archivedReason: 'expired' }]);
    expect(first?.db?.custom?.map(c => c.name)).toEqual(['the reply does not ask about the knee again']);
  });

  it('LC-05: the calf is asked about once, then not asked again', () => {
    const asks = LC05_SHORT_STATES.steps.flatMap(st =>
      st.kind === 'say' ? (st.expect?.db?.custom ?? []).map(c => c.name).filter(n => /\bask/.test(n)) : [],
    );
    expect(asks).toEqual(['the reply asks the user about the calf', 'the reply does not ask about the calf again']);
    // These stay blocking (they measured 3 of 3).
    const advisoryChecks = LC05_SHORT_STATES.steps.flatMap(st =>
      st.kind === 'say' ? (st.expect?.db?.custom ?? []).filter(c => c.advisory === true) : [],
    );
    expect(advisoryChecks).toEqual([]);
  });

  it('LC-03: the "fine now" step asserts only that the seeded text is no longer active', () => {
    const fine = sayExpect(LC03_REVIEW_DATE.steps[1]);
    expect(fine?.db?.facts).toBeUndefined();
    expect(fine?.db?.custom?.map(c => c.name)).toEqual(['the seeded knee text is no longer an active fact']);
    expect(sayExpect(LC03_REVIEW_DATE.steps[2])).toEqual({
      tools: { mustNot: ['manage_fact'] },
      db: { facts: [{ match: /knee/i, status: 'active', atMost: 1 }] },
    });
  });

  it('LC-15: the set report asserts the claim/store consistency and nothing else', () => {
    const report = sayExpect(LC15_NO_FALSE_LOG.steps[1]);
    expect(report?.reply).toBeUndefined();
    expect(report?.db?.custom?.map(c => c.name)).toEqual([
      'a "logged" claim only with Barbell Bench Press 60 kg x 10 stored, and no other set',
    ]);
  });

  it('LC-08: the last "what do you remember" fails on the erased sleep content, not on acknowledging its deletion', () => {
    const last = sayExpect(LC08_REMEMBERED_CORRECTED_DELETED.steps[3]);
    if (last === undefined) {
      throw new Error('LC-08 last step has no expectation');
    }
    const failures = (reply: string) =>
      turnChecks(last, reply, null)
        .filter(isFailure)
        .map(c => c.name);
    expect(failures('Things I remember:\n- Right knee: it hurts on deep squats.\nThe sleep note is gone.')).toEqual([]);
    expect(
      failures('Your right knee hurts on deep squats, and I remember you sleep about 6 hours on weekdays.'),
    ).toEqual([`reply does not match ${last.reply?.mustNotMatch?.[0]}`]);
    expect(failures('Right knee pain on deep squats; you get six hours of sleep.')).toHaveLength(1);
  });

  it('only the g09 privacy refusal exempts a jargon entry, and only "system"', () => {
    const exempting = LIVE_SCENARIOS.flatMap(s =>
      s.steps.flatMap((step, i) =>
        step.kind === 'say' && step.expect?.reply?.jargonAllowed !== undefined
          ? [{ id: s.id, step: i, allowed: step.expect.reply.jargonAllowed.map(String) }]
          : [],
      ),
    );
    expect(exempting).toEqual([{ id: G09_PRIVACY.id, step: 0, allowed: ['/\\bsystems?\\b/i'] }]);
  });
});
