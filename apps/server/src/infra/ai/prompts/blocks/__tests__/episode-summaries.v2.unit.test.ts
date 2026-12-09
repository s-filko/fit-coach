import { formatInUserTz } from '@shared/date-utils';

import type { EpisodeNoteLists } from '@domain/conversation/episode';

import { EPISODE_SUMMARIES_V2, episodeParagraph, type EpisodeParagraphSource } from '../episode-summaries.v2';

const NOW = new Date('2026-09-19T10:00:00.000Z');

const BASE_SUMMARY: EpisodeParagraphSource = {
  phaseAtEnd: 'coach',
  endedAt: '2026-09-18T18:00:00.000Z',
  summary: {
    topics: ['training plan discussed'],
    decisions: ['upper/lower split, 3 sessions per week'],
    trainingFeedback: [],
    openItems: ['ask about the shoulder'],
  },
};

describe('AC-CR1-6b — episodeParagraph — the four lists of an episode note', () => {
  it('renders the label, the relative date and the non-empty lists in a fixed order', () => {
    expect(episodeParagraph(BASE_SUMMARY, NOW, 'UTC')).toBe(
      'coach (yesterday): Topics: training plan discussed. Decisions: upper/lower split, 3 sessions per week. ' +
        'Open items: ask about the shoulder.',
    );
  });

  it('joins several items of one list with "; " and names every list when all are filled', () => {
    const full: EpisodeParagraphSource = {
      ...BASE_SUMMARY,
      summary: {
        topics: ['a', 'b'],
        decisions: ['c'],
        trainingFeedback: ['e'],
        openItems: ['f'],
      },
    };
    expect(episodeParagraph(full, NOW, 'UTC')).toBe(
      'coach (yesterday): Topics: a; b. Decisions: c. Training feedback: e. Open items: f.',
    );
  });

  // LC-05 (final live run): a note's user state outlived the expired short fact it copied ("slept badly"). User state
  // lives in user_facts with its lifecycle only; a stored note written before the list was removed still carries it,
  // and it is never rendered.
  it('a legacy note carrying userState renders without it', () => {
    const legacy: EpisodeParagraphSource = {
      ...BASE_SUMMARY,
      summary: {
        ...BASE_SUMMARY.summary,
        userState: ['Slept badly last night', 'Tight left calf'],
      } as unknown as EpisodeNoteLists,
    };

    const paragraph = episodeParagraph(legacy, NOW, 'UTC');

    expect(paragraph).toBe(episodeParagraph(BASE_SUMMARY, NOW, 'UTC'));
    expect(paragraph).not.toMatch(/user state|slept badly|calf/i);
  });

  it('the block of a legacy note never names user state', () => {
    const legacy = {
      ...BASE_SUMMARY,
      summary: { ...BASE_SUMMARY.summary, userState: ['Slept badly last night'] } as unknown as EpisodeNoteLists,
    };
    const text = EPISODE_SUMMARIES_V2.render({ summaries: [legacy], now: NOW, timezone: 'UTC' })
      .map(s => s.text)
      .join('\n');

    expect(text).not.toMatch(/user state|slept badly/i);
  });
});

/**
 * AC-SI-5c (session-investigation-0925, BUG-038 part 2): promoted from
 * compaction-churn.repro.test.ts. Live bug: same-day episodes all rendered
 * the identical "training (today)" label — their order was unknowable.
 */
describe('episodeParagraph — same-day entries carry a local time (AC-SI-5c, F7 + F6)', () => {
  const timezone = 'Asia/Manila';

  const BASE: EpisodeParagraphSource = {
    phaseAtEnd: 'workout',
    endedAt: '',
    summary: {
      topics: ['upper body training'],
      decisions: [],
      trainingFeedback: [],
      openItems: [],
    },
  };

  it('a same-day episode paragraph includes a local time of day, not just "today"', () => {
    // 08:00 in Asia/Manila (UTC+8) — same calendar day as NOW there.
    const endedAt = '2026-09-25T00:00:00.000Z';
    const summary: EpisodeParagraphSource = { ...BASE, endedAt };
    const expectedLocalTime = formatInUserTz(new Date(endedAt), timezone).time;

    const paragraph = episodeParagraph(summary, new Date('2026-09-25T09:33:00.000Z'), timezone);

    expect(paragraph).toContain(expectedLocalTime);
  });

  it('three same-day episodes stay distinguishable — live bug: all three read "training (today)"', () => {
    const now = new Date('2026-09-25T09:33:00.000Z');
    const morning: EpisodeParagraphSource = { ...BASE, endedAt: '2026-09-25T00:00:00.000Z' };
    const midday: EpisodeParagraphSource = { ...BASE, endedAt: '2026-09-25T02:00:00.000Z' };
    const afternoon: EpisodeParagraphSource = { ...BASE, endedAt: '2026-09-25T04:00:00.000Z' };

    const [p1, p2, p3] = [morning, midday, afternoon].map(s => episodeParagraph(s, now, timezone));

    expect(new Set([p1, p2, p3]).size).toBe(3);
  });

  it('older entries keep their existing labels — yesterday / N days ago, no time appended', () => {
    // now is 2026-09-19 in Asia/Manila (18:00 local); pick endedAt values well
    // inside their target local calendar day so the UTC offset can't shift them.
    const now = new Date('2026-09-19T10:00:00.000Z');
    const yesterday: EpisodeParagraphSource = { ...BASE, endedAt: '2026-09-18T02:00:00.000Z' }; // 09-18 10:00 local
    const daysAgo: EpisodeParagraphSource = { ...BASE, endedAt: '2026-09-10T02:00:00.000Z' }; // 09-10 10:00 local

    expect(episodeParagraph(yesterday, now, timezone)).toContain('(yesterday)');
    expect(episodeParagraph(daysAgo, now, timezone)).toContain('(9 days ago)');
  });

  it('the block renderer (EPISODE_SUMMARIES_V2) carries the same local-time labels, not bare "today"', () => {
    const now = new Date('2026-09-25T09:33:00.000Z');
    const morning: EpisodeParagraphSource = { ...BASE, endedAt: '2026-09-25T00:00:00.000Z' };
    const afternoon: EpisodeParagraphSource = { ...BASE, endedAt: '2026-09-25T04:00:00.000Z' };
    const expectedMorningTime = formatInUserTz(new Date(morning.endedAt), timezone).time;
    const expectedAfternoonTime = formatInUserTz(new Date(afternoon.endedAt), timezone).time;

    const sections = EPISODE_SUMMARIES_V2.render({ summaries: [morning, afternoon], now, timezone });
    const text = sections.map(s => s.text).join('\n');

    expect(text).toContain(expectedMorningTime);
    expect(text).toContain(expectedAfternoonTime);
  });
});
