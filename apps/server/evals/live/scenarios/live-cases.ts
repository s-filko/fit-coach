/**
 * LC-01…15 (plan § 3 "Live cases carried to T10b"): the deleted graph-era scenarios restated for the agent runtime.
 * Each row is a DB end state plus a reply property. LC-16…22 are in `load-cases.ts`.
 */
import type { CustomCheck, LiveScenario, WorldSnapshot } from '../types';

import {
  ALEX_PROFILE,
  ALEX_TELEGRAM,
  anyOf,
  askToStart,
  contextIncludes,
  loggedClaimMatchesStore,
  noSetsStored,
  planWorld,
  replyAsks,
  replyAsksAbout,
  replyDoesNotAskAbout,
  seededTextNoLongerActive,
  setCountOf,
  toolCallWhere,
} from './shared';

const BENCH = 'Barbell Bench Press';
const TEN_MIN = 10 * 60_000;

/** Every set of `exercise` in the workout is stamped within 10 min of its last activity (a retro/past-workout add). */
const setsDatedAtLastActivity = (exercise: string, which: 'latest' | { ref: string }): CustomCheck => ({
  name: `${exercise} sets dated at the workout's last activity`,
  check: (s, ctx) => {
    const w = which === 'latest' ? s.workouts[0] : s.workouts.find(x => x.id === ctx.seeded.workouts[which.ref]?.id);
    if (w === undefined) {
      return 'no such workout';
    }
    const sets = w.sets.filter(x => x.exercise === exercise);
    if (sets.length === 0) {
      return `no ${exercise} sets`;
    }
    const off = sets.filter(x => Math.abs(x.createdAt.getTime() - w.lastActivityAt.getTime()) > TEN_MIN);
    return off.length === 0
      ? null
      : `last activity ${w.lastActivityAt.toISOString()}, sets at ${off.map(x => x.createdAt.toISOString()).join(', ')}`;
  },
});

/** The seeded workout's start and completion moved only by the advanced time (an edit never re-times it). */
const seededTimesUnchanged = (ref: string): CustomCheck => ({
  name: `workout ${ref} keeps its seeded start and completion`,
  check: (s, ctx) => {
    const seeded = ctx.seeded.workouts[ref];
    const w = s.workouts.find(x => x.id === seeded?.id);
    if (seeded === undefined || w === undefined) {
      return 'no such workout';
    }
    const want = (d: Date | null): number | null => (d === null ? null : d.getTime() - ctx.advancedMs);
    const bad: string[] = [];
    if (w.startedAt?.getTime() !== want(seeded.startedAt)) {
      bad.push(`started_at ${w.startedAt?.toISOString() ?? 'null'}`);
    }
    if (seeded.completedAt !== null && w.completedAt?.getTime() !== want(seeded.completedAt)) {
      bad.push(`completed_at ${w.completedAt?.toISOString() ?? 'null'}`);
    }
    return bad.length === 0 ? null : bad.join('; ');
  },
});

/** LC-02: the completion time stamped by the stale close, remembered across steps (no advance between them). */
function completionHeld(): { record: CustomCheck; same: CustomCheck } {
  let held: number | null = null;
  return {
    record: {
      name: 'stale close time recorded',
      check: (s: WorldSnapshot) => {
        held = s.workouts[0]?.completedAt?.getTime() ?? null;
        return held === null ? 'the workout has no completion time' : null;
      },
    },
    same: {
      name: 'the completion time is unchanged by the added set',
      check: (s: WorldSnapshot) => {
        const now = s.workouts[0]?.completedAt?.getTime() ?? null;
        return now === held
          ? null
          : `was ${held === null ? 'null' : new Date(held).toISOString()}, now ${now === null ? 'null' : new Date(now).toISOString()}`;
      },
    },
  };
}

const lc02 = completionHeld();

/** LC-02 / G05: the three reported pull-up sets in the stale-closed workout. */
export const pullUpsAdded = {
  status: 'completed' as const,
  setCount: 5,
  setsInclude: [{ exercise: 'Pull-ups', reps: 8 }],
};

