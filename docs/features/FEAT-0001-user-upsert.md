FEAT-0001 User Upsert

> Rewritten 2026-12-06 to the code (ADR-0014). Retired 2026-12-06 and not reused: S-0001, S-0002, AC-0001 (the
> response carried the internal user id — superseded by S-0123, S-0124, AC-1424; no internal id leaves the server).

User Story

As the Telegram bot, I want to register the sender by provider identity so that its later messages (sent by Telegram
id) reach the right user, and I want the stored profile language for my own fixed texts.

Scenarios
• S-0123: Given no user exists for (provider, providerUserId), When upsert is called, Then the user is created with profileStatus='registration' and the given provider metadata, and 200 `{ data: { languageCode } }` is returned (the language from the body, or null) [BR-USER-001][BR-USER-004][BR-USER-007]
• S-0124: Given a user exists for (provider, providerUserId), When upsert is called, Then the user is returned unchanged — no body field overwrites it — and 200 carries its stored profile language [BR-USER-001][BR-USER-017][BR-USER-030]
• S-0003: Given missing API key, When upsert is called, Then 401 is returned
• S-0004: Given invalid API key, When upsert is called, Then 403 is returned

Acceptance Criteria
• AC-1424: 200 `{ data: { languageCode: string | null } }`; no internal id in the response [BR-USER-029]
• AC-0002: 401/403 error envelope `{ error: { message } }`

API Mapping
• POST /api/bot/user → IUserService.upsertUser (API_SPEC § 2.1)

Domain Rules Reference
• BR-USER-001, BR-USER-004, BR-USER-007, BR-USER-017, BR-USER-029, BR-USER-030 from docs/domain/user.spec.md
