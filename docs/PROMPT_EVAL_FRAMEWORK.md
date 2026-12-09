# Prompt Evaluation Framework

**Purpose**: answer "did this prompt, context or tool change make the coach better or worse?" with numbers from real
runs of the real agent runtime. Companion to `docs/superpowers/plans/claude-runtime-r1-workout.md` (T10a/T10b).

Principles: error analysis on real traces; deterministic checks first, model-graded checks second; a pinned rubric;
baseline-versus-candidate runs with guard cases. One run is noise — compare ranges over several runs.

---

## 1. What is measured

The coach is judged on behaviour: it takes the right action (tools, or none), says only what is true (no invented
data, no false confirmations), moves the workout forward, respects format and language, and uses the user's context.
Each scenario step states a database end state, tool-call expectations and reply properties as deterministic checks;
the judge scores reply quality on top.

---

## 2. The live harness (`apps/server/evals/live/`)

The harness starts the real server (`src/index.ts`) as a child process with the real model on the personal
subscription token, a dedicated test database (its name must end in `_test`; it is dropped and re-created each run,
with migrations, the exercise catalog and embeddings), and drives each scenario through the bot API with a fresh
registered user.

```
cd apps/server
npm run evals -- --list                              # scenarios and their inventory rows; no DB, no model
npm run evals -- --report-dir <dir> [--only id,id]   # run the set, or a subset by scenario id
npm run smoke -- --report-dir <dir>                  # only the scenarios marked smoke
```

Other options: `--db <name>_test`, `--token-file <path>`, `--model`, `--effort`, `--max-turns`, `--job-model`
(see the header of `evals/live/run-live.ts`). Exit code 1 when any scenario failed.

Scenarios live in `evals/live/scenarios/`: `t10b-groups.ts` (groups 1-10), `live-cases.ts` (LC-01...15),
`load-cases.ts` (LC-16...22, load questions checked against the weight oracle), shared helpers in `shared.ts`;
`index.ts` assembles the set. Every scenario is a typed `LiveScenario` (`evals/live/types.ts`): seeded world, steps
(`say` turns and others), checks on the stored end state and on the reply.

Report directory contents: `report.json` (machine-readable, the judge's input), `report.md`, `transcripts/`,
`server.log`.

Every model-backed run consumes the subscription quota. State before launch which question it answers, how many
scenarios it runs and why a smaller subset (`--only`, `--smoke`) does not answer it. A full set is the owner's
decision.

---

## 3. Judge

`npm run judge:coach-quality -- --report <dir>` reads `<dir>/report.json` (no database) and scores every coach reply
that was answered, against the fixed rubric `evals/rubrics/coach-quality.md`: friendly, honest (with the offending
span), coaching logic, brevity, plus the weight extraction for load questions, which is compared with the weight
oracle's accepted loads. The judge CLI is `JUDGE_CMD` (default `claude-glm -p --model glm-5.3`); invalid output is
retried once; a failed call is recorded as an unjudged reply and the exit code is 1. `--dry-run` uses canned replies.
Outputs go to `<dir>/judge/` (`.verdicts.jsonl`, `.json`, `.md`).

The judge never judges its own fix: run it separately from the session that changed the prompt.

---

## 4. Reproducing the exact request

The model sees the assembled context, the tool schemas and the tool replies, not only the prompt file. The exact
request of a turn is the agent session file (the transcript, including what each turn carried in `<context>`) plus
the `llm_calls` rows (response, request id, input delta, usage; INV-LLM-008 — the raw HTTP request is not capturable
through the SDK). Helpers: `apps/server/scripts/print-transcript.ts`, `apps/server/scripts/print-agent-context.ts`. A
harness run keeps the same material in `<report-dir>/transcripts/`.

---

## 5. Prompt change protocol

1. State the hypothesis: which fault, which span of the request causes it, and why.
2. Pick or add scenarios that show the fault (they fail on the current version) and at least five guard scenarios
   that go well today.
3. Baseline: run the selected scenarios on the current version, at least three runs each, into separate report
   directories. Record mean, min and max per check.
4. Apply the smallest fix: delete the cause, change the state the model sees, change a tool contract or reply text,
   and only then one sentence of prose.
5. Candidate: the same scenarios, the same number of runs. Run the judge on both sets of reports.
6. Accept only if the target fault drops beyond the baseline's min-max spread, no other check or rubric score
   regresses beyond it, and the judge reports no new behaviour on guard scenarios. Otherwise revert.

Unit tests (`npm run test:unit`, `test:scenarios`, `test:integration`) cover plumbing and run on every change; the
live harness answers only questions they cannot.

---

## 6. Rules

- **BR-EVAL-003**: Eval material contains no real user data. `npm run evals:export` (`apps/server/evals/export.ts`)
  writes expectation-less draft cases in which the run id is dropped, the user id appears only as a stable pseudonym,
  and e-mail addresses, UUIDs, phone numbers and the user's first and last names are redacted from every text
  (`evals/lib/redact.ts`, `evals/lib/draft-case.ts`); live scenarios seed synthetic users only.
- Retired 2026-12-06 and not reused (superseded by the live harness and § 5): BR-EVAL-001 (baselined L1 cases are
  immutable), BR-EVAL-002 (every model-behaviour bug gets a dataset case tagged with its ID before it is marked
  fixed), BR-EVAL-004 (a minimum L1/L3 case count per phase) — the L1/L3 datasets, baselines and phases they governed
  were deleted.
