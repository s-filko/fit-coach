/**
 * The `<context>` part of an agent turn's user message (claude-runtime-r1 T6b, D23). The opening message of an agent
 * session carries the full context of its mode; every later message carries only what changes with time: the NOW line
 * and the time-gap note. Changes inside a session come back through tool replies.
 * Pure (BR-LLM-007): the clock, the gap and the loaded data arrive as arguments.
 */
import type { EpisodeNote } from '@domain/conversation/episode-note';
import type { WorkoutPlan, WorkoutSessionWithDetails } from '@domain/training/types';
import type { UserFact } from '@domain/user/ports';
import type { User } from '@domain/user/services/user.service';

import {
  buildActivePlanSection,
  buildClientProfileText,
  buildRecoverySection,
  CURRENT_TIME_V1,
  EPISODE_SUMMARIES_V2,
  type EpisodeParagraphSource,
  registrationProgress,
  renderBlock,
  renderBlocks,
  renderRecentWorkouts,
  renderTrainingProfile,
  TIME_GAP_V1,
  TRAINING_HISTORY_V1,
  TRAINING_TODAY_V1,
  type TrainingFactsData,
  USER_FACTS_V2,
} from '@infra/ai/prompts/blocks';
import { SECTION_SEPARATOR } from '@infra/ai/prompts/compose';

/** The data the coach opening context renders; `loadCoachContext` loads it. */
export interface CoachContextData {
  facts: UserFact[];
  activePlan: WorkoutPlan | null;
  /** The last real workouts (skipped, empty and unfinished ones excluded, BUG-031), newest first. */
  recentWorkouts: WorkoutSessionWithDetails[];
  /** The last episode notes, oldest first. */
  notes: EpisodeNote[];
}

/** What every turn's context needs. */
export interface TurnContextInput {
  user: User;
  now: Date;
  /** Milliseconds since the client's previous message when it is at least the episode gap; null otherwise. */
  gapMs: number | null;
  /** Facts to raise with the user now (`loadDueForReview`); empty for onboarding. */
  dueForReview: UserFact[];
}

export type OpeningContextInput = TurnContextInput &
  ({ mode: 'onboarding' } | { mode: 'coach'; data: CoachContextData } | { mode: 'workout'; data: TrainingFactsData });

const NO_PLAN_TEXT = '=== ACTIVE WORKOUT PLAN ===\n\nNo active workout plan yet.';

function languageLine(user: User): string {
  return `Language: ${user.languageCode ?? 'not set'}`;
}

function dueLine(fact: UserFact): string {
  const day = (d: Date | null): string => (d ?? new Date(NaN)).toISOString().slice(0, 10);
  return fact.durability === 'short'
    ? `- ${fact.fact} (short-term, ended ${day(fact.expiresAt)})`
    : `- ${fact.fact} (long-term, review date ${day(fact.reviewAfter)})`;
}

function timeParts({ user, now, gapMs, dueForReview }: TurnContextInput): string[] {
  return [
    dueForReview.length === 0 ? '' : `Due for review:\n${dueForReview.map(dueLine).join('\n')}`,
    gapMs === null ? '' : renderBlock(TIME_GAP_V1, { gapMs }),
    renderBlock(CURRENT_TIME_V1, { now, timezone: user.timezone ?? null }),
  ];
}

function noteSource(note: EpisodeNote): EpisodeParagraphSource {
  return { phaseAtEnd: note.mode, endedAt: note.endedAt.toISOString(), summary: note.note };
}

function dueIdSet(input: TurnContextInput): ReadonlySet<string> {
  return new Set(input.dueForReview.map(f => f.id));
}

function workoutParts(input: TurnContextInput, data: TrainingFactsData): string[] {
  const { user, now } = input;
  const timezone = user.timezone ?? null;
  const blocks = renderBlocks([TRAINING_TODAY_V1, TRAINING_HISTORY_V1], data, { now, timezone, user });
  return [renderTrainingProfile(user, data.profileFacts, dueIdSet(input)), ...blocks.map(b => b.text)];
}

function coachParts(input: TurnContextInput, data: CoachContextData): string[] {
  const { user, now } = input;
  const timezone = user.timezone ?? null;
  return [
    buildClientProfileText(user),
    renderBlock(USER_FACTS_V2, { facts: data.facts, dueIds: dueIdSet(input) }),
    data.activePlan
      ? `=== ACTIVE WORKOUT PLAN ===\n\n${buildActivePlanSection(data.activePlan.name, data.activePlan.planJson, { omitTargetWeights: true })}`
      : NO_PLAN_TEXT,
    renderRecentWorkouts(data.recentWorkouts, { now, timezone, user }),
    `=== RECOVERY TIMELINE (muscle groups) ===\n\n${buildRecoverySection(data.recentWorkouts, now, timezone)}`,
    renderBlock(EPISODE_SUMMARIES_V2, { summaries: data.notes.map(noteSource), now, timezone }),
  ];
}

function onboardingParts(user: User): string[] {
  const { nameContext, collectedSection, missingSection } = registrationProgress(user);
  return [nameContext, collectedSection, missingSection];
}

function contextBlock(parts: string[]): string {
  const body = parts.filter(p => p !== '').join(SECTION_SEPARATOR);
  return `<context>\n${body}\n</context>`;
}

function modeParts(input: OpeningContextInput): string[] {
  switch (input.mode) {
    case 'onboarding':
      return onboardingParts(input.user);
    case 'coach':
      return coachParts(input, input.data);
    case 'workout':
      return workoutParts(input, input.data);
  }
}

/** The context of the first message of an agent session: the full context of its mode. */
export function renderOpeningContext(input: OpeningContextInput): string {
  return contextBlock([languageLine(input.user), ...modeParts(input), ...timeParts(input)]);
}

/** The context of every later message of the session: the due facts, the gap note and the NOW line only. */
export function renderTurnContext(input: TurnContextInput): string {
  return contextBlock(timeParts(input));
}
