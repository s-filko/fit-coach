import { z } from 'zod';

import { FACT_CATEGORIES, FACT_DURABILITIES, FACT_ON_EXPIRY } from '@domain/user/ports';

/**
 * Episode memory types. An episode note carries four lists (`EpisodeNoteLists`);
 * the rendering (`episodeParagraph`, `episode-summaries.v2.ts`) names those four
 * fields explicitly.
 *
 * One fact operation in the v4 summariser's structured output (AC-FL-4): the
 * summariser SEES the known active facts and says what to do with them, instead
 * of a blind upsert list. Flat on purpose — the same shape `manage_fact`'s
 * schema taught the provider family. `factId`s must be copied verbatim from the
 * known-facts list the prompt rendered; the schema verifies UUID FORMAT only —
 * a well-formed but invented id resolves to no row later and the operation
 * becomes a silent no-op in the port (confirm/retract return false/null).
 */
export const FactOperationSchema = z
  .object({
    op: z.enum(['add', 'confirm', 'update', 'retract']),
    /** confirm / update / retract: the known fact's id, verbatim from the prompt. */
    factId: z.string().uuid().optional(),
    /** retract: why the episode shows the fact stopped being true. */
    reason: z.string().optional(),
    category: z.enum(FACT_CATEGORIES).optional(),
    fact: z.string().optional(),
    muscleGroup: z.string().optional(),
    durability: z.enum(FACT_DURABILITIES).optional(),
    /** add/update + permanent: the user stated irreversibility in the episode, in their own words. */
    explicitPermanent: z.boolean().optional(),
    ttlDays: z.number().int().optional(),
    reviewInDays: z.number().int().optional(),
    phaseNote: z.string().optional(),
    onExpiry: z.enum(FACT_ON_EXPIRY).optional(),
    /**
     * add/update/retract (BUG-040, fact-provenance D2): a verbatim quote from
     * one of the episode's USER lines that states the fact — original language,
     * never translated. Optional on purpose: a missing field SKIPS that
     * operation in the compaction node (the summary and the other operations
     * still apply, the fact-lifecycle D-E rule); it never fails the summary.
     */
    evidence: z.string().optional(),
  })
  .strict();

export type FactOperation = z.infer<typeof FactOperationSchema>;

/**
 * The four lists every episode note carries, nothing else (strict): the one source of the note's shape, for the note
 * job's output schema and the stored note alike. What the user is like (injuries, preferences, constraints) is not a
 * note list: it lives in user facts and their lifecycle (LC-05).
 */
export const EpisodeNoteListsSchema = z
  .object({
    topics: z.array(z.string()),
    decisions: z.array(z.string()),
    trainingFeedback: z.array(z.string()),
    openItems: z.array(z.string()),
  })
  .strict();

export type EpisodeNoteLists = z.infer<typeof EpisodeNoteListsSchema>;
