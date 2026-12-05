/**
 * `## Recent workouts` for the coach `<context>` (claude-runtime-r1 T6b): the client's last real workouts, newest
 * first, each with its relative date, its workout id (the handle for editing a past workout), how it ended and every
 * exercise's sets as `formatSetsLine` prints them. Replaces the graph's recent-sessions and recent-history blocks.
 * Pure (BR-LLM-007).
 */
import type { WorkoutSessionWithDetails } from '@domain/training/types';

import { formatSetsLine, relativeDay } from './training-facts';
import type { ContextBlockCtx } from './types';

export const RECENT_WORKOUTS_HEADER = '## Recent workouts (newest first)';

function workoutLine(s: WorkoutSessionWithDetails, ctx: ContextBlockCtx): string {
  const when = relativeDay(
    s.completedAt ?? s.startedAt ?? s.createdAt,
    ctx.now,
    ctx.timezone ?? ctx.user?.timezone ?? null,
  );
  const facts = [
    s.sessionKey,
    s.status === 'completed' ? null : s.status.replace(/_/g, ' '),
    s.durationMinutes != null ? `${s.durationMinutes} min` : null,
    s.autoCloseReason === 'timeout' ? 'closed automatically after inactivity' : null,
  ].filter((f): f is string => f !== null);
  return `- ${when} — workout id ${s.id}${facts.length > 0 ? ` — ${facts.join(', ')}` : ''}`;
}

export function renderRecentWorkouts(sessions: readonly WorkoutSessionWithDetails[], ctx: ContextBlockCtx): string {
  if (sessions.length === 0) {
    return `${RECENT_WORKOUTS_HEADER}\nNo recent workouts.`;
  }
  const entries = sessions.map(s => {
    const exercises = [...s.exercises]
      .sort((a, b) => a.orderIndex - b.orderIndex)
      .map(ex => `  ${ex.exercise.name}: ${ex.sets.length > 0 ? formatSetsLine(ex.sets) : 'no sets logged'}`);
    return [workoutLine(s, ctx), ...exercises].join('\n');
  });
  return [RECENT_WORKOUTS_HEADER, ...entries].join('\n');
}
