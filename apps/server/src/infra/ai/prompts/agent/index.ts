import type { CoachMode } from '@domain/conversation/mode';

import { COACH_SYSTEM_PROMPT } from './coach';
import { ONBOARDING_SYSTEM_PROMPT } from './onboarding';
import { WORKOUT_SYSTEM_PROMPT } from './workout';

/** The one static system prompt of each mode (claude-runtime-r1 T6a); the turn picks it by mode. */
export const AGENT_SYSTEM_PROMPTS: Record<CoachMode, string> = {
  onboarding: ONBOARDING_SYSTEM_PROMPT,
  coach: COACH_SYSTEM_PROMPT,
  workout: WORKOUT_SYSTEM_PROMPT,
};
