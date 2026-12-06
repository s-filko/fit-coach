/** The `=== CLIENT PROFILE ===` section of the coach context (moved from the retired phase prompts). */
import type { User } from '@domain/user/services/user.service';

export function buildClientProfileText(user: User | null): string {
  const profileSection = user
    ? [
        `Name: ${user.firstName ?? 'Unknown'}`,
        `Age: ${user.age ?? '?'}`,
        `Gender: ${user.gender ?? '?'}`,
        `Height: ${user.height ?? '?'} cm`,
        `Weight: ${user.weight ?? '?'} kg`,
        `Fitness Level: ${user.fitnessLevel ?? '?'}`,
        `Fitness Goal: ${user.fitnessGoal ?? '?'}`,
      ].join('\n')
    : 'Profile not loaded.';

  return `=== CLIENT PROFILE ===\n\n${profileSection}`;
}
