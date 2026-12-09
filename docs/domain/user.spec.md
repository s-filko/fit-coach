Domain: User (identified by `id`; an account is (provider, providerUserId) in `user_accounts`)

> Updated 2026-12-06 (owner decision 2026-12-06, ADR-0014). Retired 2026-12-06 and not reused: BR-USER-002 (public
> read by id — `GET /api/bot/user/:id` deleted), BR-USER-003 (unknown user id → 404 — superseded by BR-USER-029),
> BR-USER-006 (language change incl. system-proposed switches — superseded by BR-USER-030).
> **Specified, not implemented:** the extended registration model (FEAT-0007) — INV-USER-002…009, BR-USER-008,
> BR-USER-011, BR-USER-013…016, BR-USER-018…028 — is planned behaviour (`docs/BACKLOG.md`: implement or retire,
> owner); the schema stores profileStatus `registration` | `complete` only. The current implementation is described by
> INV-USER-010…012 and BR-USER-029…031.

Terms
	• ProfileStatus (current implementation): `registration` (default) | `complete`; the coach mode is `onboarding` until it is `complete` [BR-CONV-019]
	• Required fields (current implementation, `REQUIRED_FIELDS`): age, gender, height, weight, fitnessLevel, fitnessGoal

Invariants
	• INV-USER-001: A user is uniquely identified by (provider, providerUserId) (unique constraint on `user_accounts`)
	• INV-USER-002: profileStatus ∈ { 'registration','onboarding','planning','active' }
	• INV-USER-003: profileStatus in {'planning','active'} implies registration fields are present and explicitly confirmed: goal, sex, dateOfBirth, height, weight, fitnessLevel, healthRestrictions, trainingLocation, equipmentPresent, availability
	• INV-USER-007: If all required registration fields are present and profileStatus='registration', the system must request confirmation before switching to 'onboarding' (confirmation is derived, not stored)
	• INV-USER-004: derived age (from dateOfBirth) is an integer in range [6..100]
	• INV-USER-005: height is an integer centimeters value in range [80..250]
	• INV-USER-006: weight is an integer kilograms value in range [20..250]
	• INV-USER-008: While profileStatus='active', user-initiated edits do not change profileStatus; updates persist only after explicit confirmation
	• INV-USER-009: profileStatus='planning' requires an unarchived WorkoutPlan with approvedAt=null; profileStatus='active' requires an unarchived WorkoutPlan with approvedAt≠null [INV-TRAINING-001][INV-TRAINING-002]
	• INV-USER-010 (current implementation; the planned statuses are INV-USER-002): profileStatus ∈ { 'registration', 'complete' }; a new user starts in 'registration'
	• INV-USER-011 (current implementation; planned: INV-USER-003, INV-USER-007): profileStatus becomes 'complete' only through `complete_registration`, which refuses while a required field is missing and names the missing ones
	• INV-USER-012 (current implementation; planned: INV-USER-004…006, BR-USER-016, BR-USER-019): stored profile values pass the field validators (`registration.validation.ts`): age 10–120 (rounded to an integer), height 100–250 cm, weight 20–300 kg, gender male|female, fitnessLevel beginner|intermediate|advanced, fitnessGoal 1–100 chars in the user's own words; an invalid value is not stored and the tool reply names it with its hint
