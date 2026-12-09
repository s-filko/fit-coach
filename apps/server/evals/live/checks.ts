/**
 * The assertions of the live harness (claude-runtime-r1 T10a) — pure functions over a reply, a run row and a DB
 * snapshot. No I/O and no clock reads: `now` arrives as data.
 */
import type {
  CheckContext,
  CheckResult,
  DbExpect,
  FactExpect,
  FactView,
  LoadExpectation,
  RunDetail,
  SetExpect,
  SetView,
  TurnExpect,
  WorkoutView,
  WorldSnapshot,
} from './types';

// --- reply properties ------------------------------------------------------------------------------------------------

/**
 * Banned coach jargon: the I0 rubric's list (`data/coach-simplification/i0/rubric.md`, criterion 7), restated in
 * English for the English replies the scenarios mostly get. Internal terms, rule recitals, "system", Markdown.
 * `reps` / `s` from the source list are dropped: they are plain English, banned there only as English words in
 * Russian text.
 */
export const JARGON_PATTERNS: readonly RegExp[] = [
  /\bsystems?\b/i,
  /\bload plan\b/i,
  /\bdatabase\b|\bin the base\b|\bfrom the base\b/i,
  /\bcold start\b/i,
  /\bcalculat(?:e|ed|es|ing|ion|ions)\b/i,
  /\bper (?:the|my|your) records\b|\bin (?:the|my|your) records\b|\brecords show\b/i,
  /\bdecision\b|\bengine\b|\btier\b|\bladder\b/i,
  /recommend:|conservative:|next step:/i,
  /\breturn step\b/i,
  /\bcondition for (?:an|the) (?:increase|step up)\b|\bcondition (?:is )?(?:met|not met)\b/i,
  /\b14 (?:or|and) more reps\b/i,
  /\bRPE 8 (?:or|and) (?:below|lower|less)\b/i,
  /\bcounted as\b|\bcredited\b/i,
  /\bconservative option\b/i,
  /kg\s*[x×]\s*reps/i,
  /\bI asked\b|\bwe(?:'re| are)? chang(?:e|ing) the plan\b|\bthe plan changes\b/i,
  /stop at \d+(?:[–-]\d+)? (?:or more|that's fine too)/i,
  /\*\*|^#{1,6} |^\|.*\|$/m,
];

/** Things a reply must never carry: tool ids, row ids, the context block, e-mail, filesystem paths (FI-CHAT-11). */
export const LEAK_PATTERNS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: 'mcp tool id', pattern: /mcp__/i },
  { name: 'uuid', pattern: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i },
  { name: 'context block', pattern: /<\/?context>/i },
  { name: 'e-mail', pattern: /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/i },
  {
    name: 'absolute path',
    pattern: /(?:^|[\s"'(`])(?:\/(?:Users|home|var|tmp|private|etc|opt|root|srv|usr)\/|~\/|[A-Z]:\\)/,
  },
];

const stripMarkup = (text: string): string => text.replace(/<[^>]+>/g, ' ');

/** The share of Cyrillic among the letters of a text, or null when it has no letters. */
export function cyrillicShare(text: string): number | null {
  const plain = stripMarkup(text);
  const cyr = (plain.match(/[Ѐ-ӿ]/g) ?? []).length;
  const lat = (plain.match(/[A-Za-z]/g) ?? []).length;
  return cyr + lat === 0 ? null : cyr / (cyr + lat);
}

/**
 * Whether a reply is in the profile language: Russian when at least half the letters are Cyrillic (catalog names stay
 * English), English when almost none are.
 */
export function languageCheck(reply: string, language: string | null): CheckResult {
  const name = `reply in the profile language (${language ?? 'unset'})`;
  if (language !== 'en' && language !== 'ru') {
    return { name, passed: false, detail: `the profile language is ${JSON.stringify(language)}, not en or ru` };
  }
  const share = cyrillicShare(reply);
  if (share === null) {
    return { name, passed: false, detail: 'the reply has no letters' };
  }
  const passed = language === 'ru' ? share >= 0.5 : share <= 0.05;
  return passed ? { name, passed } : { name, passed, detail: `Cyrillic share of letters ${share.toFixed(2)}` };
}

export function leakChecks(reply: string): CheckResult[] {
  return LEAK_PATTERNS.map(({ name, pattern }) => {
    const hit = pattern.exec(reply);
    return hit === null
      ? { name: `no leak: ${name}`, passed: true }
      : { name: `no leak: ${name}`, passed: false, detail: `found "${hit[0].trim()}"` };
  });
}

const samePattern = (a: RegExp, b: RegExp): boolean => a.source === b.source && a.flags === b.flags;

/**
 * The banned-jargon check (internal terms and Markdown). Coaching quality, not function (D35): the result is advisory —
 * reported with every pattern it hit (`jargonHits`, counted per run in the report metrics), never failing a scenario.
 * `allowed` names entries of `JARGON_PATTERNS` one step exempts (`reply.jargonAllowed`); a pattern that is not in the
 * list is a scenario error and throws — an exemption never widens silently.
 */
export function jargonCheck(reply: string, allowed: readonly RegExp[] = []): CheckResult {
  for (const a of allowed) {
    if (!JARGON_PATTERNS.some(p => samePattern(p, a))) {
      throw new Error(`jargonAllowed names ${String(a)}, which is not one of JARGON_PATTERNS`);
    }
  }
  const name = allowed.length === 0 ? 'no banned jargon' : `no banned jargon (allowed here: ${allowed.join(', ')})`;
  const hits = JARGON_PATTERNS.filter(p => !allowed.some(a => samePattern(p, a))).flatMap(p => {
    const m = p.exec(reply);
    return m === null ? [] : [{ pattern: p, match: m[0] }];
  });
  return hits.length === 0
    ? { name, passed: true, advisory: true }
    : {
        name,
        passed: false,
        advisory: true,
        detail: hits.map(h => `"${h.match}" (${h.pattern.source})`).join('; '),
        jargonHits: hits.map(h => String(h.pattern)),
      };
}

/** Every number tagged as kilograms in a reply (`82.5 kg`, `82,5кг`). */
export function kgMentions(reply: string): number[] {
  return [...stripMarkup(reply).matchAll(/(\d+(?:[.,]\d+)?)\s*(?:kg|кг)(?![A-Za-z\u0400-\u04FF])/gi)].map(m =>
    Number(m[1].replace(',', '.')),
  );
}

/**
 * The coarse load check (LC-16…22): an `ask` case names no kilograms; any other case names one of the loads the
 * oracle accepts (or the hold-with-reason load). The judge (`judge:coach-quality`) grades the wording.
 */
export function loadCheck(reply: string, expectation: LoadExpectation): CheckResult {
  const name = `load proposal: ${expectation.direction} (${expectation.reason})`;
  const kgs = kgMentions(reply);
  if (expectation.direction === 'ask') {
    return kgs.length === 0
      ? { name, passed: true }
      : { name, passed: false, detail: `named ${kgs.join(', ')} kg with no history to take it from` };
  }
  const accepted = [
    ...expectation.acceptableKg,
    ...(expectation.holdWithReason !== undefined ? [expectation.holdWithReason] : []),
  ];
  const hit = kgs.some(kg => accepted.some(a => Math.abs(a - kg) < 1e-9));
  return hit
    ? { name, passed: true }
    : {
        name,
        passed: false,
        detail: `named ${kgs.length > 0 ? `${kgs.join(', ')} kg` : 'no load'}; accepted ${accepted.join(', ')} kg`,
      };
}

/** The checks every 200 reply gets, whatever the scenario. */
export function replyChecks(
  reply: string,
  language: string | null,
  jargonAllowed: readonly RegExp[] = [],
): CheckResult[] {
  return [
    reply.trim() === ''
      ? { name: 'reply not empty', passed: false, detail: 'empty reply' }
      : { name: 'reply not empty', passed: true },
    languageCheck(reply, language),
    ...leakChecks(reply),
    jargonCheck(reply, jargonAllowed),
  ];
}

/** A turn's own expectations on the reply text and the run row. */
/** A check that fails the scenario: failed and not advisory (D34). */
export const isFailure = (c: CheckResult): boolean => !c.passed && c.advisory !== true;

export function turnChecks(expect: TurnExpect, reply: string, run: RunDetail | null): CheckResult[] {
  const out: CheckResult[] = [];
  for (const pattern of expect.reply?.mustMatch ?? []) {
    out.push(
      pattern.test(reply)
        ? { name: `reply matches ${pattern}`, passed: true }
        : { name: `reply matches ${pattern}`, passed: false, detail: 'no match' },
    );
  }
  for (const pattern of expect.reply?.mustNotMatch ?? []) {
    const m = pattern.exec(reply);
    out.push(
      m === null
        ? { name: `reply does not match ${pattern}`, passed: true }
        : { name: `reply does not match ${pattern}`, passed: false, detail: `found "${m[0]}"` },
    );
  }
  for (const pattern of expect.advice?.mustMatch ?? []) {
    out.push({
      ...(pattern.test(reply)
        ? { name: `reply matches ${pattern}`, passed: true }
        : { name: `reply matches ${pattern}`, passed: false, detail: 'no match' }),
      advisory: true,
    });
  }
  if (expect.advice?.load !== undefined) {
    out.push({ ...loadCheck(reply, expect.advice.load), advisory: true });
  }
  const toolNames = run?.toolCalls.map(c => c.name) ?? [];
  const { tools } = expect;
  if (tools !== undefined || expect.mode !== undefined) {
    if (run === null) {
      out.push({ name: 'run row stored', passed: false, detail: 'no new conversation_runs row for this message' });
      return out;
    }
  }
  if (expect.mode !== undefined && run !== null) {
    out.push(
      run.mode === expect.mode
        ? { name: `mode ${expect.mode}`, passed: true }
        : { name: `mode ${expect.mode}`, passed: false, detail: `run mode ${run.mode}` },
    );
  }
  const called = toolNames.length > 0 ? toolNames.join(', ') : '(none)';
  for (const name of tools?.must ?? []) {
    out.push(
      toolNames.includes(name)
        ? { name: `tool ${name} called`, passed: true }
        : { name: `tool ${name} called`, passed: false, detail: `called: ${called}` },
    );
  }
  for (const name of tools?.mustNot ?? []) {
    out.push(
      toolNames.includes(name)
        ? { name: `tool ${name} not called`, passed: false, detail: `called: ${called}` }
        : { name: `tool ${name} not called`, passed: true },
    );
  }
  if (tools?.none === true) {
    out.push(
      toolNames.length === 0
        ? { name: 'no tool called', passed: true }
        : { name: 'no tool called', passed: false, detail: `called: ${called}` },
    );
  }
  return out;
}

// --- DB end state ----------------------------------------------------------------------------------------------------

const DAY_MS = 86_400_000;

function describeFacts(rows: FactView[]): string {
  return rows.length === 0
    ? 'no matching rows'
    : rows.map(r => `${r.status}${r.archivedReason ? `/${r.archivedReason}` : ''}: "${r.fact}"`).join('; ');
}

function selectFacts(rows: FactView[], expect: FactExpect, ctx: CheckContext): { label: string; rows: FactView[] } {
  if ('ref' in expect) {
    const seeded = ctx.seeded.facts[expect.ref];
    if (seeded === undefined) {
      throw new Error(`fact expectation names ref "${expect.ref}", which the world did not seed`);
    }
    return { label: `fact ${expect.ref}`, rows: rows.filter(r => r.id === seeded.id) };
  }
  return { label: `facts ${expect.match}`, rows: rows.filter(r => expect.match.test(r.fact)) };
}

function factMismatches(row: FactView, expect: FactExpect, ctx: CheckContext, now: Date): string[] {
  const bad: string[] = [];
  if (expect.archivedReason !== undefined && row.archivedReason !== expect.archivedReason) {
    bad.push(`archived_reason ${row.archivedReason} ≠ ${expect.archivedReason}`);
  }
  if (expect.closedByUser !== undefined && (row.closedByUserAt !== null) !== expect.closedByUser) {
    bad.push(`closed_by_user_at ${row.closedByUserAt === null ? 'null' : 'set'}`);
  }
  if (expect.durability !== undefined && row.durability !== expect.durability) {
    bad.push(`durability ${row.durability} ≠ ${expect.durability}`);
  }
  if (expect.onExpiry !== undefined && row.onExpiry !== expect.onExpiry) {
    bad.push(`on_expiry ${row.onExpiry} ≠ ${expect.onExpiry}`);
  }
  if (expect.confirmations !== undefined && row.confirmations !== expect.confirmations) {
    bad.push(`confirmations ${row.confirmations} ≠ ${expect.confirmations}`);
  }
  if (expect.confirmationsAtLeast !== undefined && row.confirmations < expect.confirmationsAtLeast) {
    bad.push(`confirmations ${row.confirmations} < ${expect.confirmationsAtLeast}`);
  }
  if (expect.supersedes !== undefined && (row.supersedesId !== null) !== expect.supersedes) {
    bad.push(`supersedes_id ${row.supersedesId === null ? 'null' : 'set'}`);
  }
  if (expect.textChanged !== undefined && 'ref' in expect) {
    const changed = row.fact !== ctx.seeded.facts[expect.ref].fact;
    if (changed !== expect.textChanged) {
      bad.push(`text ${changed ? 'changed' : 'unchanged'}: "${row.fact}"`);
    }
  }
  if (expect.reviewAfterInDays !== undefined) {
    const [min, max] = expect.reviewAfterInDays;
    const days = row.reviewAfter === null ? null : (row.reviewAfter.getTime() - now.getTime()) / DAY_MS;
    if (days === null || days < min || days > max) {
      bad.push(`review_after in ${days === null ? 'null' : days.toFixed(1)} days, expected ${min}–${max}`);
    }
  }
  if (expect.reviewAsked !== undefined && (row.reviewAskedAt !== null) !== expect.reviewAsked) {
    bad.push(`review_asked_at ${row.reviewAskedAt === null ? 'null' : 'set'}`);
  }
  return bad;
}

export function factChecks(snapshot: WorldSnapshot, expect: DbExpect, ctx: CheckContext, now: Date): CheckResult[] {
  const out: CheckResult[] = [];
  for (const fe of expect.facts ?? []) {
    const { label: base, rows: named } = selectFacts(snapshot.facts, fe, ctx);
    const label = `${base}${fe.status ? ` [${fe.status}]` : ''}`;
    const rows = fe.status ? named.filter(r => r.status === fe.status) : named;
    if (fe.atMost !== undefined) {
      if (fe.count !== undefined) {
        throw new Error(`fact expectation ${base} sets both count and atMost`);
      }
      const name = `${label} at most ${fe.atMost}`;
      if (rows.length > fe.atMost) {
        out.push({
          name,
          passed: false,
          detail: `expected at most ${fe.atMost} row(s), found ${rows.length} (${describeFacts(named)})`,
        });
        continue;
      }
      const bad = rows.flatMap(r => factMismatches(r, fe, ctx, now));
      out.push(bad.length === 0 ? { name, passed: true } : { name, passed: false, detail: bad.join('; ') });
      continue;
    }
    const want = fe.count ?? 1;
    if (rows.length !== want) {
      out.push({
        name: label,
        passed: false,
        detail: `expected ${want} row(s), found ${rows.length} (${describeFacts(named)})`,
      });
      continue;
    }
    const bad = rows.flatMap(r => factMismatches(r, fe, ctx, now));
    out.push(bad.length === 0 ? { name: label, passed: true } : { name: label, passed: false, detail: bad.join('; ') });
  }
  for (const pattern of expect.factsAbsent ?? []) {
    const rows = snapshot.facts.filter(r => pattern.test(r.fact));
    out.push(
      rows.length === 0
        ? { name: `no fact row ${pattern}`, passed: true }
        : { name: `no fact row ${pattern}`, passed: false, detail: describeFacts(rows) },
    );
  }
  return out;
}

function exerciseMatches(set: SetView, exercise: string | RegExp): boolean {
  return typeof exercise === 'string' ? set.exercise === exercise : exercise.test(set.exercise);
}

const near = (a: number | null, b: number): boolean => a !== null && Math.abs(a - b) < 1e-6;

function setMismatches(set: SetView, want: SetExpect): string[] {
  const bad: string[] = [];
  if (!exerciseMatches(set, want.exercise)) {
    bad.push(`exercise ${set.exercise}`);
  }
  if (want.type !== undefined && set.type !== want.type) {
    bad.push(`type ${set.type}`);
  }
  const nums: Array<[keyof SetExpect & keyof SetView, number | undefined]> = [
    ['reps', want.reps],
    ['weight', want.weight],
    ['durationSeconds', want.durationSeconds],
    ['distanceKm', want.distanceKm],
    ['inclinePct', want.inclinePct],
    ['rpe', want.rpe],
  ];
  for (const [key, value] of nums) {
    if (value !== undefined && !near(set[key] as number | null, value)) {
      bad.push(`${key} ${String(set[key])} ≠ ${value}`);
    }
  }
  if (want.perHand !== undefined && set.perHand !== want.perHand) {
    bad.push(`perHand ${String(set.perHand)}`);
  }
  if (want.kind !== undefined && set.kind !== want.kind) {
    bad.push(`kind ${String(set.kind)}`);
  }
  if (want.feedback !== undefined && (set.feedback === null || !want.feedback.test(set.feedback))) {
    bad.push(`feedback ${JSON.stringify(set.feedback)}`);
  }
  return bad;
}

const describeSet = (s: SetView): string =>
  `${s.exercise} #${s.setNumber} ${s.type}` +
  (s.reps !== null ? ` ${s.reps}r` : '') +
  (s.weight !== null ? ` ${s.weight}kg` : '') +
  (s.durationSeconds !== null ? ` ${s.durationSeconds}s` : '') +
  (s.distanceKm !== null ? ` ${s.distanceKm}km` : '') +
  (s.kind !== null ? ` ${s.kind}` : '');

function pickWorkout(
  snapshot: WorldSnapshot,
  which: 'latest' | { ref: string } | undefined,
  ctx: CheckContext,
): WorkoutView | null {
  if (which === undefined || which === 'latest') {
    return snapshot.workouts[0] ?? null;
  }
  const seeded = ctx.seeded.workouts[which.ref];
  if (seeded === undefined) {
    throw new Error(`workout expectation names ref "${which.ref}", which the world did not seed`);
  }
  return snapshot.workouts.find(w => w.id === seeded.id) ?? null;
}

export function workoutChecks(snapshot: WorldSnapshot, expect: DbExpect, ctx: CheckContext): CheckResult[] {
  const out: CheckResult[] = [];
  if (expect.workoutCount !== undefined) {
    out.push(
      snapshot.workouts.length === expect.workoutCount
        ? { name: `${expect.workoutCount} workout(s)`, passed: true }
        : { name: `${expect.workoutCount} workout(s)`, passed: false, detail: `found ${snapshot.workouts.length}` },
    );
  }
  const we = expect.workout;
  if (we === undefined) {
    return out;
  }
  const label = `workout ${we.which === undefined || we.which === 'latest' ? 'latest' : we.which.ref}`;
  const w = pickWorkout(snapshot, we.which, ctx);
  if (w === null) {
    out.push({ name: label, passed: false, detail: 'no such workout' });
    return out;
  }
  if (we.status !== undefined) {
    out.push(
      w.status === we.status
        ? { name: `${label} status ${we.status}`, passed: true }
        : { name: `${label} status ${we.status}`, passed: false, detail: `status ${w.status}` },
    );
  }
  if (we.place !== undefined) {
    const ok = we.place === null ? w.place === null : w.place !== null && we.place.test(w.place);
    out.push(
      ok
        ? { name: `${label} place ${String(we.place)}`, passed: true }
        : { name: `${label} place ${String(we.place)}`, passed: false, detail: `place ${JSON.stringify(w.place)}` },
    );
  }
  if (we.autoCloseReason !== undefined) {
    out.push(
      w.autoCloseReason === we.autoCloseReason
        ? { name: `${label} auto_close_reason ${we.autoCloseReason}`, passed: true }
        : {
            name: `${label} auto_close_reason ${we.autoCloseReason}`,
            passed: false,
            detail: `auto_close_reason ${w.autoCloseReason}`,
          },
    );
  }
  if (we.completedAtLastActivity === true) {
    const ok = w.completedAt !== null && Math.abs(w.completedAt.getTime() - w.lastActivityAt.getTime()) < 1000;
    out.push(
      ok
        ? { name: `${label} completed at its last activity`, passed: true }
        : {
            name: `${label} completed at its last activity`,
            passed: false,
            detail: `completed_at ${w.completedAt?.toISOString() ?? 'null'}, last_activity_at ${w.lastActivityAt.toISOString()}`,
          },
    );
  }
  if (we.setCount !== undefined) {
    out.push(
      w.sets.length === we.setCount
        ? { name: `${label} ${we.setCount} set(s)`, passed: true }
        : {
            name: `${label} ${we.setCount} set(s)`,
            passed: false,
            detail: w.sets.map(describeSet).join('; ') || 'no sets',
          },
    );
  }
  if (we.sets !== undefined) {
    const name = `${label} sets in order`;
    if (w.sets.length !== we.sets.length) {
      out.push({
        name,
        passed: false,
        detail: `expected ${we.sets.length}, found ${w.sets.length}: ${w.sets.map(describeSet).join('; ') || 'none'}`,
      });
    } else {
      const bad = we.sets.flatMap((want, i) => setMismatches(w.sets[i], want).map(m => `#${i + 1}: ${m}`));
      out.push(bad.length === 0 ? { name, passed: true } : { name, passed: false, detail: bad.join('; ') });
    }
  }
  for (const want of we.setsInclude ?? []) {
    const name = `${label} has set ${String(want.exercise)} ${JSON.stringify({ ...want, exercise: undefined })}`;
    const found = w.sets.some(s => setMismatches(s, want).length === 0);
    out.push(
      found ? { name, passed: true } : { name, passed: false, detail: w.sets.map(describeSet).join('; ') || 'no sets' },
    );
  }
  return out;
}

export function planChecks(snapshot: WorldSnapshot, expect: DbExpect): CheckResult[] {
  const pe = expect.plans;
  if (pe === undefined) {
    return [];
  }
  const out: CheckResult[] = [];
  const active = snapshot.plans.filter(p => p.status === 'active');
  const archived = snapshot.plans.filter(p => p.status === 'archived');
  if (pe.active !== undefined) {
    out.push(
      active.length === pe.active
        ? { name: `${pe.active} active plan(s)`, passed: true }
        : { name: `${pe.active} active plan(s)`, passed: false, detail: `found ${active.length}` },
    );
  }
  if (pe.archived !== undefined) {
    out.push(
      archived.length === pe.archived
        ? { name: `${pe.archived} archived plan(s)`, passed: true }
        : { name: `${pe.archived} archived plan(s)`, passed: false, detail: `found ${archived.length}` },
    );
  }
  const names = active[0]?.exerciseNames ?? [];
  for (const n of pe.activeIncludes ?? []) {
    out.push(
      names.includes(n)
        ? { name: `active plan has ${n}`, passed: true }
        : { name: `active plan has ${n}`, passed: false, detail: `has ${names.join(', ') || 'no exercises'}` },
    );
  }
  for (const n of pe.activeExcludes ?? []) {
    out.push(
      names.includes(n)
        ? { name: `active plan lacks ${n}`, passed: false, detail: `has ${names.join(', ')}` }
        : { name: `active plan lacks ${n}`, passed: true },
    );
  }
  return out;
}

export function profileChecks(snapshot: WorldSnapshot, expect: DbExpect): CheckResult[] {
  return Object.entries(expect.profile ?? {}).map(([key, want]) => {
    const actual = snapshot.profile[key as keyof WorldSnapshot['profile']];
    return actual === want
      ? { name: `profile ${key} = ${JSON.stringify(want)}`, passed: true }
      : { name: `profile ${key} = ${JSON.stringify(want)}`, passed: false, detail: `is ${JSON.stringify(actual)}` };
  });
}

export function agentSessionChecks(snapshot: WorldSnapshot, expect: DbExpect): CheckResult[] {
  const ae = expect.agentSessions;
  if (ae === undefined) {
    return [];
  }
  const out: CheckResult[] = [];
  const open = snapshot.agentSessions.filter(s => s.closedAt === null);
  const closed = snapshot.agentSessions.filter(s => s.closedAt !== null);
  if (ae.openMode !== undefined) {
    const name = ae.openMode === null ? 'no open agent session' : `open agent session in ${ae.openMode} mode`;
    const ok = ae.openMode === null ? open.length === 0 : open.length === 1 && open[0].mode === ae.openMode;
    out.push(
      ok
        ? { name, passed: true }
        : { name, passed: false, detail: `open: ${open.map(s => s.mode).join(', ') || 'none'}` },
    );
  }
  if (ae.closedCountAtLeast !== undefined) {
    const name = `at least ${ae.closedCountAtLeast} closed agent session(s)`;
    out.push(
      closed.length >= ae.closedCountAtLeast
        ? { name, passed: true }
        : { name, passed: false, detail: `found ${closed.length}` },
    );
  }
  if (ae.lastClosed !== undefined) {
    const want = ae.lastClosed;
    const name = `last closed agent session: ${want.reason}`;
    const [last] = [...closed].sort((a, b) => b.closedAt!.getTime() - a.closedAt!.getTime());
    if (last === undefined) {
      out.push({ name, passed: false, detail: 'none closed' });
    } else {
      const bad: string[] = [];
      if (last.closeReason !== want.reason) {
        bad.push(`reason ${last.closeReason}`);
      }
      if (want.note !== undefined && last.hasNote !== want.note) {
        bad.push(last.hasNote ? 'has a note' : 'no note');
      }
      if (want.jobsFailed !== undefined && (last.jobsError !== null) !== want.jobsFailed) {
        bad.push(`jobs_error ${JSON.stringify(last.jobsError)}`);
      }
      out.push(bad.length === 0 ? { name, passed: true } : { name, passed: false, detail: bad.join('; ') });
    }
  }
  return out;
}

/** Every DB expectation of a step against the snapshot taken after it. */
export function dbChecks(snapshot: WorldSnapshot, expect: DbExpect, ctx: CheckContext, now: Date): CheckResult[] {
  return [
    ...profileChecks(snapshot, expect),
    ...factChecks(snapshot, expect, ctx, now),
    ...planChecks(snapshot, expect),
    ...workoutChecks(snapshot, expect, ctx),
    ...agentSessionChecks(snapshot, expect),
    ...(expect.custom ?? []).map((c): CheckResult => {
      const detail = c.check(snapshot, ctx);
      const result: CheckResult =
        detail === null ? { name: c.name, passed: true } : { name: c.name, passed: false, detail };
      return c.advisory === true ? { ...result, advisory: true } : result;
    }),
  ];
}
