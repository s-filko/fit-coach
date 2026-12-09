# FEAT-0006: Registration Data Collection

> Rewritten 2026-12-06 to the Claude Agent SDK runtime (ADR-0014). The JSON-mode `RegistrationService` / `PromptService`
> / `LLMService` design this file used to describe was deleted; it is in git history only. Retired 2026-12-06 and not
> reused: this file's AC-0033 (values stored as English enums and metric integers — superseded by AC-1428; FEAT-0007's
> AC-0033, a planned criterion, is a separate definition and stays). The extended registration of FEAT-0007 is
> specified but not implemented.

## User Story

As a new user, I want to complete registration through a natural conversation in my language, so that the coach can
build a training plan for me.

## Behaviour

- While `profileStatus` is not `complete`, every turn runs in **onboarding mode** [BR-CONV-019] with the onboarding
  prompt (`infra/ai/prompts/agent/onboarding.ts`), a `<context>` listing what is already collected and what is still
  missing (and the name when known), and the tools `save_profile`, `complete_registration`, `manage_fact`,
  `list_facts` [INV-CONV-008].
- Required fields: age, gender, height, weight, fitnessLevel, fitnessGoal (`REQUIRED_FIELDS`); validation and ranges
  per INV-USER-012. `save_profile` stores every valid field in one write and names each invalid one with its hint.
- When nothing is missing the coach shows a confirmation summary and, after the user confirms, calls
  `complete_registration`, which sets `profileStatus='complete'` — refused, naming the missing fields, while one is
  missing [INV-USER-011]. The next turn runs in coach mode; the onboarding session closes on the mode change
  [BR-CONV-020].

## Scenarios

### S-0025: No Re-asking Captured Fields
**Given** age already stored **When** the user mentions age again **Then** the coach acknowledges it and does not ask for age again [BR-USER-005][BR-USER-031]

### S-0026: Batch Field Extraction
**Given** the user states several fields at once **When** processed **Then** all valid fields are stored by one `save_profile` call and only the missing ones are asked [BR-USER-010][BR-USER-031]

### S-0029: Incomplete Data Prevents Completion
**Given** a required field is missing **When** `complete_registration` is called **Then** it is refused naming the missing fields and `profileStatus` stays `registration` [INV-USER-011]

### S-0030: Explicit Confirmation Required
**Given** all required fields are stored and the user confirms the summary **When** `complete_registration` runs **Then** `profileStatus='complete'` and the next turn runs in coach mode [INV-USER-011][BR-CONV-019]

### S-0034: Extraction in Every Mode
**Given** any mode **When** a message states a profile field **Then** the coach stores it with `save_profile` and does not ask for it again [BR-USER-031]

### S-0036: Durability After Restart
**Given** a server restart during registration **When** the user continues **Then** the stored fields remain and the `<context>` of the next onboarding session lists them as collected [BR-USER-010]

### S-0037: Last-Write-Wins
**Given** the user changes a stored value **When** the new value is valid **Then** it overrides the old one and the reply states what was saved [BR-USER-012]

## Acceptance Criteria

- **AC-0018**: Registration never regresses to earlier questions unless the user edits a value
- **AC-0019**: Re-mentioning a stored field does not reset the flow
- **AC-0023**: Missing fields are captured whenever they appear, in any mode, once
- **AC-0024**: An ambiguous input triggers one concise clarification before anything is stored [BR-USER-009][BR-AI-005]
- **AC-0025**: Registration progress is durable; a restart preserves stored fields
- **AC-1428**: Input in any language and wording is accepted; gender and fitnessLevel are stored as English enums, height in cm and weight in kg (one decimal), age as an integer, fitnessGoal in the user's own words [INV-USER-012]

## API Mapping

- POST /api/bot/chat (onboarding mode) → `save_profile` / `complete_registration` (`infra/agent/tools/profile-tools.ts`, `infra/agent/ops/profile.op.ts`) → `IUserService.updateProfileData`

## Domain Rules Reference

- BR-USER-005 (defined in this file): never re-ask already captured fields
- `docs/domain/user.spec.md`: INV-USER-001, INV-USER-010..012, BR-USER-009, BR-USER-010, BR-USER-012, BR-USER-031
- `docs/domain/conversation.spec.md`: BR-CONV-019, BR-CONV-020, INV-CONV-008
