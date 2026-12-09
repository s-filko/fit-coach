FEAT-0004 Telegram Onboarding Start

> Rewritten 2026-12-06 to the code (ADR-0014). Retired 2026-12-06 and not reused: S-0011 as defined here (upsert
> returns `{ id }`; FEAT-0003's S-0011 is a different, also retired, scenario), S-0012, S-0014, S-0016, S-0017,
> AC-0012, AC-0013, AC-0014 — the fixed welcome text, its length limits, the "there" name fallback, the internal-id
> responses and the `profileStatus`-branching route (BR-AI-001/002, BR-USER-003, all retired). Superseded by S-0130,
> S-0131, AC-1427.

User Story

As a Telegram user, I want a greeting from my coach after pressing Start, so that I understand who I am talking to and
what happens next.

Scenarios
• S-0130: Given a Telegram user without an account presses Start, When the bot handles `/start`, Then it upserts the user (POST /api/bot/user, profileStatus='registration') and sends `hi` to POST /api/bot/chat; the turn runs in onboarding mode and the coach introduces itself, greets the user by name when the name is known (otherwise asks for it early) and starts collecting the missing profile fields [BR-USER-004][BR-CONV-019]
• S-0131: Given a registered user with a complete profile presses Start, When `/start` is handled, Then the upsert leaves the user unchanged and the `hi` turn runs in coach (or workout) mode like any other message [BR-USER-001][BR-CONV-019]

Acceptance Criteria
• AC-1427: The `/start` reply is the coach's reply to `hi`, sent as Telegram HTML; an empty reply is suppressed (nothing sent); a failure answers the bot's error text for the code in the user's language

API Mapping
• POST /api/bot/user → IUserService.upsertUser (FEAT-0001)
• POST /api/bot/chat → ConversationRunPort.run (FEAT-0003)

Domain Rules Reference
• BR-USER-001, BR-USER-004 from docs/domain/user.spec.md
• BR-CONV-019 from docs/domain/conversation.spec.md

Notes
- The greeting is written by the model under the onboarding prompt (`infra/ai/prompts/agent/onboarding.ts`); the bot
  holds no greeting text.
