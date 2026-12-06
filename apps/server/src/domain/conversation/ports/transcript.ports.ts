import type { CoachMode } from '../mode';

/**
 * TranscriptPort (ADR-0013 §11, D-G): the append-only projection of every
 * message into `conversation_turns`. No coach turn prompt is built from it
 * (INV-CONV-009).
 */
export const TRANSCRIPT_PORT_TOKEN = Symbol('TranscriptPort');

/** Domain union: one message of a coach turn as the transcript sees it (mapped from the runtime's events in infra). */
export type TranscriptMessage =
  | { kind: 'human'; text: string }
  | { kind: 'ai'; text: string; toolCalls?: Array<{ id: string; name: string; args: unknown }> }
  /** A tool call on its own (the agent runtime: a call is not nested in a text message). */
  | { kind: 'tool_call'; id: string; name: string; args: unknown }
  | { kind: 'tool_result'; toolCallId: string; text: string; status: 'ok' | 'error' };

/** What labels a transcript row: the coach mode of the turn and the run clock of its rows (claude-runtime-r1 D29). */
export type TranscriptLabel = { mode: CoachMode; at: Date };

export type AppendRunMessagesInput = {
  userId: string;
  runId: string;
  messages: TranscriptMessage[];
} & TranscriptLabel;

export type AppendSystemNoteInput = { userId: string; text: string } & TranscriptLabel;

export interface TranscriptPort {
  /** Appends one row per message (plus one per tool call — D-K). A failure is thrown to the caller. */
  appendRunMessages(input: AppendRunMessagesInput): Promise<void>;
  /** Out-of-band note (clear-context, future app writes) — no run id. */
  appendSystemNote(input: AppendSystemNoteInput): Promise<void>;
  /** When the user's latest message was stored (any run, failed ones included); null when there is none. */
  lastHumanTurnAt(userId: string): Promise<Date | null>;
}
