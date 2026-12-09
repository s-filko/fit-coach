/** One titled part of a prompt module's output; `compose` joins sections with a blank line. */
export interface Section {
  id: string;
  text: string;
  /** Whether the module always emits this section; no production code reads it today. */
  required: boolean;
}

export interface PromptModule<TCtx> {
  id: string;
  version: string;
  /** Pure (BR-LLM-007): no I/O, no Date.now(). */
  render(ctx: TCtx): Section[];
}
