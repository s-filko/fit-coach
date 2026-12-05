/**
 * Workout MCP tools for the Claude Agent SDK runtime (claude-runtime-r1 T5, AC-CR1-5).
 *
 * userId and sessionId are closed over — no tool schema carries them. Every write returns the stored state as the
 * `# Today` snapshot (T4); a partial failure in `log_sets` is an error reply that states which items were stored and
 * why the rest were not. Tool replies state facts only. Business logic lives in `./ops` and is shared with the
 * LangGraph tools until those are deleted.
 */
import { createSdkMcpServer, type McpSdkServerConfigWithInstance, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { llmError, systemError, type ToolOutcome } from '@domain/conversation/tool-outcome';
import type {
  IEmbeddingService,
  IExerciseRepository,
  ITrainingService,
  IWorkoutSessionRepository,
} from '@domain/training/ports';
import { CONVERSATION_FACT_CATEGORIES, type IUserFactsService } from '@domain/user/ports';

import { MCP_SERVER_NAME } from '@infra/agent/agent-sdk.runtime';
import { exerciseHistoryOp, HISTORY_MAX_LIMIT } from '@infra/agent/ops/exercise-history.op';
import { finishWorkoutOp } from '@infra/agent/ops/finish-workout.op';
import { listFactsOp } from '@infra/agent/ops/list-facts.op';
import { type LogSetInput, logSetOp } from '@infra/agent/ops/log-set.op';
import { manageFactOp } from '@infra/agent/ops/manage-fact.op';
import { CATEGORIES, EQUIPMENT, MUSCLE_GROUPS, searchExercisesOp } from '@infra/agent/ops/search-exercises.op';
import { formatSetData } from '@infra/ai/prompts/blocks/set-format';
import { renderTodaySnapshot } from '@infra/ai/prompts/blocks/today-snapshot';

import { createLogger } from '@shared/logger';
import { isDatabaseFailure } from '@shared/pg-error-cause';
import { roundRpeToHalf } from '@shared/rpe';

const log = createLogger('workout-tools');

export const WORKOUT_TOOL_NAMES = [
  'log_sets',
  'edit_set',
  'delete_set',
  'get_today',
  'get_history',
  'search_exercises',
  'finish_workout',
  'manage_fact',
  'list_facts',
] as const;

/** Exact names for `CoachTurn.allowedTools`. */
export const WORKOUT_ALLOWED_TOOLS: readonly string[] = WORKOUT_TOOL_NAMES.map(n => `mcp__${MCP_SERVER_NAME}__${n}`);

export interface WorkoutToolDeps {
  trainingService: ITrainingService;
  exerciseRepository: IExerciseRepository;
  workoutSessionRepo: IWorkoutSessionRepository;
  embeddingService: IEmbeddingService;
  userFactsService: IUserFactsService;
  /** The run clock: relative dates and fact lifetimes are computed from it. */
  now: () => Date;
  timezone: string | null;
}

export interface WorkoutToolsParams {
  userId: string;
  sessionId: string;
  deps: WorkoutToolDeps;
}

interface ToolReply {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

const MAX_SETS_PER_CALL = 20;
const MAX_INCLINE_PCT = 30;
const MAX_RPE = 10;

const reply = (text: string, isError = false): ToolReply => ({
  content: [{ type: 'text', text }],
  ...(isError && { isError: true }),
});

function outcomeText(outcome: ToolOutcome): string {
  if (outcome.ok) {
    return outcome.summary;
  }
  return outcome.hint === undefined ? outcome.message : `${outcome.message} ${outcome.hint}`;
}

const logSetItem = z.object({
  exerciseId: z.string().uuid().optional().describe('Exercise UUID from the snapshot or a search result.'),
  exerciseName: z.string().optional().describe('Catalog exercise name, when no UUID is known.'),
  reps: z.number().int().positive().optional(),
  weight: z
    .number()
    .min(0)
    .optional()
    .describe('kg; for bodyweight exercises omitted = bodyweight, a number = added load.'),
  durationSeconds: z.number().int().positive().optional().describe('Cardio duration or isometric hold, in seconds.'),
  distanceKm: z.number().positive().optional(),
  inclinePct: z.number().min(0).max(MAX_INCLINE_PCT).optional().describe('Treadmill incline, percent.'),
  rpe: z.number().min(1).max(MAX_RPE).optional().describe('RPE 1-10.'),
  feedback: z.string().optional().describe('User comment about this set.'),
  setKind: z.enum(['warmup', 'working']).optional(),
  weightBasis: z
    .enum(['total'])
    .optional()
    .describe('"total": a dumbbell/kettlebell weight given as a combined figure.'),
});

const editFields = {
  exerciseId: z.string().uuid().describe('Exercise UUID from the snapshot.'),
  setNumber: z.number().int().positive().describe('Set number as listed in the snapshot.'),
  weight: z.number().min(0).optional(),
  reps: z.number().int().positive().optional(),
  rpe: z.number().min(1).max(MAX_RPE).optional(),
  feedback: z.string().optional(),
  durationSeconds: z.number().int().positive().optional(),
  distanceKm: z.number().positive().optional(),
  inclinePct: z.number().min(0).max(MAX_INCLINE_PCT).optional(),
  setKind: z.enum(['warmup', 'working']).optional(),
};

type EditArgs = z.infer<z.ZodObject<typeof editFields>>;

function invalidItem(item: LogSetInput): string | null {
  if (item.exerciseId === undefined && item.exerciseName === undefined) {
    return 'either exerciseId or exerciseName is required';
  }
  if (item.reps === undefined && item.durationSeconds === undefined && item.distanceKm === undefined) {
    return 'one of reps, durationSeconds or distanceKm is required';
  }
  return null;
}

export function buildWorkoutTools({ userId, sessionId, deps }: WorkoutToolsParams) {
  const { trainingService } = deps;

  async function snapshot(): Promise<string> {
    const session = await trainingService.getSessionDetails(sessionId);
    if (!session) {
      throw new Error(`Workout session ${sessionId} not found while rendering the snapshot`);
    }
    return renderTodaySnapshot(session);
  }

  /** A write's reply: what the call did, then the stored state. */
  async function writeReply(text: string, isError: boolean): Promise<ToolReply> {
    return reply(`${text}\n\n${await snapshot()}`, isError);
  }

  async function guarded(name: string, fn: () => Promise<ToolReply>): Promise<ToolReply> {
    try {
      return await fn();
    } catch (err) {
      log.error({ err, sessionId, tool: name }, 'workout tool failed');
      throw err;
    }
  }

  const logSets = tool(
    'log_sets',
    'Log completed sets, in order. Each set is stored as the next set number of its exercise.',
    { sets: z.array(logSetItem).min(1).max(MAX_SETS_PER_CALL) },
    args =>
      guarded('log_sets', async () => {
        const problems = args.sets
          .map((item, i) => ({ i, why: invalidItem(item) }))
          .filter(p => p.why !== null)
          .map(p => `Item ${p.i + 1}: ${p.why}.`);
        if (problems.length > 0) {
          return writeReply(`No sets were stored. ${problems.join(' ')}`, true);
        }
        const stored: string[] = [];
        for (const [i, item] of args.sets.entries()) {
          // Sequential on purpose: set numbers and retro timing depend on the previous item being stored.
          // eslint-disable-next-line no-await-in-loop
          const outcome = await logSetOp(deps, { userId, sessionId }, item);
          if (!outcome.ok) {
            const notTried = args.sets.length - i - 1;
            const head = `Stored ${stored.length} of ${args.sets.length} sets.`;
            const failed = `Item ${i + 1} failed: ${outcomeText(outcome)}`;
            const skipped = notTried === 1 ? `Item ${i + 2} was` : `Items ${i + 2}-${args.sets.length} were`;
            const rest = notTried > 0 ? ` ${skipped} not attempted.` : '';
            return writeReply([head, ...stored, failed + rest].join('\n'), true);
          }
          stored.push(outcome.summary);
        }
        return writeReply(stored.join('\n'), false);
      }),
  );

  const editSet = tool(
    'edit_set',
    'Change fields of one logged set, addressed by exercise id and set number. Only the given fields change.',
    editFields,
    args =>
      guarded('edit_set', async () => {
        const { exerciseId, setNumber, ...fields } = args as EditArgs;
        if (Object.values(fields).every(v => v === undefined)) {
          return writeReply('Nothing changed: no field to update was given.', true);
        }
        try {
          const rpe = fields.rpe != null ? roundRpeToHalf(fields.rpe) : undefined;
          const result = await trainingService.updateSet(sessionId, exerciseId, setNumber, { ...fields, rpe });
          const render = (s: typeof result.before): string =>
            `${formatSetData(s.setData)}${s.rpe != null ? ` RPE ${s.rpe}` : ''}${s.setKind ? ` (${s.setKind})` : ''}`;
          log.info(
            { audit: 'edit_set', userId, sessionId, exerciseId, setNumber, before: result.before, after: result.after },
            'AUDIT: set updated',
          );
          return writeReply(
            `Set ${result.setNumber} updated. Before: ${render(result.before)}. After: ${render(result.after)}.`,
            false,
          );
        } catch (err) {
          if (isDatabaseFailure(err)) {
            log.error({ err, sessionId }, 'edit_set failed: repository/DB error');
            return writeReply(outcomeText(systemError('Could not save the update — a database error occurred.')), true);
          }
          return writeReply(outcomeText(llmError(err instanceof Error ? err.message : String(err))), true);
        }
      }),
  );

  const deleteSet = tool(
    'delete_set',
    'Delete one logged set, addressed by exercise id and set number.',
    {
      exerciseId: z.string().uuid().describe('Exercise UUID from the snapshot.'),
      setNumber: z.number().int().positive().describe('Set number as listed in the snapshot.'),
    },
    args =>
      guarded('delete_set', async () => {
        try {
          const result = await trainingService.deleteSet(sessionId, args.exerciseId, args.setNumber);
          const deleted = result.deletedSets
            .map(s => `Set ${s.setNumber}: ${formatSetData(s.setData)}${s.rpe != null ? ` RPE ${s.rpe}` : ''}`)
            .join(', ');
          log.info(
            { audit: 'delete_set', userId, sessionId, exerciseId: args.exerciseId, deletedSets: result.deletedSets },
            'AUDIT: sets deleted',
          );
          return writeReply(`Deleted ${deleted}.`, false);
        } catch (err) {
          if (isDatabaseFailure(err)) {
            log.error({ err, sessionId }, 'delete_set failed: repository/DB error');
            return writeReply(outcomeText(systemError('Could not delete the set — a database error occurred.')), true);
          }
          return writeReply(outcomeText(llmError(err instanceof Error ? err.message : String(err))), true);
        }
      }),
  );

  const getToday = tool('get_today', "Return today's workout: exercises with their logged sets.", {}, () =>
    guarded('get_today', async () => reply(await snapshot())),
  );

  const getHistory = tool(
    'get_history',
    'Return past completed performances of one exercise, newest first.',
    {
      exerciseId: z.string().uuid().optional(),
      exerciseName: z.string().optional().describe('Catalog name, when no UUID is known.'),
      limit: z.number().int().min(1).max(HISTORY_MAX_LIMIT).optional().describe('Default 3.'),
    },
    args =>
      guarded('get_history', async () => {
        if (args.exerciseId === undefined && args.exerciseName === undefined) {
          return reply('Either exerciseId or exerciseName is required.', true);
        }
        const outcome = await exerciseHistoryOp(
          deps,
          { userId, sessionId, now: deps.now(), timezone: deps.timezone },
          args,
        );
        return reply(outcomeText(outcome), !outcome.ok);
      }),
  );

  const searchExercises = tool(
    'search_exercises',
    'Semantic search of the exercise catalog. Returns exercise ids, names and muscles.',
    {
      query: z.string().describe('Short English description of the exercise.'),
      limit: z.number().int().min(1).max(MAX_SETS_PER_CALL).optional().describe('Default 10.'),
      category: z.enum(CATEGORIES).optional(),
      equipment: z.enum(EQUIPMENT).optional(),
      muscleGroup: z.enum(MUSCLE_GROUPS).optional(),
    },
    args =>
      guarded('search_exercises', async () => {
        const outcome = await searchExercisesOp(deps, args);
        return reply(outcomeText(outcome), !outcome.ok && outcome.kind !== 'user_error');
      }),
  );

  const finishWorkout = tool(
    'finish_workout',
    'Complete the workout.',
    { feedback: z.string().optional().describe('Workout feedback from the user.') },
    args =>
      guarded('finish_workout', async () => {
        const outcome = await finishWorkoutOp(deps, { userId, sessionId }, args);
        return writeReply(outcomeText(outcome), !outcome.ok);
      }),
  );

  const manageFact = tool(
    'manage_fact',
    'Save, retract or delete a durable fact about the user. Retract/delete take factId from list_facts or factQuery.',
    {
      operation: z.enum(['save', 'retract', 'delete']),
      factId: z.string().uuid().optional(),
      factQuery: z.string().min(3).optional().describe('Distinctive words of the fact, when no factId is known.'),
      category: z.enum(CONVERSATION_FACT_CATEGORIES).optional().describe('save: fact category.'),
      fact: z.string().min(3).optional().describe('save: the fact in one sentence.'),
      muscleGroup: z.string().optional(),
      durability: z.enum(['permanent', 'long_term', 'short']).optional().describe('save: how long the fact holds.'),
      ttlDays: z.number().int().positive().optional().describe('save, short: days until expiry (1-14).'),
      reviewInDays: z.number().int().positive().optional().describe('save, long_term: days until re-asking (14-182).'),
      phaseNote: z.string().optional(),
      onExpiry: z.enum(['forget', 'ask_once']).optional().describe('save, short: what happens on expiry.'),
      context: z.string().optional().describe('save: how the fact was learned.'),
      explicitPermanent: z.boolean().optional().describe('save, permanent: the user stated irreversibility.'),
      supersedesFactId: z.string().uuid().optional().describe('save: id of the closed fact this replaces.'),
    },
    args =>
      guarded('manage_fact', async () => {
        const outcome = await manageFactOp(deps, { userId, now: deps.now() }, args);
        return reply(outcomeText(outcome), !outcome.ok && outcome.kind !== 'user_error');
      }),
  );

  const listFacts = tool(
    'list_facts',
    'List the durable facts remembered about the user, each with its id.',
    { includeArchived: z.boolean().optional().describe('Include closed facts with their closure reason.') },
    args =>
      guarded('list_facts', async () => {
        const outcome = await listFactsOp(deps, { userId, now: deps.now() }, args);
        return reply(outcomeText(outcome), !outcome.ok);
      }),
  );

  return [logSets, editSet, deleteSet, getToday, getHistory, searchExercises, finishWorkout, manageFact, listFacts];
}

export function buildWorkoutMcpServer(params: WorkoutToolsParams): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({ name: MCP_SERVER_NAME, tools: buildWorkoutTools(params) });
}
