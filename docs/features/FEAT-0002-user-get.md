FEAT-0002 Get User

> Retired 2026-12-06 with all its IDs, not reused: `GET /api/bot/user/:id` was deleted (ADR-0014 Decision 9) — no
> client called it, and bot routes no longer name users by internal id (BR-USER-029). Retired: S-0005, S-0006, S-0007,
> AC-0003, AC-0004; the domain rule it implemented, BR-USER-002, is retired in docs/domain/user.spec.md. The web app
> reads the authenticated user's profile through `GET /api/app/profile` (API_SPEC § 4.1).
