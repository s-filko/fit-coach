import type { EpisodeNoteLists } from './episode';
import type { CoachMode } from './mode';

/**
 * The note a closed agent session leaves behind (claude-runtime-r1 D16, FI-MEM-02): which mode it ran in, when it
 * closed, and the five lists. The last three ride in the coach `<context>`.
 */
export interface EpisodeNote {
  mode: CoachMode;
  closedAt: Date;
  note: EpisodeNoteLists;
}

/** Read side of the notes; the agent-session repository (T7a) implements it. */
export interface IEpisodeNoteSource {
  /** The user's last `limit` notes, oldest first. */
  findRecentNotes(userId: string, limit: number): Promise<EpisodeNote[]>;
}
