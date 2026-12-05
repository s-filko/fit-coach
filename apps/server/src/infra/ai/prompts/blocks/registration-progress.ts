/**
 * What registration knows about the client and what is still missing: the three texts the registration prompt
 * (graph, v1 and v2) and the onboarding `<context>` (agent runtime) both render. One copy.
 * Pure (BR-LLM-007).
 */
import { FIELD_HINTS, FIELD_LABELS, type ProfileDataKey } from '@domain/user/services/registration.validation';
import type { User } from '@domain/user/services/user.service';

const PROFILE_FIELDS: ProfileDataKey[] = ['age', 'gender', 'height', 'weight', 'fitnessLevel', 'fitnessGoal'];

export interface RegistrationProgress {
  nameContext: string;
  collectedSection: string;
  missingSection: string;
  /** How many fields (name included) are still missing. */
  missingCount: number;
}

export function registrationProgress(user: User | null): RegistrationProgress {
  const collected: string[] = [];
  const missing: string[] = [];

  for (const key of PROFILE_FIELDS) {
    const value = user?.[key as keyof User];
    const label = FIELD_LABELS[key];
    const hint = FIELD_HINTS[key];

    if (value !== undefined && value !== null && value !== '') {
      collected.push(`  - ${label}: ${value}`);
    } else {
      missing.push(`  - ${label} (${hint})`);
    }
  }

  const telegramName = [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim() || null;

  if (telegramName) {
    collected.unshift(`  - name: ${telegramName}`);
  } else if (!user?.firstName) {
    missing.unshift('  - name (what to call you)');
  }

  return {
    collectedSection:
      collected.length > 0 ? `ALREADY COLLECTED:\n${collected.join('\n')}` : 'ALREADY COLLECTED: nothing yet',
    missingSection:
      missing.length > 0
        ? `STILL MISSING:\n${missing.join('\n')}`
        : 'STILL MISSING: nothing — all fields collected! Show summary and ask for confirmation.',
    nameContext: telegramName
      ? `USER NAME (from Telegram): '${telegramName}'. Greet them by name. Include it in the final summary.`
      : 'USER NAME: not provided. Ask for their name early in the conversation.',
    missingCount: missing.length,
  };
}
