/**
 * Typed conversation errors (D-B, ADR-0013 §6). The conversation-run adapter
 * throws these instead of raw errors so `chat.routes.ts` can map them to an
 * HTTP status without ever putting an exception message in a response body
 * (INV-LLM-006). Pure domain: no imports with runtime effect outside `node:`.
 */

export type ConversationErrorCode =
  | 'LLM_UNAVAILABLE'
  | 'LIMIT_REACHED'
  | 'THREAD_BUSY'
  | 'USER_NOT_FOUND'
  | 'CORE_ERROR';

/**
 * The provider (or the network path to it) failed or timed out. Mapped to
 * HTTP 503. The adapter's `isProviderError` picks this outcome; the run row
 * records `outcome: 'llm_unavailable'`.
 */
export class LlmUnavailableError extends Error {
  readonly code: ConversationErrorCode = 'LLM_UNAVAILABLE';
  readonly cause?: unknown;

  constructor(message = 'LLM provider unavailable', cause?: unknown) {
    super(message);
    this.name = 'LlmUnavailableError';
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

/**
 * The subscription's usage limit stopped the turn (claude-runtime-r1 T8a): the agent runtime reported a rejected
 * rate limit. Mapped to HTTP 429. The run row records `outcome: 'limit_reached'` with the rate-limit state.
 */
export class LimitReachedError extends Error {
  readonly code: ConversationErrorCode = 'LIMIT_REACHED';
  readonly cause?: unknown;

  constructor(message = 'Model usage limit reached', cause?: unknown) {
    super(message);
    this.name = 'LimitReachedError';
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

/**
 * The per-user run mutex (D-12, D-A) rejected a waiter because the key was
 * still held after `waitMs`. Mapped to HTTP 409. Thrown before the runtime is
 * ever entered — no run row is written for it (D-D).
 */
export class ThreadBusyError extends Error {
  readonly code: ConversationErrorCode = 'THREAD_BUSY';
  readonly cause?: unknown;

  constructor(message = 'Another run is already in progress for this user', cause?: unknown) {
    super(message);
    this.name = 'ThreadBusyError';
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

/**
 * The userId of a run/compact request does not exist (never registered, or the row is gone).
 * Mapped to HTTP 404 — the status the bot's stale-id recovery reacts to (clear the cached id,
 * re-register on the next message). Thrown before the runtime is entered; no run row is written.
 * The message (with the id) is for logs only — the response body carries just the `code`.
 */
export class UserNotFoundError extends Error {
  readonly code: ConversationErrorCode = 'USER_NOT_FOUND';

  constructor(userId: string) {
    super(`User ${userId} not found`);
    this.name = 'UserNotFoundError';
  }
}

/**
 * Anything else: a bug, an unexpected exception, or (D-C) a `ToolSystemError`
 * raised when the tool executor's error budget was exhausted by a system
 * error. Mapped to HTTP 500. The run row records `outcome: 'core_error'`.
 */
export class CoreError extends Error {
  readonly code: ConversationErrorCode = 'CORE_ERROR';
  readonly cause?: unknown;

  constructor(message = 'Internal error', cause?: unknown) {
    super(message);
    this.name = 'CoreError';
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

export type ConversationError =
  | LlmUnavailableError
  | LimitReachedError
  | ThreadBusyError
  | UserNotFoundError
  | CoreError;

/**
 * Single source of truth for `code → HTTP status`, shared by the chat routes,
 * the bot's error-text mapper and the tests (D-B). `as const` keeps the
 * values as HTTP-status literal types, not `number` — Fastify's typed
 * `reply.code(...)` needs the literal to match a declared response schema.
 */
export const HTTP_STATUS_BY_CODE = {
  LLM_UNAVAILABLE: 503,
  LIMIT_REACHED: 429,
  THREAD_BUSY: 409,
  USER_NOT_FOUND: 404,
  CORE_ERROR: 500,
} as const satisfies Record<ConversationErrorCode, number>;
