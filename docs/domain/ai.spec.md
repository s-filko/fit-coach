Domain: AI

> Rewritten 2026-12-06 (claude-runtime-r1 T13d). The `domain/ai` module (LlmGateway, ChatMsg, LLMService) was deleted
> with the LangGraph runtime (T13a); its IDs INV-AI-001 and BR-AI-001, BR-AI-002, BR-AI-004 are retired and not
> reused. The model-facing contract is now `CoachRuntime` in `domain/conversation/ports` (`conversation.spec.md`).
> The rules below are behaviour rules of the coach, kept with their IDs.

Terms
- Coach: the model answering a coach turn on the Claude Agent SDK runtime, with the mode's system prompt and tools.
- Tool reply: what a coach tool returns to the model — the stored state, stated as facts.

Invariants
- INV-AI-002: The model never writes to the database directly; every write is a tool call that runs domain code.
- INV-AI-003: Tool replies state facts only (the stored state), never advice to the model.

Business Rules
- BR-AI-003: Input is accepted in any language; the coach answers in the user's profile language (`users.language_code`).
- BR-AI-005: When a field or a unit is unclear, the coach asks a short clarifying question before anything is stored.

Ports
- None in this domain; see `CoachRuntime` / `CoachJobRunner` in `domain/conversation/ports` and
  `SpeechTranscriberPort` in `domain/speech/ports`.

Rules:
- One file per domain (<= 50 lines).