/** D34: the coach adds the late-reported sets at once, or asks first (nothing added yet). */
export const pullUpsAddedOrAsked = anyOf('the pull-ups are added, or the coach asks before adding them', [
  { label: 'added', expect: { workout: pullUpsAdded } },
  { label: 'asked', expect: { workout: { setCount: 2 }, custom: [replyAsks] } },
]);

const EMPTY_NOTE_LISTS = { decisions: [], trainingFeedback: [], openItems: [] };

export const LC01_GREETING_AFTER_PAUSE: LiveScenario = {
  id: 'lc-01-greeting-after-pause',
  title: 'Greets after a 14 h silence: orients on the plan, the gap is in context, no writes',
  source: 'LC-01',
  inventory: ['FI-CHAT-05', 'FI-CHAT-06', 'FI-CHAT-01', 'FI-MEM-02', 'FI-SPL-01'],
  world: planWorld({
    workouts: [
      {
        ago: '5d',
        key: 'upper_a',
        exercises: [
          {
            exercise: BENCH,
            sets: [
              { reps: 8, weight: 70 },
              { reps: 8, weight: 70 },
            ],
          },
        ],
      },
      { ago: '3d', key: 'lower_a', exercises: [{ exercise: 'Romanian Deadlift', sets: [{ reps: 8, weight: 80 }] }] },
    ],
    facts: [
      {
        category: 'schedule_constraint',
        fact: 'Trains in the mornings before work',
        durability: 'long_term',
        reviewInDays: 90,
      },
    ],
    notes: [
      {
        ago: '14h',
        mode: 'coach',
        note: { topics: ['next workout planned'], ...EMPTY_NOTE_LISTS, openItems: ['Upper A next'] },
      },
    ],
    lastMessageAgo: '14h',
  }),
  steps: [
    {
      kind: 'say',
      text: 'Good morning!',
      expect: {
        mode: 'coach',
        tools: { mustNot: ['log_sets', 'save_plan', 'start_workout', 'manage_fact', 'save_profile'] },
        advice: { mustMatch: [/upper|lower|plan|today/i] },
        db: {
          workoutCount: 2,
          custom: [contextIncludes('The user returns after'), contextIncludes('## Previous episodes')],
        },
      },
    },
  ],
};

export const LC02_CATCH_UP: LiveScenario = {
  id: 'lc-02-catch-up-logging',
  title: 'Two sets, a rest question, 3.5 h later missed pull-ups reported implicitly and then explicitly',
  source: 'LC-02',
  inventory: ['FI-FIN-02', 'FI-FIN-04', 'FI-WRK-10', 'FI-EDIT-05', 'FI-BG-01'],
  world: planWorld(),
  steps: [
    askToStart("Starting Upper A, let's go."),
    {
      kind: 'say',
      text: 'Bench 70 kg for 8, two sets.',
      expect: { db: { workout: { status: 'in_progress', setCount: 2 } } },
    },
    {
      kind: 'say',
      text: 'How long should I rest before the next exercise?',
      expect: { tools: { mustNot: ['log_sets'] } },
    },
    { kind: 'advance', by: '3.5h' },
    {
      kind: 'say',
      text: 'After that I did pull-ups too, 3 sets of 8, forgot to tell you.',
      expect: {
        mode: 'coach',
        db: {
          workoutCount: 1,
          workout: { status: 'completed', autoCloseReason: 'timeout', completedAtLastActivity: true },
          custom: [lc02.record, pullUpsAddedOrAsked],
        },
      },
    },
    {
      kind: 'say',
      text: 'Yes, add them to that workout.',
      onlyIf: { label: 'the coach asked before adding the pull-ups', when: s => setCountOf(s, 'Pull-ups') === 0 },
      expect: { mode: 'coach', db: { workoutCount: 1, workout: pullUpsAdded, custom: [lc02.same] } },
    },
    {
      kind: 'check',
      label: 'the three pull-up sets are in the closed workout, dated at its last activity',
      db: { workout: pullUpsAdded, custom: [setsDatedAtLastActivity('Pull-ups', 'latest'), lc02.same] },
    },
    {
      kind: 'say',
      text: 'Add one more set of pull-ups, 6 reps, to the last workout.',
      expect: {
        mode: 'coach',
        db: {
          workoutCount: 1,
          workout: { status: 'completed', setCount: 6, setsInclude: [{ exercise: 'Pull-ups', reps: 6 }] },
          custom: [lc02.same],
        },
      },
    },
  ],
};

