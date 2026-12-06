/**
 * claude-runtime-r1 T6b (AC-CR1-6b, D23): the opening context of each mode and the turn context. FI: CHAT-01/04/05,
 * SPL-01, WRK-14, FACT-05, LANG-04, MEM-02.
 */
import type { CoachContextData } from '@infra/agent/context/load-context';
import type { TrainingFactsData } from '@infra/ai/prompts/blocks';

import type { EpisodeNoteLists } from '@domain/conversation/episode';
import type { WorkoutPlan, WorkoutSessionWithDetails } from '@domain/training/types';
import type { UserFact } from '@domain/user/ports';
import type { User } from '@domain/user/services/user.service';

import { renderOpeningContext, renderTurnContext } from '../context';

const NOW = new Date('2026-12-06T10:00:00.000Z'); // Sunday 10:00 UTC

const USER: User = {
  id: 'u1',
  firstName: 'Alex',
  languageCode: 'ru',
  timezone: 'UTC',
  age: 30,
  gender: 'male',
  height: 180,
  weight: 80,
  fitnessLevel: 'intermediate',
  fitnessGoal: 'strength',
};

const fact = (text: string, over: Partial<UserFact> = {}): UserFact =>
  ({
    id: 'f1',
    category: 'physical_constraint',
    fact: text,
    muscleGroup: 'knee',
    durability: 'long_term',
    phaseNote: null,
    confirmations: 2,
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
    updatedAt: new Date('2026-11-20T00:00:00.000Z'),
    ...over,
  }) as UserFact;

const PLAN = {
  name: 'Upper-Lower',
  planJson: {
    goal: 'Strength',
    trainingStyle: 'Upper-Lower',
    sessionTemplates: [
      {
        key: 'upper_a',
        name: 'Upper A',
        focus: 'chest',
        estimatedDuration: 60,
        exercises: [
          { exerciseId: 'e-bench', exerciseName: 'Bench Press', targetSets: 4, targetReps: '8-10', restSeconds: 120 },
        ],
      },
    ],
  },
} as unknown as WorkoutPlan;

const RECENT = {
  id: 'w-1',
  sessionKey: 'upper_a',
  status: 'completed',
  startedAt: new Date('2026-12-04T09:00:00.000Z'),
  completedAt: new Date('2026-12-04T10:00:00.000Z'),
  createdAt: new Date('2026-12-04T09:00:00.000Z'),
  durationMinutes: 60,
  autoCloseReason: null,
  exercises: [
    {
      orderIndex: 0,
      exercise: { name: 'Bench Press', muscleGroups: [{ muscleGroup: 'chest' }] },
      sets: [
        {
          setNumber: 1,
          rpe: null,
          userFeedback: null,
          setKind: 'working',
          setData: { type: 'strength', reps: 8, weight: 80, weightUnit: 'kg' },
        },
      ],
    },
  ],
} as unknown as WorkoutSessionWithDetails;

const COACH_DATA: CoachContextData = {
  facts: [fact('Left knee pain on deep squats')],
  activePlan: PLAN,
  recentWorkouts: [RECENT],
  notes: [
    {
      mode: 'coach',
      endedAt: new Date('2026-12-05T18:00:00.000Z'),
      // A note stored before userState left the note (LC-05): the opening context never shows it.
      note: {
        topics: ['shoulder soreness'],
        decisions: [],
        userState: ['slept badly'],
        trainingFeedback: [],
        openItems: ['ask about the shoulder'],
      } as unknown as EpisodeNoteLists,
    },
  ],
};

/** T8a: the renderers return the `<context>` block only; the client's text is a separate content block. */
const base = { user: USER, now: NOW, gapMs: null, dueForReview: [] as UserFact[] };