Business Rules
	• BR-USER-001: Upsert returns the existing user unchanged when the account is registered; otherwise it creates the user [INV-USER-001]
	• BR-USER-004: Upsert initializes profileStatus to 'registration'
	• BR-USER-006a: Timezone (IANA, e.g. "Europe/Berlin") is optional and nullable, stored through `save_profile`'s `timezone` field (validated) in any mode; used in all date/time rendering; dates render in UTC while none is stored (amended 2026-12-06: `save_timezone` merged into `save_profile`)
	• BR-USER-007: Upsert stores the provider metadata given on creation (username, firstName, lastName, languageCode); a later upsert does not update it
	• BR-USER-009: Clarify ambiguous values/units before persisting; only store when unambiguous [BR-AI-005]
	• BR-USER-010: Registration data is persisted incrementally; flow resumes after interruption
	• BR-USER-012: During registration, later user updates override earlier values (last-write-wins in session)
	• BR-USER-017: Provider metadata updates on upsert must not override user-provided profile fields; provider data is stored separately
	• BR-USER-008: Cross-phase extraction — collect any missing registration/onboarding fields whenever they appear (registration, planning, active); do not re-ask once captured
	• BR-USER-011: Switching to 'onboarding' requires showing a full registration profile summary and explicit confirmation
	• BR-USER-013: Post-activation edits: show current profile, propose changes, save only after confirmation
	• BR-USER-014: Data extraction prompts happen only while profileStatus='registration' or during explicit edit; however passive updates (from conversation context) may still refresh stored data in planning/active without extra prompts
	• BR-USER-015: While profileStatus='active', user-initiated edits do not change profileStatus; show an updated summary and persist changes only after explicit confirmation; on cancel/unclear, keep existing data
	• BR-USER-016: Normalize stored profile values to English enums and metric units; accept inputs in any language/units
	• BR-USER-018: Registration required fields: goal, sex, dateOfBirth, height, weight, fitnessLevel, healthRestrictions, trainingLocation, equipmentPresent, availability
	• BR-USER-019: Normalize enums to English: goal (weight_loss|muscle_gain|body_toning|endurance|general_health), sex (male|female|other), fitnessLevel (beginner|intermediate|advanced), trainingLocation (home|gym|outdoors); fields are nullable until collected
	• BR-USER-020: Equipment model supports equipmentPresent[] (normalized; 'none' allowed) and optional equipmentUnavailable[]; Registration requires equipmentPresent (can be 'none')
	• BR-USER-021: Availability shape is { daysPerWeek: 1..7, sessionDurationMinutes: 15..180 } and is required for registration
	• BR-USER-022: HealthRestrictions is a string[]; accept 'none' for no restrictions
	• BR-USER-023: dateOfBirth is mandatory for registration; age is always derived from dateOfBirth
	• BR-USER-024: After registration confirmation, set profileStatus='onboarding'; begin optional extended questions
	• BR-USER-025: Onboarding questions are optional; user may answer or say 'skip'
	• BR-USER-026: Transition to 'planning' occurs when onboarding is completed or explicitly skipped; optional data must not block handoff
	• BR-USER-027: Plan approval sets profileStatus='active', records planApprovedAt, and surfaces next workout [BR-TRAINING-003]
	• BR-USER-028: Replan requests from an active user reset profileStatus='planning', archive the previous plan, and create a new WorkoutPlan with approvedAt=null [BR-TRAINING-046] (pointer updated 2026-12-06: the rule cited the retired BR-TRAINING-001/004/005; today `save_plan` archives the user's other active plans, BR-TRAINING-046, and a workout start follows BR-TRAINING-054)
	• BR-USER-029: Bot routes name the user by Telegram id; the server resolves it with `findByProvider('telegram', id)` and never trusts a user id from a request body (bodies are strict) — an unregistered Telegram id answers 404 `USER_NOT_FOUND`; no internal id leaves the server
	• BR-USER-030: The profile language (`ru` | `en`) changes only on the user's explicit request, through `save_profile`'s `language` field; upsert's `languageCode` seeds it only on creation [BR-AI-003]
	• BR-USER-031 (current implementation; planned: BR-USER-008, BR-USER-014): `save_profile` is available in every coach mode; profile fields the user states are stored when stated and are not asked again once stored
Ports
	• IUserService (USER_SERVICE_TOKEN): upsertUser(input): User [BR-USER-001][BR-USER-004]; getUser(id): User | null; findByProvider(provider, providerUserId): User | null [BR-USER-029]; updateProfileData(id, data): User | null [INV-USER-012]; isRegistrationComplete(user) / needsRegistration(user): boolean [INV-USER-010]
	• UserRepository (USER_REPOSITORY_TOKEN): findByProvider [INV-USER-001]; create(data) [INV-USER-001][BR-USER-004]; getById(id); updateProfileData(id, data)
	• IUserFactsService (USER_FACTS_SERVICE_TOKEN): facts lifecycle — see ADR-0009 and BR-CONV-026
Rules: One file per domain (≤ 50 lines). Must match apps/server/src/domain/user/ports/.
