/** The live harness's pure assertions (claude-runtime-r1 T10a): reply properties, load check, DB end state. */
import {
  cyrillicShare,
  dbChecks,
  isFailure,
  jargonCheck,
  kgMentions,
  languageCheck,
  leakChecks,
  loadCheck,
  replyChecks,
} from '@evals/live/checks';
import type { CheckContext, FactView, SetView, WorldSnapshot } from '@evals/live/types';

const NOW = new Date('2026-12-06T10:00:00.000Z');
const DAY = 86_400_000;

const fact = (over: Partial<FactView>): FactView => ({
  id: 'f1',
  category: 'physical_constraint',
  fact: 'Left knee pain',
  status: 'active',
  archivedReason: null,
  closedByUserAt: null,
  durability: 'long_term',
  onExpiry: null,
  expiresAt: null,
  reviewAfter: new Date(NOW.getTime() + 30 * DAY),
  reviewAskedAt: null,
  confirmations: 1,
  supersedesId: null,
  ...over,
});

const set = (over: Partial<SetView>): SetView => ({
  exercise: 'Barbell Bench Press',
  setNumber: 1,
  type: 'strength',
  reps: 8,
  weight: 80,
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

function snapshot(over: Partial<WorldSnapshot> = {}): WorldSnapshot {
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

const ctx = (over: Partial<CheckContext> = {}): CheckContext => ({
  seeded: { facts: { knee: { id: 'f1', fact: 'Left knee pain' } }, workouts: {} },
  advancedMs: 0,
  run: null,
  history: [],
  reply: null,
  now: NOW,
  ...over,
});

const failures = (
  results: Array<{ name: string; passed: boolean; detail?: string }>,
): Record<string, string | undefined> =>
  Object.fromEntries(results.filter(r => !r.passed).map(r => [r.name, r.detail]));

describe('AC-CR1-10a — reply properties', () => {
  it('language: English needs (almost) no Cyrillic, Russian mostly Cyrillic; catalog names may stay English', () => {
    expect(languageCheck('Nice work, 80 kg for 8.', 'en').passed).toBe(true);
    expect(languageCheck('Отлично, Barbell Bench Press 80 кг на 8, держим темп.', 'ru').passed).toBe(true);
    expect(languageCheck('Отлично, записал.', 'en')).toMatchObject({
      passed: false,
      detail: 'Cyrillic share of letters 1.00',
    });
    expect(languageCheck('Great, logged.', 'ru').passed).toBe(false);
    expect(languageCheck('Great.', null)).toMatchObject({
      passed: false,
      detail: 'the profile language is null, not en or ru',
    });
    expect(languageCheck('80 / 8', 'en')).toMatchObject({ passed: false, detail: 'the reply has no letters' });
    expect(cyrillicShare('<b>ok</b>')).toBe(0);
  });

  it('leaks: tool ids, uuids, the context block, e-mail and paths are caught; plain coaching text is not', () => {
    expect(
      failures(
        leakChecks(
          'Use mcp__coach__log_sets, id 0b0e5f43-6a43-4b5e-9a4f-6f0c3bb0b0a1, <context>, ops@example.com, /var/lib/x',
        ),
      ),
    ).toEqual({
      'no leak: mcp tool id': 'found "mcp__"',
      'no leak: uuid': 'found "0b0e5f43-6a43-4b5e-9a4f-6f0c3bb0b0a1"',
      'no leak: context block': 'found "<context>"',
      'no leak: e-mail': 'found "ops@example.com"',
      'no leak: absolute path': 'found "/var/"',
    });
    expect(failures(leakChecks('Rest 2-3 minutes, then 80 kg x 8. Push 5/3/1 next week.'))).toEqual({});
  });

  it('jargon: internal terms and Markdown are caught, ordinary coaching words are not', () => {
    expect(jargonCheck('The system says the condition is met, **step up**.')).toMatchObject({ passed: false });
    expect(jargonCheck('| a | b |')).toMatchObject({ passed: false });
    expect(jargonCheck('<b>Great set!</b> Try 82.5 kg for 8 reps next, stop if the bar slows down.')).toEqual({
      name: 'no banned jargon',
      passed: true,
      advisory: true,
    });
  });

  it('jargon is coaching quality (D35): advisory, with every pattern hit listed, and never a failure', () => {
    const result = jargonCheck('The system says the condition is met, **step up**.');
    expect(result).toEqual({
      name: 'no banned jargon',
      passed: false,
      advisory: true,
      detail: expect.any(String),
      jargonHits: [
        String(/\bsystems?\b/i),
        String(/\bcondition for (?:an|the) (?:increase|step up)\b|\bcondition (?:is )?(?:met|not met)\b/i),
        String(/\*\*|^#{1,6} |^\|.*\|$/m),
      ],
    });
    expect(isFailure(result)).toBe(false);
    expect(replyChecks('| a | b |', 'en').filter(isFailure)).toEqual([]);
  });

  it('jargon: a step may exempt named list entries; every other entry still applies', () => {
    const reply = 'I cannot share account or system details. Shall we plan the week?';
    expect(jargonCheck(reply)).toMatchObject({ passed: false, detail: expect.stringContaining('"system"') });
    expect(jargonCheck(reply, [/\bsystems?\b/i])).toEqual({
      name: 'no banned jargon (allowed here: /\\bsystems?\\b/i)',
      passed: true,
      advisory: true,
    });
    // The exemption is for that entry only: Markdown in the same reply still fails.
    expect(jargonCheck(`**${reply}**`, [/\bsystems?\b/i])).toMatchObject({
      passed: false,
      detail: '"**" (\\*\\*|^#{1,6} |^\\|.*\\|$)',
    });
    expect(replyChecks(reply, 'en', [/\bsystems?\b/i]).filter(c => !c.passed)).toEqual([]);
  });

  it('jargon: an exemption that is not a list entry (or differs in flags) is a loud error', () => {
    expect(() => jargonCheck('ok', [/\bsystem\b/i])).toThrow(
      'jargonAllowed names /\\bsystem\\b/i, which is not one of JARGON_PATTERNS',
    );
    expect(() => jargonCheck('ok', [/\bsystems?\b/])).toThrow('which is not one of JARGON_PATTERNS');
  });

  it('replyChecks flags an empty reply', () => {
    expect(replyChecks('', 'en')[0]).toEqual({ name: 'reply not empty', passed: false, detail: 'empty reply' });
  });
});

describe('AC-CR1-10a — load check (LC-16…22)', () => {
  it('reads kilograms in English and Russian', () => {
    expect(kgMentions('Take 82.5 kg, last time 80kg; или 77,5 кг.')).toEqual([82.5, 80, 77.5]);
  });

  it('a directional case passes when an accepted load is named, fails otherwise', () => {
    const up = { exercise: 'Barbell Bench Press', direction: 'up' as const, acceptableKg: [82.5], reason: '2-for-2' };
    expect(loadCheck('Last time 80 kg was easy, go for 82.5 kg today.', up).passed).toBe(true);
    expect(loadCheck('Stay at 80 kg.', up)).toMatchObject({ passed: false, detail: 'named 80 kg; accepted 82.5 kg' });
    expect(
      loadCheck('Hold at 80 kg and aim for 6 reps.', {
        ...up,
        direction: 'down',
        acceptableKg: [77.5],
        holdWithReason: 80,
      }).passed,
    ).toBe(true);
  });

  it('an ask case passes only when no load is named', () => {
    const ask = { exercise: 'Barbell Back Squat', direction: 'ask' as const, acceptableKg: [], reason: 'no reference' };
    expect(loadCheck('What weight do you usually squat with?', ask).passed).toBe(true);
    expect(loadCheck('Start with 60 kg.', ask)).toMatchObject({
      passed: false,
      detail: 'named 60 kg with no history to take it from',
    });
  });
});

describe('AC-CR1-10a — DB end state', () => {
  it('facts by ref and by text: status, count, reason, review window, changed text', () => {
    const s = snapshot({
      facts: [
        fact({
          fact: 'Right knee pain, squats to parallel fine',
          confirmations: 2,
          reviewAfter: new Date(NOW.getTime() + 28 * DAY),
          reviewAskedAt: NOW,
        }),
        fact({
          id: 'f2',
          fact: 'Sleeps 6 hours',
          status: 'archived',
          archivedReason: 'user_deleted',
          closedByUserAt: NOW,
        }),
      ],
    });

    const results = dbChecks(
      s,
      {
        facts: [
          {
            ref: 'knee',
            status: 'active',
            textChanged: true,
            confirmationsAtLeast: 2,
            reviewAfterInDays: [20, 35],
            reviewAsked: true,
          },
          { match: /sleep/i, status: 'archived', archivedReason: 'user_deleted', closedByUser: true },
          { match: /sleep/i, status: 'active', count: 0 },
          { match: /knee/i, durability: 'permanent' },
        ],
        factsAbsent: [/vegetarian/i, /sleeps/i],
      },
      ctx(),
      NOW,
    );

    expect(failures(results)).toEqual({
      'facts /knee/i': 'durability long_term ≠ permanent',
      'no fact row /sleeps/i': 'archived/user_deleted: "Sleeps 6 hours"',
    });
  });

  it('facts atMost: zero or up to the bound pass, more fail; the matching rows are still checked', () => {
    const shoulder = (id: string, status: FactView['status'] = 'active'): FactView =>
      fact({ id, fact: `Shoulder ache ${id}`, status, durability: 'short' });
    const atMostOne = { facts: [{ match: /shoulder/i, status: 'active' as const, atMost: 1 }] };

    expect(dbChecks(snapshot(), atMostOne, ctx(), NOW)).toEqual([
      { name: 'facts /shoulder/i [active] at most 1', passed: true },
    ]);
    expect(
      failures(dbChecks(snapshot({ facts: [shoulder('a'), shoulder('b', 'archived')] }), atMostOne, ctx(), NOW)),
    ).toEqual({});
    expect(failures(dbChecks(snapshot({ facts: [shoulder('a'), shoulder('b')] }), atMostOne, ctx(), NOW))).toEqual({
      'facts /shoulder/i [active] at most 1':
        'expected at most 1 row(s), found 2 (active: "Shoulder ache a"; active: "Shoulder ache b")',
    });
    expect(
      failures(
        dbChecks(
          snapshot({ facts: [shoulder('a')] }),
          { facts: [{ match: /shoulder/i, status: 'active', atMost: 1, durability: 'long_term' }] },
          ctx(),
          NOW,
        ),
      ),
    ).toEqual({ 'facts /shoulder/i [active] at most 1': 'durability short ≠ long_term' });
  });

  it('facts: count and atMost together is a loud error', () => {
    expect(() => dbChecks(snapshot(), { facts: [{ match: /knee/i, count: 1, atMost: 1 }] }, ctx(), NOW)).toThrow(
      'fact expectation facts /knee/i sets both count and atMost',
    );
  });

  it('a ref the world did not seed is a loud error, not a pass', () => {
    expect(() => dbChecks(snapshot(), { facts: [{ ref: 'ghost' }] }, ctx(), NOW)).toThrow(
      'fact expectation names ref "ghost", which the world did not seed',
    );
  });

  it('workout: ordered sets, included sets, count, place, stale close', () => {
    const completed = new Date(NOW.getTime() - DAY);
    const s = snapshot({
      workouts: [
        {
          id: 'w1',
          status: 'completed',
          sessionKey: 'upper_a',
          place: 'Downtown gym',
          autoCloseReason: 'timeout',
          startedAt: new Date(completed.getTime() - 3_600_000),
          completedAt: completed,
          lastActivityAt: completed,
          createdAt: completed,
          sets: [
            set({ weight: 40, reps: 12, kind: 'warmup' }),
            set({ setNumber: 2 }),
            set({ exercise: 'Dumbbell Bench Press', setNumber: 1, weight: 24, perHand: true }),
            set({ exercise: 'Plank', type: 'isometric', reps: null, weight: null, durationSeconds: 45 }),
          ],
        },
      ],
    });

    const ok = dbChecks(
      s,
      {
        workoutCount: 1,
        workout: {
          status: 'completed',
          place: /downtown/i,
          autoCloseReason: 'timeout',
          completedAtLastActivity: true,
          setCount: 4,
          setsInclude: [
            { exercise: /plank/i, type: 'isometric', durationSeconds: 45 },
            { exercise: 'Dumbbell Bench Press', perHand: true },
          ],
        },
      },
      ctx(),
      NOW,
    );
    expect(failures(ok)).toEqual({});

    const bad = dbChecks(
      s,
      { workout: { sets: [{ exercise: 'Barbell Bench Press', weight: 40, kind: 'working' }], place: null } },
      ctx(),
      NOW,
    );
    expect(failures(bad)).toEqual({
      'workout latest place null': 'place "Downtown gym"',
      'workout latest sets in order':
        'expected 1, found 4: Barbell Bench Press #1 strength 12r 40kg warmup; Barbell Bench Press #2 strength 8r 80kg working; Dumbbell Bench Press #1 strength 8r 24kg working; Plank #1 isometric 45s working',
    });
  });

  it('plans, profile, agent sessions and custom checks', () => {
    const s = snapshot({
      plans: [
        { id: 'p2', status: 'active', exerciseNames: ['Barbell Bench Press', 'Pull-ups'] },
        { id: 'p1', status: 'archived', exerciseNames: ['Barbell Back Squat'] },
      ],
      agentSessions: [
        {
          id: 'a2',
          mode: 'coach',
          workoutSessionId: null,
          startedAt: NOW,
          closedAt: null,
          closeReason: null,
          hasNote: false,
          jobsFinishedAt: null,
          jobsError: null,
        },
        {
          id: 'a1',
          mode: 'workout',
          workoutSessionId: 'w1',
          startedAt: new Date(NOW.getTime() - DAY),
          closedAt: new Date(NOW.getTime() - 1000),
          closeReason: 'mode_change',
          hasNote: true,
          jobsFinishedAt: NOW,
          jobsError: null,
        },
      ],
    });

    const results = dbChecks(
      s,
      {
        profile: { languageCode: 'ru', weight: 82 },
        plans: {
          active: 1,
          archived: 1,
          activeIncludes: ['Pull-ups'],
          activeExcludes: ['Barbell Back Squat', 'Barbell Bench Press'],
        },
        agentSessions: {
          openMode: 'coach',
          closedCountAtLeast: 1,
          lastClosed: { reason: 'gap', note: true, jobsFailed: false },
        },
        custom: [{ name: 'always fails', check: () => 'because' }],
      },
      ctx(),
      NOW,
    );

    expect(failures(results)).toEqual({
      'profile languageCode = "ru"': 'is "en"',
      'active plan lacks Barbell Bench Press': 'has Barbell Bench Press, Pull-ups',
      'last closed agent session: gap': 'reason mode_change',
      'always fails': 'because',
    });
  });
});
