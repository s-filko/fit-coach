/**
 * ContextBlock: a pure renderer (BR-LLM-007) over already-loaded data, rendered into a mode's `<context>`. `render`
 * returning `null` means the block is absent for this render (e.g. no previous session) — `renderBlocks` drops it.
 */
import type { User } from '@domain/user/services/user.service';

export interface ContextBlockCtx {
  now: Date;
  timezone: string | null;
  user: User | null;
}

export interface ContextBlock<D> {
  id: string;
  version: string;
  /** Pure (BR-LLM-007 discipline): no I/O, no Date.now(). */
  render(data: D, ctx: ContextBlockCtx): string | null;
}

export interface RenderedBlock {
  id: string;
  text: string;
}
