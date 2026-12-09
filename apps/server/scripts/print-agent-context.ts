/**
 * Offline print of the opening message an agent session would start with (claude-runtime-r1 T6b): the system prompt
 * of the mode and the `<context>` built by the real loaders from the database — no model call. Read-only.
 *
 * Run: npm run print-context -- <userId> <onboarding|coach|workout> [--at <ISO>] [--text <client message>]
 *
 * `--at` pins "now" (default: the wall clock). `workout` needs an in-progress workout of the user. The opening context
 * is built by the same function the coach turn service uses (`buildOpeningContext`).
 */
import { COACH_MODES, type CoachMode } from '@domain/conversation/mode';
import type { WorkoutSessionWithDetails } from '@domain/training/types';

import { buildOpeningContext } from '@infra/agent/context/opening-context';
import { AGENT_SYSTEM_PROMPTS } from '@infra/ai/prompts/agent';
import { AgentSessionRepository } from '@infra/db/repositories/agent-session.repository';
import { ExerciseRepository } from '@infra/db/repositories/exercise.repository';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import { DrizzleUserRepository } from '@infra/db/repositories/user.repository';
import { WorkoutPlanRepository } from '@infra/db/repositories/workout-plan.repository';
import { WorkoutSessionRepository } from '@infra/db/repositories/workout-session.repository';

import { flagValue } from '../evals/lib/cli-args';

const USAGE =
  'Usage: npm run print-context -- <userId> <onboarding|coach|workout> [--at <ISO>] [--text <client message>]';

function usageError(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
}

/** `flagValue`, with a flag given without a value reported as a usage error. */
function flag(args: string[], name: string): string | undefined {
  try {
    return flagValue(args, name);
  } catch (err) {
    usageError((err as Error).message);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const [userId, mode] = args;
  if (!userId || !mode || userId.startsWith('--')) {
    usageError('A user id and a mode are required');
  }
  if (!(COACH_MODES as readonly string[]).includes(mode)) {
    usageError(`Unknown mode "${mode}"`);
  }
  const at = flag(args, '--at');
  const now = at === undefined ? new Date() : new Date(at);
  if (Number.isNaN(now.getTime())) {
    usageError(`--at: "${at}" is not a date`);
  }
  const userText = flag(args, '--text') ?? '(client message)';

  const userRepo = new DrizzleUserRepository();
  const workoutSessionRepo = new WorkoutSessionRepository();

  const user = await userRepo.getById(userId);
  if (!user) {
    throw new Error(`No user ${userId}`);
  }
  let workout: WorkoutSessionWithDetails | null = null;
  if (mode === 'workout') {
    // The repositories directly: the service's getActiveSession auto-closes timed-out workouts, a write.
    const active = await workoutSessionRepo.findActiveByUserId(userId);
    workout = active ? await workoutSessionRepo.findByIdWithDetails(active.id) : null;
    if (!workout) {
      throw new Error(`User ${userId} has no in-progress workout`);
    }
  }
  // No `Due for review` list: loading it archives expired facts, a write.
  const opening = await buildOpeningContext(
    {
      userFacts: new UserFactsRepository(),
      workoutPlanRepo: new WorkoutPlanRepository(),
      workoutSessionRepo,
      exerciseRepository: new ExerciseRepository(),
      episodeNotes: new AgentSessionRepository(),
    },
    { user, now, gapMs: null, dueForReview: [] },
    { mode: mode as CoachMode, workout },
  );

  const system = AGENT_SYSTEM_PROMPTS[mode as CoachMode];
  console.log(`===== system prompt (${system.length} chars) =====\n${system}\n`);
  console.log(`===== opening context block (${opening.length} chars) =====\n${opening}\n`);
  console.log(`===== client text block =====\n${userText}`);
  process.exit(0);
}

void main();
