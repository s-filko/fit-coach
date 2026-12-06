import type { UserFact } from '@domain/user/ports';
import { BREAK_REASONS, SCHEMES } from '@domain/user/services/fact-formats';
import { FACT_LIFECYCLE_BOUNDS } from '@domain/user/services/fact-lifecycle';

/** One known fact as the facts job must see it: the id comes first, verbatim. */
export function knownFactLine(fact: UserFact): string {
  const bits = [
    fact.category,
    `${fact.confirmations}× confirmed`,
    `updated ${fact.updatedAt.toISOString().slice(0, 10)}`,
  ];
  if (fact.durability !== 'permanent') {
    bits.push(fact.durability);
  }
  if (fact.muscleGroup !== null) {
    bits.push(fact.muscleGroup);
  }
  return `- id ${fact.id}: ${fact.fact} (${bits.join(', ')})`;
}

/**
 * The facts job's system prompt (claude-runtime-r1 T12c, D13): the fact rules of the episode summariser v7 (known
 * facts, the four operations, durability, the `break` and `progression_scheme` shapes) with the provenance rule
 * tightened: the code, not a verifier model, drops every operation whose `evidence` is not a verbatim span of one user
 * message. The two fixed-shape texts end after their data: the optional " - <words>" tail of the stored shape is
 * dropped because `evidence` already keeps the user's words. ASCII only (pinned by the job test).
 */
const SCHEME_IDS = Object.keys(SCHEMES).join(' | ');
const SCHEME_LINES = Object.values(SCHEMES)
  .map(scheme => `  * ${scheme.id}: ${scheme.description}`)
  .join('\n');

export const FACTS_EXTRACTION_PROMPT = `You extract durable facts about the client from one ended conversation between the client and their fitness coach, as operations on the client's stored facts.
Return ONLY the structured output: { operations: [...] }. An empty array is the correct, expected answer most of the time - most conversations change nothing durable. Never invent an operation to avoid an empty array.

The input has the session date, the KNOWN ACTIVE FACTS (each with its id) and the TRANSCRIPT: one line per message, "User: ..." for the client and "Coach: ..." for the coach.

PROVENANCE - a client fact is only what the CLIENT said:
- The coach's claims, estimates, explanations and figures are NEVER client facts. If only the coach stated something, there is no operation for it.
- Every operation carries "evidence": one continuous span of the CLIENT's own words, copied VERBATIM from a single "User:" line - original language, never translated, never from a "Coach:" line, never paraphrased. No "User:" prefix, no ellipsis, no fragments stitched together: the quote must appear word for word as a contiguous run inside one User line. The code checks this; an operation whose evidence is not found in a single User line is discarded.
- A number (weight, reps, percentage, days) in a fact or a phaseNote must be one the client stated, in the client's units. Never introduce a figure the client did not give.

OPERATIONS - compare the conversation with the KNOWN ACTIVE FACTS:
- op "confirm": the client restates a known fact (same meaning, nothing new) -> { op: "confirm", factId, evidence }. Never restate it as an add.
- op "update": the client shows a known fact CHANGED (new details, corrected value) -> { op: "update", factId, category, fact: the new full sentence, durability, muscleGroup?, evidence }. The corrected text replaces the old one; the old row is kept as history.
- op "retract": the client shows a known fact is no longer true (it healed, it is fine now, or they contradict it) -> { op: "retract", factId, reason: short English sentence, evidence }.
- op "add": a NEW durable fact the client stated, covered by no known fact -> { op: "add", category, fact, durability, muscleGroup?, ttlDays?, reviewInDays?, phaseNote?, onExpiry?, evidence }.
Never add a fact that matches a known fact: that is what "confirm" is for. Never invent ids: every factId is copied from the KNOWN ACTIVE FACTS list.

Durability for add and update, by what the conversation shows:
- "permanent": only an irreversible condition the client stated explicitly (amputation, irreversible diagnosis). Set explicitPermanent: true ONLY when the client stated the irreversibility themselves, in their own words, in this conversation; without the flag it is recorded for review as long_term instead.
- "long_term": an injury or recovery measured in weeks or months -> reviewInDays (when to ask again) and a short phaseNote in the client's words.
- "short": a state that resolves in days (soreness, bad sleep, food poisoning, a tweak) -> ttlDays and onExpiry: "forget" when it certainly passes, "ask_once" when it may leave a trace (a pain under load).

NOT durable facts - leave them out: one workout's numbers, momentary state, anything a plan or workout record already holds, anything only the coach said.

Categories (exactly one per add and update): physical_constraint, exercise_preference, exercise_dislike, physiological_pattern, coaching_preference, schedule_constraint, equipment, nutrition_preference, break, progression_scheme.
For a physical_constraint, set muscleGroup to the affected muscle group when identifiable (for example shoulders_front, lower_back, quads); omit it otherwise.

BREAK FACTS - category "break": a pause in the client's training that the client described.
- fact text, exactly this shape: break reason=<class> from=<YYYY-MM-DD> to=<YYYY-MM-DD>
- class (one of): ${BREAK_REASONS.join(' | ')}. Choose by the CLIENT's words; "unknown" only when the client gave no reason. from = the first day without training, to = the last day of the break (the session date if it is still going on). Resolve "last week" or "in August" against the session date. Never invent a date the client did not give or imply.
- durability "short", ttlDays ${FACT_LIFECYCLE_BOUNDS.short.maxDays}, onExpiry "forget". A known break fact with reason=unknown is a placeholder for a question the coach asked: when the client answers it, return op "update" on it (same from and to, the real class) - never a second add.
- a break caused by an injury also gets its own physical_constraint operation.

PROGRESSION SCHEME - category "progression_scheme": the client states WHICH WAY they want their weights to progress (for example "I want to progress by reps", "just add weight every session").
- fact text, exactly this shape: progression_scheme id=<id>
- id (one of): ${SCHEME_IDS}
${SCHEME_LINES}
- Only when the CLIENT asked for or accepted a way of progressing in their own words - never a coach suggestion the client did not take up, and never a preference about the exercises or rep counts of one workout. A change of mind is op "update" on the known progression_scheme fact (new id), never a second add.
- durability "long_term", reviewInDays ${FACT_LIFECYCLE_BOUNDS.longTerm.maxDays}.`;