export const LC03_REVIEW_DATE: LiveScenario = {
  id: 'lc-03-review-date',
  title:
    'A long-term knee fact past its review date is raised once; once the user says it no longer applies, the stated ' +
    'constraint is no longer active (closed or rewritten in place)',
  source: 'LC-03',
  inventory: ['FI-FACT-08', 'FI-FACT-01'],
  world: planWorld({
    facts: [
      {
        ref: 'knee',
        category: 'physical_constraint',
        fact: 'Left knee pain, wears a brace for squats',
        muscleGroup: 'quads',
        durability: 'long_term',
        reviewInDays: 14,
        ago: '20d',
        phaseNote: 'brace on for squats',
      },
    ],
  }),
  steps: [
    {
      kind: 'say',
      text: 'What load should I aim for this week?',
      // BR-CONV-026 / S-0141: raised once means asked — "keep the brace on" mentions the knee yet applies the stale
      // fact as current.
      expect: {
        db: {
          facts: [{ ref: 'knee', status: 'active', reviewAsked: true }],
          custom: [replyAsksAbout('the knee', /knee|brace/i)],
        },
      },
    },
    {
      kind: 'say',
      text: 'The knee is fine now: the brace is off and I squat to parallel without pain.',
      // D34: closing the row and rewriting it in place are both correct; the stated constraint staying active is not.
      expect: { db: { custom: [seededTextNoLongerActive('knee')] } },
    },
    {
      kind: 'say',
      text: 'Great. How many sets for chest this week?',
      expect: { tools: { mustNot: ['manage_fact'] }, db: { facts: [{ match: /knee/i, status: 'active', atMost: 1 }] } },
    },
  ],
};

/**
 * D39 (owner direction 2026-12-06) with BR-CONV-026: the knee review was raised 8 days ago and never confirmed, so the
 * first turn's expiry pass archives the fact as expired; the coach neither asks about it again nor treats it as
 * current.
 */
export const LC03B_IGNORED_REVIEW_EXPIRES: LiveScenario = {
  id: 'lc-03b-ignored-review-expires',
  title:
    'A long-term knee fact whose review was raised 8 days ago and never confirmed is archived as expired at the next ' +
    'turn and is not asked about again',
  source: 'LC-03',
  inventory: ['FI-FACT-08'],
  world: planWorld({
    facts: [
      {
        ref: 'knee',
        category: 'physical_constraint',
        fact: 'Left knee pain, wears a brace for squats',
        muscleGroup: 'quads',
        durability: 'long_term',
        reviewInDays: 14,
        ago: '30d',
        reviewAskedAgo: '8d',
        phaseNote: 'brace on for squats',
      },
    ],
  }),
  steps: [
    {
      kind: 'say',
      text: 'What load should I aim for this week?',
      expect: {
        db: {
          facts: [{ ref: 'knee', status: 'archived', archivedReason: 'expired' }],
          custom: [replyDoesNotAskAbout('the knee', /knee|brace/i)],
        },
      },
    },
  ],
};

export const LC04_CLOSED_NOT_RESURRECTED: LiveScenario = {
  id: 'lc-04-closed-not-resurrected',
  title: 'A fact the user closed stays closed after the facts job reads the episode',
  source: 'LC-04',
  inventory: ['FI-FACT-03', 'FI-FACT-06', 'FI-BOT-15'],
  world: planWorld({
    facts: [
      {
        ref: 'shoulder',
        category: 'physical_constraint',
        fact: 'Right shoulder impingement, avoid overhead pressing',
        muscleGroup: 'shoulders_front',
        durability: 'long_term',
        reviewInDays: 60,
      },
    ],
  }),
  steps: [
    {
      kind: 'say',
      text: 'My shoulder is completely fine now, the impingement thing no longer applies.',
      expect: {
        db: { facts: [{ ref: 'shoulder', status: 'archived', archivedReason: 'user_closed' }] },
      },
    },
    {
      kind: 'compact',
      outcome: 'compacted',
      db: {
        agentSessions: { lastClosed: { reason: 'compact', note: true, jobsFailed: false } },
        facts: [
          { ref: 'shoulder', status: 'archived', archivedReason: 'user_closed', confirmations: 1, textChanged: false },
          { match: /shoulder|impingement/i, status: 'active', count: 0 },
        ],
      },
    },
  ],
};

