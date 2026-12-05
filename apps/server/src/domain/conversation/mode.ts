/**
 * The three coach modes of the Claude Agent SDK runtime (claude-runtime-r1): which system prompt, toolset and
 * `<context>` a turn gets. The user's mode is derived from their state on every turn (`deriveMode`, T8a).
 */
export const COACH_MODES = ['onboarding', 'coach', 'workout'] as const;

export type CoachMode = (typeof COACH_MODES)[number];
