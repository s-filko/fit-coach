import type { Section } from './types';

/** Today's composeDirectives joined parts with one blank line; phase templates did the same. */
export const SECTION_SEPARATOR = '\n\n';

export function compose(sections: Section[]): string {
  return sections.map(s => s.text).join(SECTION_SEPARATOR);
}
