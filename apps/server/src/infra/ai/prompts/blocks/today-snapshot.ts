/**
 * `# Today` snapshot returned by every agent write tool (claude-runtime-r1 T4, AC-CR1-4).
 *
 * Facts only: each session exercise (name, exercise id, derived status) with its sets numbered the way the
 * domain stores them — the model addresses a set by exercise id + set number (D4). No times, no advice.
 * Pure (BR-LLM-007): no I/O, no clock reads.
 */
import type { WorkoutSessionWithDetails } from '@domain/training/types';

import { formatExerciseSets } from './set-format';

export const TODAY_SNAPSHOT_HEADER = '# Today';

export type DerivedExerciseStatus = 'planned' | 'in progress' | 'done';

/** D3: no sets → planned; has sets and no later exercise has sets → in progress; a later exercise has sets → done. */
export function deriveExerciseStatuses(exercises: readonly { sets: readonly unknown[] }[]): DerivedExerciseStatus[] {
  return exercises.map((ex, i) => {
    if (ex.sets.length === 0) {
      return 'planned';
    }
    return exercises.slice(i + 1).some(later => later.sets.length > 0) ? 'done' : 'in progress';
  });
}

export function renderTodaySnapshot(session: WorkoutSessionWithDetails): string {
  const exercises = [...session.exercises].sort((a, b) => a.orderIndex - b.orderIndex);
  const lines: string[] = [TODAY_SNAPSHOT_HEADER];
  if (!exercises.some(ex => ex.sets.length > 0)) {
    lines.push('No sets logged yet.');
  }
  const statuses = deriveExerciseStatuses(exercises);
  exercises.forEach((ex, i) => {
    lines.push(`${ex.exercise.name} [exercise id: ${ex.exerciseId}] — ${statuses[i]}`);
    const sets = [...ex.sets].sort((a, b) => a.setNumber - b.setNumber);
    if (sets.length > 0) {
      lines.push(formatExerciseSets(sets, null));
    }
  });
  return lines.join('\n');
}
