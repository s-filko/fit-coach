/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { tool } from '@langchain/core/tools';
import { z } from 'zod';

import { systemError } from '@domain/conversation/tool-outcome';
import type { ITrainingService } from '@domain/training/ports';

import { logSetOp } from '@infra/agent/ops/log-set.op';
import { EFFORT_MAPPING_TEXT } from '@infra/ai/prompts/effort';
import { sessionIdOf } from '@infra/ai/tools/format-exercise-summary';

import { createLogger } from '@shared/logger';

import { userIdOf } from './format-exercise-summary';

const log = createLogger('training-tools');

export interface LogSetToolDeps {
  trainingService: ITrainingService;
}

export function buildLogSetTool(deps: LogSetToolDeps) {
  const { trainingService } = deps;

  return tool(
    async (input, config) => {
      const userId = userIdOf(config) ?? '';
      const sessionId = sessionIdOf(config);
      if (!sessionId) {
        log.error({ userId }, 'log_set called without active sessionId');
        return systemError('No active training session found. Cannot log set.');
      }

      return logSetOp({ trainingService }, { userId, sessionId }, input);
    },
    {
      name: 'log_set',
      description: [
        'Log a completed set for the current exercise.',
        'Identify the exercise with exerciseId ONLY when you have its exact UUID — copied verbatim from today\'s plan in the context or from a search_exercises result ("ID:..." line).',
        'If the exercise is not in the plan and you do not have its exact UUID, pass exerciseName instead (the server resolves it in the catalog) — never invent or guess a UUID.',
        'For strength/weighted exercises: provide reps and weight (in kg).',
        'For bodyweight exercises: provide reps and optionally a weight — omitted = a bodyweight set, a number = added load.',
        'For cardio duration (bike, elliptical): provide durationSeconds only.',
        'For isometric holds (plank, side plank, wall sit): provide durationSeconds — the hold time in SECONDS — never reps; the server stores it as a timed hold.',
        'For cardio distance (treadmill, running): provide distanceKm. durationSeconds is optional — if unknown, log without it and ask the user. Optionally: inclinePct (treadmill only).',
        'setNumber is computed automatically — do NOT pass it.',
        'Call once per set. For multiple sets reported at once, call log_set multiple times.',
        "Pass setKind 'warmup' ONLY when the user's own words say so (разминка, разминочный, warm-up, для разогрева) — never infer warm-up from a light weight alone. Omit for a normal working set.",
        "For a dumbbell/kettlebell exercise the weight is per hand by default — pass weightBasis 'total' only when the user explicitly says the weight is a combined/total figure (e.g. 'в сумме', 'total').",
      ].join(' '),
      schema: z
        .object({
          exerciseId: z
            .string()
            .uuid()
            .optional()
            .describe(
              'Exercise UUID copied verbatim from the session plan or search_exercises results. Never invent one.',
            ),
          exerciseName: z
            .string()
            .optional()
            .describe(
              'Exercise name — use when the exercise is not in the session plan and its exact UUID is unknown.',
            ),
          reps: z.number().int().positive().optional().describe('Number of repetitions performed.'),
          weight: z
            .number()
            .min(0)
            .optional()
            .describe(
              'Weight in kilograms (kg). Required for exercises that use a weight; optional for bodyweight exercises (omitted = bodyweight, a number = added load); not used for cardio.',
            ),
          durationSeconds: z
            .number()
            .int()
            .positive()
            .optional()
            .describe('Duration in seconds — for cardio exercises and for isometric holds (plank: the hold time).'),
          distanceKm: z
            .number()
            .positive()
            .optional()
            .describe(
              'Distance in km — only for cardio_distance exercises (treadmill, running). Triggers cardio_distance set type when combined with durationSeconds.',
            ),
          inclinePct: z
            .number()
            .min(0)
            .max(30)
            .optional()
            .describe('Treadmill incline in percent (0–30). Only for treadmill. Do NOT use for strength exercises.'),
          rpe: z
            .number()
            .min(1)
            .max(10)
            .optional()
            .describe(
              'Rate of Perceived Exertion (1–10): reps left in reserve = 10 − RPE. Pass it when the user gives it, or maps ' +
                `from their plain answer on how many more reps they could have done (${EFFORT_MAPPING_TEXT}).`,
            ),
          feedback: z.string().optional().describe('Any user comment about this set.'),
          setKind: z
            .enum(['warmup', 'working'])
            .optional()
            .describe(
              "Mark this set as a warm-up. Only set 'warmup' when the user's own words say so " +
                '(разминка, разминочный, warm-up, для разогрева) — never infer warm-up from a light ' +
                'weight alone. Omit for a normal working set.',
            ),
          weightBasis: z
            .enum(['total'])
            .optional()
            .describe(
              'For a dumbbell/kettlebell exercise the coach assumes the weight is per hand. Pass ' +
                "'total' only when the user explicitly states the weight is a combined/total figure " +
                "(e.g. 'в сумме', 'total').",
            ),
          order: z
            .number()
            .int()
            .min(1)
            .optional()
            .describe(
              'Execution order when logging multiple sets in one response. First set = 1, second = 2, etc. Required when calling log_set more than once per response.',
            ),
        })
        .refine(d => d.exerciseId !== undefined || d.exerciseName !== undefined, {
          message: 'Either exerciseId or exerciseName must be provided',
        })
        .refine(d => d.reps !== undefined || d.durationSeconds !== undefined || d.distanceKm !== undefined, {
          message: 'Either reps, durationSeconds, or distanceKm must be provided',
        }),
      // The weight requirement is not a schema refine: TrainingService judges it by the
      // exercise's weight_mode (AC-PTF-7) and a WeightRequiredError reaches the model as llm_error.
    },
  );
}
