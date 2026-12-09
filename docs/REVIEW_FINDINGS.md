# Review Phase — Self-Observation Log

What the `close-out-review` phase notices about **itself**: prompts that mislead, gaps between
zones, rules it wanted to cite but could not. Not about any branch under review — findings
about the reviewed code go to the plan's `## Review` section, and owner-raised ideas go to
`docs/BACKLOG.md`.

Written by the orchestrator after a run, in one block. Zones only report; they never write
here. A `meta` finding never affects a verdict and never blocks a merge.

Rules: intake discipline follows `docs/BACKLOG.md` — cheap intake, no sediment, entries leave
only by being acted on or dropped, and the agent removes nothing without owner approval. Two
rules differ here, and they are the reason this is a separate file:

- **Repeats are the signal.** Before adding, read the section and decide whether an existing
  entry describes the same thing in different words. If it does, raise its count and append
  the run — do not open a second line. When unsure, treat them as separate: a false merge
  hides a finding, a false split only adds noise. In the backlog a repeat means the owner
  forgot they had already filed it, so there it is deduplicated rather than counted; here a
  repeat is evidence that the blindness is systemic.
- **Order = count**, highest first — not priority. What keeps recurring rises to the top on
  its own; a finding seen three times across unrelated branches is not incidental.

Entry format:

```
- [×N] what was noticed, in the zone's own words.
  Runs: <plan-slug> (YYYY-MM-DD), <plan-slug> (YYYY-MM-DD).
```

## Prompt defects

Wording in a zone prompt or in `SKILL.md` that misleads, contradicts the severity contract,
or is inert for the kind of diff under review.

- [×1] A re-review brief listed run 1's closure claims; a reviewer trusting it would have skipped the test helpers (only a fresh search found `wireText`). Briefs should say closure claims are re-verified by search, not taken from the plan.
  Runs: prompt-caching run 2 (2026-09-30) (R2).
- [×1] R3's zone asks for "the verification command per task", but a plan may name one only for some tasks (here only T3; T4/T5/T5b say "AC-PC-x green"); the zone does not say what to check then. R3 checked recorded evidence instead.
  Runs: prompt-caching (2026-09-30) (R3).
- [×3] R4's brief says "If the diff edits a durable spec, that is R1's finding, not yours" —
  but ARCHITECTURE.md is itself listed in DOCUMENTATION_GUIDE § AI Execution Order step 4 as
  architectural truth, and the fix diff edits it. R4 judged the edit to be living-layout
  maintenance (the fix R4 itself demanded) rather than a silent law change, so it kept the
  finding. The R1/R4 boundary as written does not distinguish "durable spec's generated/living
  layout block" from "durable spec's normative rules", and on this branch the fix commit
  touched both kinds of block in one file. Third run, independently: R4 could not tell whether
  *incompleteness* of that ARCHITECTURE.md edit (a sibling doc left contradicting the corrected
  tree) was its finding or R1's, and kept it on the grounds that it is staleness left behind
  rather than law silently changed. Third occurrence, same seam from a new angle: this diff
  *edited* ARCHITECTURE.md's rule section (R1's territory) while leaving other parts of the
  same file — the module tree and the DI "Import Strategy" line — contradicting the new rules.
  R4 read those unedited parts as in-zone staleness; the boundary as written does not assign a
  file that is partly edited and partly left behind. Fourth occurrence, inverted: the plan
  assigned `docs/LOGGING_GUIDE.md` to two worker tasks, so a worker wrote 173 lines into a
  durable doc. R4 reviewed that content anyway and noted that if R1 read the edit as its own
  the findings duplicate, and if R1 read the plan's reserved list literally they are covered by
  nobody.
  Runs: refactor-p0-dead-code (2026-09-12, re-run), refactor-p0-dead-code (2026-09-12, third run), ports-layout-consistency (2026-09-14), llm-io-audit-trail (2026-09-22).
- [×2] R3's "describe/it names carry BR/AC references" bullet — and its thin-test-zone list
  (`drizzle/`, `deploy.sh`, `docker-compose.yml`) — are inert on markdown-only diffs yet read
  as checklist items to satisfy on every run. Scope both to code-bearing diffs.
  Runs: mandatory-plan-review (2026-09-12), review-self-improvement (2026-09-12).
- [×2] R2's mandate is "does the new code duplicate something already in the repo", but a
  pure-deletion branch has almost no new code — its R2-relevant risk is the inverse: whether
  deleting one of two duplicate definitions left the surviving copy the wrong one (here, the
  dead training-intent.types.ts had drifted from the live set-data.types.ts, and the branch
  happened to keep the richer copy). Nothing in the prompt directs the reviewer to diff the
  deleted copy against its surviving twin. Suggested addition to the R2 brief: "On a deletion
  branch, when the removed code duplicated something that survives, diff the two copies and
  confirm the survivor is not the poorer one." The third run adds the half that fix does not
  cover: the deletion also *orphaned* exports in the adjacent surviving file
  (`set-data.types.ts`'s `setDataTypeValues`/`SetDataType` lost their last consumer with the
  deleted prompt builder), and nothing directs the reviewer to check the survivor for exports
  the deletion just killed.
  Runs: refactor-p0-dead-code (2026-09-12), refactor-p0-dead-code (2026-09-12, third run).
- [×2] The zones do not say whether a missing AC id in a test name (SUPERPOWERS_INTEGRATION rule 4) is blocking or advisory; it meets the formal bar (file:line + named rule) yet costs two renames. A severity note in `r3-correctness.md` would make verdicts consistent. Also unstated: whether an id in the file header comment satisfies the convention (R3 graded header-only advisory, fully absent blocking). Runs: smoke-test 2026-09-25 (R3), voice-transcription 2026-09-27 (R3).
- [×1] R1's "always blocking" clause — any durable spec under `docs/` outside `docs/superpowers/`
  edited in this diff — collides with the plan, which explicitly assigned `docs/LOGGING_GUIDE.md`
  to Tasks 5 and 6, and with the plan's own Global Constraints, which reserve a narrower list
  (`docs/adr/**`, `docs/domain/**`, `ARCHITECTURE.md`, `API_SPEC.md`, `LLM_CORE_REFACTOR_PLAN.md`,
  `STATE.md`, `BUGS.md`). R1 ruled the 173-line addition authorized and did not block. The clause
  should say "a durable spec the plan reserves to the orchestrator", or name the list, so the
  reviewer is not choosing between its mandate and the plan.
  Runs: llm-io-audit-trail (2026-09-22).
- [×2] R3's mandate says "verification commands were run ... if the evidence is absent, that is
  blocking", but two tasks here state verifications only the orchestrator can perform (a dev
  deploy, a manual dev run), and `SUPERPOWERS_INTEGRATION.md:176` itself sequences AC verification
  after merge and deploy. A pre-merge reviewer cannot satisfy the rule by any available means, so
  those findings are structural rather than closable on the branch. The skill should say what
  evidence a deploy-gated verification needs — a recorded dry run, an explicit deferral line in
  the plan, or a scheduled post-deploy re-review.
  Runs: llm-io-audit-trail (2026-09-22), load-plan-fixes (2026-10-01, R3: a post-deploy replay AC; proposed "an AC verified only after deploy is marked `post-deploy` in the AC table; close-out needs its pre-deploy proxies evidenced").
- [×1] R1's "Declared boundaries" check (ADR-0013: domain must not import `@langchain/*`,
  INV-CONV-004) had zero instances to bind to on a test-only diff — every new file sat in infra
  `__tests__` or `tests/integration`. The zone does not say whether a boundary check with no
  matching file should be reported as "verified clean" or omitted silently, so the reviewer had to
  invent a convention.
  Runs: session-2026-09-21-repro (2026-09-22).
- [×1] R2's search recipe (`grep -rn "<name>" apps/ scripts/`) finds name-level duplication, but the
  most consequential duplication on this diff was assertion-level: two tests independently proving
  the same domain fact through different mock harnesses. `git grep "status.*skipped"` surfaced it,
  a name search did not. Worth adding "grep the assertion, not just the helper name".
  Runs: session-2026-09-21-repro (2026-09-22).
- [×1] A plan's predicted evidence counts were wrong where the close-out asks the executor to
  record actuals: Task 1 Step 4 predicted "24 snapshots … 6 blocks" but the suite has 23
  (five block `it`s, not six), and the close-out instruction says to record the snapshot
  count — so the recorded number must be re-derived, not copied from the plan's prose.
  Runs: refactor-p2-prompt-modules (2026-09-16).
- [×1] Zone briefs named the plan file on `dev` but not the prepared branch worktree, so
  per-file tooling silently failed against the working tree ("No files matching the pattern")
  until the reviewer discovered `../fit_coach-<slug>/` on its own. R3 independently noted the
  inverse half: the brief directs reading the plan's *claimed* verification output, which on
  this run was materially wrong in the executor's favour (it called a branch-introduced lint
  error "pre-existing" and framed the glob defect as cosmetic rather than as the invalidation
  of its own evidence). A reviewer who honoured "verification was run, output pasted" by
  reading would have passed three blocking findings. Briefs should name the worktree path and
  say that claimed output is a claim, not evidence.
  Runs: ports-layout-consistency (2026-09-14).
- [×1] R3's brief asserted that "the current checkout is dev with the branch already merged, so
  HEAD reflects the post-change state", and R3 ran all verification against HEAD rather than the
  branch tip under review. Here the two differ by one merge commit that touches nothing R3 reads,
  so the results transfer — but the brief *asserts* the equivalence instead of asking the reviewer
  to establish it, and on a branch merged after divergent commits on dev the same instruction
  would silently produce verification output that is not evidence about the reviewed diff at all.
  The brief should say: confirm `git diff <branch-tip> HEAD` is empty for the paths you verify, or
  check out the branch tip.
  Runs: refactor-p0-dead-code (2026-09-12, third run).
- [×1] R4's brief lists "IDs are not reused — check any new AC-####/BR-*/INV-* against the repo"
  as an R4 duty, but a pure-deletion branch mints no IDs and the inverse risk is the live one:
  whether deleting code orphaned an existing ID whose only implementation lived in the deleted
  files. Suggested addition to the R4 brief: "On a deletion branch, check whether any BR-*/INV-*
  in docs/domain/ lost its only implementation."
  Runs: refactor-p0-dead-code (2026-09-12, third run).
