import { compose, SECTION_SEPARATOR } from '../compose';
import type { Section } from '../types';

const section = (id: string, text: string): Section => ({ id, text, required: true });

describe('compose (ADR-0013 §5.2, BR-LLM-007 — deterministic composition)', () => {
  it('joins section texts with exactly one blank line', () => {
    expect(compose([section('a', 'one'), section('b', 'two')])).toBe(`one${SECTION_SEPARATOR}two`);
    expect(SECTION_SEPARATOR).toBe('\n\n');
  });
});
