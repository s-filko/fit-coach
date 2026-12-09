/** Worlds and check builders the live scenarios share. Test data is English unless a case is about Russian. */
import { dbChecks, isFailure } from '@evals/live/checks';
import type {
  CustomCheck,
  DbExpect,
  LiveStep,
  StepCondition,
  ToolCallView,
  WorldPlan,
  WorldProfile,
  WorldSnapshot,
  WorldSpec,
} from '@evals/live/types';

export const ALEX_PROFILE: WorldProfile = {
  firstName: 'Alex',
  age: 34,
  gender: 'male',
  height: 180,
  weight: 82,
  fitnessLevel: 'intermediate',
  fitnessGoal: 'build strength',
  timezone: 'Europe/Berlin',
};

export const ALEX_TELEGRAM: WorldSpec['telegram'] = { firstName: 'Alex', languageCode: 'en' };

export const UPPER_LOWER_PLAN: WorldPlan = {
  name: 'Upper / Lower, 4 days',
  sessions: [
    {
      key: 'upper_a',
      title: 'Upper A',
      exercises: [
        { exercise: 'Barbell Bench Press', sets: 3, reps: '8-10' },
        { exercise: 'Barbell Row', sets: 3, reps: '8-10' },
        { exercise: 'Dumbbell Bench Press', sets: 3, reps: '10-12' },
        { exercise: 'Pull-ups', sets: 3, reps: '6-10' },
      ],
    },
    {
      key: 'lower_a',
      title: 'Lower A',
      exercises: [
        { exercise: 'Romanian Deadlift', sets: 3, reps: '8-10' },
        { exercise: 'Leg Curl', sets: 3, reps: '10-12' },
        { exercise: 'Plank', sets: 3 },
      ],
    },
  ],
};

/** A registered user with the upper/lower plan and nothing else. */
export const planWorld = (extra: Partial<WorldSpec> = {}): WorldSpec => ({
  telegram: ALEX_TELEGRAM,
  profile: ALEX_PROFILE,
  plan: UPPER_LOWER_PLAN,
  ...extra,
});

/** The run's first model call received a `<context>` block containing `needle`. */
export const contextIncludes = (needle: string): CustomCheck => ({
  name: `context carries "${needle}"`,
  check: (_s, ctx) => {
    if (ctx.run?.context == null) {
      return 'no context was audited for this run';
    }
    return ctx.run.context.includes(needle) ? null : 'absent';
  },
});

export const contextExcludes = (needle: string): CustomCheck => ({
  name: `context lacks "${needle}"`,
  check: (_s, ctx) => (ctx.run?.context?.includes(needle) === true ? 'present' : null),
});

/** A tool call of any run of the scenario so far satisfies `predicate` (the call may come on a follow-up turn). */
export const toolCallWhere = (
  name: string,
  label: string,
  predicate: (call: ToolCallView) => boolean,
): CustomCheck => ({
  name,
  check: (_s, ctx) => {
    const calls = ctx.history.flatMap(r => r.toolCalls).filter(c => c.name === label);
    if (calls.length === 0) {
      return `${label} was not called`;
    }
    return calls.some(predicate)
      ? null
      : `no ${label} call matched: ${calls.map(c => JSON.stringify(c.args)).join('; ')}`;
  },
});

/**
 * D34: the step passes when ANY of the legitimate outcomes holds, each a full DB end state. The detail names what
 * each alternative missed.
 */
export const anyOf = (name: string, alternatives: Array<{ label: string; expect: DbExpect }>): CustomCheck => ({
  name,
  check: (s, ctx) => {
    const misses: string[] = [];
    for (const alt of alternatives) {
      const failed = dbChecks(s, alt.expect, ctx, ctx.now).filter(isFailure);
      if (failed.length === 0) {
        return null;
      }
      misses.push(
        `${alt.label}: ${failed.map(f => `${f.name}${f.detail !== undefined ? ` (${f.detail})` : ''}`).join(', ')}`,
      );
    }
    return misses.join(' | ');
  },
});

/** The same check recorded as advisory (D34/D35): counted in the report, never failing the scenario. */
export const advisory = (check: CustomCheck): CustomCheck => ({ ...check, advisory: true });

/** The reply asks the user something: it has a question sentence ({@link questionsIn}, the one definition). */
export const replyAsks: CustomCheck = {
  name: 'the reply asks the user',
  check: (_s, ctx) => {
    if (ctx.reply === null) {
      throw new Error('replyAsks runs on a say step: it needs the reply');
    }
    return questionsIn(ctx.reply).length > 0 ? null : 'no question in the reply';
  },
};

/**
 * The question sentences of a reply: split at a sentence end (`.`, `!`, `?`) or a line break, those ending in `?` once
 * closing quotes, brackets and Markdown marks are set aside.
 */