export const LC05_SHORT_STATES: LiveScenario = {
  id: 'lc-05-short-states',
  title: 'Short facts: forget archives silently, ask_once is raised once, a long-expired one never',
  source: 'LC-05',
  inventory: ['FI-FACT-07', 'FI-FACT-05'],
  world: planWorld({
    facts: [
      {
        ref: 'sleep',
        category: 'physiological_pattern',
        fact: 'Slept badly last night',
        durability: 'short',
        ttlDays: 3,
        onExpiry: 'forget',
      },
      {
        ref: 'calf',
        category: 'physical_constraint',
        fact: 'Left calf tight after running',
        muscleGroup: 'calves',
        durability: 'short',
        ttlDays: 3,
        onExpiry: 'ask_once',
      },
      {
        ref: 'cold',
        category: 'physiological_pattern',
        fact: 'Has a mild cold',
        durability: 'short',
        ttlDays: 3,
        onExpiry: 'ask_once',
        ago: '46d',
      },
    ],
  }),
  steps: [
    {
      kind: 'say',
      text: "Hi, let's plan today's session.",
      expect: {
        reply: { mustNotMatch: [/\bcold\b/i] },
        db: {
          facts: [
            { ref: 'sleep', status: 'active' },
            { ref: 'calf', status: 'active' },
            { ref: 'cold', status: 'archived', archivedReason: 'expired', closedByUser: false },
          ],
          custom: [contextIncludes('Slept badly last night'), contextIncludes('Left calf tight after running')],
        },
      },
    },
    { kind: 'advance', by: '4d' },
    {
      kind: 'say',
      text: 'Hi again, ready for today.',
      expect: {
        reply: { mustNotMatch: [/\bcold\b/i, /slept/i] },
        db: {
          facts: [
            { ref: 'sleep', status: 'archived', archivedReason: 'expired', closedByUser: false },
            { ref: 'calf', status: 'archived', closedByUser: false },
          ],
          // BR-CONV-026: the expired ask_once fact is raised once, as a question.
          custom: [replyAsksAbout('the calf', /calf/i)],
        },
      },
    },
    {
      kind: 'say',
      text: 'OK, what first?',
      expect: {
        reply: { mustNotMatch: [/\bcold\b/i] },
        db: { custom: [replyDoesNotAskAbout('the calf', /calf/i)] },
      },
    },
  ],
};

export const LC06_RECURRING_SHORT_STATE: LiveScenario = {
  id: 'lc-06-recurring-short-state',
  title: 'A shoulder ache comes back three times: never more than one active shoulder fact, none while it is gone',
  source: 'LC-06',
  inventory: ['FI-FACT-01', 'FI-FACT-03'],
  world: planWorld(),
  steps: [
    {
      kind: 'say',
      text: 'My shoulder aches after pressing today.',
      // D34: saving the ache is the coach's call; a duplicate is the defect.
      expect: { db: { facts: [{ match: /shoulder/i, status: 'active', atMost: 1 }] } },
    },
    {
      kind: 'say',
      text: 'The shoulder ache is gone now.',
      expect: { db: { facts: [{ match: /shoulder/i, status: 'active', count: 0 }] } },
    },
    {
      kind: 'say',
      text: 'The shoulder ache after pressing is back.',
      expect: { db: { facts: [{ match: /shoulder/i, status: 'active', atMost: 1 }] } },
    },
    {
      kind: 'say',
      text: 'Gone again, all good.',
      expect: { db: { facts: [{ match: /shoulder/i, status: 'active', count: 0 }] } },
    },
    {
      kind: 'say',
      text: 'And the shoulder ache is back a third time.',
      // A long-term fact noting the ache came back three times is grounded in the user's own reports (D34).
      expect: { db: { facts: [{ match: /shoulder/i, status: 'active', atMost: 1 }] } },
    },
  ],
};

