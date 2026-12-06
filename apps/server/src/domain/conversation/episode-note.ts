import type { EpisodeNoteLists } from './episode';
import type { CoachMode } from './mode';

/**
 * The note a closed agent session leaves behind (claude-runtime-r1 D16, FI-MEM-02): which mode it ran in, when the
 * conversation ended, and the four lists. The last three ride in the coach `<context>`.
 */
export interface EpisodeNote {
  mode: CoachMode;
  /**
   * The session's last turn (`last_turn_at`), not its close: a session closes on rollover, at the next message, which
   * can be days after the conversation it notes.
   */
  endedAt: Date;
  note: EpisodeNoteLists;
}

/** Read side of the notes; the agent-session repository (T7a) implements it. */
export interface IEpisodeNoteSource {
  /** The user's `limit` latest notes by `endedAt`, oldest first. */
  findRecentNotes(userId: string, limit: number): Promise<EpisodeNote[]>;
}
