/**
 * Prompt blocks: the pure renderers behind a mode's `<context>`. Two kinds
 * live here:
 *  - Standalone `PromptModule`s rendered with `renderBlock` (episode notes,
 *    user facts, the time gap note, the NOW line).
 *  - `ContextBlock<D>` domain renderers rendered with `renderBlocks` — pure
 *    renderers over the data `infra/agent/context/load-context.ts` loads for
 *    the mode. Kept in the same
 *    directory as the standalone blocks, not under `context/`, so all prompt
 *    text stays inside `src/infra/ai/prompts` (BR-LLM-009 — enforced by
 *    eslint.config.js's no-restricted-syntax override and
 *    src/infra/agent/__tests__/no-inline-prompts.unit.test.ts).
 */
import { compose } from '@infra/ai/prompts/compose';
import type { PromptModule } from '@infra/ai/prompts/types';

import { EPISODE_SUMMARIES_V2 } from './episode-summaries.v2';
import type { ContextBlock, ContextBlockCtx, RenderedBlock } from './types';
import { USER_FACTS_V2 } from './user-facts.v2';

export { EPISODE_SUMMARIES_V2, USER_FACTS_V2 };
export type { EpisodeParagraphSource } from './episode-summaries.v2';
export { TIME_GAP_V1 } from './time-gap.v1';
export type { TimeGapContext } from './time-gap.v1';
export { CURRENT_TIME_V1 } from './current-time.v1';
export type { CurrentTimeContext } from './current-time.v1';
export type { UserFactsContext } from './user-facts.v2';

export type { ContextBlock, ContextBlockCtx, RenderedBlock } from './types';

export { buildClientProfileText } from './client-profile.v1';
export { buildActivePlanSection } from './session-planning-active-plan.v1';
export { buildRecoverySection } from './session-planning-recovery-timeline.v1';
export { formatExerciseSets, formatSet, formatSetData } from './set-format';
export {
  formatSetShort,
  formatSetsLine,
  collectLoadsUsed,
  computeWarmupHabit,
  relativeDay,
  TRAINING_HISTORY_V1,
  TRAINING_TODAY_V1,
  trendLine,
  type ExerciseHistory,
  type LoadUsed,
  type TrainingFactsData,
  type WarmupHabit,
} from './training-facts';
export { registrationProgress, type RegistrationProgress } from './registration-progress';
export { renderRecentWorkouts } from './recent-workouts';
export { renderTrainingProfile } from './training-profile';

/** A block renders as one composed string — its own SystemMessage at a fixed position. */
export function renderBlock<TCtx>(module: PromptModule<TCtx>, ctx: TCtx): string {
  return compose(module.render(ctx));
}

/**
 * Renders every domain block in the given order. `null` renders are dropped — the block is absent this run (e.g. no
 * previous session). `data` is the single loaded object; each block reads the slice it declares via its own `D`.
 */
export function renderBlocks<D>(
  blocks: ReadonlyArray<ContextBlock<D>>,
  data: D,
  ctx: ContextBlockCtx,
): RenderedBlock[] {
  const rendered: RenderedBlock[] = [];
  for (const block of blocks) {
    const text = block.render(data, ctx);
    if (text === null) {
      continue;
    }
    rendered.push({ id: block.id, text });
  }
  return rendered;
}
