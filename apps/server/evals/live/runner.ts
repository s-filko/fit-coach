/**
 * The scenario runner of the live harness (claude-runtime-r1 T10a): registers a fresh user through the bot API, seeds
 * the scenario's world, then plays its steps against the running server and checks each step's DB end state and
 * reply. The server and the database come in as ports (`CoachApi`, `LiveDb`, `SessionFiles`), so the runner itself is
 * tested on fakes without a model.
 *
 * Fail loudly: a step whose call throws (connection refused, a seeding error, a check naming an unknown ref) aborts
 * its scenario with the error recorded; the scenario fails and the run goes on with the next one.
 */
import { dbChecks, isFailure, replyChecks, turnChecks } from './checks';
import { durationMs } from './duration';
import type {
  CheckContext,
  CheckResult,
  CoachApi,
  DbExpect,
  LiveDb,
  LiveScenario,
  RunDetail,
  ScenarioResult,
  SeededRefs,
  SessionFiles,
  StepRecord,
  TurnExpect,
} from './types';

export interface RunnerDeps {
  api: CoachApi;
  db: LiveDb;
  sessionFiles: SessionFiles;
  /** The real clock (the world is seeded relative to it). */
  now: () => Date;
  /** A Telegram id no other scenario of this run uses. */
  nextTelegramId: () => number;
  log?: (line: string) => void;
}

interface ScenarioState {
  telegramId: number;
  userId: string;
  seeded: SeededRefs;
  advancedMs: number;
  knownRuns: Set<string>;
  /** Every run of the scenario so far, oldest first. */
  history: RunDetail[];
  /** The last chat reply (for a step condition). */
  lastReply: string | null;
}

const status = (want: number, got: number, label: string): CheckResult =>
  got === want
    ? { name: `${label}: HTTP ${want}`, passed: true }
    : { name: `${label}: HTTP ${want}`, passed: false, detail: `HTTP ${got}` };

async function newRuns(deps: RunnerDeps, state: ScenarioState): Promise<RunDetail[]> {
  const ids = (await deps.db.runIds(state.userId)).filter(id => !state.knownRuns.has(id));
  ids.forEach(id => state.knownRuns.add(id));
  const runs = await Promise.all(ids.map(id => deps.db.runDetail(id)));
  state.history.push(...runs);
  return runs;
}

async function checkDb(
  deps: RunnerDeps,
  state: ScenarioState,
  expect: DbExpect | undefined,
  run: RunDetail | null,
  reply: string | null,
): Promise<CheckResult[]> {
  if (expect === undefined) {
    return [];
  }
  const snapshot = await deps.db.snapshot(state.userId);
  return dbChecks(snapshot, expect, contextOf(deps, state, run, reply), deps.now());
}

function contextOf(deps: RunnerDeps, state: ScenarioState, run: RunDetail | null, reply: string | null): CheckContext {
  return {
    seeded: state.seeded,
    advancedMs: state.advancedMs,
    run,
    history: [...state.history],
    reply,
    now: deps.now(),
  };
}

async function sayStep(
  deps: RunnerDeps,
  state: ScenarioState,
  record: StepRecord,
  text: string,
  expect: TurnExpect,
): Promise<void> {
  const res = await deps.api.chat(state.telegramId, text);
  record.status = res.status;
  record.httpLatencyMs = res.latencyMs;
  const runs = await newRuns(deps, state);
  record.runs = runs;
  const wantStatus = expect.status ?? 200;
  record.checks.push(status(wantStatus, res.status, 'chat'));
  if (runs.length > 1) {
    record.checks.push({ name: 'one run row per message', passed: false, detail: `${runs.length} new run rows` });
  }
  const run = runs[0] ?? null;
  if (res.status === 200) {
    const reply = res.content ?? '';
    record.reply = reply;
    state.lastReply = reply;
    const language = (await deps.db.snapshot(state.userId)).profile.languageCode;
    record.language = language;
    record.checks.push(...replyChecks(reply, language, expect.reply?.jargonAllowed), ...turnChecks(expect, reply, run));
  } else if (res.errorCode !== undefined) {
    record.reply = `(error ${res.errorCode})`;
  }
  if (expect.advice?.load !== undefined) {
    record.loadExpectation = expect.advice.load;
  }
  record.checks.push(...(await checkDb(deps, state, expect.db, run, record.reply ?? null)));
}

