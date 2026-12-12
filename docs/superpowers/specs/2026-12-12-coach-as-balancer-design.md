# Coach as Balancer — training plan, muscle balance, gym equipment

- Status: draft (design discussion with the owner, 2026-12-12; decisions D1–D16 accepted by the owner)
- Scope: what the plan is, how the coach composes each workout, what is stored vs computed, gym equipment and
  personal exercises, the Mini App Start button and Plan tab.
- Not yet touched: ADRs, BRs, `API_SPEC.md`, the functionality inventory. Changes there go through planning with
  owner approval.

## Problem

- The program stores session templates A/B/C as fixed exercise lists. They take part in no decision the coach
  makes: the user skips, shortens and swaps exercises, so the templates either get followed blindly or go stale.
- The Mini App "Start workout" button creates an empty `planning` session that nobody fills (the old `recommend`
  endpoint is gone). The coach's `start_workout` then refuses exercises for a prepared session, so the workout
  begins with no plan at all.
- Preferences ("discomfort on this machine", "alternate rows between two machines") live as free-text facts with no
  link to an exercise or machine; whether the coach applies them depends on the model.
- Weights are compared across different machines for the same movement (lever vs cable row), and the coach invents
  weight increments a machine does not have.

## Principle

Every piece of context must serve a decision the coach makes; anything that serves none is removed. Store only
what cannot be computed (the plan's intent, the user's attitude to exercises and machines); compute the rest from
logged sets so it cannot drift from reality.

## Decisions (2026-12-12)

- **D1 — The coach is a balancer.** Before each workout it weighs the plan against what was actually done and
  composes the session for today. The split is a guide, not a schedule; an incomplete session shifts the balance,
  it does not break anything.
- **D2 — The plan is intent.** Goal, split rule, priorities, constraints, weekly volume targets per muscle group.
  No exercise lists.
- **D3 — Balance measure.** Hard (working) sets per muscle group per week; warm-up sets do not count; a set counts
  1.0 for a primary muscle and 0.5 for a secondary one (fractional counting). Computed by code and handed to the
  coach as a ready table.
- **D4 — Day choice by recovery.** A per-muscle recovery estimate computed by code from time since the last load
  and that load's volume. The user's own report (soreness, fatigue) overrides the estimate.
- **D5 — Progress is per exercise on one machine.** Tonnage (weight × reps × sets), total reps for bodyweight
  exercises, best set and records, compared with earlier performances of the same exercise on the same machine.
- **D6 — Repertoire first.** The coach picks exercises the user has done (history gives weights and records to
  beat, and the equipment is known to exist in that gym). A catalog exercise the user never did is introduced
  deliberately, not by default.
- **D7 — Store vs compute.** Stored: plan intent, attitude to exercises and machines, machines. Computed: coverage,
  recovery, repertoire, progress.
- **D8 — A machine is its own entity in a gym.** Names (the user's own names included), type (lever, cable,
  selectorized, plate-loaded), weight stack and increments, per-side vs total, exercises done on it, notes and
  attitude, photos. Each logged set references the exercise and, when known, the machine. Muscle balance counts by
  exercise; progress and weight recommendations count within one machine. A photo sent to point at a machine is not
  classified by the model: the coach shows photos of candidate machines and the user picks.
- **D9 — Start button.** The Mini App "Start workout" starts the coach directly, with no questionnaire. Gym and
  machine are inferred from history; the coach asks only on a real ambiguity (several active gyms, several machines
  used for that movement). A gym the user stopped visiting is no longer active and is never asked about. The plan
  appears in the app, the explanation in the chat.
- **D10 — Proposal with assumptions and a reason.** The coach proposes a concrete session under assumptions taken
  from history (usual duration, gym, machines) and says what can be adjusted. Each proposal carries a one- or
  two-sentence reason that cites the computed coverage and recovery numbers (last session, days since a muscle was
  trained), never a recollection the data does not back.
- **D11 — Plan tab.** Intent on top; below it, muscle groups grouped by split half, each with a recovery "battery"
  (full = recovered, nearly empty = fatigued), sorted by recovery; weekly volume shown as small "done / target"
  numbers. Exact visuals are settled at design time.
- **D12 — Split rule.** The split is a rule in the plan (here: upper and lower are not mixed in one session). The
  coach first picks the half, then muscles within it. Tie-break when both halves are about equally recovered (below
  a threshold tuned on real data): larger weekly deficit, then alternation from the last session, then one proposal
  with the other half named in one line. Core is neutral and fits either half. The coach departs from the rule only
  on the user's explicit request and says so.
- **D13 — Existing programs.** Existing programs are rebuilt by the coach into the new shape (intent, split rule,
  weekly targets); session templates are removed. Exercises from templates are not lost: the ones actually
  performed are in the repertoire from history.
- **D14 — Facts migration (owner-approved).** `exercise_preference` and `exercise_dislike` move to the attitude on
  an exercise or machine; `equipment` moves to the gym's machines; `physical_constraint` stays a fact (it is about
  the body; a machine-specific discomfort is a machine note); other categories are unchanged. A one-off job maps
  existing facts; a fact that cannot be mapped unambiguously stays a fact. The mapping list is shown to the owner
  before it runs.
- **D15 — Personal exercises and new machines are rare.** Default assumption: the user means something already
  known. Order: search the catalog and the user's personal exercises; check whether it is a known movement on a
  specific machine (then a machine, not an exercise); for a new name, first assume an alias of a known machine
  (with one known machine for that movement in that gym, it is an alias); with several candidates, ask and show
  their photos. Something new is created only after the user's explicit yes. A personal exercise has the same shape
  as a catalog one (`exercises.user_id`, already present per ADR-0012), muscle groups with involvement are
  mandatory, and it is visible only to its owner. Duplicates can be merged together with their set history.
- **D16 — Photos.** When a machine or personal exercise is created, the coach asks once for a photo (skippable). The
  photo is an identification card for the user and material for later human review of catalog candidates; the
  machine type is not guessed from it. A photo of the weight stack is read by the model (numbers vs kg, kg vs lb,
  add-on weights), confirmed by the user and stored as a list of weights. Photos are stored by the server (Telegram
  download links expire), are visible only to the account owner and reviewers, and the first request states this.

## Delivery order

Photos (D16) are the last stage of the plan that introduces machines (D8); the core (sets on machines, coverage,
recovery, proposals) is verified with the owner first.

## Open questions

- Sets logged before machines existed: attach to a machine retroactively when the user used a single machine for
  that movement in that gym, or leave them machine-less.
- Progress direction for counterweight-assisted exercises (Gravitron: less assistance is progress), BUG-056.

## Related

- Bugs addressed: BUG-049 (invented equipment increments), BUG-056 (Gravitron direction), BUG-061 (per side vs total
  on plate-loaded machines), BUG-062 (history claimed absent, then quoted).
- ADR-0012 (catalog vector search; personal exercises foreseen).
- Backlog candidate: a review screen for catalog candidates from personal machines and exercises (needs data from
  more than one user).
