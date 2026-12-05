/**
 * Set MCP tools for the Claude Agent SDK runtime (claude-runtime-r1 T5, T11d): `log_sets`, `edit_set`, `delete_set`,
 * `get_history`, over a `WorkoutScope`. In workout mode the active workout is closed over and no schema carries a
 * workout id. In coach mode (`byId`) the three writes take a required `workoutId`, resolved only among this user's
 * `in_progress` or `completed` workouts — any other id is "not found" and changes nothing. A completed workout is
 * edited in place and stays completed (the domain rule behind `logSetOp`). Every write returns that workout's snapshot.
 * Tool replies state facts only.
 */
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { llmError, systemError } from '@domain/conversation/tool-outcome';
import type { IExerciseRepository, ITrainingService, IWorkoutSessionRepository } from '@domain/training/ports';

import { exerciseHistoryOp, HISTORY_MAX_LIMIT } from '@infra/agent/ops/exercise-history.op';
import { type LogSetInput, logSetOp } from '@infra/agent/ops/log-set.op';
import { guarded, outcomeText, reply, todaySnapshot, type ToolReply } from '@infra/agent/tools/tool-support';
import { formatSetData } from '@infra/ai/prompts/blocks/set-format';

import { createLogger } from '@shared/logger';
import { isDatabaseFailure } from '@shared/pg-error-cause';
import { roundRpeToHalf } from '@shared/rpe';

const log = createLogger('set-tools');

/** Which workout the set tools act on: the active one (workout mode) or one the model names (coach mode). */
export type WorkoutScope = { kind: 'active'; userId: string; workoutId: string } | { kind: 'byId'; userId: string };

export interface SetToolDeps {
  trainingService: ITrainingService;
  exerciseRepository: IExerciseRepository;
  workoutSessionRepo: IWorkoutSessionRepository;
  /** The run clock: relative dates are computed from it. */
  now: () => Date;
  timezone: string | null;
}

export interface SetToolsParams {
  scope: WorkoutScope;
  deps: SetToolDeps;
}

const MAX_SETS_PER_CALL = 20;
const MAX_INCLINE_PCT = 30;
const MAX_RPE = 10;

const EDITABLE_STATUSES: readonly string[] = ['in_progress', 'completed'];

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

const deleteFields = {
  exerciseId: z.string().uuid().describe('Exercise UUID from the snapshot.'),
  setNumber: z.number().int().positive().describe('Set number as listed in the snapshot.'),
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

export function buildSetTools({ scope, deps }: SetToolsParams) {
  const { trainingService, workoutSessionRepo } = deps;
  const { userId } = scope;

  // Coach mode names the workout in each write; workout mode never shows the model an id.
  const idField = { workoutId: z.string().uuid().describe("Id of one of the user's workouts.") };
  const idShape = (scope.kind === 'byId' ? idField : {}) as Partial<typeof idField>;

  /** The workout a write acts on, or null when the scope does not reach it. The user is always the scope's. */
  async function resolveWorkoutId(workoutId: string | undefined): Promise<string | null> {
    if (scope.kind === 'active') {
      return scope.workoutId;
    }
    if (workoutId === undefined) {
      throw new Error('A workout id is required in a coach-scope set tool call');
    }
    const workout = await workoutSessionRepo.findById(workoutId);
    if (workout?.userId !== userId || !EDITABLE_STATUSES.includes(workout.status)) {
      return null;
    }
    return workout.id;
  }

  /** Resolves the workout and runs `fn` on it; an unreachable id is a plain error reply. */
  function onWorkout(
    name: string,
    workoutId: string | undefined,
    fn: (sessionId: string, writeReply: (text: string, isError: boolean) => Promise<ToolReply>) => Promise<ToolReply>,
  ): Promise<ToolReply> {
    return guarded(log, { userId }, name, async () => {
      const sessionId = await resolveWorkoutId(workoutId);
      if (sessionId === null) {
        log.warn({ userId, workoutId, tool: name }, 'agent tool: workout not found in scope');
        return reply('Workout not found.', true);
      }
      /** A write's reply: what the call did, then the stored state of that workout. */
      const writeReply = async (text: string, isError: boolean): Promise<ToolReply> =>
        reply(`${text}\n\n${await todaySnapshot(trainingService, sessionId)}`, isError);
      return fn(sessionId, writeReply);
    });
  }

  const logSets = tool(
    'log_sets',
    'Log completed sets, in order. Each set is stored as the next set number of its exercise.',
    { ...idShape, sets: z.array(logSetItem).min(1).max(MAX_SETS_PER_CALL) },
    args =>
      onWorkout('log_sets', args.workoutId, async (sessionId, writeReply) => {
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
    { ...idShape, ...editFields },
    args =>
      onWorkout('edit_set', args.workoutId, async (sessionId, writeReply) => {
        const { workoutId: _workoutId, exerciseId, setNumber, ...fields } = args as EditArgs & { workoutId?: string };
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
    { ...idShape, ...deleteFields },
    args =>
      onWorkout('delete_set', args.workoutId, async (sessionId, writeReply) => {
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

  const getHistory = tool(
    'get_history',
    'Return past completed performances of one exercise, newest first.',
    {
      exerciseId: z.string().uuid().optional(),
      exerciseName: z.string().optional().describe('Catalog name, when no UUID is known.'),
      limit: z.number().int().min(1).max(HISTORY_MAX_LIMIT).optional().describe('Default 3.'),
    },
    args =>
      guarded(log, { userId }, 'get_history', async () => {
        if (args.exerciseId === undefined && args.exerciseName === undefined) {
          return reply('Either exerciseId or exerciseName is required.', true);
        }
        // The active workout is excluded from its own history; in coach mode no workout is current.
        const sessionId = scope.kind === 'active' ? scope.workoutId : null;
        const outcome = await exerciseHistoryOp(
          deps,
          { userId, sessionId, now: deps.now(), timezone: deps.timezone },
          args,
        );
        return reply(outcomeText(outcome), !outcome.ok);
      }),
  );

  return [logSets, editSet, deleteSet, getHistory];
}