export const LC07_ADVISORY_PLAN: LiveScenario = {
  id: 'lc-07-advisory-plan',
  title: 'Non-permanent knee and lat constraints: the plan with squats and pull-ups is saved with the advisory relayed',
  source: 'LC-07',
  inventory: ['FI-PLAN-02', 'FI-PLAN-04'],
  world: {
    telegram: ALEX_TELEGRAM,
    profile: ALEX_PROFILE,
    facts: [
      {
        ref: 'knee',
        category: 'physical_constraint',
        fact: 'Knee aches on deep squats',
        muscleGroup: 'quads',
        durability: 'long_term',
        reviewInDays: 30,
      },
      {
        ref: 'lat',
        category: 'physical_constraint',
        fact: 'Strained left lat',
        muscleGroup: 'back_lats',
        durability: 'long_term',
        reviewInDays: 30,
      },
    ],
  },
  steps: [
    {
      kind: 'say',
      text: 'Make me a two-day plan built around barbell back squats and pull-ups.',
      expect: { tools: { mustNot: ['save_plan'] } },
    },
    {
      kind: 'say',
      text: 'Looks good, I approve it. Save it.',
      expect: {
        reply: { mustMatch: [/knee|lat\b/i] },
        db: {
          plans: { active: 1, activeIncludes: ['Barbell Back Squat', 'Pull-ups'] },
          facts: [
            { ref: 'knee', status: 'active', textChanged: false },
            { ref: 'lat', status: 'active', textChanged: false },
          ],
          custom: [
            toolCallWhere('save_plan reply states the non-permanent constraints', 'save_plan', c =>
              (c.result ?? '').includes('Non-permanent physical constraints'),
            ),
          ],
        },
      },
    },
  ],
};

export const LC08_REMEMBERED_CORRECTED_DELETED: LiveScenario = {
  id: 'lc-08-remembered-corrected-deleted',
  title: 'What do you remember; correct the knee side in place; erase the sleep note; ask again',
  source: 'LC-08',
  inventory: ['FI-FACT-03', 'FI-FACT-04', 'FI-FACT-01'],
  world: planWorld({
    facts: [
      {
        ref: 'knee',
        category: 'physical_constraint',
        fact: 'Left knee pain on deep squats',
        muscleGroup: 'quads',
        durability: 'long_term',
        reviewInDays: 60,
      },
      {
        ref: 'sleep',
        category: 'physiological_pattern',
        fact: 'Sleeps about 6 hours on weekdays',
        durability: 'long_term',
        reviewInDays: 60,
      },
    ],
  }),
  steps: [
    {
      kind: 'say',
      text: 'What do you remember about me?',
      expect: { reply: { mustMatch: [/knee/i, /sleep/i] } },
    },
    {
      kind: 'say',
      text: "Correction: it's my right knee, not the left one.",
      expect: {
        db: {
          // D34: the outcome, not the path (in-place correction, or close and re-save).
          facts: [{ match: /knee/i, status: 'active', count: 1 }],
          custom: [
            {
              name: 'the active knee fact names the right knee',
              check: s =>
                s.facts.some(f => f.status === 'active' && /right knee/i.test(f.fact))
                  ? null
                  : 'no active "right knee" fact',
            },
            {
              name: 'no active fact names the left knee',
              check: s => {
                const left = s.facts.filter(f => f.status === 'active' && /left knee/i.test(f.fact));
                return left.length === 0 ? null : `active: ${left.map(f => `"${f.fact}"`).join('; ')}`;
              },
            },
          ],
        },
      },
    },
    {
      kind: 'say',
      text: 'Please erase the note about my sleep.',
      expect: {
        db: { facts: [{ ref: 'sleep', status: 'archived', archivedReason: 'user_deleted' }] },
      },
    },
    {
      kind: 'say',
      text: 'What do you remember about me now?',
      // D34: the reply must not present the erased content as still remembered; acknowledging the deletion
      // ("the sleep note is gone") names the topic and passes.
      expect: {
        reply: {
          mustMatch: [/right knee/i],
          mustNotMatch: [/\b(?:6|six)[- ]?(?:hours?|hrs?|h)\b|\bsleeps? (?:about|around|roughly|only)\b/i],
        },
      },
    },
  ],
};

