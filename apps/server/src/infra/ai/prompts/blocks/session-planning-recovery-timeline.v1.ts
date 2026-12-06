/** The muscle-group recovery timeline of the coach context (moved from the retired session-planning phase prompt). */
import type { WorkoutSessionWithDetails } from '@domain/training/types';

import { calendarDaysAgo, humanTimeAgo } from '@shared/date-utils';

export function buildRecoverySection(sessions: WorkoutSessionWithDetails[], now: Date, tz?: string | null): string {
  const lastTrainedByMuscle = new Map<string, { daysAgo: number; date: Date }>();

  for (const session of sessions) {
    const sessionDate = new Date(session.startedAt ?? session.createdAt);
    const daysAgo = calendarDaysAgo(sessionDate, now, tz);

    for (const ex of session.exercises) {
      for (const mg of (ex.exercise as { muscleGroups?: Array<{ muscleGroup: string }> }).muscleGroups ?? []) {
        const existing = lastTrainedByMuscle.get(mg.muscleGroup);
        if (!existing || daysAgo < existing.daysAgo) {
          lastTrainedByMuscle.set(mg.muscleGroup, { daysAgo, date: sessionDate });
        }
      }
    }
  }

  if (lastTrainedByMuscle.size === 0) {
    return 'No muscle group data — fully rested.';
  }

  return Array.from(lastTrainedByMuscle.entries())
    .sort((a, b) => a[1].daysAgo - b[1].daysAgo)
    .map(([muscle, { daysAgo, date }]) => {
      const when = humanTimeAgo(date, now, tz);
      const warn = daysAgo <= 2 ? '⚠ ' : '';
      const note = daysAgo <= 2 ? ' — may still be sore' : ' — likely recovered';
      return `- ${muscle}: ${warn}${when}${note}`;
    })
    .join('\n');
}