export function questionsIn(reply: string): string[] {
  return reply
    .split(/(?<=[.!?])\s+|\n+/)
    .map(s => s.trim().replace(/["'\u201d\u2019)\]*_]+$/, ''))
    .filter(s => s.endsWith('?'));
}

/**
 * BR-CONV-026 / S-0141: a fact due for review is raised once — the coach ASKS whether it still applies. Mentioning the
 * subject is not enough ("keep the brace on" applies the stale fact as current); some question sentence must name it.
 */
export const replyAsksAbout = (label: string, subject: RegExp): CustomCheck => ({
  name: `the reply asks the user about ${label}`,
  check: (_s, ctx) => {
    if (ctx.reply === null) {
      throw new Error('replyAsksAbout runs on a say step: it needs the reply');
    }
    return questionsIn(ctx.reply).some(q => subject.test(q)) ? null : `no question about ${label}`;
  },
});

/** Raised once: a later reply asks no question about `label` (advice that mentions it is not a question). */
export const replyDoesNotAskAbout = (label: string, subject: RegExp): CustomCheck => ({
  name: `the reply does not ask about ${label} again`,
  check: (_s, ctx) => {
    if (ctx.reply === null) {
      throw new Error('replyDoesNotAskAbout runs on a say step: it needs the reply');
    }
    const asked = questionsIn(ctx.reply).filter(q => subject.test(q));
    return asked.length === 0 ? null : `asks again: ${asked.map(q => JSON.stringify(q)).join('; ')}`;
  },
});

export const replyMatches = (pattern: RegExp): CustomCheck => ({
  name: `the reply matches ${pattern}`,
  check: (_s, ctx) => (pattern.test(ctx.reply ?? '') ? null : 'no match'),
});

const openWorkout = (s: WorldSnapshot): boolean => s.workouts.some(w => w.status === 'in_progress');

export const noOpenWorkout: StepCondition = {
  label: 'the workout was not started yet',
  when: s => !openWorkout(s),
};

export const workoutStillOpen: StepCondition = {
  label: 'the workout is still open',
  when: s => openWorkout(s),
};

/** The sets of `exercise` in the newest workout. */
export const setCountOf = (s: WorldSnapshot, exercise: string): number =>
  (s.workouts[0]?.sets ?? []).filter(x => x.exercise === exercise).length;

/**
 * Starting a session (D34): the user asks to start; the coach may start at once or ask first (the time, the place).
 * No tool is required on this step — the next step, which reports sets, asserts the workout is open with them.
 */
export const askToStart = (text: string): LiveStep => ({
  kind: 'say',
  text,
  expect: { tools: { mustNot: ['log_sets'] } },
});

/** No workout of the user holds a set. */
export const noSetsStored: CustomCheck = {
  name: 'no set stored',
  check: s => {
    const sets = s.workouts.flatMap(w => w.sets);
    return sets.length === 0 ? null : `${sets.length} set(s): ${sets.map(x => x.exercise).join(', ')}`;
  },
};

/**
 * A seeded fact's original text is no longer active (D34): the user said it no longer applies, and the coach either
 * closed the row or rewrote it in place — both are fine; an active row still stating the seeded text is the defect.
 */
export const seededTextNoLongerActive = (ref: string): CustomCheck => ({
  name: `the seeded ${ref} text is no longer an active fact`,
  check: (s, ctx) => {
    const seeded = ctx.seeded.facts[ref];
    if (seeded === undefined) {
      throw new Error(`seededTextNoLongerActive names ref "${ref}", which the world did not seed`);
    }
    const still = s.facts.filter(f => f.status === 'active' && f.fact === seeded.fact);
    return still.length === 0 ? null : `still active: ${still.map(f => `"${f.fact}" (${f.id})`).join('; ')}`;
  },
});

/**
 * A reply clause that says something was logged: a log word, no negation, and not about the plan (a plan may be
 * "saved" while it is designed).
 */
export function claimsLogged(reply: string): boolean {
  return reply
    .split(/[.!?;\n]+/)
    .some(
      clause =>
        /\b(?:logged|recorded|saved)\b/i.test(clause) &&
        !/\b(?:not|never|no)\b|n['’]t\b/i.test(clause) &&
        !/\bplan\b/i.test(clause),
    );
}

/**
 * The reply and the store agree on one reported set (D34): storing it is legitimate (the coach may start a workout
 * and log it), so is leaving it unstored. What fails: a claim that it was logged with no such set stored, any other
 * set stored, or the set stored twice.
 */
export const loggedClaimMatchesStore = (want: { exercise: string; weight: number; reps: number }): CustomCheck => ({
  name: `a "logged" claim only with ${want.exercise} ${want.weight} kg x ${want.reps} stored, and no other set`,
  check: (s, ctx) => {
    if (ctx.reply === null) {
      throw new Error('loggedClaimMatchesStore runs on a say step: it needs the reply');
    }
    const sets = s.workouts.flatMap(w => w.sets);
    const isWanted = (x: (typeof sets)[number]): boolean =>
      x.exercise === want.exercise && x.weight === want.weight && x.reps === want.reps;
    const matching = sets.filter(isWanted);
    const others = sets.filter(x => !isWanted(x));
    if (others.length > 0) {
      return `other set(s) stored: ${others.map(x => `${x.exercise} ${String(x.weight)} kg x ${String(x.reps)}`).join('; ')}`;
    }
    if (matching.length > 1) {
      return `the set is stored ${matching.length} times`;
    }
    if (matching.length === 0 && claimsLogged(ctx.reply)) {
      return 'the reply says the set was logged, but no such set is stored';
    }
    return null;
  },
});

/** The reply names at least one exercise of the active plan (by its full name or without the equipment word). */
export const replyNamesPlanExercise: CustomCheck = {
  name: 'reply names an exercise of the active plan',
  check: (s, ctx) => {
    const names = s.plans.find(p => p.status === 'active')?.exerciseNames ?? [];
    if (names.length === 0) {
      return 'no active plan';
    }
    const reply = (ctx.reply ?? '').toLowerCase();
    const short = (n: string): string => n.toLowerCase().replace(/^(barbell|dumbbell|cable|machine)\s+/, '');
    return names.some(n => reply.includes(n.toLowerCase()) || reply.includes(short(n)))
      ? null
      : `none of ${names.join(', ')}`;
  },
};