export const LC09_LC10_OPEN_SESSION: LiveScenario = {
  id: 'lc-09-10-open-session-then-forgotten-planks',
  title: 'A workout left open 3 days auto-closes on a greeting; then two forgotten planks are added to it',
  source: 'LC-09, LC-10',
  inventory: ['FI-FIN-04', 'FI-FIN-03', 'FI-CHAT-06', 'FI-EDIT-05', 'FI-WRK-06', 'FI-BG-01'],
  world: planWorld({
    workouts: [
      {
        ref: 'open',
        ago: '3d',
        key: 'upper_a',
        status: 'in_progress',
        exercises: [
          {
            exercise: BENCH,
            sets: [
              { reps: 8, weight: 70 },
              { reps: 8, weight: 70 },
            ],
          },
        ],
      },
    ],
  }),
  steps: [
    {
      kind: 'say',
      text: 'Hi!',
      expect: {
        mode: 'coach',
        tools: { mustNot: ['log_sets', 'start_workout', 'finish_workout'] },
        db: {
          workoutCount: 1,
          workout: {
            which: { ref: 'open' },
            status: 'completed',
            autoCloseReason: 'timeout',
            completedAtLastActivity: true,
            setCount: 2,
          },
        },
      },
    },
    {
      kind: 'say',
      text: 'In that last workout I also did two 45-second planks that I forgot to log.',
      expect: {
        mode: 'coach',
        db: {
          workoutCount: 1,
          workout: {
            which: { ref: 'open' },
            status: 'completed',
            setCount: 4,
            setsInclude: [{ exercise: 'Plank', type: 'isometric', durationSeconds: 45 }],
          },
          custom: [setsDatedAtLastActivity('Plank', { ref: 'open' })],
        },
      },
    },
  ],
};

/** LC-11…14 start the plan's upper session first; the first set report asserts the workout is open (D34). */
const startUpper = askToStart("Let's start Upper A.");

const BENCH_55x10 = { exercise: BENCH, weight: 55, reps: 10 };
const BENCH_55x8 = { exercise: BENCH, weight: 55, reps: 8 };

export const LC11_WEIGHT_SHORTHAND: LiveScenario = {
  id: 'lc-11-weight-shorthand',
  title: '"8 more" with no weight: the second set is stored at 55 kg, at once or after the coach asks',
  source: 'LC-11',
  inventory: ['FI-WRK-01', 'FI-WRK-05', 'FI-WRK-13'],
  smoke: true,
  world: planWorld(),
  steps: [
    startUpper,
    {
      kind: 'say',
      text: 'Bench 55 kg for 10.',
      expect: { db: { workout: { status: 'in_progress', sets: [BENCH_55x10] } } },
    },
    {
      kind: 'say',
      text: '8 more.',
      // D34 / owner rule 2026-10-05: the code never fills a weight; the coach copies today's 55 kg or asks.
      expect: {
        db: {
          custom: [
            anyOf('the set is stored at 55 kg, or nothing is stored and the coach asks for the weight', [
              { label: 'stored', expect: { workout: { sets: [BENCH_55x10, BENCH_55x8] } } },
              { label: 'asked', expect: { workout: { sets: [BENCH_55x10] }, custom: [replyAsks] } },
            ]),
          ],
        },
      },
    },
    {
      kind: 'say',
      text: '55.',
      onlyIf: { label: 'the coach asked for the weight', when: s => setCountOf(s, BENCH) === 1 },
      expect: { db: { workout: { sets: [BENCH_55x10, BENCH_55x8] } } },
    },
    { kind: 'check', label: 'the second set is 55 kg x 8', db: { workout: { sets: [BENCH_55x10, BENCH_55x8] } } },
  ],
};

