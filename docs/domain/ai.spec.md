Domain: AI

> Rewritten 2026-12-06 (ADR-0014). The `domain/ai` module (LlmGateway, ChatMsg, LLMService) was deleted with the
> LangGraph runtime. Retired 2026-12-06, superseded by ADR-0014 and not reused: INV-AI-001 (the LLM service receives a
> ready-made ChatMsg[]), BR-AI-001 (replies generated from orchestrator-loaded turns — superseded by INV-CONV-009),
> BR-AI-002 (registration flow by `profileStatus` — superseded by BR-CONV-019), BR-AI-004 (sliding window — superseded
> by INV-CONV-009). The model-facing contract is `CoachRuntime` in `domain/conversation/ports` (`conversation.spec.md`).

Terms
- Coach: the model answering a coach turn on the Claude Agent SDK runtime, with the mode's system prompt and tools.
- Tool reply: what a coach tool returns to the model — the stored state, stated as facts.

Invariants
- INV-AI-002 (defined 2026-12-06): The model never writes to the database directly; every write is a tool call that runs domain code.
- INV-AI-003 (defined 2026-12-06): Tool replies state facts only (the stored state), never advice to the model.

Business Rules
- BR-AI-003: Input is accepted in any language; the coach answers in the user's profile language (`users.language_code`), and in the language the user writes in while none is stored [BR-USER-030].
- BR-AI-005: When a field or a unit is unclear, the coach asks a short clarifying question before anything is stored; the code never fills in a missing value — a tool refuses it (a required weight, BR-TRAINING-047; an invalid profile field, INV-USER-012) and the coach relays the refusal as a question.

Ports
- None in this domain; see `CoachRuntime` / `CoachJobRunner` in `domain/conversation/ports` and
  `SpeechTranscriberPort` in `domain/speech/ports`.

Rules:
- One file per domain (<= 50 lines).
