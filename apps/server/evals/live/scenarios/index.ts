/** The live scenario set: the T10b groups 1–10 and the live cases LC-01…22. */
import type { LiveScenario } from '@evals/live/types';

import { LIVE_CASES } from './live-cases';
import { LOAD_CASES, loadScenario } from './load-cases';
import { T10B_GROUPS } from './t10b-groups';

export const LIVE_SCENARIOS: LiveScenario[] = [...T10B_GROUPS, ...LIVE_CASES, ...LOAD_CASES.map(loadScenario)];

/** `--smoke` keeps the smoke scenarios; `--only` names scenarios by id (an unknown id throws). */
export function selectScenarios(all: LiveScenario[], opts: { smoke?: boolean; only?: string[] }): LiveScenario[] {
  const ids = new Set(all.map(s => s.id));
  if (ids.size !== all.length) {
    throw new Error('Two live scenarios share an id');
  }
  const unknown = (opts.only ?? []).filter(id => !ids.has(id));
  if (unknown.length > 0) {
    throw new Error(`Unknown scenario id(s): ${unknown.join(', ')}`);
  }
  return all.filter(
    s => (opts.smoke !== true || s.smoke === true) && (opts.only === undefined || opts.only.includes(s.id)),
  );
}
