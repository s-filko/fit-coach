/** Worlds and check builders the live scenarios share. Test data is English unless a case is about Russian. */
import { dbChecks, isFailure } from '../checks';
import type {
  CustomCheck,
  DbExpect,
  LiveStep,
  StepCondition,
  ToolCallView,
  WorldPlan,
  WorldProfile,
  WorldSpec,
  WorldSnapshot,
} from '../types';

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
  check: (_s, ctx) =>
    ctx.run?.context == null
      ? 'no context was audited for this run'
      : ctx.run.context.includes(needle)
        ? null
        : 'absent',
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

/** The reply asks the user something. */
export const replyAsks: CustomCheck = {
  name: 'the reply asks the user',
  check: (_s, ctx) => ((ctx.reply ?? '').includes('?') ? null : 'no question in the reply'),
};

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