async function playStep(
  deps: RunnerDeps,
  state: ScenarioState,
  step: LiveScenario['steps'][number],
  record: StepRecord,
): Promise<void> {
  switch (step.kind) {
    case 'say':
      record.text = step.text;
      if (step.onlyIf !== undefined) {
        const snapshot = await deps.db.snapshot(state.userId);
        if (!step.onlyIf.when(snapshot, contextOf(deps, state, null, state.lastReply))) {
          record.skipped = `not needed: ${step.onlyIf.label} is false`;
          return;
        }
      }
      await sayStep(deps, state, record, step.text, step.expect ?? {});
      return;
    case 'advance': {
      const amount = durationMs(step.by);
      record.text = step.by;
      await deps.db.advance(state.userId, amount);
      state.advancedMs += amount;
      return;
    }
    case 'compact': {
      const res = await deps.api.compact(state.telegramId);
      record.status = res.status;
      record.httpLatencyMs = res.latencyMs;
      record.checks.push(status(200, res.status, 'compact'));
      record.checks.push(
        res.outcome === step.outcome
          ? { name: `compact outcome ${step.outcome}`, passed: true }
          : { name: `compact outcome ${step.outcome}`, passed: false, detail: `outcome ${String(res.outcome)}` },
      );
      record.checks.push(...(await checkDb(deps, state, step.db, null, null)));
      return;
    }
    case 'clearContext': {
      const res = await deps.api.clearContext(state.telegramId);
      record.status = res.status;
      record.httpLatencyMs = res.latencyMs;
      record.checks.push(status(200, res.status, 'clear-context'));
      record.checks.push(...(await checkDb(deps, state, step.db, null, null)));
      return;
    }
    case 'parallel': {
      record.text = step.texts.join(' || ');
      const results = await Promise.all(step.texts.map(t => deps.api.chat(state.telegramId, t)));
      record.runs = await newRuns(deps, state);
      const got = results.map(r => r.status).sort((a, b) => a - b);
      const want = [...step.statuses].sort((a, b) => a - b);
      record.reply = results
        .map(r => (r.status === 200 ? (r.content ?? '') : `(error ${r.errorCode ?? r.status})`))
        .join('\n---\n');
      record.checks.push(
        JSON.stringify(got) === JSON.stringify(want)
          ? { name: `parallel statuses ${want.join('+')}`, passed: true }
          : { name: `parallel statuses ${want.join('+')}`, passed: false, detail: `got ${got.join('+')}` },
      );
      const busy = results.find(r => r.status === 409);
      if (want.includes(409)) {
        record.checks.push(
          busy?.errorCode === 'THREAD_BUSY'
            ? { name: '409 carries THREAD_BUSY', passed: true }
            : { name: '409 carries THREAD_BUSY', passed: false, detail: `code ${String(busy?.errorCode)}` },
        );
      }
      return;
    }
    case 'loseSessionFile': {
      const id = await deps.db.openAgentSessionId(state.userId);
      if (id === null) {
        throw new Error('loseSessionFile: the user has no open agent session');
      }
      await deps.sessionFiles.delete(id);
      record.text = id;
      return;
    }
    case 'check':
      record.text = step.label;
      record.checks.push(...(await checkDb(deps, state, step.db, null, null)));
      return;
  }
}

export async function runScenario(scenario: LiveScenario, deps: RunnerDeps): Promise<ScenarioResult> {
  const log = deps.log ?? (() => undefined);
  const result: ScenarioResult = {
    id: scenario.id,
    title: scenario.title,
    source: scenario.source,
    inventory: scenario.inventory,
    steps: [],
    jobCalls: [],
    passed: false,
  };
  let userId: string | null = null;
  try {
    const telegramId = deps.nextTelegramId();
    const registered = await deps.api.registerUser({
      telegramId,
      firstName: scenario.world.telegram.firstName,
      languageCode: scenario.world.telegram.languageCode,
      ...(scenario.world.telegram.username !== undefined ? { username: scenario.world.telegram.username } : {}),
    });
    if (registered.status !== 200) {
      throw new Error(`registering the user answered HTTP ${registered.status}`);
    }
    userId = await deps.db.userIdByTelegram(telegramId);
    const seeded = await deps.db.seedWorld(userId, scenario.world, deps.now());
    const state: ScenarioState = {
      telegramId,
      userId,
      seeded,
      advancedMs: 0,
      knownRuns: new Set(await deps.db.runIds(userId)),
      history: [],
      lastReply: null,
    };
    log(`[${scenario.id}] user ${userId} (telegram ${telegramId})`);

    for (const [index, step] of scenario.steps.entries()) {
      const record: StepRecord = { index, kind: step.kind, runs: [], checks: [] };
      result.steps.push(record);
      await playStep(deps, state, step, record);
      const failed = record.checks.filter(isFailure).length;
      log(
        record.skipped !== undefined
          ? `[${scenario.id}] #${index} ${step.kind}: skipped (${record.skipped})`
          : `[${scenario.id}] #${index} ${step.kind}: ${record.checks.length - failed}/${record.checks.length} checks passed`,
      );
    }
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
    log(`[${scenario.id}] ABORTED: ${result.error}`);
  }
  if (userId !== null) {
    try {
      result.jobCalls = await deps.db.jobCalls(userId);
    } catch (err) {
      result.error = [result.error, `reading job calls failed: ${err instanceof Error ? err.message : String(err)}`]
        .filter(Boolean)
        .join('; ');
    }
  }
  result.passed = result.error === undefined && result.steps.every(s => !s.checks.some(isFailure));
  return result;
}
