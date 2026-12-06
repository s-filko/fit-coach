/**
 * What registration knows about the client and what is still missing: the three texts the onboarding `<context>`
 * renders.
 * Pure (BR-LLM-007).
 */
import {
  FIELD_HINTS,
  FIELD_LABELS,
  isProfileFieldMissing,
  REQUIRED_FIELDS,
} from '@domain/user/services/registration.validation';
import type { User } from '@domain/user/services/user.service';

export interface RegistrationProgress {
  nameContext: string;
  collectedSection: string;
  missingSection: string;
}

export function registrationProgress(user: User | null): RegistrationProgress {
  const collected: string[] = [];
  const missing: string[] = [];

  for (const key of REQUIRED_FIELDS) {
    if (isProfileFieldMissing(user, key)) {
      missing.push(`  - ${FIELD_LABELS[key]} (${FIELD_HINTS[key]})`);
    } else {
      collected.push(`  - ${FIELD_LABELS[key]}: ${user?.[key]}`);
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
  };
}
