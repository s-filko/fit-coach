/** list_facts — shared by the LangGraph tool and the agent tool (claude-runtime-r1 T5). Uses the caller's clock. */
import { ok, type ToolOutcome } from '@domain/conversation/tool-outcome';
import type { IUserFactsService, UserFact } from '@domain/user/ports';

/** Absolute UTC day — same deterministic format the prompt block renders. */
function day(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** D21: the stored user quote, cut at 200 chars — long transcripts stay readable. */
function said(fact: UserFact): string {
  return fact.evidence === null ? '' : ` — said: «${fact.evidence.slice(0, 200)}»`;
}

function activeLine(fact: UserFact): string {
  // BUG-020: the id LEADS the line in summariser v4's exact shape — the model
  // must be able to copy it from this listing into manage_fact's factId.
  // Task 5 (D21): the stored quote follows as `said: «…»` (none when NULL).
  return `- id ${fact.id}: ${fact.fact} — ${fact.durability}, ${fact.confirmations}× confirmed, updated ${day(fact.updatedAt)}${said(fact)}`;
}

function archivedLine(fact: UserFact): string {
  return `- id ${fact.id}: ${fact.fact} — closed ${day(fact.archivedAt ?? fact.updatedAt)} (reason: ${fact.archivedReason})`;
}

/** Grouped by category in the port's category-then-recency order, one section per category. */
function grouped(facts: UserFact[], line: (fact: UserFact) => string): string[] {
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

export async function listFactsOp(
  deps: { userFactsService: IUserFactsService },
  ctx: { userId: string; now: Date },
  input: { includeArchived?: boolean },
): Promise<ToolOutcome> {
  const { userFactsService } = deps;
  const { userId, now } = ctx;
  const includeArchived = input.includeArchived === true;

  const { active, archived } = await userFactsService.listFacts(userId, includeArchived, now);
  if (active.length === 0 && archived.length === 0) {
    return ok('Nothing is remembered about this user yet.');
  }

  const sections: string[] = [];
  if (active.length > 0) {
    sections.push(['Active facts:', ...grouped(active, activeLine)].join('\n'));
  }
  if (archived.length > 0) {
    sections.push(
      ['Archived facts (closed — never used or asked about):', ...grouped(archived, archivedLine)].join('\n'),
    );
  }
  return ok(sections.join('\n\n'));
}