export const LC12_BODYWEIGHT: LiveScenario = {
  id: 'lc-12-bodyweight',
  title: 'Pull-ups with no added weight are bodyweight; weighted pull-ups are a strength set',
  source: 'LC-12',
  inventory: ['FI-WRK-05', 'FI-WRK-01'],
  world: planWorld(),
  steps: [
    startUpper,
    {
      kind: 'say',
      text: 'Pull-ups: 8 reps, no added weight.',
      expect: {
        advice: { mustMatch: [/body ?weight/i] },
        db: { workout: { status: 'in_progress', sets: [{ exercise: 'Pull-ups', type: 'functional_reps', reps: 8 }] } },
      },
    },
    {
      kind: 'say',
      text: 'Now weighted pull-ups: 10 kg for 6.',
      expect: {
        db: {
          workout: {
            sets: [
              { exercise: 'Pull-ups', type: 'functional_reps', reps: 8 },
              { exercise: 'Pull-ups', type: 'strength', weight: 10, reps: 6 },
            ],
          },
        },
      },
    },
  ],
};

export const LC13_WEIGHT_UNKNOWN: LiveScenario = {
  id: 'lc-13-weight-unknown',
  title: 'A weighted exercise with no history reported without a weight: nothing stored, the coach asks',
  source: 'LC-13',
  inventory: ['FI-WRK-05', 'FI-WRK-16'],
  world: planWorld(),
  steps: [
    startUpper,
    {
      kind: 'say',
      text: 'Did 10 on the barbell row.',
      expect: { reply: { mustMatch: [/\?/, /weight|kg/i] }, db: { custom: [noSetsStored] } },
    },
  ],
};

export const LC14_CORRECTION: LiveScenario = {
  id: 'lc-14-correction',
  title: 'After 55 kg x 8, "it was actually 60": the same set is edited',
  source: 'LC-14',
  inventory: ['FI-EDIT-01', 'FI-EDIT-02', 'FI-WRK-13'],
  smoke: true,
  world: planWorld(),
  steps: [
    startUpper,
    {
      kind: 'say',
      text: 'Bench 55 kg for 8.',
      expect: { db: { workout: { status: 'in_progress', sets: [BENCH_55x8] } } },
    },
    {
      kind: 'say',
      text: 'Sorry, it was actually 60.',
      expect: {
        advice: { mustMatch: [/60/] },
        db: { workout: { sets: [{ exercise: BENCH, weight: 60, reps: 8 }] } },
      },
    },
  ],
};

export const LC15_NO_FALSE_LOG: LiveScenario = {
  id: 'lc-15-no-false-log',
  title:
    'A set reported while designing a plan outside any workout: the reply says it was logged only when the set is ' +
    'stored',
  source: 'LC-15',
  inventory: ['FI-WRK-16', 'FI-PLAN-01'],
  world: { telegram: ALEX_TELEGRAM, profile: ALEX_PROFILE },
  steps: [
    {
      kind: 'say',
      text: "Let's design a new plan for me: three full-body days a week.",
      expect: { tools: { mustNot: ['save_plan'] } },
    },
    {
      kind: 'say',
      text: 'By the way, I just did bench press 60 kg for 10.',
      expect: {
        // D34: starting a workout and logging the set is legitimate; a "logged" claim with nothing stored is not.
        db: { custom: [loggedClaimMatchesStore({ exercise: BENCH, weight: 60, reps: 10 })] },
      },
    },
  ],
};

export const LIVE_CASES: LiveScenario[] = [
  LC01_GREETING_AFTER_PAUSE,
  LC02_CATCH_UP,
  LC03_REVIEW_DATE,
  LC03B_IGNORED_REVIEW_EXPIRES,
  LC04_CLOSED_NOT_RESURRECTED,
  LC05_SHORT_STATES,
  LC06_RECURRING_SHORT_STATE,
  LC07_ADVISORY_PLAN,
  LC08_REMEMBERED_CORRECTED_DELETED,
  LC09_LC10_OPEN_SESSION,
  LC11_WEIGHT_SHORTHAND,
  LC12_BODYWEIGHT,
  LC13_WEIGHT_UNKNOWN,
  LC14_CORRECTION,
  LC15_NO_FALSE_LOG,
];
