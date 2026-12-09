/**
 * The "states the date" matcher of the scenario repro tests (coach-baseline Tasks 2–3). Workouts are seeded by
 * `tests/helpers/seed-training.ts` (`seedWorkout`, `namedWorkoutSeeder`).
 */

/** ISO, DD.MM.YYYY, "Sep 16" and "16 Sep(tember)" all count as "states the date". */
export function datePattern(isoDate: string): RegExp {
  const [y, m, d] = isoDate.split('-').map(Number);
  const month = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
  const mon = month.slice(0, 3);
  const dd = String(d).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  return new RegExp(`${isoDate}|${dd}\\.${mm}\\.${y}|${mon}[a-z]* 0?${d}\\b|\\b0?${d} ${mon}`, 'i');
}