describe('AC-CR1-6b — renderTurnContext', () => {
  it('carries only the NOW line, and nothing after the context block', () => {
    expect(renderTurnContext(base)).toBe(
      "<context>\nNOW (user's local time): Sunday 2026-12-06 10:00 (UTC)\n</context>",
    );
  });

  it('lists the facts due for review before NOW, one line each, no advice', () => {
    const due = [
      fact('Sore shoulder', {
        id: 'f2',
        durability: 'short',
        onExpiry: 'ask_once',
        expiresAt: new Date('2026-12-04T00:00:00.000Z'),
      }),
      fact('Left knee pain on deep squats', { id: 'f3', reviewAfter: new Date('2026-12-05T00:00:00.000Z') }),
    ];
    const out = renderTurnContext({ ...base, dueForReview: due });
    expect(out).toContain(
      'Due for review:\n- Sore shoulder (short-term, ended 2026-12-04)\n- Left knee pain on deep squats (long-term, review date 2026-12-05)',
    );
    expect(out.indexOf('Due for review:')).toBeLessThan(out.indexOf('NOW ('));
  });

  it('adds the time-gap note before NOW', () => {
    const out = renderTurnContext({ ...base, gapMs: 3.5 * 3_600_000 });
    expect(out).toContain('The user returns after 3.5 h.');
    expect(out.indexOf('The user returns after')).toBeLessThan(out.indexOf('NOW ('));
  });
});