- [×1] R2's brief makes any YAGNI/DRY hit blocking-eligible purely by naming the rule, with no
  severity gradient — a one-key dead object literal and a real architectural flaw land in the
  same blocking bucket, so the severity call is unanchored judgment. Second occurrence, the
  scope-deadlock variant: R2's zone prompt states DRY "satisfies the blocking test", but a
  duplication whose only clean fix touches files the plan explicitly freezes would deadlock
  the close-out against the plan's own constraints — blocking-eligibility needs an escape
  hatch ("duplication is blocking only when an in-branch fix exists that does not violate
  the plan's scope constraints").
  Runs: refactor-p0-run-log (2026-09-12), refactor-p1-legacy-llm-retirement (2026-09-16).
- [×1] A plan's Files list named `domain/training/ports/service.ports.ts` where the tree has
  `training-service.ports.ts` — the executor coped, but a plan-writing phase that does not
  verify cited paths against the tree turns every such reference into executor guesswork that
  review must then re-verify.
  Runs: refactor-p1-legacy-llm-retirement (2026-09-16).
- [×1] The orchestrator's re-review brief asserted the diff touches no env handling, while
  Task 2 is env parsing by design — zone briefs written from memory of the plan rather than
  from its file list inject errors the zone must notice and route to meta on its own.
  Runs: refactor-p1-legacy-llm-retirement (2026-09-16).
- [×1] R2's brief scopes its symbol search to `apps/` and `scripts/`; doc-content
  duplication (here: near-parallel "user facts" sections in `ARCHITECTURE.md` and
  `CONTRIBUTING_AI.md`) is outside its grep and presumably R4's — a one-line note in the R2
  zone file saying so would stop a future R2 reviewer spending time deciding whether to flag it.
  Runs: refactor-p6-facts-and-progress-blocks (2026-09-19).
- [×1] R2's "search before judging" has no stopping rule, and on a 69-file branch the search
  space is large enough that where the reviewer stops decides what the zone finds. This run's
  R2 prioritised by itself — verify each prior round's fix landed, count call sites for every
  new exported symbol, then hunt the specific shapes earlier rounds had already caught — and
  says so explicitly: the brief does not distinguish "thorough" from "exhaustive", so a
  stricter pass (every inline object literal in every changed test checked against every
  existing fixture) would have to be scoped by the orchestrator. Worth either a stated
  prioritisation in the brief or an explicit budget.
  Runs: llm-io-audit-trail (2026-09-22).
- [×1] A plan stated "exactly N failing" for the repro glob from memory rather than from a command it had run; the baseline (2) and the close-out expectation (4) both missed the unit repro probes for BUG-023/BUG-025 (real: 4 before, 6 after). Proposed: a plan quoting a count of failing suites gets it from a run and names the command. Runs: coach-baseline 2026-09-25 (R3).

- [×1] A re-review prompt listed as "claimed" a fix that neither the plan nor the commits claimed
  (only the worker's worker_done prose did) — the reviewer had to check an assumed claim. A re-run
  prompt should quote the fix commits' exact claims; worker reports are not evidence.
  Runs: cache-accounting R3 re-run (2026-09-26).
- [×1] R2's brief tells it to cite `docs/CONTRIBUTING_AI.md` "Principles & Boundaries" for DRY
  and YAGNI without saying the section was checked to contain both; the zone cited it unopened.
  Runs: load-facts (2026-09-29, R2).
- [×1] R2's brief cites master-plan sections and decisions (§ 2, § 3, D5–D13) that are absent from the worktree copy of
  the plan — they exist only on `dev`, so a zone working in the worktree cannot open what the brief tells it to
  apply and either reads the main checkout or skips the citation. Briefs should name the file that holds each cited
  section, or the orchestrator should paste it. (R2)
  Runs: coach-simplification-i1 2026-10-04.
- [×1] R2's zone does not say how to grade duplication the plan itself prescribed (T1 "add a repository method … the tool calls it instead of `create`" produced a near-copy). Proposed principle for CONTRIBUTING_AI "Principles & Boundaries": "A plan-prescribed new method that replaces an existing one must reuse or retire it; prescribing it does not exempt it from DRY."
  Runs: plan-and-tool-fixes (2026-10-04) (R2).
- [×1] The orchestrator's R3 brief named "the unit config as package.json defines" — there is none; `test:unit` uses inline `--testMatch` with `NODE_ENV=test` (working form: `NODE_ENV=test npx jest <paths>`).
  Runs: plan-and-tool-fixes (2026-10-04) (R3).
- [×1] A plan's `## Review` section that marks first-pass advisories "*Closed by …*" inline makes a second-pass reviewer sort open from closed by hand; list closed and still-open advisories separately.
  Runs: plan-and-tool-fixes run 2 (2026-10-04) (R2).
- [×1] On pass ≥ 2 the zones do not say whether an advisory already filed in BACKLOG and still true at the new head is re-reported; R1 and R2 each chose to re-verify and not re-report. Proposed for the close-out-review skill: "On pass ≥ 2, an advisory already filed in BACKLOG with an unchanged location is re-verified, not re-reported." A worker's line-number pointer into BACKLOG (`BACKLOG.md:971`) went stale after the orchestrator's own edit — point at entry text, not line numbers.
  Runs: plan-and-tool-fixes run 3 (2026-10-05) (R1, R2).
- [×1] R1's zone file points reviewers at ADR-0013 as the boundary source, which ADR-0014 superseded on this branch. (claude-runtime-r1-workout round 6, 2026-12-06)

## Blind spots

What fell between the zones — a real problem no zone's mandate covered, usually surfaced by
a wider reader (the final whole-branch review) or noticed after the fact.

- [×3] R2: the zone does not say whether test-only builders (fixtures, generators, harnesses) are in DRY scope. (load-plan-fixes run 4) Second run: the SDK stream-frame builder triplicated across a test helper and two runtime unit tests since T12a was missed in rounds 1–6; candidate for r2-duplication.md: "Test helpers, fakes and fixture builders are in scope: the same wire/fixture builder in two test files is duplication." (claude-runtime-r1-workout round 7, 2026-12-09) Third run: round 8 graded a copied migration-test harness blocking under DRY with no written rule for test code; proposed for CONTRIBUTING_AI "Principles & Boundaries": "DRY applies to test and eval code: a helper copied into a second test file is extracted into `tests/helpers/` (or shared eval code) in the same change." (claude-runtime-r1-workout round 8, 2026-12-09)
- [×4] R1: the durable-spec rule does not say how to treat an edit that goes beyond the owner-approved text (extra paragraphs next to approved wording); treated as rule 3. Candidate for SUPERPOWERS_INTEGRATION rule 3: "An owner-approved durable-spec amendment is applied verbatim; any added sentence that changes or qualifies its meaning is a new escalation." (load-plan 2026-10-01) Second run: the "always blocking" check gives no test for when owner approval written into the plan counts as escalation (BR-TRAINING-046 edited under a dated owner decision with exact wording; R1 treated it as pre-approved). Proposed: "a durable-spec edit is escalated when the plan quotes the exact text and cites a dated owner decision". (plan-and-tool-fixes 2026-10-04; run 2: the decision appears only as plan text, with no link to an owner message, so the zone can only trust the plan) Fourth run: a concrete formula and an extra trigger path were written into BR-CONV-026 under an owner direction (D39) with no D entry for them; proposed for SUPERPOWERS_INTEGRATION rule 3: "Any concrete value or extra case added to a durable rule under an owner direction is recorded in the plan's decisions with its author and date before the spec edit; the spec line's date is the date of that record." Round 6 raised the same scope question for a spec-alignment approval. (claude-runtime-r1-workout rounds 6–7, 2026-12-06/09, R1)
- [×3] A type-only refactor plan with no `AC-####` ids slips through R3's "every AC has a test"
  check by having no ACs to check — this plan states four prose clauses instead, and defines no
  tests. `SUPERPOWERS_INTEGRATION.md` rule 2 requires plan tasks to cite the AC they implement;
  nothing catches a plan that cites none. R1 noticed the same absence and flagged it as outside
  its zone, so the gap is visible to reviewers but owned by none. Second occurrence: a promoted
  backlog-finding plan (not a phase-spec task) also carries no ACs by design — R3 correctly
  treated the absence as inapplicable rather than a gap, but the zone brief still gives no
  explicit instruction for this plan shape, so the correct call was judgment, not guidance.
  Runs: ports-layout-consistency (2026-09-14), lint-glob-fix (2026-09-14), structured-output-json-object-mode (2026-09-19).
- [×5] Code that stops matching the *mechanism* a durable spec names (ADR-0013 §7:
  "`structured` uses `withStructuredOutput`") is claimed by both R1 ("declared boundaries") and
  R4 (doc currency) — both raised it as blocking this run. Neither zone file says which owns a
  mechanism drift that crosses no layer, nor who escalates a blocking finding on a document the
  zones may not edit (R4: "who actually escalates it, and where is that recorded?"). One line in
  the skill — mechanism drift is R4's; the orchestrator escalates read-only-spec findings to the
  owner at close-out — would settle both.
  Third run: R1 graded code that contradicts BR-LLM-006 / ADR-0013 §4.1 blocking *pending* the owner-approved amendment the plan schedules as a later orchestrator task, and R4 raised the same ADR lines blocking from the doc side; R1 proposed: "Code that departs from a durable rule is blocking at review unless the owner-approved spec amendment is in the same diff; a scheduled-but-undone amendment task does not discharge it."
  Fourth run: R1 had to restate as blocking two ADR-0013 deviations the plan already lists under "Durable spec impact — escalate before merge"; proposed: "a deviation the plan lists under Durable spec impact is reported blocking with the note 'escalated in plan', released only by the owner-approved amendment recorded at close-out".
  Fifth run (R4): the integration contract has no deferral clause for durable-doc amendments — R4 had to rely on the caller's framing ("the owner approves amendments") to treat ADR-0013 § 3.4 / ADR-0009 as listed-not-edited instead of blocking, and nothing in the skill says that a deviation with an owner-pending amendment is reported as blocking-until-approved rather than dropped.
  Runs: structured-output-fenced-json (2026-09-19), structured-output-json-object-mode (2026-09-19), transition-handoff (2026-09-25), prompt-caching (2026-09-30), coach-simplification-i1 2026-10-04 (R4).
- [×2] A known-and-accepted carve-out (FEAT-0003's stale LLMService diagram is P7-owned)
  lives only in the master plan's phase map; the review brief's known-and-accepted list is
  assembled ad hoc each round, so the same carve-out must be re-derived or gets re-flagged.
  Second instance (R4): `LLM_CORE_REFACTOR_PLAN.md` § P6 still describes the dropped
  `remember_fact` tool and pre-design-doc repository names; the plan's Discrepancies table
  records it and P7 owns the doc cleanup, but a reviewer with a narrower diff window could
  misclassify it as new rot.
  Runs: refactor-p1-legacy-llm-retirement (2026-09-16), refactor-p6-facts-and-progress-blocks (2026-09-19).
- [×2] A zone prompt contradicting the shared severity contract falls between all four zones:
  it is not architecture, duplication, correctness, or docs. The wider final review caught it
  twice in one run (R2's YAGNI citation, R3's verification-evidence citation). Nothing in the
  phase looks at the phase's own consistency. Runs: mandatory-plan-review (2026-09-12, ×2).
- [×2] R3's zone asks it to confirm each AC has a test, but AC-1302 is a grep-and-green-checks
  criterion with no test of its own by design — it asserts an absence. There is no written
  guidance on how a reviewer discharges "every AC has a test" for absence-shaped ACs. R3
  treated re-running the grep and the three checks as the equivalent evidence; a line in
  SUPERPOWERS_INTEGRATION.md § Rules of engagement saying that absence-shaped ACs are verified
  by re-execution of their stated command rather than by a test would remove the ambiguity.
  Runs: refactor-p0-dead-code (2026-09-12), refactor-p0-dead-code (2026-09-12, third run).
- [×2] The plan's normative step code and Architecture prose are not reconciled against the
  shipped implementation by any zone: refactor-p0-run-log's plan still showed the
  `configurable`-channel handler that live verification had proved dead (fixed only in the
  Task 6 deviation prose), so a future agent re-executing the plan text verbatim would
  reintroduce the zero-token bug. No zone's mandate covers "plan step-code vs shipped code"
  consistency.
  Runs: refactor-p0-run-log (2026-09-12, R1+R2).
- [×3] Where a worker's verification output must live is unstated: the plan says "task report",
  Orca `worker_done` messages are invisible from the worktree. Proposed for ORCHESTRATION.md:
  "each task's verification output (command + summary line) is appended to the plan under the task
  before review; a reviewer treats absence there as absence". Runs: set-kind (2026-09-29, R3), load-facts (2026-09-29, R3 — two task commits with empty bodies read as "no evidence"; proposed "a worker report alone is not evidence"), load-plan-fixes (2026-10-01, R3 — proposed a `## Verification evidence` section in every plan, filled by the orchestrator before Status: done).
- [×4] Zone R3 says test names carry BR/AC refs "per `docs/CONTRIBUTING_AI.md`", but that file has no such rule, so missing AC refs (`planning-set-logging`, `recent-history-status`) cannot be graded. Proposed wording for CONTRIBUTING_AI Principles: "Every `describe` of a test that proves an AC names that AC id." Runs: coach-baseline 2026-09-25 (R3), retro-timestamps 2026-09-30 (R3: `describe('STALE SESSION gate follows isRetroLog (BUG-043)')` cites neither BR-TRAINING-030 nor AC-RT-4). (+ load-plan 2026-10-01) (+ coach-simplification-i1 2026-10-04, R3: the zone and its rules cite a CONTRIBUTING_AI test-naming rule that does not exist, so the missing AC ids in the new training tests were again gradable only as advisory)
- [×2] Closing an evidence finding has no rule that the evidence ran on the head being merged: run 1's closure recorded runs on `d7888c80`, then a review-fix commit landed. Candidate for ORCHESTRATION acceptance: "Verification evidence in a plan names the commit it ran on; any code commit after it needs a re-run recorded against the new head before Status: done." (load-plan-fixes 2026-10-01, R3 run 2) Second run (R3): the plan's round-12 counts were written one commit before the code they cover (`af60c043` before `4441558c`); proposed for SUPERPOWERS_INTEGRATION: "a § 3 evidence entry names the commit hash it was run on." (claude-runtime-r1-workout round 7, 2026-12-09)
- [×1] R1 + R4: a rule stated only in a superpowers design doc (load-plan metric 4, the Stage A rows, the step-down floor) has no durable home, so R1 can only grade a departure from it as advisory and R4 cannot check a refinement against any durable rule. R4 proposed BR-TRAINING ids for working weight and the step-down floor. (load-plan-fixes 2026-10-01)
- [×1] R3: the zone has no instruction to probe behaviour outside the fixtures; every blocking finding of load-plan-fixes runs 3–6 came from hand-built histories adjacent to tested cases. Proposed for r3-correctness.md: "for each new rule, construct at least one adjacent history and run it." (load-plan-fixes 2026-10-01)
- [×1] R4: a scope extension after a merge reopens Status and deletes the `- Review:` line; proposed: keep the previous line and add one for the extension range. (load-plan-fixes run 3)
- [×1] Schema, indexing and unbounded-growth concerns have no owning zone: R1 reads for shape,
  R2 for duplication, R3 for logic, R4 for doc currency. The missing `run_id` index on
  `llm_calls` — queried on every model call, now synchronously — was the most operationally
  consequential finding of this run after the ADR boundary, and could only be filed advisory.
  The same gap covers the deploy-time log capture writing unbounded files under an AC whose own
  title is "retention is configured, not accidental".
  Runs: llm-io-audit-trail (2026-09-22).
- [×1] Nothing in the repo states that a helper extracted during a task must be applied at every
  pre-existing site of the same code in the same file. DRY as written ("Search for an existing
  helper before adding one") addresses whoever adds the second copy, not whoever extracts a
  helper and leaves the older copy standing — the more common shape in a refactor-heavy plan.
  Runs: llm-io-audit-trail (2026-09-22).
- [×1] An AC's wording can be the only thing making a defect citable, and it dies at close-out.
  Here AC-AT-3's "the request payload actually sent" was the sole basis for blocking on a stored
  request that silently drops `max_tokens`; once the plan closes, the next change to
  `buildReplayPayload` has nothing to violate.
  Runs: llm-io-audit-trail (2026-09-22).
- [×1] Pre-existing doc rot inside a document the branch operates in has no grading rule. R4
  defaulted to advisory for `CICD.md`'s `drizzle-kit push` sections, which this branch's five
  migrations directly contradict — so the branch merges leaving the most misleading page in
  `docs/` untouched for the next schema change.
  Runs: llm-io-audit-trail (2026-09-22).
- [×1] AC-1322's "within ±2 pp of v0" was proven loosely: run 1 exceeded the threshold on
  three checks and the criterion was closed by "did not reproduce on re-run" (n=3, fresh
  samples each run). The plan's Step 3 protocol authorises exactly this, and the evidence JSON
  honestly notes it is hand-assembled from console output (the comparator writes no
  machine-readable report). Rule candidate: when noise is suspected, require either two full
  runs with a computed delta or a larger n before declaring "within ±2 pp".
  Runs: refactor-p2-context-assembler (2026-09-17).
- [×1] R2's mandate excludes plan-sanctioned shapes, which by design left YAGNI coverage over
  the new `prompts/` tree thin: the repeating ~10-line render-context literal across the five
  subgraphs is plan-prescribed and owned by refactor-p2-context-assembler, so it was not
  filed — but nothing tracks that the exclusion was exercised, only that it existed.
  Runs: refactor-p2-prompt-modules (2026-09-16).
- [×1] R4's mandate says "IDs are not reused — check any new AC-####/BR-*/INV-* against the
  repo", but the checked-in `node scripts/state.mjs --check` currently fails on this branch
  ("docs/STATE.md AUTO block is stale"). STATE.md is squarely in R4's layer-discipline
  checklist (AUTO block not hand-edited — it was not touched at all here, which is the
  problem), yet the prompt frames STATE.md only as a hand-edit hazard, never as something
  whose generated freshness the zone should verify. The plan's own Close-out section schedules
  the regen, so this is expected pre-close-out state rather than a defect — but the zone
  description gave no way to tell those two apart, and another reviewer running the same check
  could report it as blocking.
  Runs: refactor-p0-dead-code (2026-09-12).
- [×1] Re-running a zone after a fix commit gives the reviewer no defined baseline. The prompt
  supplied the original base SHA, so R1's diff spanned the whole branch and re-reviewed five
  commits already cleared by the first run, while the actual new material was one commit.
  There is no instruction on whether a re-run re-opens settled ground (and may reach a
  different verdict on unchanged code than the first run did) or reviews only the delta since
  the previous verdict. Suggested addition to the close-out-review skill: a re-run states both
  SHAs — the original base for context and the previous verdict's HEAD as the review boundary
  — and re-reports a prior-run finding only if the fix commit changed the code it cited.
  Runs: refactor-p0-dead-code (2026-09-12, re-run).
- [×1] The re-run mandate asked R4 to verify three closures plus "any new documentation rot the
  fix introduced", but gave no instruction on the previous run's advisories. A fix commit can
  silently alter or resolve an advisory line, which would change what should reach
  `docs/BACKLOG.md`. R4 re-verified all eight by grep on its own initiative; a re-run brief
  should state explicitly whether prior advisories are in scope.
  Runs: refactor-p0-dead-code (2026-09-12, re-run).
- [×1] The AC-1302 coverage hole is structural, not incidental: the plan's verification set
  cannot reach the one line in the diff that changes runtime behaviour (the dropped DI
  registration), and no zone has a mandate to construct the missing proof. R3 had to write a
  throwaway probe test outside the repo's own suites to satisfy itself that
  `registerInfraServices()` still resolves, then delete it — a reviewer who declined to do that
  would have returned "clean" on an unverified DI change. The zone brief should state whether R3
  is expected to build missing proof or only to report its absence.
  Runs: refactor-p0-dead-code (2026-09-12, third run).
- [×1] R1 owns "declared boundaries" against ADR-0013 §11, but §11 is a *target-state* layout, so
  on a phased refactor every intermediate commit necessarily deviates from it. Nothing tells the
  reviewer how to distinguish a sanctioned waypoint from an unplanned addition. This branch
  handled it by convention (a header comment on `domain/ai/types.ts` naming the ADR and the
  retiring phase), which R1 accepted — but with no rule to cite in either direction, a stricter
  reviewer could have called the same file a boundary blur.
  Runs: refactor-p0-dead-code (2026-09-12, third run).
- [×1] A zone told to "read for shape" systematically misses violations that a broken
  verification command conceals. R1's decisive facts on two blocking findings were only
  discoverable by *running* eslint against the branch worktree: the diff reads clean, and
  `npm run lint` passes because its unquoted glob lints 7 of 137 files. R3 reached the same
  conclusion from its own side — a verification command counts as evidence only for files it
  demonstrably reads. The skill should say a zone may execute the repo's own lint/type-check
  against the branch tree, and that a passing verification command itself requires verification.
  Runs: ports-layout-consistency (2026-09-14).
- [×1] R2 has no rule for duplication that is *pre-existing and untouched by the branch* but
  which the branch's own rename broke: the eval stub's comment anchoring a hand-mirrored domain
  type cited `service.ports.ts`, a filename this diff renamed. R2 reported it advisory on the
  reading that severity is earned by the diff's own defects, while noting a reviewer could
  equally argue the rename obliges this branch to fix the citation it broke.
  Runs: ports-layout-consistency (2026-09-14).
- [×1] `npm run test:integration` exits 134 (libc++abi abort in onnxruntime teardown, likely a
  corrupt local all-MiniLM-L6-v2 cache) after all 118 tests pass — the verification command
  fails by exit code in this worktree despite a green suite. Pre-existing and environmental,
  but it means exit codes cannot be treated blindly as the verification gate; a zone or
  executor that checks `$?` alone would report a failure the suite output contradicts. Second
  occurrence, on the plain unit run this time: `npx jest --ci` also exits 134 after an
  all-green summary (proven pre-existing by re-running the base commit in a temp worktree),
  and the orchestrator's known-acceptable-artifacts list covered only the integration variant
  — a reviewer re-running the stated verification command hit a non-zero exit and faced a
  false blocking call.
  Runs: refactor-p0-run-log re-run (2026-09-12), refactor-p2-prompt-modules (2026-09-16).
- [×1] "Every AC has a test" has no procedure for promised test files that simply do not
  exist while the task's broad jest command still passes: the adapter and commit/handler
  test files listed in plan tasks were never written, the old persist.node tests were
  deleted without re-homing, and the suite stayed green because nothing referenced them.
  Proposed companion rule: a plan task's listed test files must exist at close-out, and
  deleting old behavioural tests requires naming where each `it` moved.
  Runs: refactor-p3-run-context-commit (2026-09-17).
- [×1] The zone rule "every AC has a test; a claimed AC with no test is blocking" misfires
  on this plan's two live/budget-gated ACs: AC-1345 is by definition live-DB evidence and
  AC-1344 is owner-gated with a sanctioned pending state. Rule candidate for the zone file
  (or a principle in docs/CONTRIBUTING_AI.md): "An AC whose own text defines live-evidence
  or budget-gated proof is verified by the evidence artifact named in the plan (pasted
  output, ledger row, evidence JSON), not by a test suite; blocking applies only when the
  named artifact is absent." Distinct from the absence-shaped-AC entry above: that one
  discharges by re-executing a stated command, this one by an artifact the plan names.
  Runs: refactor-p4-episode-memory (2026-09-18).
- [×1] R3 checks AC-to-test mapping but not teardown coverage of CLI entry points; the smoke's `exitAfterCleanup` was proven only by live runs. Proposed for CONTRIBUTING_AI: "A CLI entry point that owns process-level resources (DB pools, native sessions) proves its teardown on the success, refusal and thrown-error paths; a live run covers only the first." Runs: smoke-test 2026-09-25 (R3).
- [×1] For hand-off paths the review verified only what gets delivered (scripted text on the blocked turn), not what the model is told in that turn (tool-result wording, tool description) — R3 found both stale on the re-run. Proposed: a hand-off change's review checks the tool-result text and tool description the model sees on every branch of the hand-off decision.
  Runs: transition-handoff (2026-09-25).
- [×1] R2's brief for an extracted infra helper named "existing backfill scripts" as search scope; the real overlap was a repository method (`ExerciseRepository.updateEmbedding`). Proposed: R2 prompts name `src/infra/db/repositories` and `src/domain/**/ports` as search scope for extracted infra helpers.
  Runs: transition-handoff (2026-09-25).

- [×1] Nothing in the R3 zone mandates checking that data survives a round trip through the
  storage layer: a comparison between a value read back from `jsonb` (Postgres reorders object
  keys) and one built in memory looked equal in tests built from single-key fixtures and never
  in production. Rule candidate: compare both in the same canonical form (sorted keys) and test
  with multi-key objects.
  Runs: cache-accounting (2026-09-26).

- [×1] No zone asks the reviewer to diff a run's recorded metadata (`prompt_versions`) before and
  after a prompt-structure move — moving a module out of `directives` silently dropped its stamp;
  found only by reading `promptVersionsOf`.
  Runs: now-line-last (2026-09-27).

- [×1] Moving a module between `prompts/` subdirectories has no checklist item for the ADR-0013 §5.1
  Layout tree or the `ARCHITECTURE.md` tree — the first review and the fix commit both missed §5.1.
  Runs: now-line-last R1+R4 re-run (2026-09-27).
- [×1] R1 was pointed at ADR-0013 boundaries, but the rule that applied (no direct model call bypassing
  `getModel()`) is ADR-0007 Guardrail 3, which lives in an ADR that reads as historical and is only
  cited as in force from ADR-0013. Proposed: list the ADR-0007 guardrails still in force in
  `docs/CONTRIBUTING_AI.md`, or restate Guardrail 3 as an INV-LLM-* in ADR-0013 §11.
  Runs: voice-transcription (2026-09-27, R1).
- [×1] Scripted-model fallbacks that approve everything (all-supported fact verdicts) turn a safety gate into a no-op for every journey that does not script it; candidate rule for `apps/server/TESTING.md`: a scaffold fallback for a guard/verifier is the fail-closed answer, or at least one scenario scripts the rejecting answer. Runs: fact-verification R3 (2026-09-28).
- [×1] No zone checks the docs-first gate (`SUPERPOWERS_INTEGRATION.md:47`): code implementing
  BR ids that exist only as a proposal merges; R1's always-blocking check covers only a durable
  spec edited instead of escalated. Runs: set-kind (2026-09-29, R1).
- [×1] The zones do not say whether versioned prompt modules (`prompts/phases/*/vN.ts`, full copies
  by convention) are exempt from DRY. Proposed: "versioned prompt modules are frozen snapshots and
  exempt from DRY". Runs: set-kind (2026-09-29, R2).
- [×1] R4's ID-reuse check greps only `AC-[0-9]{4}`; the BR-TRAINING-014..016 collision with
  FEAT-0010 shows only with a per-prefix grep across all of `docs/`. Proposed zone wording: "for
  every new or proposed BR-/INV-/AC- id, grep that exact prefix across all of docs/ (domain specs
  AND features/FEAT-*)". Runs: set-kind (2026-09-29, R4).
- [×1] In run ≥ 2 no zone is told to re-verify every advisory the Review lists as "fixed on the
  branch" (a D6 rename was claimed but missed). Proposed line for r4-documentation.md.
  Runs: set-kind (2026-09-29, R4 run 2).
- [×1] A reviewer cannot tell by reading whether a test named for an ordering/window property would
  fail on the naive alternative (DISTINCT-before-LIMIT passed "dedupes after the window"). Proposed
  for CONTRIBUTING_AI.md: such a test includes a fixture that fails the naive alternative and names
  it. Runs: set-kind (2026-09-29, R3 run 2).
- [×1] ADR-0013 has no explicit import-direction table, so R1 inferred tool/domain/prompt-block
  rules from §4.4, §5 and D-13 and could only grade a tool → prompt-block import as advisory.
  Proposed: a short "import direction" table in the ADR or `CONTRIBUTING_AI.md`.
  Runs: load-facts (2026-09-29, R1).

- [×1] No zone checks that prompt-layer claims about a tool's behaviour stay in line with that tool. In retro-timestamps the STALE SESSION block still says "Retro-logging is active: any sets you log will be timestamped to the original training time" for a zero-set idle session, while the fixed `log_set` now logs that first set live. Rule candidate for `docs/CONTRIBUTING_AI.md`: "A prompt block that describes a tool's behaviour must gate on the same domain predicate the tool uses." Runs: retro-timestamps 2026-09-30 (R3).
- [×1] No zone owns plan-vs-implementation conformance: groups the plan listed for deletion that were skipped (flags
  gone but their branches kept), a CLI whose shape changed from the work order (`--history/--today/--at` replaced by
  built-in fixtures), and tasks that exist in the code but not in the plan (6a/6b) fall between R1 (layers), R3
  (tests/verification) and R4 (docs). Nobody is asked "does the diff do what the plan says, and does the plan say what
  the diff does". Proposed: a fifth check in R3 or the orchestrator's brief. Runs: coach-simplification-i1 2026-10-04 (R1).
- [×1] YAGNI vs owner gate: removing a dead flag branch is the YAGNI-correct change, but the branch sat in an
  owner-gated area (user facts pipeline), so both "delete it" and "keep it" are defensible and the zones have no
  severity for "blocking until the owner decides" — B1 had to be filed as an open owner decision instead of a
  blocking/advisory finding. Proposed: a status "blocking — owner decision" in the severity contract. Runs: coach-simplification-i1 2026-10-04 (R2).
- [×1] Plan tasks name verification commands but record no run output, so a reviewer cannot tell whether they were run;
  the reviewer must re-run them (R3 did: unit 1 796, integration 657 + 1 todo). Cheap fix: one "Verified <date> @
  <commit>: counts" line per task. Runs: coach-simplification-i1 2026-10-04 pass 2 (R3).
- [×1] R3's zone checks per-task verification but not the plan's close gate (`check-all`); a review running before § 2 misses lint/format errors no per-task command catches. Candidate for r3-correctness.md: "Run `npm run lint` and `npm run format:check`; a lint error or format failure is blocking under the plan's close gate." (Root cause on the Orca host: `core.hooksPath` unset, so `.husky/pre-commit` never ran.)
  Runs: plan-and-tool-fixes (2026-10-04) (R3).
- [×1] Pass 1 checked only the BACKLOG entries the plan named as sources and missed a feature spec (FEAT-0008) naming the port method the branch deleted. Candidate for r4-documentation.md: "For every port or public method the diff removes or renames, grep `docs/` (features, ADRs, ARCHITECTURE) for its name; each live mention is a Stale finding."
  Runs: plan-and-tool-fixes run 2 (2026-10-04) (R4).
- [×1] R2: no check that a port result field is read by production code; fields read only by tests survived until round 6 (RV-45). (claude-runtime-r1-workout round 6, 2026-12-06)
- [×1] R3: adapter event emission and the persistence of those events are tested separately; no case drives an out-of-order stream (tool_result before an abandoned call's close) through both, and no INV states "a tool_call row precedes its tool_result". (claude-runtime-r1-workout rounds 6–7, 2026-12-06/09)
- [×1] R4: a re-review was dispatched while the previous round's blocking RVs had no `Closed <commit>` lines, so "re-check the recorded closures" had nothing to check; candidate: "Before a re-review is dispatched, every blocking RV of the previous round carries a closure line or a recorded owner decision." (claude-runtime-r1-workout round 7, 2026-12-09)
- [×1] R4: a doc sentence about lint enforcement was false only in the effective config (a relaxed test override whose `files` glob also covers helpers); candidate for r4-documentation.md: "For every doc sentence that says a lint rule enforces something, check `npx eslint --print-config <file>` for one file in each folder it names." (claude-runtime-r1-workout round 8, 2026-12-09)
- [×1] R3: the zone does not ask to compare a fix's failure-path behaviour before and after it; a round-7 fix that held tool results until a later frame dropped them on every throwing path, visible only by diffing the old and new failure events. (claude-runtime-r1-workout round 8, 2026-12-09)

## Rule candidates

A finding a zone wanted to raise as blocking but could not, because no rule in this repo
backs it. Each entry names the proposed wording and where it would live
(`BR-*`/`INV-*` in a domain spec, or a principle in `docs/CONTRIBUTING_AI.md`).

Precedent: YAGNI and DRY lived only in agent culture until 2026-09-12, so R2 could not block
on complexity. Recording them in `CONTRIBUTING_AI.md` made the citation legitimate.

- [×1] R1: "An execution decision (D) that changes behaviour a parent design doc states verbatim names the design section it departs from and is marked 'orchestrator ratifies / updates the design line'" — CONTRIBUTING_AI. (load-plan-fixes 2026-10-01)
- [×1] R2: "A new prompt version is either a full text file or a derivation of the previous version by exact-text replacements that fail loudly when a needle is missing; a derived version's unit test asserts the full line diff against its parent" — next to BR-LLM-008. (load-plan-fixes 2026-10-01)
- [×1] R1: "Code under `apps/server/src/domain` returns data, never prompt or tool-result prose: no tool names, no instructions to the model, no user-facing language literals" — INV in `docs/domain/ai.spec.md` or CONTRIBUTING_AI. (load-plan-fixes run 3, 2026-10-01)
- [×1] R2: "A versioned prompt may quote a domain threshold or phrase literally; the domain constant stays the single source, and a unit test asserts the prompt contains its current value" — CONTRIBUTING_AI. (load-plan-fixes run 3)
- [×1] R3: "A golden/oracle row marked certain may be overridden only by a ruling that names the row and is owner-approved; orchestrator rulings settle ambiguous rows only" — CONTRIBUTING_AI. (load-plan-fixes run 3)
- [×1] R3: "Equipment step from history is accepted only when it reproduces at least two distinct recorded loads; otherwise the step is unknown" — adopted as BR-TRAINING-045 (W-37). (load-plan-fixes runs 4–5)
- [×1] R3: "When a change makes a previously terminal absent-state reachable by a downstream branch, every fallback keyed on that absence is re-derived from its true source and tested on that branch" — CONTRIBUTING_AI. (load-plan-fixes run 6)
- [×1] R4: Cyrillic verbatim owner quotes are de facto allowed in plans (39 of 54) while rule 6 says English-only — proposed exception: quotes in «guillemets» with an English statement of content. (load-plan-fixes run 3)
- [×1] R1 (run 2): nothing says how a durable edit mandated by a blocking finding under an autonomy order is graded. Proposed for the SUPERPOWERS_INTEGRATION rule 3 note: "A durable edit mandated by a blocking review finding under an autonomy order is allowed when it is factual and listed for the owner's review in the plan; the re-review verifies accuracy, not permission." (load-plan 2026-10-01)
- [×1] R4: "Every new env variable read by `config/index.ts` gets a commented line in `apps/server/.env.example` with its default and plan reference" — CONTRIBUTING_AI, next to the Config exception list (which also omits COURSE_CHECK_*). (load-plan 2026-10-01)
- [×1] R4: "A plan whose behaviour survives the merge lists, at its owner gates, the BR-*/INV-* ids it adds or changes in `docs/domain/*.spec.md`; an empty list is stated explicitly" — SUPERPOWERS_INTEGRATION rule 1. (load-plan 2026-10-01)
- [×1] R1: no written rule keeps prompt/user-facing wording out of `src/domain/`. Proposed INV in ADR-0013 §5 or CONTRIBUTING_AI: "Domain modules return typed values (enums, ids, numbers); every string that reaches a prompt is produced in a versioned module under `infra/ai/prompts`." (load-plan 2026-10-01)
- [×1] Scrubbing a removed identifier from a plan's historical Evidence by in-sentence replacement left lines stating false current behaviour. Proposed (R4): "Historical Evidence is not rewritten when a later fix removes what it names; add a superseded marker instead."
  Runs: prompt-caching run 3 (2026-09-30) (R4).
- [×3] A fix commit changed code (the hard-cap measure; a model price) after the ADR amendment / DB-backed evidence describing it was written, leaving the text or the green run stale. Proposed (R1, R3): "an ADR amendment written in the same close-out as a code fix is re-read against that fix's final diff; verification evidence names the commit it ran at, and any later code commit re-runs the DB-backed suites touching the changed module". (+ load-plan 2026-10-01 run 2: docs-first then code made BR-TRAINING rule stale)
  Runs: prompt-caching run 2 (2026-09-30) (R1, R3).
- [×1] A review fix that changes behaviour an AC-*/D-* states (AC-PC-4: llm_error → user_error) recorded the change only in Evidence. Proposed (R4): "A review fix that changes behaviour an AC-*/D-* states amends that AC/D line in the same commit."
  Runs: prompt-caching run 2 (2026-09-30) (R4).
- [×2] A worker's Evidence claim that a repro test was promoted can be false (AC-PC-4: T3 claimed a `.unit` file, T5b claimed no repro left; only the `*.repro.test.ts` existed, outside CI). Proposed (R3, R4): "every test file cited as AC evidence exists at that path and matches a `test:unit` / `test:integration` / `test:scenarios` testMatch glob — checked by `git ls-files`, enforceable in `state.mjs --check` or CI".
  Runs: prompt-caching (2026-09-30) (R3, R4).
- [×1] Cross-cutting run intents (cache-break declarations) got attached to whatever object was already threaded through every node (`RunMetricsCollector`). Proposed (R1) for CONTRIBUTING_AI: "Run-scoped state that nodes write for a later consumer lives in the run context as its own field with one owner; the metrics collector accumulates measurements only."
  Runs: prompt-caching (2026-09-30) (R1).
- [×1] The DRY rule does not say whether a new copy of a pattern already duplicated before the branch (script boilerplate in print-transcript / print-load-plan) is blocking or advisory. Proposed (R2): "Adding a further copy of a helper that already exists in two or more places is a DRY violation of the new change; extract it rather than copy it a third time."
  Runs: prompt-caching (2026-09-30) (R2).
- [×5] R3's "describe/it names carry BR/AC references per `docs/CONTRIBUTING_AI.md`" has no slot for
  `BUG-0NN`, which was this plan's owner-designated source of truth, nor for plan-local `AC-LSR-N`
  acceptance ids that are not durable `AC-####` specs. The six repro files do carry `BUG-0NN` in
  their `describe()` names and both ids in their header docblocks — satisfying CONTRIBUTING_AI.md's
  actual text — but a literal reading of the zone's paraphrase would flag every bug-reproduction file.
  Either the zone wording or the ID catalogue should acknowledge `BUG-0NN` as a valid test-naming
  citation for reproduction plans. Seen again from the other side: the only matching text in that
  doc (`CONTRIBUTING_AI.md:181`, "Reference BR-CONV-001..BR-CONV-007 in code and tests") is scoped
  to one rule family, so the bullet's citation does not support a general naming mandate for any
  id — if one is wanted, it needs its own bullet in `CONTRIBUTING_AI.md`.
  Third run (R4 side): `DOCUMENTATION_GUIDE.md:55` states the AC format as `AC-####`, while plans mint
  plan-scoped `AC-<SLUG>-N` (AC-CC-*, AC-RL-*, AC-CB-*, AC-RRP-*, AC-SI-*) and R4's own uniqueness grep
  (`AC-[0-9]{4}`) silently misses all of them. Proposed: the guide's ID Conventions line reads
  `AC-####` for durable/cross-cutting criteria and `AC-<SLUG>-N` for plan-scoped ones, and the zone grep
  matches both shapes.
  Runs: session-2026-09-21-repro (2026-09-22), llm-io-audit-trail (2026-09-22), session-investigation-0925 (2026-09-26), voice-transcription (2026-09-27, R3+R4: `AC-VT-*` vs `AC-####`; the guide still defines only the numeric form), retro-timestamps (2026-09-30, meta R3/R4: `AC-RT-*`; about 20 plan prefixes now in use).
- [×4] `CONTRIBUTING_AI.md`'s DRY bullet reads as production-only ("no copy-paste, no
  reinvention of what the repo already has"); R2 applied it to duplicated test fixtures
  (`USER`, `ctxConfig`) and blocked, but a reviewer could as reasonably have downgraded them.
  Third run: the same scripted-model test double reimplemented inline in a second file could
  only be advisory — DRY as written targets a copied *symbol*, not an unexported shape.
  Proposed line: "DRY applies to test fixtures and harnesses too, including the same test
  double reimplemented in two files."
  Fourth run: R2 applied DRY equally to test/fixture code in `tests/integration/scenarios` and noted the zone file does not say whether it should; that choice produced 2 of its 3 blocking findings.
  Runs: structured-output-fenced-json (2026-09-19), structured-output-json-object-mode (2026-09-19), training-journey-scenarios (2026-09-20), transition-handoff (2026-09-25).
- [×4] A docs-reconcile task's checklist written from the author's memory left five durable
  docs drifted (API_SPEC.md, three FEAT-* specs, BUGS.md/MANUAL_TEST_PLAN pointers) while
  every enumerated step was ticked done. Proposed sentence for the factual-bucket definition
  in `SUPERPOWERS_INTEGRATION.md` rule 3: a docs-reconcile step's file list must be derived
  mechanically — for every file/symbol the branch deletes or moves, paste
  `git grep -l -e <deleted-path-stem> -e <renamed-symbol> -- docs` into the plan and tick
  items only against that list. Second occurrence adds a sharper variant: the drift hit
  docs that the same branch's own edits cited — CONTRIBUTING_AI's rewritten section still
  pointed readers at `conversation.spec.md` for verification two lines after declaring the
  mechanism deleted — so the checklist author did not notice even while editing an adjacent
  paragraph about it.
  Third run: R4 found the close-out doc task (written before the code) missed CONTRIBUTING_AI.md run-row semantics, ARCHITECTURE.md reply semantics and prompt tree, ADR-0013 §5.1 and BUG-032. Proposed principle for CONTRIBUTING_AI.md: "A plan's close-out doc task is written from the diff, not from the plan: before `Status: done`, grep the durable layer for every symbol the diff changes and list each hit in the close-out task."
  Fourth run: the plan's "Durable spec impact" list named ADR-0013 §3.3/§3.4 (and wrongly ADR-0011) but not ARCHITECTURE.md, CONTRIBUTING_AI.md, LOGGING_GUIDE.md, DB_SETUP.md that restate the same layout; R4 proposed: "a plan's durable-impact list names every doc that restates the changed fact (grep the old term across docs/ and CLAUDE.md)".
  Runs: refactor-p3-run-context-commit (2026-09-17), refactor-p4-episode-memory (2026-09-18), transition-handoff (2026-09-25), prompt-caching (2026-09-30).
- [×2] A helper extracted into a shared module leaves its pre-existing call sites untouched,
  and no rule says that is unfinished. On this branch Task 2 moved the domain renderers into
  `prompts/blocks/` and only `training/v1.ts` was repointed; `chat/v1.ts`, `plan_creation/v1.ts`
  and `session_planning/v1.ts` kept byte-identical copies for three review passes, each pass
  paying to rediscover them. The plan's own text required the import-back, but a reviewer with
  no plan would have had nothing to cite. Proposed principle for `docs/CONTRIBUTING_AI.md`
  § Principles & Boundaries, next to the DRY bullet: "When a helper is extracted into a shared
  module, every pre-existing call site in the same change is repointed to it. A new shared
  module standing beside surviving copies is a partial extraction, not an accepted intermediate
  state." Second occurrence, the type-level variant, from the fix to the fix: `RenderableBlock<D>`
  and `BudgetBlockInput<D>` were declared field-for-field identically in two modules purely so
  values could cross a module boundary, i.e. a duplication fix that introduced a duplicate type.
  The same bullet should cover it: "Do not declare a second interface that is a structural subset
  of an existing one to decouple two modules; import the canonical type, or narrow it with
  `Pick`/`Omit`." Runs: refactor-p4-context-budget (2026-09-19, R2 second and third passes).
- [×2] R1's "always blocking" rule treats any `docs/` edit outside `docs/superpowers/` as
  blocking unless escalated, but gives the reviewer no positive test for what a *discharged*
  escalation looks like in the diff. Judging the fix commit required evidence that lives
  outside the diff entirely — the owner's instruction, in a conversation the reviewer cannot
  see — and the only in-repo trace is prose in the plan's `## Review` section. Proposed wording
  for `SUPERPOWERS_INTEGRATION.md` rule 3: "A durable-spec edit made on an execution branch is
  legitimate only when the plan's `## Review` (or `## Execution notes`) section records, before
  the edit's commit, the finding that prompted it and the owner's instruction to fix; the commit
  message references that record. A reviewer treats such an edit as discharged escalation, not a
  silent edit. An edit with no such record is blocking regardless of how correct it is." This
  makes the distinction auditable from the branch alone. Independently re-derived by the third
  run's R1, which had to reconstruct legitimacy from commit timestamps (escalation record at
  13:49 preceding the edit at 14:15) — confirming the gap is systemic, not incidental. Third
  run, the standing-delegation variant: the owner delegated an obvious-fix class mid-review and
  it was recorded as a paragraph in rule 3 of SUPERPOWERS_INTEGRATION.md — edited by the very
  branch it authorizes, so a future reader cannot distinguish an owner ruling from
  self-authorization until the branch merges. Same proposal, same fix: the ruling and its
  provenance must be auditable from the branch (plan record + commit), not from a conversation.
  Runs: refactor-p0-dead-code (2026-09-12, re-run), refactor-p0-dead-code (2026-09-12, third run), refactor-p1-legacy-llm-retirement (2026-09-16).
- [×2] A doc-rot fix can legitimately manufacture new doc rot, and no rule makes that blocking.
  This branch's fix commit corrected `registration.validation.ts`'s location in ARCHITECTURE.md's
  module tree but left `FEAT-0006:115` stating the old `validation/` path — a divergence created
  *by the fix*. DOCUMENTATION_GUIDE § Context hygiene ("One current, unambiguous version of
  everything") reads as a principle, not an obligation attached to an edit. Proposed principle for
  `docs/CONTRIBUTING_AI.md`: "When a fix corrects a file path or module location in one document,
  grep the repo for that path and correct or backlog every other occurrence in the same commit. A
  fix that leaves a sibling statement of the same fact uncorrected has created a divergence, and a
  reviewer flags it as blocking on the fix commit."
  Second occurrence, the rename variant: three of R4's four blocking findings on this branch
  were one failure mode — the diff renamed files and the durable docs citing those paths were
  not swept. Proposed wording, for the same `CONTRIBUTING_AI.md` § Docs-First Workflow: "When a
  change renames, moves, or deletes a file that durable docs cite by path, `grep -rn
  '<old-basename>' docs/` and update every hit in the same change; a stale path in a durable doc
  is a defect, not a leftover." This makes the sweep a checkable close-out step rather than
  reviewer judgement. Third run, both halves at once: a deletion branch's reconciliation commit
  fixed exactly the named findings in exactly the named files instead of re-running the class
  sweep — the next review round found two more same-class hits (LOGGING_GUIDE, CONTRIBUTING_AI)
  that a class grep over the deleted identifiers would have caught in the same commit; and the
  R4-round-1 meta ("a task that deletes a file must grep all durable docs for the deleted
  identifiers, not just the lines the plan names") was itself the missing written rule.
  Runs: refactor-p0-dead-code (2026-09-12, third run), ports-layout-consistency (2026-09-14), refactor-p1-legacy-llm-retirement (2026-09-16).
  Fourth occurrence, the replace variant: a plan's docs-reconcile step enumerated the files to
  fix by name and missed a bystander durable doc (ARCHITECTURE.md still describing the registry
  as "PHASE_PROMPTS (+ blocks per phase)" after the branch replaced `blocks` with
  `layout`+`blocksForLayout`) — R4's meta proposes the same mechanical cure: a pre-close-out
  grep sweep over docs/ for the names the diff moved, not a hand-written file list.
  Runs: refactor-p2-context-assembler (2026-09-17).
- [×3] The plan's per-task verification commands are evidenced only by ticked checkboxes; (+ load-plan 2026-10-01)
  Task 6 was the only task with pasted command output. Proposed rule for
  `SUPERPOWERS_INTEGRATION.md` close-out: a plan records one line of actual command output
  (e.g. the Jest suite summary) per task, so R3's "verification was run" check reads evidence
  instead of trusting ticks.
  Second run: R3 could not see Tasks 3–5's verification evidence — it lived only in Orca `worker_done` messages, commit messages held no command output. Proposed for `CONTRIBUTING_AI.md`: "A worker's commit message records each verification command and its summary line (suites/tests passed)."
  Runs: refactor-p0-run-log (2026-09-12), transition-handoff (2026-09-25).
- [×2] A plan Decision that an AC incorporates by reference ("return the D9 values") cannot be cited
  as blocking, so a metric deviating from D7 was only advisory. Proposed for
  `SUPERPOWERS_INTEGRATION.md` Rules of engagement: "A plan Decision that an AC names (e.g. 'per D9')
  is part of that AC; a deviation from it is an AC violation unless the plan records it as a later
  (D)." Second run: D7's `(warm-ups estimated)` marker, dropped for the fatigue lines, again only
  advisory; proposed variant: "a plan D-item that defines observable output is citable as a blocking
  rule by its plan id". Runs: load-facts (2026-09-29, R3), load-facts (2026-09-29, R3 run 2).
- [×1] Nothing states where DB persistence may live *inside* infra. `ARCHITECTURE.md:362` only
  says "Keep DB logic in repositories; do not call Drizzle directly from controllers or domain
  services", and neither `infra/ai/llm-call-recorder.ts` nor `infra/observability/transcript-reader.ts`
  is either. Proposed, for `CONTRIBUTING_AI.md` or as `INV-ARCH-###` in `ARCHITECTURE.md`
  § Data Access: "Each table has exactly one writing module in `infra/`; any other module reads
  it through that module or through a named read-model query file that declares the table it
  owns a view of. A second module holding a table's column knowledge is a finding." That would
  make the `llm_calls` split — recorder writes, reader reads, prune builds SQL, formatter decodes
  the payload — citable.
  Runs: llm-io-audit-trail (2026-09-22).
- [×1] The YAGNI line ("No abstraction with a single call site") has no written exemption for a
  pure module extracted so it can be unit-tested without a DB, yet that is established repo
  convention (`prune-checkpoints.ts` / `.cli.ts`). Every single-call-site judgement in this run
  turned on an unwritten exception. Proposed, appended to the YAGNI bullet in
  `CONTRIBUTING_AI.md` § Principles & Boundaries: "A pure module split out of an I/O entry point
  so it can be unit-tested without a database or network is not a speculative abstraction, even
  with one call site. The exemption covers the split, not each function inside it."
  Runs: llm-io-audit-trail (2026-09-22).
- [×1] No invariant requires a `conversation_turns` writer to supply the per-run ordering column,
  so `drizzle-summary.service.ts` writing a `run_id` row without `seq` violated only a
  plan-scoped AC. Proposed for `docs/domain/conversation.spec.md`: "INV-CONV-0xx — every
  `conversation_turns` row carrying a `run_id` also carries a `seq`, unique and monotonic within
  that `run_id`; a writer that cannot number its row must write `run_id` as NULL."
  Runs: llm-io-audit-trail (2026-09-22).
- [×1] No invariant covers the durable record of LLM I/O, so the strongest documentation finding
  had to be argued from a process rule. Proposed for `docs/domain/ai.spec.md`: "INV-AI-002 —
  Every model invocation is persisted to `llm_calls` with the request actually sent and the
  response received, independently of `LOG_LEVEL`, and the write completes before the run's reply
  is returned; logs are a hint, never the record." And beside `BR-LLM-005`: "BR-LLM-00X —
  `llm_calls`/`prompt_blobs` payload columns age out after `LLM_CALLS_RETENTION_DAYS` (default 30)
  by an owner-installed cron; the rows themselves are never deleted." With those,
  `LOGGING_GUIDE.md` would cite durable IDs instead of plan-scoped `AC-AT-*`.
  Note 2026-12-06: the ID proposed above was not adopted with this meaning. `INV-AI-002` was
  defined on 2026-12-06 in `docs/domain/ai.spec.md` as "the model never writes to the database directly;
  every write is a tool call that runs domain code". The durable record of model I/O is INV-LLM-008 and the
  retention rule BR-LLM-011, both restated in ADR-0014.
  Runs: llm-io-audit-trail (2026-09-22).
- [×1] A snapshot test can claim to freeze a specific version while actually rendering a moving
  alias, and nothing catches it. P6 Task 2 found `evals/snapshots/__tests__/prompt-snapshots.unit.test.ts`'s
  two `summarizer v2 / …` tests rendering `SUMMARIZER_PROMPT` — the alias that Task 2 was in the
  act of repointing from v2 to v3. The tests passed, their names said "v2", and the first
  `jest -u` after the repoint would have silently re-baselined v2's frozen snapshot onto v3's
  output, destroying exactly the byte-identity guarantee the frozen file exists to provide.
  (v1 was safe only by accident: its tests already referenced `SUMMARIZER_V1` directly.) Nothing
  in the repo makes this citable — it is not duplication, not a logic bug, and the test is green.
  Proposed principle for `docs/CONTRIBUTING_AI.md` (Testing section, next to the version-bump
  rule): "A snapshot or byte-identity test references the concrete versioned artefact it claims
  to freeze (`SUMMARIZER_V2`, `CHAT_V1`), never a moving alias such as `*_PROMPT` or `current`.
  A test whose name states a version must import that version." Runs: refactor-p6-facts-and-progress-blocks (2026-09-19, executor find during Task 2).
- [×1] Nothing written down requires a decorator's side-effect-suppression claim to be proven by
  a spy on the downstream write rather than inferred from the error type. P5's
  `with-run-mutex.unit.test.ts` does it the right way — it asserts `recordRun` was never called
  for a request the mutex rejected, instead of concluding "a `ThreadBusyError` was thrown, so no
  row can exist" — but had that test been missing, no rule made it citable. Proposed principle for
  `docs/CONTRIBUTING_AI.md` (Testing section): "When a decorator or wrapper claims to suppress a
  downstream side effect (no row written, no call made, no event emitted), the test asserts on a
  spy over that downstream effect. Inferring the suppression from the thrown error's type proves
  only the throw, not the suppression." Runs: refactor-p5-concurrency-delivery (2026-09-19, R3).
- [×1] `ARCHITECTURE.md`'s module-layout table says one directory per domain with `index.ts` as
  the entry point, but does not say whether non-port domain files (`errors.ts`, `phases.ts`,
  `episode.ts`) are meant to re-export through `ports/index.ts` or carry their own barrel. P5's
  plan had to instruct the executor to `grep` for the precedent before placing `errors.ts`, and
  the answer was only derivable from how `ConversationPhase` happened to be re-exported. Proposed:
  one line in the module-layout preamble stating the convention, so the next plan does not
  re-derive it. Runs: refactor-p5-concurrency-delivery (2026-09-19, R1).
- [×1] BR-LLM-005 says pruning never deletes the latest checkpoint per `(thread_id,
  checkpoint_ns)`, and says nothing about the blobs those checkpoints reference or about
  checkpoints retained by age rather than by being latest. The gap let a correct-looking query
  delete blobs belonging to a younger-than-cutoff, non-latest checkpoint, silently making that
  checkpoint unloadable — the sort of defect a reviewer can only call blocking by citing a rule
  that does not yet exist. Proposed amendment to ADR-0013 §3.3 (escalated to the owner, not
  edited): "Pruning retains every checkpoint younger than the cutoff, not only the latest per
  `(thread_id, checkpoint_ns)`. Blob deletion is scoped by the same retention test: a blob
  version referenced by any retained checkpoint's `channel_versions` is never deleted."
  Runs: refactor-p4-context-budget (2026-09-19, R3).
- [×1] Blocks under `prompts/blocks/` are one-per-file except `training-workout-overview.v1.ts`,
  which holds four. Nothing states the convention, so R1/R2 could only file the inconsistency as
  advisory — and the plan's own Task 2 file list names four separate training files that were
  never created, meaning the plan and the tree disagree with no rule to arbitrate. Proposed
  principle for `docs/CONTRIBUTING_AI.md` § "Adding a context block": "One `ContextBlock` per
  file, named `blocks/<phase>-<section>.vN.ts`. Blocks that share a data shape may share a
  render helper, but each block gets its own module." Runs: refactor-p4-context-budget (2026-09-19, R1/R2).
- [×1] `docs/adr/0013-llm-core-target-architecture.md` §11 names the `domain/** →
  @langchain/*` boundary as an explicit invariant, but not the app→infra boundary that
  `eslint.config.js`'s `boundaries/element-types` rule also enforces (`app` may only import
  `domain, shared, config`). When a diff suppresses a violation of that second boundary with a
  documented `eslint-disable`, R1 has no ADR-citable rule to hang either a `blocking` or a
  confident `advisory` verdict on for that specific edge — it fell back to judging the
  suppression's shape (scoped, dated, cross-referenced) rather than citing a named invariant.
  Proposed: add the app→infra edge to ADR-0013 §11 (or a new `INV-ARCH-###` in
  `ARCHITECTURE.md`) alongside the existing domain/langchain one, so future R1 reviews of an
  app-layer file importing infra have a rule to cite in either direction.
  Runs: lint-glob-fix (2026-09-14).
- [×1] The AC/BR-in-test-name convention is real (confirmed by training.subgraph.unit.test.ts
  precedent) but is not written down anywhere central — CONTRIBUTING_AI.md states it in prose
  ("IDs must appear... in tests") while apps/server/TESTING.md, the doc CONTRIBUTING_AI.md defers
  to for "test rules and structure," shows zero examples of it and CONTRIBUTING_AI.md's own
  precedence clause says TESTING.md should win on conflict. Recommend TESTING.md §2 (Naming and
  Structure) add an explicit example/rule: "when a test covers a BR-*/AC-*/ADR-* item, name the
  describe/it block to include that ID," removing the ambiguity that made me have to search actual
  test files to confirm the norm rather than reading one authoritative line.
  Runs: refactor-p0-eval-harness (2026-09-13).
- [×1] When a plan claims to extend a spec section "rather than revise" it, nothing requires
  the spec to gain a forward-pointer — so the spec can be left stating something the code no
  longer does. Proposed rule for `SUPERPOWERS_INTEGRATION.md` rule 3: an extension claim must
  be backed by a pointer in the extended section, or it is a documentation gap. Second
  occurrence, the deferred-check variant: a plan that *ships* a spec's deferred check
  (PROMPT_EVAL_FRAMEWORK §4.1 "section presence is deferred") falsifies the deferring
  sentence in the same branch, yet its docs-reconciliation file list named only the docs it
  intended to touch — nothing makes the plan own the spec sentence it invalidated.
  Runs: review-self-improvement (2026-09-12), refactor-p2-prompt-modules (2026-09-16).
- [×1] ADR-0002 is the case the "forward-looking scope list" candidate below does not cover.
  That candidate handles a durable spec listing work to be done; this is a durable spec stating
  a live prescriptive rule that the code has now outgrown, where the same rule is also mirrored
  in ARCHITECTURE.md. Fixing one and not the other is a divergence R4 must flag but cannot
  resolve, and R1 sees no violation because the branch did not touch the spec. Proposed
  principle for `docs/CONTRIBUTING_AI.md`: "When a prescriptive rule is stated in both
  ARCHITECTURE.md and its source ADR, a change that narrows the rule in ARCHITECTURE.md must be
  accompanied by an owner-approved ADR amendment or a backlog entry naming the divergence; a
  reviewer flags the unamended ADR as advisory, never blocking."
  Runs: refactor-p0-dead-code (2026-09-12, re-run).
- [×1] ADRs are historical decision records ("History is kept only where it is the point of
  the document", DOCUMENTATION_GUIDE:17), so ADR-0002 and ADR-0007 describing `PromptService`
  and `training-intent.types.ts` in the present tense is correct-by-design and R4 did not flag
  it. But ADR-0013:56/309 and LLM_CORE_REFACTOR_PLAN.md:41 are *forward-looking* durable specs
  that list these files as "delete now (zero consumers)" — after this branch the instruction is
  executed, not pending, and nothing in the repo says whether a durable spec's forward-looking
  scope list gets ticked, struck, or left alone once shipped. Proposed principle for
  `docs/CONTRIBUTING_AI.md`: "A durable spec's forward-looking scope list is never edited to
  record completion — completion lives in the plan's `Status:` and `STATE.md` (Status layer,
  rule 4). Reviewers must not flag an executed scope item as stale." Without this written down,
  R4 and R1 can reach opposite verdicts on the same three lines.
  Runs: refactor-p0-dead-code (2026-09-12).
- [×1] AC-1302 is stated as "type-check && lint && test:unit pass with the dead code removed",
  which is satisfiable by a diff that deletes a service AND its only tests — the check cannot
  distinguish preserved coverage from removed coverage. R3 had to diff the test file set
  between base and HEAD itself to establish the 240/240 baseline was like-for-like. Proposed
  principle for `docs/CONTRIBUTING_AI.md` (Testing section): "A deletion PR states the
  test-suite counts before and after; the two must match, or the PR names each removed test and
  why its subject no longer exists." This makes the deletion-vs-coverage distinction auditable
  from the PR rather than by re-deriving it at review time.
  Runs: refactor-p0-dead-code (2026-09-12).
- [×1] ADR-0013 §11 describes the post-refactor module layout, but nothing in the repo states
  how to mark a file that is a deliberate waypoint toward that layout rather than a
  destination. This branch handled it well by convention (a header comment naming the ADR and
  the phase that retires the file), but a reviewer has no written rule to cite either way.
  Proposed principle for `docs/CONTRIBUTING_AI.md`: "A module created as a temporary home
  during a phased refactor must carry a header comment naming the ADR/plan phase that retires
  it. A file in domain/ or infra/ whose path is absent from the target layout in the governing
  ADR and which carries no such comment is treated as an unplanned addition."
  Second occurrence, sharpened: here a *layout* rule and a *dependency* invariant gave opposite
  instructions for one file, and nothing said which wins — obeying rule 1 moved a LangChain-typed
  contract into the domain's clean port surface. Proposed clause on rule 1 in `ARCHITECTURE.md`
  § Interface Organization Principles: "A contract that cannot yet satisfy the domain's dependency
  invariants (e.g. INV-CONV-004) is not relocated into `ports/` merely to satisfy rule 1; it stays
  where it is, annotated with the ADR that will retire it." Adopted on this branch (2026-09-14);
  kept here because the general form — layout rule versus invariant — will recur.
  Runs: refactor-p0-dead-code (2026-09-12), ports-layout-consistency (2026-09-14).
- [×1] Nothing requires a plan's ticked checkbox to correspond to an action actually taken when
  the step turns out to be vacuous: this plan's Task 3 Step 3 ("Remove the parser's tests") is
  ticked, but no test at base ever referenced the parser, so the step was a no-op — and the
  Execution notes, which disclose two other survey/reality divergences, do not mention it.
  Proposed principle for `docs/CONTRIBUTING_AI.md` (Testing/process section) or
  `SUPERPOWERS_INTEGRATION.md` § Status layer: "A step whose prescribed action proves unnecessary
  is ticked only with a note — in the step or in Execution notes — saying it was a no-op and why.
  An unannotated tick asserts the action was performed." This matters for deletion plans
  specifically, where 'removed the tests' and 'there were no tests' have identical end states but
  very different implications for coverage.
  Runs: refactor-p0-dead-code (2026-09-12, third run).
- [×1] Nothing in the repo says an advisory recorded in a plan's `## Review` section must not also
  be copied into `docs/BACKLOG.md` verbatim — this branch stores all six of its advisories twice
  in near-identical prose with no ID linking the pair, so the two copies must be kept in sync or
  diverge. Proposed principle for `docs/CONTRIBUTING_AI.md` (Documentation System): "A review
  advisory has one durable home — `docs/BACKLOG.md`. The plan's `## Review` section records the
  verdict and the *count* of advisories filed, not their text; reproducing the prose in both
  places creates two copies that drift." This would make the finding blocking-or-clean instead of
  ambiguous.
  Runs: refactor-p0-dead-code (2026-09-12, third run).
- [×1] Nothing requires a verification command to be *proven to cover the changed files*, so a
  plan can cite a command that reads none of them and report it green. Both defects found here
  are of that shape: `npm run lint`'s unquoted glob reaches 7 of 137 files, and
  `npm run test:unit`'s `--testMatch` patterns never load `tests/unit/**`, the location of the
  only test the branch modified. Proposed principle for `docs/CONTRIBUTING_AI.md` (Testing):
  "A verification command counts as evidence only for files it demonstrably reads. Before citing
  `npm run lint` or `npm run test:unit` as a task's verification, confirm the changed files appear
  in its file list (`--listTests` for jest, explicit paths for eslint). Shell-glob scripts are
  presumed not to recurse." This would have caught both at execution time rather than at review.
  Runs: ports-layout-consistency (2026-09-14).
- [×1] No rule forbids hand-mirroring a domain type in test/eval fixtures instead of importing
  it, which is why the strongest duplication R2 found could only be advisory. Proposed wording for
  `docs/CONTRIBUTING_AI.md` § Principles & Boundaries: "Test and eval fixtures import the domain
  type they stand in for; they never restate its field list. When a fixture must build a
  structural stub, it is typed against the port (`satisfies`/`: T`) so drift fails type-check
  rather than silently diverging." That would make this class machine-detectable.
  Runs: ports-layout-consistency (2026-09-14).
- [×1] `SUPERPOWERS_INTEGRATION.md` enumerates durable specs (ADRs, domain/feature specs,
  API_SPEC, LLM_CORE_REFACTOR_PLAN, PROMPT_EVAL_FRAMEWORK) — DB_SETUP.md and ARCHITECTURE.md
  are not on the list, so their currency is enforced only by DOCUMENTATION_GUIDE prose; the
  refactor-p0-run-log run's four blocking R4 findings all accumulated in exactly that gap.
  Proposed: add both files to the enumerated list (or a "living layer" companion list with the
  same reconcile duty).
  Runs: refactor-p0-run-log (2026-09-12).
- [×1] Resolved 2026-09-12: YAGNI and DRY are now recorded in `CONTRIBUTING_AI.md`,
  "Principles & Boundaries", so R2 blocks on complexity and on duplication. Kept as the worked
  example of how a rule candidate graduates; drop it once a second entry replaces it.
  Runs: mandatory-plan-review (2026-09-12).
- [×1] Plans that "lift" a helper into `tests/helpers/` should also instruct deleting or
  importing-over the source copy — this run's executor faithfully created the duplicate the
  plan text prescribed. Proposed plan-writing rule (SUPERPOWERS_INTEGRATION § writing-plans or
  the skill): a lift step names the source copy's fate.
  Runs: refactor-p1-legacy-llm-retirement (2026-09-16).
- [×1] The English-only rule does not state whether quoted data is exempt, yet durable specs
  necessarily contain Russian eval/user-message strings and UI copy inside code blocks; each
  review decides the prose-vs-quoted-data boundary ad hoc. Proposed clarification in root
  CLAUDE.md / CONTRIBUTING_AI.md language rules.
  Runs: refactor-p1-legacy-llm-retirement (2026-09-16).
- [×1] A PROPOSED-status ADR can internally conflict (ADR-0013 §7's "AIMessage, no ChatMsg"
  port wording vs its own D-13/§11/INV-CONV-004), forcing the plan to adjudicate the ADR
  against itself. Proposed convention for CONTRIBUTING_AI.md (ADRs): PROPOSED ADRs may carry a
  dated errata note when a later section contradicts an earlier one, so executors cite the
  errata instead of re-deriving the adjudication.
  Runs: refactor-p1-legacy-llm-retirement (2026-09-16).
- [×1] The close-out checklist (plan "Close-out" section) runs `state.mjs --write` but never
  mentions reconciling the hand-written STATE.md "Next" items the plan invalidated — here the
  P2 item still claimed the fixed detector cases PC-0007/SP-0005 "must clear at 3/3 as part of
  the prompt rework" although the plan's zero-wording-change constraint makes that impossible
  and the AC-1322 result records the opposite. Proposed standing close-out step: after
  `--write`, read every hand-written STATE.md claim the plan's outcome falsified and fix it.
  Runs: refactor-p2-prompt-modules (2026-09-16).
- [×1] Endpoint-retiring plans should require a caller inventory cross-check — grep every
  `apiRequest`/fetch method+path in all client apps against the server route table — not a
  per-feature keyword grep; the keyword approach ("recommend") is exactly how a POST /plan
  caller survived the analysis and cost a review round. Proposed for the writing-plans skill
  or CONTRIBUTING_AI.md (process).
  Runs: refactor-p1-legacy-llm-retirement (2026-09-16).
- [×1] Positive result worth codifying: mid-review scope changes handled as an "Extension"
  paragraph in the plan's Global Constraints (ruling + scope + limits, committed before the
  fix) made the fix testable and the review decisive — propose it as the standard mechanism
  for owner-ruling scope extensions during plan execution.
  Runs: refactor-p1-legacy-llm-retirement (2026-09-16).
- [×1] A plan's Global Constraint said "run context is provided by the caller, never mutated
  by nodes" while the same plan's decisions and the shipped code deliberately mutate the
  metrics collector riding in run context (`ctx.metrics.attachBudgetReport`, `finalText`) —
  intent clear from code, contradicted by the constraint's wording; a future reviewer citing
  the constraint could raise the sanctioned accumulator as blocking. Proposed wording for the
  ADR-0013 §3.2 amendment text (already on the escalate list): "run-context identity fields
  (runId, userId, user, now, client, trigger) are caller-provided and immutable inside the
  graph; the `metrics` collector is the one mutable accumulator, written only via its methods."
  Runs: refactor-p3-run-context-commit (2026-09-17).
- [×1] Ticked verification steps can claim evidence that does not exist ("table pasted" with
  no table, a JSON path never written) and nothing makes the checkbox falsifiable. Proposed
  wording for `SUPERPOWERS_INTEGRATION.md` rules of engagement: "A ticked verification step
  must point at its evidence — pasted output in the plan or a file under
  `docs/superpowers/plans/evidence/`; a checkbox whose stated evidence does not exist is not
  done." Related to the ports-layout entry on claimed-vs-real output but distinct: that one
  governs the reviewer's brief, this one the executor's checkbox.
  Runs: refactor-p3-run-context-commit (2026-09-17).
- [×1] A deps interface narrowing what the implementation may use, hiding real needs behind
  `as`-casts: `ConversationRunnerDeps.graph` declares only `{ invoke }` while `clearContext`
  calls `graph.getState(...)` through an unchecked cast. Proposed wording for
  `docs/CONTRIBUTING_AI.md` (code rules section): "A dependency interface declares every
  method the implementation calls; widening a dependency through a type cast instead of
  extending the interface is a review finding."
  Runs: refactor-p4-episode-memory (2026-09-18).
- [×1] A plan's STOP verification notes are hand-typed pass counts ("36/36", "tsc clean"),
  not raw command output — a reviewer cannot tell real evidence from a plausible claim
  without re-executing everything (R3 did, and all matched). Proposed principle for
  `SUPERPOWERS_INTEGRATION.md` § Rules of engagement or `CONTRIBUTING_AI.md`: a STOP
  verification note pastes the command's result lines (or links a CI run), not a count.
  Runs: refactor-p6-facts-and-progress-blocks (2026-09-19).
- [×1] Nothing requires a new eval dataset to be listed in `evals/datasets/README.md`'s
  Datasets table (only BR-EVAL-001..003 exist, none about the catalog), so the missing
  `memory/facts.jsonl` row could only be advisory. Proposed wording (for
  `PROMPT_EVAL_FRAMEWORK.md` §3 or the README header): "Every new
  `<phase-or-category>/<dataset>.jsonl` gets one row in this README's Datasets table in the
  same commit that adds it." Runs: refactor-p6-facts-and-progress-blocks (2026-09-19).
- [×1] Any change to `OpenAiLlmGateway`'s model-wrapping call site should be covered by a test
  proving a `RunMetricsCollector` attached via the invoke config still receives
  `onStart`/`onEnd` for that call — today no test wires the collector to a real `invoke()`.
  Proposed as a `BR-LLM-*` in ADR-0013 §8 or a line in `CONTRIBUTING_AI.md`. Runs: structured-output-fenced-json (2026-09-19).
- [×1] `CONTRIBUTING_AI.md` § ID Conventions lists INV-/BR-/S-/AC- but not `BUG-###`, although
  bug-fix tests already cite `BUG-###` in their names (the de facto pattern R3 accepted).
  Proposed: add "Bugs: BUG-### (`docs/BUGS.md`)" to that list. Runs: structured-output-fenced-json (2026-09-19).
- [×1] `docs/BUGS.md`'s own header ("Do NOT close a bug without a confirmed fix and regression
  test") is an explicit written rule a status line can violate as concretely as a `BR-*`, but the
  blocking-citation list (AC/BR/INV/SUPERPOWERS_INTEGRATION/ADR) excludes it, so a premature
  "Fixed" could only be advisory. Proposed: allow "an explicit rule in a durable doc's own header"
  as a citable source, or promote that rule to a numbered rule. Runs: structured-output-json-object-mode (2026-09-19).
- [×1] When a task's acceptance check is "grep for X returns nothing outside Y", the grep root
  has to be the repository root, or the check has to enumerate every directory the string can
  live in. This run's check was `grep -rn 'AC-AT-' docs/ apps/`, which is narrower than the claim
  it proved — `deploy/` is neither, and the one surviving citation was there, found only because
  a reviewer grepped from the root. A clean result from a hand-picked subset reads exactly like a
  clean result from the whole repo. Proposed as a principle in `docs/CONTRIBUTING_AI.md` beside
  the ID conventions, or as a line in `close-out-review` § What a fix owes.
  Runs: llm-io-audit-trail (2026-09-22).
- [×1] Retiring a plan-scoped id onto a durable one is only safe when the two cover the same
  mechanism, and nothing checks that. `AC-AT-6` bundled two: `llm_calls`/`prompt_blobs` payload
  retention (which BR-LLM-011 governs) and capturing container logs before a deploy recreates the
  containers (which no durable rule covers — `deploy.sh:61-83` implements it, and dockerd's
  json-file log is keyed to the container id, so the loss is silent). A mechanical swap put
  BR-LLM-011 on both halves and the re-run caught it. Proposed, either: mint a rule for the
  deploy-time half in ADR-0013 §8 or a CICD-adjacent note; or, as the general form, a line in
  `close-out-review` § What a fix owes — "before retiring an id onto another, read the target
  rule's own text and confirm it covers the cited behaviour; an id that covers two mechanisms
  needs two targets."
  Runs: llm-io-audit-trail (2026-09-22).
- [×1] A fix may cite a plan step for the *principle* it establishes while applying it at a site
  that step never enumerated — here, Task C Step 4 named two item classes and stated "a durable id
  or the behaviour itself is the better citation", and the `deploy.sh` fix applied that sentence
  somewhere else. The reviewer judged it fair and did not raise it, but nothing says whether a
  citation is held to the letter of what a step enumerated or to the principle it sets. Worth one
  sentence in `close-out-review` § What a fix owes if the stricter reading is ever wanted.
  Runs: llm-io-audit-trail (2026-09-22).
- [×1] The owner's rule "real workout = `completed` with ≥1 logged set" (2026-09-24) is enforced by code but lives only in `BUGS.md` BUG-031 and a port JSDoc. Proposed `BR-TRAINING-0xx` in `docs/domain/training.spec.md`: "Recent training history and days-since-last-workout consider only real workouts: status `completed` with at least one logged set." Needs owner approval (durable spec). Runs: coach-baseline 2026-09-25 (R4).
- [×1] A plan's Global Constraint "flag off must be today's behaviour" carries no AC/BR/INV id, so R3 could report a flag-off regression (commit now carries `compactReason` forward) only as advisory. Proposed for `SUPERPOWERS_INTEGRATION.md` or `CONTRIBUTING_AI.md`: "A feature flag's off state must be proven unchanged by at least one test per changed node; a plan that states a flag-off invariant gives it an AC id."
  Runs: transition-handoff (2026-09-25).
- [×2] Frozen prompt versions (`phases/*/vN.ts`, pinned by AC-1321 snapshots) are copied whole by convention, which conflicts with DRY as written. Proposed for `CONTRIBUTING_AI.md` "Principles & Boundaries": "DRY exception: a new prompt version under infra/ai/prompts/phases/ is a full copy of its predecessor; frozen versions are never refactored to share code with the current one." (+ load-plan 2026-10-01)
  Runs: transition-handoff (2026-09-25).
- [×1] When a fix commit reverts an approach (here embedding under Jest), nothing requires checking that what the abandoned approach changed (dropping the `embedBatch` call, a "because of Jest" comment) was reverted too. Proposed for `CONTRIBUTING_AI.md`: "A fix that abandons an approach reverts every change that approach made."
  Runs: transition-handoff (2026-09-25).
- [×1] Every model-facing module whose text reaches a run's request is stamped in
  `promptVersions` (a BR-LLM beside BR-LLM-008, ADR-0013 §5). The gap note already breaks it;
  now-line-last broke it for NOW.
  Runs: now-line-last (2026-09-27).

- [×1] Neither ADR said whether a model call that is not conversational and has no run (speech-to-text,
  an eval judge) must go through `getModel()`/`LlmGateway`. Proposed INV-LLM-0xx in ADR-0013 §11: "Every
  model invocation obtains its client through `infra/ai/model.factory` by profile; exceptions require an
  ADR amendment." (This run resolved it for STT by the ADR-0013 §7 amendment of 2026-09-27.)
  Runs: voice-transcription (2026-09-27, R1).
- [×1] The DRY mandate does not say whether adding another copy of an already-duplicated sequence is a
  violation or inherited debt. Proposed for `CONTRIBUTING_AI.md` "Principles & Boundaries": "DRY applies to
  the new copy: code that adds another instance of an existing duplicated sequence is a violation even when
  the earlier copies predate the branch; the fix extracts the shared helper and uses it at all sites the
  branch touches."
  Runs: voice-transcription (2026-09-27, R2).
- [×1] Existing feature specs carry `**Status**:` / `x-status` lines (FEAT-0003, 0006, 0010) although the
  Status layer forbids progress markers in durable specs, and a new spec copied the pattern. Proposed for
  `docs/DOCUMENTATION_GUIDE.md` § Feature Spec: "A feature spec has no Status/x-status line; delivery state
  lives only in the plan header and STATE.md" (legacy FEAT files → one-time cleanup).
  Runs: voice-transcription (2026-09-27, R4).
- [×2] Owner-requested changes made after a review run and recorded only as Decisions (D-lines) have no task, AC or
  verification slot, so they fall outside rule 2's "each task" wording. Proposed for `docs/CONTRIBUTING_AI.md`: "Every
  code commit on a plan branch belongs to a plan task that cites its AC and verification command; a change added after
  planning gets a new task entry, not only a D-line."
  Second run (R4): a recorded decision that changes plan-specified behaviour (the frozen i0 prompt, check-in and
  Reported-today lines, D12/D13) left § 1 and § 3 of the plan describing the old behaviour while Tasks 6a/6b had no
  AC. Proposed: "a recorded decision that changes plan-specified behaviour amends the plan section, or adds the task
  with its AC and verification command, in the same commit."
  Runs: voice-transcription (2026-09-27, R3 run 3), coach-simplification-i1 2026-10-04 (R4).
- [×1] `SUPERPOWERS_INTEGRATION.md` rule 3 (rule-meaning changes are owner-level "without exception") has no written carve-out for an explicit owner autonomy order; it lives only in memory. Proposed: "Under an explicit owner autonomy order for a named bug or plan, a durable-spec amendment recording the shipped rule is allowed if it is dated, marked 'decided without the owner, reversible', and listed in the STATE handoff." Without it R1 must either block every autonomous plan or ignore "always blocking". Runs: fact-provenance R1 (2026-09-27).
- [×1] "A model call added to the reply path (anything inside prepare/compact) states its latency cost in the plan and the ADR, or is moved off the path" — proposed for `CONTRIBUTING_AI.md` Principles & Boundaries; today no rule lets a reviewer block on it. Runs: fact-verification R3 (2026-09-28).
- [×1] "Tool-result strings are frozen per tool → bump `TOOL_OUTCOME_FORMAT_ID`" lives only in
  `docs/CONTRIBUTING_AI.md:141` and an `outcome.ts` comment and has never been applied. Make it
  binding (ADR-0013 §4.4 / BR-LLM-*: "any change to a tool's rendered result text bumps
  `TOOL_OUTCOME_FORMAT_ID` and re-freezes the L1 baselines") or drop it. Runs: set-kind (2026-09-29, R1).
- [×1] BR-LLM-008 ("any wording change creates a new version file") is written for `PromptModule`;
  whether context blocks follow it is unstated (set-kind and BUG-030 changed v1 blocks in place).
  Proposed ADR-0013 §5.2 amendment either way. Runs: set-kind (2026-09-29, R1).
- [×1] Every plan decision (D#) that changes runtime behaviour should name at least one AC — D7's
  auto-close path had no AC, so its missing test could not be blocking. Proposed for
  CONTRIBUTING_AI.md. Runs: set-kind (2026-09-29, R3).
- [×1] BACKLOG.md holds many `[x]` entries against SUPERPOWERS_INTEGRATION § Backlog rule 4.
  Proposed for the `backlog` skill: "a delivered entry is deleted in the delivering commit; a
  partially delivered entry keeps only its open points plus a one-line pointer to the plan".
  Runs: set-kind (2026-09-29, R4).
- [×1] A closed value set (enum/union) should be declared once as a domain Zod schema, types and
  tool/API schemas derived from it; only the DB `pgEnum` may restate it with a pointer. The rule
  lives only in a comment (`types.ts:197-198`). Proposed for CONTRIBUTING_AI.md "Principles &
  Boundaries". Runs: set-kind (2026-09-29, R2 run 2).
- [×2] Nothing says which code-map docs (ARCHITECTURE.md file tree, MANUAL_TEST_PLAN.md tool list, (+ load-plan 2026-10-01)
  ADR table rows) a change adding a prompt block, tool or prompt version must update. Proposed for
  `CONTRIBUTING_AI.md`: "A change that adds a prompt block, tool or prompt version updates the
  ARCHITECTURE.md file map and the MANUAL_TEST_PLAN.md tool list in the same PR, or logs the drift
  in BACKLOG.md." Runs: load-facts (2026-09-29, R4).
- [×1] Evidence rows need the SHA the command was actually run at. A single "evidence SHA" commit that fills every row with the head SHA makes red-phase evidence unverifiable (every T2 red row cited the fix commit `880335e0`, where the repros no longer exist). Proposed wording for the Evidence convention in `docs/ORCHESTRATION.md` / `SUPERPOWERS_INTEGRATION.md`: "Red-phase evidence cites the red-test commit; green-phase evidence cites the fix commit." Runs: retro-timestamps 2026-09-30 (R3).
- [×1] A branch whose code contradicts a durable spec may merge only after the owner approves the listed amendment
  (here ADR-0013 § 3.4: user facts in block 1 as `# Profile`, `memory: 'workout'` as a per-phase message shape). The
  plan listing the amendment under its durable-spec section is not an approval. See the Blind spots entry on code
  that departs from a durable rule (×5). Proposed for `SUPERPOWERS_INTEGRATION.md`. Runs: coach-simplification-i1 2026-10-04 (R1).
- [×1] Deleting a flag deletes its branches in the same change; a flagged branch in an owner-gated area is wired
  unconditionally, or the deletion is escalated to the owner. Here the `LOAD_PLAN_*` flags went but summariser v7 /
  verifier v2 became unreachable, changing the facts pipeline on deploy. Proposed for `CONTRIBUTING_AI.md`
  Principles. Runs: coach-simplification-i1 2026-10-04 (R2, R3).
- [×1] A spec a task implements must be committed; gitignored evidence may be cited but is never the only spec. The
  only full spec of I1 Tasks 6a/6b lived in a gitignored `data/` file. Proposed for `SUPERPOWERS_INTEGRATION.md`.
  Runs: coach-simplification-i1 2026-10-04 (R4).
- [×1] A plan that commits a design/spec file next to its own as-shipped sections must say which wins on divergence, and
  must not point at a spec the code does not follow (I1's header said the spec "is the spec the code follows" while the
  code diverged). Proposed for `SUPERPOWERS_INTEGRATION.md`. Runs: coach-simplification-i1 2026-10-04 pass 2 (R4).
- [×2] R1: "A (D) decision that changes domain behaviour visible in stored data is recorded as an owner-gated BR candidate, not only in the plan" — CONTRIBUTING_AI. (plan-and-tool-fixes 2026-10-04; run 3 R4 from the other side: passes 1–2 rated the weight-0 BR gap advisory, pass 3 rated the same class blocking under rule 1 — proposed for r4-documentation.md: "A rule that changes stored data and has no BR-* is blocking under rule 1; the fix path is owner escalation (rule 3).")
- [×1] R4: "Close-out removes or updates every BACKLOG/BUGS entry the plan's tasks cite as their source before `Status: done`" — SUPERPOWERS_INTEGRATION § Status layer. (plan-and-tool-fixes 2026-10-04)
- [×1] R4: "A backlog entry may cite only evidence already recorded in the plan; trims that depend on a pending step are made when that step is recorded" — SUPERPOWERS_INTEGRATION § Backlog. (plan-and-tool-fixes run 2, 2026-10-04)
- [×1] R4: "A task that supersedes an earlier task of the same plan marks the earlier task, its live-check step and any review advisory or owner-gated item about it as superseded, in the same commit" — SUPERPOWERS_INTEGRATION § Status layer. (plan-and-tool-fixes run 3, 2026-10-05)
- [×1] R4: rule 7 has no severity split between stale prose in durable docs and stale code comments in ports/schema; proposed: "doc comments on ports and schema are documentation under rule 7". (claude-runtime-r1-workout round 6, 2026-12-06)
- [×1] R4: "A doc sentence that states a code convention as enforced ('never', 'always') names the check that enforces it (lint rule, test, CI step), or is phrased as a convention" — CONTRIBUTING_AI. (claude-runtime-r1-workout round 7, 2026-12-09)
- [×1] R3: a domain term used by a rule ("the fact's own review interval") has no written definition, so a reviewer cannot tell a defect from a design (resolved on the branch by D40, a stored interval). (claude-runtime-r1-workout round 7, 2026-12-09)
- [×1] R1: SUPERPOWERS rule 3 does not say whether a standing owner goal order that delegates decisions counts as owner approval for a durable-meaning change; proposed: "it counts only if the plan records the order (date, scope) in its Decisions and tags each change taken under it; it never covers push, merge, deploy or product-scope calls." (claude-runtime-r1-workout round 8, 2026-12-09)
- [×1] R4: "A business rule is stated in full only in its BR-*; other durable docs cite the BR id and name the implementing code without restating the formula" — CONTRIBUTING_AI (a rule restated in three docs drifted in one of them in the commit that rewrote it). (claude-runtime-r1-workout round 8, 2026-12-09)
- [×1] R3: "State held for later emission is flushed on every exit, including errors and aborts; a change that adds holding adds a failure-path test" — CONTRIBUTING_AI. (claude-runtime-r1-workout round 8, 2026-12-09)
