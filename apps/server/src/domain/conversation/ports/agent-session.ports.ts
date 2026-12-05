import type { EpisodeNoteLists } from '../episode';
import type { IEpisodeNoteSource } from '../episode-note';
import type { CoachMode } from '../mode';

/** Why an agent session closed (D15, D16, T7b). */
export const AGENT_SESSION_CLOSE_REASONS = [
  'gap',
  'mode_change',
  'workout_changed',
  'compact',
  'cleared',
  'missing',
] as const;
export type AgentSessionCloseReason = (typeof AGENT_SESSION_CLOSE_REASONS)[number];

/** One Claude Agent SDK session; `id` is the SDK session id (claude-runtime-r1 D22). */
export interface AgentSession {
  id: string;
  userId: string;
  mode: CoachMode;
  workoutSessionId: string | null;
  startedAt: Date;
  lastTurnAt: Date;
  closedAt: Date | null;
  closeReason: AgentSessionCloseReason | null;
  /** The episode note; null until the note job ran, and for sessions closed as `cleared`. */
  note: EpisodeNoteLists | null;
  jobsFinishedAt: Date | null;
  jobsError: string | null;
}

export interface CreateAgentSessionInput {
  id: string;
  userId: string;
  mode: CoachMode;
  workoutSessionId: string | null;
  now: Date;
}

/**
 * Storage of agent sessions. A user has at most one open session; creating a second one fails. `touch`, `close` and the
 * jobs writers throw for an unknown id (and `close` for a session that is not open) instead of ignoring it.
 */
export interface IAgentSessionRepository extends IEpisodeNoteSource {
  findOpenByUserId(userId: string): Promise<AgentSession | null>;
  create(input: CreateAgentSessionInput): Promise<AgentSession>;
  touch(id: string, now: Date): Promise<void>;
  close(id: string, reason: AgentSessionCloseReason, now: Date): Promise<void>;
  setNote(id: string, note: EpisodeNoteLists): Promise<void>;
  /** The close jobs succeeded. */
  recordJobsFinished(id: string, now: Date): Promise<void>;
  /** A close job failed (D21): the message is stored; the caller logs it. */
  recordJobsError(id: string, message: string): Promise<void>;
}

/**
 * Work that runs when a session closes (episode note, facts; T12d). Called with the session as stored after the close,
 * never for a session closed as `cleared`.
 */
export interface SessionCloseJobs {
  run(session: AgentSession): Promise<void>;
}
