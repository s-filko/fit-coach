import type { UserFact } from '@domain/user/ports';

import type { PromptModule, Section } from '@infra/ai/prompts/types';

export interface UserFactsContext {
  /** Ordered by category then recency, capped — what `IUserFactsService.getForPrompt` returns. */
  facts: UserFact[];
  /** Ids of the facts due for review this turn (`dueForReview`); their line carries the unconfirmed status. */
  dueIds: ReadonlySet<string>;
}

const USER_FACTS_HEADER = '## User Facts';

/** A due fact's status in plain words: when the client last stated it, and that it may no longer hold. */
export function unconfirmedStatus(fact: UserFact): string {
  return `stated ${fact.updatedAt.toISOString().slice(0, 10)}, not confirmed since; it may no longer apply`;
}

/**
 * One fact as the coach needs to read it (AC-FL-1): the text, then the metadata
 * that tells yesterday from six months ago — the phase note for a long-term
 * recovery, the confirmation count, and the absolute UTC date the fact was last
 * confirmed; a fact due for review says instead that it is unconfirmed since then.
 * Deterministic; no `now` needed for any of it.
 */
function factLine(fact: UserFact, due: boolean): string {
  const parts: string[] = [];
  if (fact.durability === 'long_term' && fact.phaseNote) {
    parts.push(fact.phaseNote);
  }
  parts.push(`${fact.confirmations}× confirmed`);
  parts.push(due ? unconfirmedStatus(fact) : `updated ${fact.updatedAt.toISOString().slice(0, 10)}`);
  const text = fact.muscleGroup ? `${fact.fact} (${fact.muscleGroup})` : fact.fact;
  return `- ${text} — ${parts.join(' · ')}`;
}

/**
 * Facts grouped by category in the port's category-then-recency order: a `category:` header line before each run of
 * one category, then `line(fact)` per fact. Shared by this block and the `list_facts` tool reply.
 */
export function groupedFactLines(facts: UserFact[], line: (fact: UserFact) => string): string[] {
  const lines: string[] = [];
  let lastCategory: string | null = null;
  for (const fact of facts) {
    if (fact.category !== lastCategory) {
      lines.push(`${fact.category}:`);
      lastCategory = fact.category;
    }
    lines.push(line(fact));
  }
  return lines;
}

/**
 * `## User Facts` v2 (fact-lifecycle plan Task 1, AC-FL-1): v1's grouped
 * one-line-per-fact layout, extended so every fact carries its absolute date
 * and confirmation count (and, for long_term, its phase note) — without those,
 * the model cannot tell a fact confirmed yesterday from one six months old.
 * Archived and expired facts never reach this block at all: getForPrompt /
 * getConstraints exclude them, so the block simply renders what it is given.
 *
 * Pure (BR-LLM-007): no I/O, no clock reads — the input is already-loaded data.
 */
export const USER_FACTS_V2: PromptModule<UserFactsContext> = {
  id: 'block.user_facts',
  version: 'v2',
  render({ facts, dueIds }): Section[] {
    if (facts.length === 0) {
      return [];
    }
    const lines = groupedFactLines(facts, f => factLine(f, dueIds.has(f.id)));
    return [
      {
        id: 'user_facts',
        required: true,
        text: [USER_FACTS_HEADER, ...lines].join('\n'),
      },
    ];
  },
};