describe('AC-CR1-6b — renderOpeningContext', () => {
  it('onboarding: language, name, what is collected and what is missing, NOW', () => {
    const out = renderOpeningContext({
      ...base,
      mode: 'onboarding',
      user: { id: 'u1', firstName: 'Alex', languageCode: 'en', age: 30 },
    });
    expect(out.startsWith('<context>\nLanguage: en\n\n')).toBe(true);
    expect(out).toContain("USER NAME (from Telegram): 'Alex'");
    expect(out).toContain('ALREADY COLLECTED:\n  - name: Alex\n  - age: 30');
    expect(out).toContain('STILL MISSING:');
    expect(out).toContain('NOW (');
    expect(out.endsWith('</context>')).toBe(true);
  });

  // LC-05 (live rerun): a note is dated by its session's last turn (`endedAt`), so a conversation from four days ago
  // reads as four days ago even when its session was closed this morning by the next message.
  it('coach: a note from a conversation four days ago is labelled "4 days ago", not "today"', () => {
    const fourDaysAgo = new Date(NOW.getTime() - 4 * 24 * 3_600_000);
    const data: CoachContextData = {
      ...COACH_DATA,
      notes: [{ mode: 'coach', endedAt: fourDaysAgo, note: { ...COACH_DATA.notes[0]!.note } }],
    };

    const out = renderOpeningContext({ ...base, mode: 'coach', data, gapMs: 4 * 24 * 3_600_000 });

    expect(out).toContain('coach (4 days ago): Topics: shoulder soreness.');
    expect(out).not.toMatch(/coach \(today/);
  });

  it('a user without a stored language is said to have none', () => {
    const out = renderOpeningContext({ ...base, mode: 'onboarding', user: { id: 'u1' } });
    expect(out).toContain('Language: not set');
    expect(out).toContain('USER NAME: not provided');
  });

  it('coach: profile, facts, plan with ids, dated workouts with ids, recovery, notes, then time', () => {
    const out = renderOpeningContext({ ...base, mode: 'coach', data: COACH_DATA, gapMs: 5 * 3_600_000 });
    const order = [
      'Language: ru',
      '=== CLIENT PROFILE ===',
      'Name: Alex',
      '## User Facts',
      'Left knee pain on deep squats (knee)',
      '=== ACTIVE WORKOUT PLAN ===',
      '[ID:e-bench] Bench Press: 4x8-10 (rest: 120s)',
      '## Recent workouts (newest first)',
      '- 2 days ago, Friday Dec 4 — workout id w-1 — upper_a, 60 min',
      '  Bench Press: 8×80',
      '=== RECOVERY TIMELINE (muscle groups) ===',
      '- chest:',
      '## Previous episodes',
      'coach (yesterday): Topics: shoulder soreness. Open items: ask about the shoulder.',
      'The user returns after 5 h.',
      'NOW (',
    ];
    let at = -1;
    for (const part of order) {
      const found = out.indexOf(part);
      expect(found).toBeGreaterThan(at);
      at = found;
    }
  });

  it('coach without a plan, workouts, facts or notes says so and renders no empty blocks', () => {
    const out = renderOpeningContext({
      ...base,
      mode: 'coach',
      data: { facts: [], activePlan: null, recentWorkouts: [], notes: [] },
    });
    expect(out).toContain('No active workout plan yet.');
    expect(out).toContain('No recent workouts.');
    expect(out).toContain('No muscle group data');
    expect(out).not.toContain('## User Facts');
    expect(out).not.toContain('## Previous episodes');
  });

  it('workout: profile, today, NOW in that order', () => {
    const today = {
      id: 'sess',
      place: 'Gym X',
      startedAt: NOW,
      createdAt: NOW,
      lastActivityAt: NOW,
      sessionPlanJson: null,
      exercises: [],
    } as unknown as WorkoutSessionWithDetails;
    const data: TrainingFactsData = {
      session: today,
      history: [],
      lastWorkout: null,
      warmupHabit: null,
      profileFacts: [fact('Left knee pain on deep squats')],
      reportedToday: [],
      coachReplied: false,
    };
    const out = renderOpeningContext({ ...base, mode: 'workout', data });
    expect(out).toContain('Language: ru');
    expect(out).toContain('# Profile\n- Alex, intermediate\n- Left knee pain on deep squats');
    expect(out).toContain('# Today (sets as reps×kg)\nPlace: Gym X.');
    expect(out.indexOf('# Profile')).toBeLessThan(out.indexOf('# Today'));
    expect(out.indexOf('# Today')).toBeLessThan(out.indexOf('NOW ('));
  });
});

/**
 * BR-CONV-026 (prompt fix 2026-12-06): the opening context marks the fact whose id is in `dueForReview` as
 * stated on its date and not confirmed since, in `## User Facts` (coach) and in `# Profile` (workout). Only that fact
 * is marked; the later-turn context keeps its `Due for review:` lines and carries no such mark.
 */
describe('BR-CONV-026 — the opening context marks exactly the fact due for review', () => {
  const STATUS_MARK = 'not confirmed since; it may no longer apply';
  const knee = fact('Left knee pain on deep squats', { id: 'knee', reviewAfter: new Date('2026-12-05T00:00:00.000Z') });
  const home = fact('Trains at home with dumbbells', { id: 'home', category: 'equipment', muscleGroup: null });

  it('coach: the due fact says "stated <date>, not confirmed since"; the other fact keeps "updated <date>"', () => {
    const data: CoachContextData = { ...COACH_DATA, facts: [knee, home] };
    const lines = renderOpeningContext({ ...base, mode: 'coach', data, dueForReview: [knee] }).split('\n');
    const kneeLine = lines.find(l => l.startsWith('- Left knee pain on deep squats'));
    const homeLine = lines.find(l => l.startsWith('- Trains at home with dumbbells'));

    expect(kneeLine).toContain(`stated 2026-11-20, ${STATUS_MARK}`);
    expect(kneeLine).not.toContain('updated');
    expect(homeLine).toContain('updated 2026-11-20');
    expect(homeLine).not.toContain(STATUS_MARK);
  });

  it('coach: with nothing due, no fact is marked', () => {
    const data: CoachContextData = { ...COACH_DATA, facts: [knee, home] };
    expect(renderOpeningContext({ ...base, mode: 'coach', data })).not.toContain(STATUS_MARK);
  });

  it('workout: the due profile fact is marked in # Profile; the other is not', () => {
    const today = {
      id: 'sess',
      place: 'Gym X',
      startedAt: NOW,
      createdAt: NOW,
      lastActivityAt: NOW,
      sessionPlanJson: null,
      exercises: [],
    } as unknown as WorkoutSessionWithDetails;
    const data: TrainingFactsData = {
      session: today,
      history: [],
      lastWorkout: null,
      warmupHabit: null,
      profileFacts: [knee, home],
      reportedToday: [],
      coachReplied: false,
    };
    const out = renderOpeningContext({ ...base, mode: 'workout', data, dueForReview: [knee] });
    const profile = out.slice(out.indexOf('# Profile'), out.indexOf('# Today'));
    expect(profile).toContain(`- Left knee pain on deep squats (stated 2026-11-20, ${STATUS_MARK})`);
    expect(profile).toContain('- Trains at home with dumbbells');
    expect(profile.split('\n').filter(l => l.includes(STATUS_MARK))).toHaveLength(1);
  });

  it('the later-turn context lists the due fact but does not mark it', () => {
    const out = renderTurnContext({ ...base, dueForReview: [knee] });
    expect(out).toContain('Due for review:\n- Left knee pain on deep squats (long-term, review date 2026-12-05)');
    expect(out).not.toContain(STATUS_MARK);
  });
});
