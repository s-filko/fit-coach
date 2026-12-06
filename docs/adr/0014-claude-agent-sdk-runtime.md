# ADR 0014: Claude Agent SDK Runtime

**Status**: PROPOSED (owner decision pending)
**Date**: 2026-12-06
**Plan**: `docs/superpowers/plans/claude-runtime-r1-workout.md` (decisions D1–D33)
**Proposal**: `docs/superpowers/specs/2026-11-29-claude-runtime-rewrite-proposal.md`
**Would supersede**: ADR-0007 (LangGraph migration), ADR-0010 (conversation thread summarization), ADR-0013 (LLM core
target architecture)
**Would partly supersede**: ADR-0001 (AI system integration via LangChain — the integration layer), ADR-0005
(conversation context — the storage and phase model), ADR-0011 (training tool execution hardening — the executor; its
domain-side guards stay)

---

## Context

The coach ran on a LangGraph state graph over an OpenAI-compatible model layer: five stored phases with a transition
matrix, a checkpointed `messages` channel as memory, episode compaction with a summariser and a fact verifier, token
budgets, a course check, prompt-cache attribution, and per-provider adaptation (structured-output modes, reasoning
knobs, cache breakpoints). The proposal measured the cost: the LLM layer was more than half of the server code, up to
four sequential model calls ran before a reply, and most recorded bugs were in that layer (proposal § 3, § 4).

The owner's goal (2026-12-06): simpler and more reliable, on the Claude Agent SDK, with every existing function kept
(`docs/superpowers/specs/2026-12-06-functionality-inventory.md`) and no backward compatibility required for internal
shapes.

## Decision

1. **One SDK `query()` per coach turn**, inside the existing `POST /api/bot/chat` (D2). The agent binary is the one
   bundled with the pinned `@anthropic-ai/claude-agent-sdk` (D6). No warm pool, no subagents on the reply path.
2. **Auth is the owner's personal subscription token** (`CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`) with a
   dedicated, never logged-in config directory (`COACH_AGENT_CONFIG_DIR`), the same locally and on the server (D1).
   A missing token fails the boot.
3. **The mode is derived, not stored**: `onboarding`, `coach` or `workout` from the user's state on every turn. The
   mode picks a stable system prompt, the `<context>` of the session's opening message and a fixed toolset.
4. **The model's memory is the SDK session** (`agent_sessions`, resumed by id), scoped to one episode: it closes on a
   mode change, another workout, a 3 h gap in coach or onboarding mode, `/compact` or `/clear_context` (D15, D16).
   The database stays the source of truth; a lost session file is the one designed recovery.
5. **Background jobs on a closed session**: an episode note (five lists; the last three ride in the coach
   `<context>`) and a facts job whose operations must quote the user's words verbatim, checked in code (D13, D21).
6. **Tools are in-process MCP tools** bound to the authenticated user and workout (ids never in a schema), replying
   with stored facts only; workout writes answer with the `# Today` snapshot (D4, D18).
7. **No fallbacks**: a missing token, an MCP server that is not `connected`, or an SDK error result fails the turn with
   a typed, logged error; a rejected rate limit answers `429 LIMIT_REACHED`.
8. **Audit**: one `conversation_runs` row per turn (with the SDK's cost and turn count), one `llm_calls` row per model
   API call, the system prompt once in `prompt_blobs` (D24, D27).
9. **Deleted**: the graph, its checkpointer and tables, compaction and summaries, budgets, the course check, the
   LangChain / OpenAI model layer, their configuration knobs, and the routes no client called (D20); migration
   `0028_runtime_cleanup` removes the database remains (T13b).

## Consequences

- One model call before a reply instead of up to four; one prompt per mode; no provider adaptation code.
- Claude-only: the Gemini / OpenRouter route is gone with the model layer. Prod keeps the old runtime on `main` until
  the owner decides the prod route (D19).
- Subscription terms allow this only for the owner's own use; a second user needs an API key (proposal § 2.1). The
  usage limits are shared with the owner's development work.
- Each running turn is one agent subprocess (proposal § 11: about 270 MB RSS, about 0.3 s start).
- Behaviour is judged by live runs with the real model (T10b) and the owner's behaviour test on dev (T14a); automated
  suites run without a model.
- ADR-0007, ADR-0010 and ADR-0013 describe deleted code; ADR-0001, ADR-0005 and ADR-0011 are partly obsolete. They are
  not edited until the owner accepts this ADR.
