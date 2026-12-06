/** ADR-0013 §5.2 */
export interface Section {
  id: string;
  text: string;
  /** L0 asserts every required section of the phase contract is present (PROMPT_EVAL_FRAMEWORK §4.1). */
  required: boolean;
}

export interface PromptModule<TCtx> {
  id: string;
  version: string;
  /** Pure (BR-LLM-007): no I/O, no Date.now(). */
  render(ctx: TCtx): Section[];
}
