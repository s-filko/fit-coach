/**
 * Offline print of the opening message an agent session would start with (claude-runtime-r1 T6b): the system prompt
 * of the mode and the `<context>` built by the real loaders from the database — no model call. Read-only.
 *
 * Run: npm run print-context -- <userId> <onboarding|coach|workout> [--at <ISO>] [--text <client message>]
 *
 * `--at` pins "now" (default: the wall clock). `workout` needs an in-progress workout of the user. Episode notes are
 * not stored yet (the agent-session tables arrive with T7a), so the coach context prints none.
 */
import { COACH_MODES, type CoachMode } from '@domain/conversation/mode';

import { loadCoachContext, loadWorkoutContext } from '@infra/agent/context/load-context';
import { AGENT_SYSTEM_PROMPTS } from '@infra/ai/prompts/agent';
import { renderOpeningContext } from '@infra/ai/prompts/agent/context';
import { ExerciseRepository } from '@infra/db/repositories/exercise.repository';
import { UserFactsRepository } from '@infra/db/repositories/user-facts.repository';
import { DrizzleUserRepository } from '@infra/db/repositories/user.repository';
import { WorkoutPlanRepository } from '@infra/db/repositories/workout-plan.repository';
import { WorkoutSessionRepository } from '@infra/db/repositories/workout-session.repository';

const USAGE =
  'Usage: npm run print-context -- <userId> <onboarding|coach|workout> [--at <ISO>] [--text <client message>]';

function usageError(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
}

function flagValue(args: string[], flag: string): string | undefined {
  const at = args.indexOf(flag);
  if (at === -1) {
    return undefined;
  }
  const value = args[at + 1];
  if (value === undefined || value.startsWith('--')) {
    usageError(`${flag} needs a value`);
  }
  return value;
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
  const at = flagValue(args, '--at');
  const now = at === undefined ? new Date() : new Date(at);
  if (Number.isNaN(now.getTime())) {
    usageError(`--at: "${at}" is not a date`);
  }
  const userText = flagValue(args, '--text') ?? '(client message)';

  const userRepo = new DrizzleUserRepository();
  const exerciseRepository = new ExerciseRepository();
  const workoutSessionRepo = new WorkoutSessionRepository();
  const workoutPlanRepo = new WorkoutPlanRepository();
  const userFacts = new UserFactsRepository();

  const user = await userRepo.getById(userId);
  if (!user) {
    throw new Error(`No user ${userId}`);
  }
  // No `Due for review` list: loading it archives expired facts, a write.
  const common = { user, now, gapMs: null, dueForReview: [] };
  let opening: string;
  switch (mode as CoachMode) {
    case 'onboarding':
      opening = renderOpeningContext({ ...common, mode: 'onboarding' });
      break;
    case 'coach':
      console.error('Episode notes are not stored yet (T7a): the coach context below has none.');
      opening = renderOpeningContext({
        ...common,
        mode: 'coach',
        data: await loadCoachContext(
          { userFacts, workoutPlanRepo, workoutSessionRepo, episodeNotes: { findRecentNotes: async () => [] } },
          { userId, now },
        ),
      });
      break;
    case 'workout': {
      // The repositories directly: the service's getActiveSession auto-closes timed-out workouts, a write.
      const active = await workoutSessionRepo.findActiveByUserId(userId);
      const session = active ? await workoutSessionRepo.findByIdWithDetails(active.id) : null;
      if (!session) {
        throw new Error(`User ${userId} has no in-progress workout`);
      }
      opening = renderOpeningContext({
        ...common,
        mode: 'workout',
        data: await loadWorkoutContext(
          { exerciseRepository, workoutSessionRepo, userFacts },
          { userId, session, now, coachReplied: false },
        ),
      });
      break;
    }
  }

  const system = AGENT_SYSTEM_PROMPTS[mode as CoachMode];
  console.log(`===== system prompt (${system.length} chars) =====\n${system}\n`);
  console.log(`===== opening context block (${opening.length} chars) =====\n${opening}\n`);
  console.log(`===== client text block =====\n${userText}`);
  process.exit(0);
}

void main();
